//! Kie.ai API proxy — task submission.

use std::sync::Arc;
use std::time::Duration;

use sqlx::SqlitePool;

use crate::config::AppConfig;
use crate::db::models::Asset;
use crate::error::{AppError, AppResult};
use crate::providers::common::bearer_headers;
use crate::providers::remote_job::{self, AssetSlot, RemoteContext, RemoteJob, RemoteProvider};
use crate::services::storage::LocalStorage;

const KIE_BASE: &str = "https://api.kie.ai";

pub struct KieProxy {
    http_client: reqwest::Client,
    config: AppConfig,
    storage: Arc<LocalStorage>,
    db: SqlitePool,
}

impl KieProxy {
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
        if let Some(key) = crate::stores::admin_settings::get_kie_api_key(&self.db).await? {
            return Ok(key);
        }
        Err(AppError::Config("Kie.ai API key not configured".into()))
    }

    pub async fn check_health(&self) -> bool {
        false
    }

    /// Follow a task, now or after a restart.
    pub async fn remote_context(&self) -> AppResult<RemoteContext> {
        Ok(RemoteContext::new(
            self.http_client.clone(),
            self.storage.clone(),
            self.db.clone(),
            bearer_headers(&self.get_api_key().await?)?,
            self.config.kie_timeout_ms,
            self.config.kie_poll_interval_ms,
        ))
    }

    /// Submit a task, wait for it, and store the output as an asset.
    pub async fn generate_and_save(
        &self,
        generation_id: &str,
        asset_type: &str,
        slot: Option<AssetSlot>,
        input: &serde_json::Value,
        endpoint: &str,
    ) -> AppResult<Asset> {
        let ctx = self.remote_context().await?;
        let request = self
            .http_client
            .post(kie_endpoint_url(endpoint)?)
            .headers(ctx.headers.clone())
            .json(input)
            .timeout(Duration::from_secs(30));
        let generation_id = generation_id.to_string();
        let asset_type = asset_type.to_string();

        remote_job::submit(ctx, async move {
            let resp = request.send().await?;
            if !resp.status().is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(AppError::ProviderError(format!(
                    "Kie.ai task submission failed: {body}"
                )));
            }
            let data: serde_json::Value = resp.json().await?;
            let code = data["code"].as_i64().unwrap_or(-1);
            if code != 0 && code != 200 {
                let msg = data["msg"].as_str().unwrap_or("Unknown error");
                return Err(AppError::ProviderError(format!(
                    "Kie.ai task submission error (code {code}): {msg}"
                )));
            }
            let task_id = data["data"]["taskId"]
                .as_str()
                .ok_or_else(|| AppError::ProviderError("No taskId in Kie response".into()))?;
            Ok(RemoteJob {
                provider: RemoteProvider::Kie,
                remote_id: task_id.to_string(),
                generation_id,
                status_url: kie_status_url(task_id),
                result_url: None,
                // Kie documents no way to stop a task.
                cancel_url: None,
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

/// Every current Kie model reports here, whichever endpoint created the task.
/// <https://docs.kie.ai/market/common/get-task-detail>
pub fn kie_status_url(task_id: &str) -> String {
    format!(
        "{KIE_BASE}/api/v1/jobs/recordInfo?taskId={}",
        urlencoding::encode(task_id)
    )
}

fn kie_endpoint_url(endpoint: &str) -> AppResult<reqwest::Url> {
    if !endpoint.starts_with("/api/") {
        return Err(AppError::BadRequest(
            "Kie endpoint must be a relative /api/ route".into(),
        ));
    }

    let base = reqwest::Url::parse(&format!("{KIE_BASE}/"))
        .map_err(|e| AppError::Internal(format!("Invalid Kie base URL: {e}")))?;
    let url = base
        .join(endpoint.trim_start_matches('/'))
        .map_err(|e| AppError::BadRequest(format!("Invalid Kie endpoint: {e}")))?;
    if url.scheme() != "https"
        || url.host_str() != Some("api.kie.ai")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(AppError::BadRequest(
            "Kie endpoint host is not allowed".into(),
        ));
    }
    Ok(url)
}

#[cfg(test)]
mod endpoint_tests {
    use super::{kie_endpoint_url, kie_status_url};

    #[test]
    fn status_is_read_from_the_documented_endpoint() {
        assert_eq!(
            kie_status_url("task_nano-banana_1&x"),
            "https://api.kie.ai/api/v1/jobs/recordInfo?taskId=task_nano-banana_1%26x"
        );
    }

    #[test]
    fn kie_endpoints_are_confined_to_the_provider_host() {
        assert_eq!(
            kie_endpoint_url("/api/v1/jobs/createTask")
                .unwrap()
                .as_str(),
            "https://api.kie.ai/api/v1/jobs/createTask"
        );

        for endpoint in [
            "@evil.example/path",
            "/@evil.example/path",
            "//evil.example/api/task",
            "https://evil.example/api/task",
            "/v1/task",
        ] {
            assert!(
                kie_endpoint_url(endpoint).is_err(),
                "accepted unsafe endpoint: {endpoint}"
            );
        }
    }
}
