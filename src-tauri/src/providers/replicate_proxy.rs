//! Replicate API proxy — prediction creation and file uploads.

use std::sync::Arc;
use std::time::Duration;

use sqlx::SqlitePool;

use crate::config::AppConfig;
use crate::db::models::Asset;
use crate::error::{AppError, AppResult};
use crate::providers::common::{bearer_headers, download_bytes, extension_from_content_type};
use crate::providers::remote_job::{self, AssetSlot, RemoteContext, RemoteJob, RemoteProvider};
use crate::services::storage::LocalStorage;

const REPLICATE_BASE: &str = "https://api.replicate.com/v1";

pub struct ReplicateProxy {
    http_client: reqwest::Client,
    config: AppConfig,
    storage: Arc<LocalStorage>,
    db: SqlitePool,
}

impl ReplicateProxy {
    pub fn new(
        http_client: reqwest::Client,
        config: AppConfig,
        storage: Arc<LocalStorage>,
        db: SqlitePool,
    ) -> Self {
        Self {
            http_client,
            config,
            storage,
            db,
        }
    }

    /// Get API token from the OS credential store.
    pub async fn get_api_token(&self) -> AppResult<String> {
        if let Some(key) = crate::stores::admin_settings::get_replicate_api_key(&self.db).await? {
            return Ok(key);
        }
        Err(AppError::Config(
            "Replicate API token not configured".into(),
        ))
    }

    pub async fn check_health(&self) -> bool {
        match self.get_api_token().await {
            Ok(token) => {
                let Ok(headers) = bearer_headers(&token) else {
                    return false;
                };
                let url = format!("{}/models", REPLICATE_BASE);
                let result = self
                    .http_client
                    .get(&url)
                    .headers(headers)
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await;
                matches!(result, Ok(resp) if resp.status().is_success())
            }
            Err(_) => false,
        }
    }

    /// Upload a file to Replicate's file storage.
    pub async fn upload_file(
        &self,
        bytes: Vec<u8>,
        filename: &str,
        content_type: &str,
        token: &str,
    ) -> AppResult<String> {
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(content_type)
            .unwrap_or_else(|_| reqwest::multipart::Part::bytes(vec![]));

        let form = reqwest::multipart::Form::new().part("content", part);

        let url = format!("{}/files", REPLICATE_BASE);
        let resp = self
            .http_client
            .post(&url)
            .headers(bearer_headers(token)?)
            .multipart(form)
            .timeout(Duration::from_secs(30))
            .send()
            .await?;

        if !resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::ProviderError(format!(
                "Replicate file upload failed: {body}"
            )));
        }

        let data: serde_json::Value = resp.json().await?;
        let get_url = data["urls"]["get"]
            .as_str()
            .ok_or_else(|| AppError::ProviderError("No URL in upload response".into()))?;

        Ok(get_url.to_string())
    }

    /// Resolve a file input value for Replicate.
    /// Storage/local URLs get downloaded and re-uploaded; external URLs pass through.
    pub async fn resolve_input_file(&self, value: &str, token: &str) -> AppResult<String> {
        if value.trim().is_empty() {
            return Err(AppError::BadRequest("Empty file input value".into()));
        }

        if value.starts_with("data:") {
            // Pass data URLs through directly — Replicate's API accepts them
            // and they carry the content-type inline, which avoids format-
            // detection failures that occur with the extension-less file-API
            // URLs returned by /v1/files (e.g. xAI proxy models).
            return Ok(value.to_string());
        }

        if self.storage.is_storage_url(value) {
            // Download from local storage and upload to Replicate
            let bytes = self.storage.get_buffer(value).await?;
            let ext = value.rsplit('.').next().unwrap_or("png");
            let ct = crate::providers::common::infer_content_type(ext);
            let filename = format!("input.{}", ext);
            return self.upload_file(bytes, &filename, ct, token).await;
        }

        if is_local_url(value) {
            // Download from local URL and upload to Replicate
            let (bytes, ct) = download_bytes(&self.http_client, value, None, 30_000).await?;
            let ext = extension_from_content_type(&ct);
            let filename = format!("input.{}", ext);
            return self.upload_file(bytes, &filename, &ct, token).await;
        }

        // External HTTP URL — Replicate can fetch directly
        Ok(value.to_string())
    }

    /// Follow a prediction, now or after a restart.
    pub async fn remote_context(&self) -> AppResult<RemoteContext> {
        Ok(RemoteContext::new(
            self.http_client.clone(),
            self.storage.clone(),
            self.db.clone(),
            bearer_headers(&self.get_api_token().await?)?,
            self.config.replicate_timeout_ms,
            self.config.replicate_poll_interval_ms,
        ))
    }

    /// Run a prediction, download the result, and store it as an asset.
    pub async fn generate_and_save(
        &self,
        generation_id: &str,
        asset_type: &str,
        slot: Option<AssetSlot>,
        input: &serde_json::Value,
        model: &str,
        file_input_keys: &[&str],
    ) -> AppResult<Asset> {
        let token = self.get_api_token().await?;

        // Resolve file inputs
        let mut resolved_input = input.clone();
        if let Some(obj) = resolved_input.as_object_mut() {
            for key in file_input_keys {
                let Some(value) = obj.get_mut(*key) else {
                    continue;
                };
                let values = match value {
                    serde_json::Value::Array(items) => items.as_mut_slice(),
                    single => std::slice::from_mut(single),
                };
                for item in values {
                    if let Some(source) = item.as_str() {
                        *item = self.resolve_input_file(source, &token).await?.into();
                    }
                }
            }
        }

        let request = self
            .http_client
            .post(format!("{REPLICATE_BASE}/models/{model}/predictions"))
            .headers(bearer_headers(&token)?)
            .json(&serde_json::json!({ "input": resolved_input }))
            .timeout(Duration::from_secs(30));
        let generation_id = generation_id.to_string();
        let asset_type = asset_type.to_string();

        remote_job::submit(self.remote_context().await?, async move {
            let resp = request.send().await?;
            if !resp.status().is_success() {
                let body_text = resp.text().await.unwrap_or_default();
                return Err(AppError::ProviderError(format!(
                    "Replicate prediction creation failed: {body_text}"
                )));
            }
            let prediction: serde_json::Value = resp.json().await?;
            let id = prediction["id"]
                .as_str()
                .ok_or_else(|| AppError::ProviderError("No id in prediction response".into()))?;
            let status_url = format!("{REPLICATE_BASE}/predictions/{id}");
            Ok(RemoteJob {
                provider: RemoteProvider::Replicate,
                remote_id: id.to_string(),
                generation_id,
                cancel_url: Some(format!("{status_url}/cancel")),
                status_url,
                result_url: None,
                output_path: None,
                asset_type,
                slot,
                collected: false,
            })
        })
        .await?
        .collect()
        .await
    }
}

fn is_local_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains("localhost")
        || lower.contains("127.0.0.1")
        || lower.contains("192.168.")
        || lower.contains("10.")
        || lower.contains("[::1]")
        || lower.contains("host.docker.internal")
}
