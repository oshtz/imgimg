//! Following a job that runs on a cloud provider's side.
//!
//! Replicate, FAL and Kie all work the same way: submit, get an ID, poll, then
//! download a file. The job costs money from the moment it is accepted, so its
//! ID is stored right away and a lost connection, a timeout or a restart only
//! pauses the wait. Dropping a [`RemoteJobGuard`] means the user cancelled, and
//! tells the provider to stop.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::HeaderMap;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tokio::time::Instant;

use crate::db::models::Asset;
use crate::error::{AppError, AppResult};
use crate::providers::common::{
    download_asset, output_extension, pick_output_url, preferred_output_extensions,
    timestamp_suffix,
};
use crate::services::storage::LocalStorage;
use crate::stores::remote_job_store;

/// The wait every install has in its config file from when giving up lost the
/// job. Too short for most video models, so it is read as "not customised".
const FORMER_DEFAULT_WAIT_MS: u64 = 300_000;
const DEFAULT_WAIT: Duration = Duration::from_secs(30 * 60);
/// A new job can briefly be unknown to the provider's status endpoint.
const MAX_NOT_FOUND: u32 = 3;
const DOWNLOAD_ATTEMPTS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteProvider {
    Replicate,
    Fal,
    Kie,
}

impl RemoteProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Replicate => "replicate",
            Self::Fal => "fal",
            Self::Kie => "kie",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Replicate => "Replicate",
            Self::Fal => "fal.ai",
            Self::Kie => "Kie.ai",
        }
    }

    fn state(self, data: &serde_json::Value) -> RemoteState {
        let status = data["status"].as_str().unwrap_or_default();
        match (self, status) {
            (Self::Kie, _) => kie_state(data),
            (Self::Replicate, "succeeded") | (Self::Fal, "COMPLETED") => RemoteState::Done,
            (Self::Replicate, "failed" | "canceled" | "aborted") | (Self::Fal, "FAILED") => {
                RemoteState::Failed(
                    data["error"]
                        .as_str()
                        .unwrap_or("Unknown error")
                        .to_string(),
                )
            }
            _ => RemoteState::Pending,
        }
    }

    /// What an HTTP error from the status endpoint says about the job.
    fn error_state(self, status: StatusCode, body: String) -> RemoteState {
        match status.as_u16() {
            401 | 403 => RemoteState::BadKey,
            404 | 410 => RemoteState::NotFound,
            408 | 429 => RemoteState::Pending,
            code if self == Self::Kie => {
                let data = serde_json::from_str(&body).unwrap_or_default();
                kie_error_state(code.into(), &data)
            }
            400..=499 => RemoteState::Failed(body),
            _ => RemoteState::Pending,
        }
    }
}

/// Kie answers most errors with HTTP 200 and the real code in the body.
/// <https://docs.kie.ai/market/common/get-task-detail>
fn kie_state(data: &serde_json::Value) -> RemoteState {
    match data["code"].as_i64() {
        Some(200) => {}
        Some(code) => return kie_error_state(code, data),
        None => return RemoteState::Pending,
    }
    let task = &data["data"];
    match task["state"].as_str().unwrap_or_default() {
        "success" => RemoteState::Done,
        "fail" => RemoteState::Failed(
            [&task["failMsg"], &task["failCode"]]
                .into_iter()
                .filter_map(|value| value.as_str())
                .find(|text| !text.is_empty())
                .unwrap_or("Unknown error")
                .to_string(),
        ),
        _ => RemoteState::Pending,
    }
}

fn kie_error_state(code: i64, data: &serde_json::Value) -> RemoteState {
    match code {
        401 | 403 => RemoteState::BadKey,
        // 422 is "recordInfo is null": Kie does not know the task.
        404 | 410 | 422 => RemoteState::NotFound,
        501 => RemoteState::Failed(data["msg"].as_str().unwrap_or("Unknown error").to_string()),
        // Rate limits, maintenance and server errors say nothing about the
        // task, which is paid for: keep asking.
        _ => RemoteState::Pending,
    }
}

enum RemoteState {
    Pending,
    Done,
    Failed(String),
    NotFound,
    BadKey,
}

/// The slot of an existing generation a job refills, when it is not a new one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetSlot {
    pub asset_type: String,
    pub item_index: Option<i64>,
}

/// Everything needed to follow a job, including after a restart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteJob {
    pub provider: RemoteProvider,
    pub remote_id: String,
    pub generation_id: String,
    pub status_url: String,
    /// Where the output is, when the status response does not include it.
    pub result_url: Option<String>,
    /// None when the provider has no way to stop a job.
    pub cancel_url: Option<String>,
    /// Workflow-defined path to the output URL, e.g. "images[0].url".
    pub output_path: Option<String>,
    pub asset_type: String,
    pub slot: Option<AssetSlot>,
    /// The output was downloaded, but may not be in the library yet.
    #[serde(default)]
    pub collected: bool,
}

#[derive(Clone)]
pub struct RemoteContext {
    pub http_client: reqwest::Client,
    pub storage: Arc<LocalStorage>,
    pub db: SqlitePool,
    pub headers: HeaderMap,
    pub wait: Duration,
    pub interval: Duration,
}

impl RemoteContext {
    pub fn new(
        http_client: reqwest::Client,
        storage: Arc<LocalStorage>,
        db: SqlitePool,
        headers: HeaderMap,
        timeout_ms: u64,
        interval_ms: u64,
    ) -> Self {
        Self {
            http_client,
            storage,
            db,
            headers,
            wait: if timeout_ms == FORMER_DEFAULT_WAIT_MS {
                DEFAULT_WAIT
            } else {
                Duration::from_millis(timeout_ms)
            },
            interval: Duration::from_millis(interval_ms),
        }
    }
}

/// Why following a job stopped without a result.
enum Stop {
    /// The job is over: running it again is a new, paid request.
    Ended(AppError),
    /// The job may still finish: keep its record so it can be picked up.
    Paused(AppError),
}

/// Owns an accepted job. Dropping it before [`collect`](Self::collect) returns
/// cancels the job at the provider.
pub struct RemoteJobGuard {
    ctx: RemoteContext,
    job: Option<RemoteJob>,
    runtime: tokio::runtime::Handle,
}

impl RemoteJobGuard {
    /// Must be called on the Tokio runtime.
    pub fn new(ctx: RemoteContext, job: RemoteJob) -> Self {
        Self {
            ctx,
            job: Some(job),
            runtime: tokio::runtime::Handle::current(),
        }
    }

    /// Wait for the job, then download and return its output. The record stays
    /// until the caller has stored the asset and calls
    /// [`remote_job_store::forget_collected`], so a crash in between loses nothing.
    pub async fn collect(mut self) -> AppResult<Asset> {
        let Some(job) = self.job.clone() else {
            return Err(AppError::Internal(
                "Remote job was already collected".into(),
            ));
        };
        let result = follow(&self.ctx, &job).await;
        // From here on the job is no longer ours to cancel.
        self.job = None;
        let recorded = match &result {
            Ok(_) => remote_job_store::mark_collected(&self.ctx.db, &job).await,
            Err(Stop::Ended(_)) => remote_job_store::delete(&self.ctx.db, &job).await,
            Err(Stop::Paused(_)) => Ok(()),
        };
        if let Err(error) = recorded {
            log::warn!("Could not update {} job: {error}", job.provider.label());
        }
        result.map_err(|stop| match stop {
            Stop::Ended(error) | Stop::Paused(error) => error,
        })
    }
}

impl Drop for RemoteJobGuard {
    fn drop(&mut self) {
        if let Some(job) = self.job.take() {
            let ctx = self.ctx.clone();
            self.runtime.spawn(async move { cancel(&ctx, &job).await });
        }
    }
}

/// Submit a job and record it. The request runs in its own task: if the user
/// cancels while it is in flight, the provider may already have accepted the
/// job, and the guard it resolves to is dropped, which cancels it.
pub async fn submit<F>(ctx: RemoteContext, request: F) -> AppResult<RemoteJobGuard>
where
    F: Future<Output = AppResult<RemoteJob>> + Send + 'static,
{
    tokio::spawn(async move {
        let job = request.await?;
        if let Err(error) = remote_job_store::save(&ctx.db, &job).await {
            // The job is running and paid for: still wait for it.
            log::warn!("Could not record {} job: {error}", job.provider.label());
        }
        Ok(RemoteJobGuard::new(ctx, job))
    })
    .await
    .map_err(|error| AppError::Internal(format!("Submission task failed: {error}")))?
}

async fn cancel(ctx: &RemoteContext, job: &RemoteJob) {
    // Forget it first so a quick retry starts over instead of following a
    // job that is being stopped.
    if let Err(error) = remote_job_store::delete(&ctx.db, job).await {
        log::warn!("Could not forget {} job: {error}", job.provider.label());
    }
    let name = job.provider.label();
    let Some(url) = &job.cancel_url else {
        log::info!("{name} cannot stop a job once it is submitted");
        return;
    };
    let request = match job.provider {
        RemoteProvider::Fal => ctx.http_client.put(url),
        _ => ctx.http_client.post(url),
    };
    match request
        .headers(ctx.headers.clone())
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => log::info!("Cancelled a {name} job"),
        Ok(response) => log::warn!("{name} did not cancel the job: {}", response.status()),
        Err(error) => log::warn!("Could not reach {name} to cancel the job: {error}"),
    }
}

async fn follow(ctx: &RemoteContext, job: &RemoteJob) -> Result<Asset, Stop> {
    let name = job.provider.label();
    let deadline = Instant::now() + ctx.wait;

    let mut data = poll(ctx, job, &job.status_url, deadline, |data| {
        job.provider.state(data)
    })
    .await?;
    if let Some(url) = &job.result_url {
        // FAL reports a model error by failing this request.
        data = poll(ctx, job, url, deadline, |_| RemoteState::Done).await?;
    }

    let preferred = preferred_output_extensions(&job.asset_type);
    let url = output_url(job, &data, preferred).ok_or_else(|| {
        Stop::Ended(AppError::ProviderError(match job.provider {
            RemoteProvider::Replicate => {
                "Replicate returned no output. It deletes results after about an hour.".into()
            }
            _ => format!("{name} returned no output."),
        }))
    })?;

    let filename = format!(
        "image_{}.{}",
        timestamp_suffix(),
        output_extension(&url, &job.asset_type)
    );
    let mut attempt = 1;
    let mut asset = loop {
        let result = download_asset(
            &ctx.http_client,
            &ctx.storage,
            &url,
            None,
            60_000,
            &job.generation_id,
            &job.asset_type,
            None,
            &filename,
        )
        .await;
        match result {
            Ok(asset) => break asset,
            Err(error @ AppError::Http(_)) if attempt < DOWNLOAD_ATTEMPTS => {
                log::warn!("Download from {name} failed, trying again: {error}");
                attempt += 1;
                tokio::time::sleep(ctx.interval).await;
            }
            // The output exists: a connection or disk problem can be retried.
            Err(error @ (AppError::Http(_) | AppError::Io(_))) => return Err(Stop::Paused(error)),
            Err(error) => return Err(Stop::Ended(error)),
        }
    };
    if let Some(slot) = &job.slot {
        asset.asset_type = slot.asset_type.clone();
        asset.item_index = slot.item_index;
    }
    Ok(asset)
}

/// GET `url` until `state` says it is done. Only an answer from the provider
/// ends the job; failing to get one does not.
async fn poll(
    ctx: &RemoteContext,
    job: &RemoteJob,
    url: &str,
    deadline: Instant,
    state: impl Fn(&serde_json::Value) -> RemoteState,
) -> Result<serde_json::Value, Stop> {
    let name = job.provider.label();
    let mut not_found = 0;
    loop {
        let reply = ctx
            .http_client
            .get(url)
            .headers(ctx.headers.clone())
            .timeout(Duration::from_secs(30))
            .send()
            .await;
        let answer = match reply {
            Ok(response) if response.status().is_success() => {
                match response.json::<serde_json::Value>().await {
                    Ok(data) => match state(&data) {
                        RemoteState::Done => return Ok(data),
                        other => other,
                    },
                    // A cut-off body is a connection problem like any other.
                    Err(_) => RemoteState::Pending,
                }
            }
            Ok(response) => {
                let status = response.status();
                log::debug!("{name} status check returned {status}");
                let body = response.text().await.unwrap_or_default();
                job.provider.error_state(status, body)
            }
            Err(error) => {
                log::debug!("{name} status check failed, trying again: {error}");
                RemoteState::Pending
            }
        };
        match answer {
            RemoteState::Failed(error) => {
                return Err(Stop::Ended(AppError::ProviderError(format!(
                    "{name} job failed: {error}"
                ))))
            }
            RemoteState::BadKey => {
                return Err(Stop::Paused(AppError::ProviderError(format!(
                    "{name} rejected the API key. Check it in Settings, then press Retry to collect this result."
                ))))
            }
            RemoteState::NotFound => {
                not_found += 1;
                if not_found >= MAX_NOT_FOUND {
                    return Err(Stop::Ended(AppError::ProviderError(format!(
                        "{name} no longer has this job."
                    ))));
                }
            }
            RemoteState::Pending | RemoteState::Done => not_found = 0,
        }

        if Instant::now() >= deadline {
            return Err(Stop::Paused(AppError::Timeout(format!(
                "{name} has not finished yet. Press Retry to keep waiting for the same job, at no extra cost."
            ))));
        }
        tokio::time::sleep(ctx.interval).await;
    }
}

fn output_url(job: &RemoteJob, data: &serde_json::Value, preferred: &[&str]) -> Option<String> {
    let url = match job.provider {
        // One URL, a list of them, or an object of named files (3D models
        // come with preview videos): keep the kind the workflow makes.
        RemoteProvider::Replicate => pick_output_url(&data["output"], preferred),
        // `resultJson` is JSON inside a string; `response` is the same, parsed.
        RemoteProvider::Kie => {
            let task = &data["data"];
            let result = match task["resultJson"].as_str().map(serde_json::from_str) {
                Some(Ok(result)) => result,
                _ => task["response"].clone(),
            };
            pick_output_url(&result["resultUrls"], preferred)
                .or_else(|| pick_output_url(&result, preferred))
        }
        // A path set by the workflow wins. Otherwise images[0].url, and failing
        // that any file in the result (video, audio and 3D models put theirs
        // under other keys), preferring the kind the workflow makes.
        RemoteProvider::Fal => match job.output_path.as_deref() {
            Some(path) => value_at_path(data, path),
            None => value_at_path(data, "images[0].url")
                .filter(|_| preferred.is_empty())
                .or_else(|| pick_output_url(data, preferred)),
        },
    };
    url.filter(|url| !url.is_empty())
}

/// Read a string using a dot-path like "images[0].url".
fn value_at_path(output: &serde_json::Value, path: &str) -> Option<String> {
    let mut current = output;
    for segment in path.split('.') {
        current = match segment.split_once('[') {
            Some((key, index)) => {
                let index: usize = index.strip_suffix(']')?.parse().ok()?;
                current.get(key)?.get(index)?
            }
            None => current.get(segment)?,
        };
    }
    current.as_str().map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::run_migrations;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Answers each request with the next reply; `None` drops the connection.
    /// The last reply repeats. Returns the base URL and the request lines seen.
    async fn server(replies: Vec<Option<(u16, String)>>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let own_base = base.clone();
        tokio::spawn(async move {
            let mut turn = 0;
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = [0_u8; 4096];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buffer[..read]).to_string();
                log.lock()
                    .unwrap()
                    .push(head.lines().next().unwrap_or_default().to_string());
                let reply = replies[turn.min(replies.len() - 1)].clone();
                turn += 1;
                if let Some((status, body)) = reply {
                    let body = body.replace("BASE", &own_base);
                    let text = format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(text.as_bytes()).await;
                }
            }
        });
        (base, seen)
    }

    fn ok(body: &str) -> Option<(u16, String)> {
        Some((200, body.to_string()))
    }

    async fn context(wait_ms: u64) -> (RemoteContext, std::path::PathBuf) {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        run_migrations(&db, None).await.unwrap();
        let dir = std::env::temp_dir().join(format!("imgimg_remote_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ctx = RemoteContext {
            http_client: reqwest::Client::new(),
            storage: Arc::new(LocalStorage::new(dir.clone())),
            db,
            headers: HeaderMap::new(),
            wait: Duration::from_millis(wait_ms),
            interval: Duration::from_millis(1),
        };
        (ctx, dir)
    }

    fn job(provider: RemoteProvider, base: &str) -> RemoteJob {
        RemoteJob {
            provider,
            remote_id: "r1".into(),
            generation_id: "gen_1".into(),
            status_url: format!("{base}/status"),
            result_url: (provider == RemoteProvider::Fal).then(|| format!("{base}/result")),
            cancel_url: (provider != RemoteProvider::Kie).then(|| format!("{base}/cancel")),
            output_path: None,
            asset_type: "image".into(),
            slot: None,
            collected: false,
        }
    }

    async fn run(ctx: &RemoteContext, job: RemoteJob) -> (AppResult<Asset>, Vec<RemoteJob>) {
        remote_job_store::save(&ctx.db, &job).await.unwrap();
        let result = RemoteJobGuard::new(ctx.clone(), job).collect().await;
        let left = remote_job_store::for_generation(&ctx.db, "gen_1")
            .await
            .unwrap();
        (result, left)
    }

    #[tokio::test]
    async fn every_provider_survives_dropped_connections_and_server_errors() {
        for (provider, done, result) in [
            (
                RemoteProvider::Replicate,
                r#"{"status":"succeeded","output":["BASE/out.png"]}"#,
                None,
            ),
            (
                RemoteProvider::Fal,
                r#"{"status":"COMPLETED"}"#,
                Some(r#"{"images":[{"url":"BASE/out.png"}]}"#),
            ),
            (
                RemoteProvider::Kie,
                r#"{"code":200,"msg":"success","data":{"state":"success","resultJson":"{\"resultUrls\":[\"BASE/out.png\"]}"}}"#,
                None,
            ),
        ] {
            let mut replies = vec![None, Some((503, "busy".into())), ok("{\"stat"), ok(done)];
            if let Some(result) = result {
                replies.push(None);
                replies.push(ok(result));
            }
            replies.push(ok("file"));
            let (base, _) = server(replies).await;
            let (ctx, dir) = context(5_000).await;
            let (asset, left) = run(&ctx, job(provider, &base)).await;
            assert_eq!(asset.unwrap().generation_id, "gen_1", "{provider:?}");
            // Kept until the caller has stored the asset.
            assert!(left[0].collected, "{provider:?} forgot an unsaved result");
            remote_job_store::forget_collected(&ctx.db, "gen_1")
                .await
                .unwrap();
            let left = remote_job_store::for_generation(&ctx.db, "gen_1").await;
            assert!(left.unwrap().is_empty(), "{provider:?} kept a stored job");
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[tokio::test]
    async fn giving_up_waiting_keeps_the_job_and_does_not_cancel_it() {
        let (base, seen) = server(vec![ok(r#"{"status":"processing"}"#)]).await;
        let (ctx, dir) = context(20).await;
        let expected = job(RemoteProvider::Replicate, &base);
        let (result, left) = run(&ctx, expected.clone()).await;
        assert!(matches!(result, Err(AppError::Timeout(_))));
        assert_eq!(left, vec![expected]);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!seen.lock().unwrap().iter().any(|l| l.contains("cancel")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_failure_reported_by_the_provider_ends_the_job() {
        for (provider, replies, message) in [
            (
                RemoteProvider::Replicate,
                vec![ok(r#"{"status":"failed","error":"bad prompt"}"#)],
                "bad prompt",
            ),
            (
                RemoteProvider::Fal,
                vec![
                    ok(r#"{"status":"COMPLETED"}"#),
                    Some((422, "bad size".into())),
                ],
                "bad size",
            ),
            (
                RemoteProvider::Kie,
                vec![Some((404, "".into()))],
                "no longer",
            ),
            (
                RemoteProvider::Kie,
                vec![ok(r#"{"code":422,"msg":"recordInfo is null","data":null}"#)],
                "no longer",
            ),
            (
                RemoteProvider::Kie,
                vec![ok(
                    r#"{"code":200,"data":{"state":"fail","failCode":"500","failMsg":"bad prompt"}}"#,
                )],
                "bad prompt",
            ),
            (
                RemoteProvider::Kie,
                vec![ok(r#"{"code":501,"msg":"Generation Failed"}"#)],
                "Generation Failed",
            ),
        ] {
            let (base, _) = server(replies).await;
            let (ctx, dir) = context(5_000).await;
            let (result, left) = run(&ctx, job(provider, &base)).await;
            let error = result.unwrap_err().to_string();
            assert!(error.contains(message), "{error}");
            assert!(left.is_empty());
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[tokio::test]
    async fn a_rejected_key_keeps_the_job() {
        let (base, _) = server(vec![Some((401, "".into()))]).await;
        let (ctx, dir) = context(5_000).await;
        let (result, left) = run(&ctx, job(RemoteProvider::Fal, &base)).await;
        assert!(result.is_err());
        assert_eq!(left.len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn kie_problems_that_are_not_about_the_task_keep_it() {
        for body in [
            r#"{"code":200,"data":{"state":"waiting"}}"#,
            r#"{"code":200,"data":{"state":"generating"}}"#,
            r#"{"code":401,"msg":"Unauthorized"}"#,
            r#"{"code":429,"msg":"Rate limited"}"#,
            r#"{"code":455,"msg":"Maintenance"}"#,
            r#"{"code":500,"msg":"Server error"}"#,
        ] {
            for status in [200, 455] {
                let (base, _) = server(vec![Some((status, body.into()))]).await;
                let (ctx, dir) = context(20).await;
                let (result, left) = run(&ctx, job(RemoteProvider::Kie, &base)).await;
                assert!(result.is_err(), "{body}");
                assert_eq!(left.len(), 1, "lost a paid task after {status} {body}");
                std::fs::remove_dir_all(dir).unwrap();
            }
        }
    }

    #[tokio::test]
    async fn a_server_error_while_downloading_keeps_the_job() {
        let (base, _) = server(vec![
            ok(r#"{"status":"succeeded","output":["BASE/out.png"]}"#),
            Some((503, "busy".into())),
        ])
        .await;
        let (ctx, dir) = context(5_000).await;
        let (result, left) = run(&ctx, job(RemoteProvider::Replicate, &base)).await;
        assert!(matches!(result, Err(AppError::Http(_))));
        assert_eq!(left.len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn kie_results_are_found_in_every_documented_shape() {
        let kie = job(RemoteProvider::Kie, "https://x");
        for (task, expected) in [
            (
                serde_json::json!({"resultJson": r#"{"lastFrameUrl":["https://x/last.png"],"resultUrls":["https://x/v.mp4"]}"#}),
                Some("https://x/v.mp4"),
            ),
            (
                serde_json::json!({"resultJson": "", "response": {"resultUrls": ["https://x/i.png"]}}),
                Some("https://x/i.png"),
            ),
            (
                serde_json::json!({"resultJson": r#"{"resultObject":{"mask_urls":["https://x/m.png"]}}"#}),
                Some("https://x/m.png"),
            ),
            (
                serde_json::json!({"resultJson": r#"{"resultObject":{"subject_status":1}}"#}),
                None,
            ),
        ] {
            let data = serde_json::json!({ "data": task });
            assert_eq!(output_url(&kie, &data, &[]).as_deref(), expected);
        }
    }

    async fn wait_for(seen: &Arc<Mutex<Vec<String>>>, line: &str) {
        for _ in 0..200 {
            if seen.lock().unwrap().iter().any(|l| l.starts_with(line)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never saw {line}: {:?}", seen.lock().unwrap());
    }

    #[tokio::test]
    async fn aborting_the_wait_cancels_at_the_provider() {
        for (provider, line) in [
            (RemoteProvider::Replicate, "POST /cancel"),
            (RemoteProvider::Fal, "PUT /cancel"),
        ] {
            let (base, seen) = server(vec![ok(r#"{"status":"processing"}"#)]).await;
            let (ctx, dir) = context(60_000).await;
            let accepted = job(provider, &base);
            remote_job_store::save(&ctx.db, &accepted).await.unwrap();
            let task = tokio::spawn(RemoteJobGuard::new(ctx.clone(), accepted).collect());
            wait_for(&seen, "GET /status").await;
            task.abort();
            wait_for(&seen, line).await;
            let left = remote_job_store::for_generation(&ctx.db, "gen_1").await;
            assert!(left.unwrap().is_empty());
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[tokio::test]
    async fn aborting_during_submission_still_cancels_the_accepted_job() {
        let (base, seen) = server(vec![ok("{}")]).await;
        let (ctx, dir) = context(60_000).await;
        let accepted = job(RemoteProvider::Replicate, &base);
        let (started, has_started) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(submit(ctx, async move {
            let _ = started.send(());
            tokio::time::sleep(Duration::from_millis(50)).await;
            Ok(accepted)
        }));
        has_started.await.unwrap();
        task.abort();
        wait_for(&seen, "POST /cancel").await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn output_paths_and_slots() {
        let data = serde_json::json!({"video": {"url": "https://x/v.mp4"}, "images": [{"url": "https://x/i.png"}]});
        assert_eq!(
            value_at_path(&data, "images[0].url").unwrap(),
            "https://x/i.png"
        );
        assert_eq!(
            value_at_path(&data, "video.url").unwrap(),
            "https://x/v.mp4"
        );
        assert_eq!(value_at_path(&data, "images[3].url"), None);
        assert_eq!(value_at_path(&data, "images[x"), None);
    }
}
