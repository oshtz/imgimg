use tauri::State;

use crate::error::AppResult;
use crate::mcp::controller::{McpController, McpStatus};

#[tauri::command]
pub async fn get_mcp_status(controller: State<'_, McpController>) -> AppResult<McpStatus> {
    Ok(controller.status().await)
}

#[tauri::command]
pub async fn set_mcp_enabled(
    controller: State<'_, McpController>,
    enabled: bool,
    port: Option<u16>,
) -> AppResult<McpStatus> {
    controller.configure(enabled, port).await
}

#[tauri::command]
pub async fn regenerate_mcp_token(controller: State<'_, McpController>) -> AppResult<McpStatus> {
    controller.regenerate_token().await
}
