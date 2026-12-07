//! Starts and stops the server as the user changes the setting.

use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tokio::sync::Mutex;

use super::http::{self, ServerHandle, ENDPOINT_PATH};
use super::protocol::ToolBackend;
use super::settings::{self, McpSettings};
use crate::error::{AppError, AppResult};

/// What the settings screen shows.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub token: String,
    /// Where the CLI reads the connection details from.
    pub settings_path: String,
    pub error: Option<String>,
}

struct Inner {
    settings: McpSettings,
    server: Option<ServerHandle>,
    error: Option<String>,
}

pub struct McpController {
    data_dir: PathBuf,
    backend: Arc<dyn ToolBackend>,
    inner: Mutex<Inner>,
}

impl McpController {
    pub fn new(data_dir: PathBuf, backend: Arc<dyn ToolBackend>) -> Self {
        let settings = settings::load(&data_dir);
        Self {
            data_dir,
            backend,
            inner: Mutex::new(Inner {
                settings,
                server: None,
                error: None,
            }),
        }
    }

    fn status_of(&self, inner: &Inner) -> McpStatus {
        let port = inner
            .server
            .as_ref()
            .map(|server| server.addr.port())
            .unwrap_or(inner.settings.port);
        McpStatus {
            enabled: inner.settings.enabled,
            running: inner.server.is_some(),
            port,
            url: format!("http://127.0.0.1:{port}{ENDPOINT_PATH}"),
            token: inner.settings.token.clone(),
            settings_path: settings::settings_path(&self.data_dir)
                .to_string_lossy()
                .into_owned(),
            error: inner.error.clone(),
        }
    }

    pub async fn status(&self) -> McpStatus {
        self.status_of(&*self.inner.lock().await)
    }

    /// Bring the server in line with the stored settings.
    async fn apply(&self, inner: &mut Inner) {
        if let Some(server) = inner.server.take() {
            server.stop().await;
        }
        inner.error = None;
        if !inner.settings.enabled {
            return;
        }
        match self.start_server(inner).await {
            Ok(server) => {
                log::info!("MCP server listening on {}", server.addr);
                inner.server = Some(server);
            }
            Err(error) => {
                log::warn!("MCP server could not start: {error}");
                inner.error = Some(if error.kind() == std::io::ErrorKind::AddrInUse {
                    format!(
                        "Port {} is in use by another program. Choose a different port.",
                        inner.settings.port
                    )
                } else {
                    format!("Could not start: {error}")
                });
            }
        }
    }

    /// Start on the configured port. A port the server has only just released
    /// (a new token, off and on, a quick relaunch) can still read as in use for
    /// a moment, so "in use" is retried for about half a second before it is
    /// reported; a port another program holds is reported after that.
    async fn start_server(&self, inner: &Inner) -> std::io::Result<ServerHandle> {
        let mut attempts = 0;
        loop {
            let result = http::start(
                inner.settings.port,
                inner.settings.token.clone(),
                self.backend.clone(),
            )
            .await;
            match result {
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse && attempts < 10 => {
                    attempts += 1;
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                other => return other,
            }
        }
    }

    /// Called once at launch: start the server if the user left it on.
    pub async fn start_if_enabled(&self) {
        let mut inner = self.inner.lock().await;
        if inner.settings.enabled {
            self.apply(&mut inner).await;
        }
    }

    pub async fn configure(&self, enabled: bool, port: Option<u16>) -> AppResult<McpStatus> {
        let mut inner = self.inner.lock().await;
        if let Some(port) = port {
            inner.settings.port = settings::validate_port(port)?;
        }
        inner.settings.enabled = enabled;
        settings::save(&self.data_dir, &inner.settings)?;
        self.apply(&mut inner).await;
        Ok(self.status_of(&inner))
    }

    /// Replace the token; anything using the old one stops working at once.
    pub async fn regenerate_token(&self) -> AppResult<McpStatus> {
        let mut inner = self.inner.lock().await;
        inner.settings.token = settings::new_token();
        settings::save(&self.data_dir, &inner.settings).map_err(|error| {
            AppError::Internal(format!("Could not save the new token: {error}"))
        })?;
        self.apply(&mut inner).await;
        Ok(self.status_of(&inner))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::protocol::ToolError;
    use futures::future::BoxFuture;
    use serde_json::{json, Value};

    struct NullBackend;

    impl ToolBackend for NullBackend {
        fn call_tool<'a>(
            &'a self,
            _name: &'a str,
            _args: Value,
        ) -> BoxFuture<'a, Result<Value, ToolError>> {
            Box::pin(async { Ok(json!({})) })
        }
    }

    fn controller() -> (McpController, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("imgimg-mcp-controller-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (McpController::new(dir.clone(), Arc::new(NullBackend)), dir)
    }

    async fn free_port() -> u16 {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        listener.local_addr().unwrap().port()
    }

    async fn ping(status: &McpStatus, token: &str) -> Result<u16, reqwest::Error> {
        reqwest::Client::new()
            .post(&status.url)
            .bearer_auth(token)
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }))
            .send()
            .await
            .map(|response| response.status().as_u16())
    }

    #[tokio::test]
    async fn is_off_until_enabled_and_stops_when_disabled() {
        let (controller, dir) = controller();
        controller.start_if_enabled().await;
        let initial = controller.status().await;
        assert!(!initial.enabled);
        assert!(!initial.running);
        assert!(!settings::settings_path(&dir).exists());

        let port = free_port().await;
        let on = controller.configure(true, Some(port)).await.unwrap();
        assert!(on.enabled && on.running);
        assert_eq!(on.port, port);
        assert_eq!(on.url, format!("http://127.0.0.1:{port}/mcp"));
        assert_eq!(ping(&on, &on.token).await.unwrap(), 200);
        assert!(settings::load(&dir).enabled);

        let off = controller.configure(false, None).await.unwrap();
        assert!(!off.enabled && !off.running);
        assert_eq!(off.port, port);
        assert!(ping(&on, &on.token).await.is_err());
        assert!(!settings::load(&dir).enabled);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_new_token_locks_out_the_old_one() {
        let (controller, dir) = controller();
        let port = free_port().await;
        let before = controller.configure(true, Some(port)).await.unwrap();
        let after = controller.regenerate_token().await.unwrap();
        assert_ne!(before.token, after.token);
        assert!(after.running, "server did not restart: {:?}", after.error);
        assert_eq!(ping(&after, &before.token).await.unwrap(), 401);
        assert_eq!(ping(&after, &after.token).await.unwrap(), 200);
        controller.configure(false, None).await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn reports_a_busy_port_instead_of_failing() {
        let (controller, dir) = controller();
        let blocker = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = blocker.local_addr().unwrap().port();
        let status = controller.configure(true, Some(port)).await.unwrap();
        assert!(status.enabled);
        assert!(!status.running);
        assert!(status.error.unwrap().contains("in use"));

        assert!(controller.configure(true, Some(80)).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn restarts_at_launch_when_left_enabled() {
        let (first, dir) = controller();
        let port = free_port().await;
        let on = first.configure(true, Some(port)).await.unwrap();
        first.configure(false, None).await.unwrap();
        // Re-enable on disk only, as if the app had quit while enabled.
        let mut saved = settings::load(&dir);
        saved.enabled = true;
        settings::save(&dir, &saved).unwrap();

        let second = McpController::new(dir.clone(), Arc::new(NullBackend));
        second.start_if_enabled().await;
        let status = second.status().await;
        assert!(status.running, "server did not restart: {:?}", status.error);
        assert_eq!(status.token, on.token);
        assert_eq!(ping(&status, &status.token).await.unwrap(), 200);
        second.configure(false, None).await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
