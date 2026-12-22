//! fal.ai API proxy — queue-based job submission.

use std::sync::Arc;
use std::time::Duration;

use sqlx::SqlitePool;

use crate::config::AppConfig;
use crate::db::models::Asset;
use crate::error::{AppError, AppResult};
use crate::providers::common::{build_data_url, download_bytes, key_headers};
use crate::providers::remote_job::{self, AssetSlot, RemoteContext, RemoteJob, RemoteProvider};
use crate::services::storage::LocalStorage;

const FAL_QUEUE_BASE: &str = "https://queue.fal.run";

pub struct FalProxy {
    http_client: reqwest::Client,
    config: AppConfig,
    storage: Arc<LocalStorage>,
    db: SqlitePool,
}

impl FalProxy {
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

    pub async fn get_api_key(&self) -> AppResult<String> {
        if let Some(key) = crate::stores::admin_settings::get_fal_api_key(&self.db).await? {
            return Ok(key);
        }
        Err(AppError::Config("fal.ai API key not configured".into()))
    }

    pub async fn check_health(&self) -> bool {
        false
    }

    /// Resolve a file input for fal.ai. Storage/local URLs are converted to data URLs.
    pub async fn resolve_input_file(&self, value: &str) -> AppResult<String> {
        if value.starts_with("data:") {
            return Ok(value.to_string());
        }

        if self.storage.is_storage_url(value) {
            let bytes = self.storage.get_buffer(value).await?;
            let ext = value.rsplit('.').next().unwrap_or("png");
            let ct = crate::providers::common::infer_content_type(ext);
            return Ok(build_data_url(&bytes, ct));
        }

        if is_local_url(value) {
            let (bytes, ct) = download_bytes(&self.http_client, value, None, 30_000).await?;
            return Ok(build_data_url(&bytes, &ct));
        }

        Ok(value.to_string())
    }

    /// Follow a request, now or after a restart.
    pub async fn remote_context(&self) -> AppResult<RemoteContext> {
        Ok(RemoteContext::new(
            self.http_client.clone(),
            self.storage.clone(),
            self.db.clone(),
            key_headers(&self.get_api_key().await?)?,
            self.config.fal_timeout_ms,
            self.config.fal_poll_interval_ms,
        ))
    }

    /// Submit a job, wait for it, and store the output as an asset.
    pub async fn generate_and_save(
        &self,
        generation_id: &str,
        asset_type: &str,
        slot: Option<AssetSlot>,
        input: &serde_json::Value,
        endpoint_id: &str,
        file_input_keys: &[&str],
        output_path: Option<&str>,
    ) -> AppResult<Asset> {
        let ctx = self.remote_context().await?;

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
                        *item = self.resolve_input_file(source).await?.into();
                    }
                }
            }
        }

        let request = self
            .http_client
            .post(format!("{FAL_QUEUE_BASE}/{endpoint_id}"))
            .headers(ctx.headers.clone())
            .json(&resolved_input)
            .timeout(Duration::from_secs(30));
        let generation_id = generation_id.to_string();
        let asset_type = asset_type.to_string();
        let output_path = output_path.map(str::to_string);

        remote_job::submit(ctx, async move {
            let resp = request.send().await?;
            if !resp.status().is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(AppError::ProviderError(format!(
                    "fal.ai submission failed: {body}"
                )));
            }
            let data: serde_json::Value = resp.json().await?;
            let field = |name: &str| {
                data[name]
                    .as_str()
                    .map(str::to_string)
                    .ok_or_else(|| AppError::ProviderError(format!("No {name} in fal response")))
            };
            let status_url = field("status_url")?;
            Ok(RemoteJob {
                provider: RemoteProvider::Fal,
                remote_id: field("request_id").unwrap_or_else(|_| status_url.clone()),
                generation_id,
                status_url,
                result_url: Some(field("response_url")?),
                cancel_url: field("cancel_url").ok(),
                output_path,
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
}
