use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::config::AppConfig;
use crate::error::{AppError, AppResult};
use crate::providers::comfy_pool::ComfyPool;
use crate::providers::health::ProviderHealthService;
use crate::services::event_hub::EventHub;
use crate::services::queue::GenerationQueue;
use crate::services::storage::LocalStorage;

/// Shared application state accessible from all Tauri commands.
pub struct AppState {
    pub db: SqlitePool,
    pub config: AppConfig,
    pub data_dir: PathBuf,
    pub storage_dir: PathBuf,
    pub http_client: reqwest::Client,
    pub event_hub: EventHub,
    pub generation_queue: Arc<GenerationQueue>,
    pub storage: Arc<LocalStorage>,
    pub comfy_pool: Arc<ComfyPool>,
    pub provider_health: ProviderHealthService,
    pub canvas_chat_cancellations: Arc<tokio::sync::Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl AppState {
    pub fn new(
        db: SqlitePool,
        config: AppConfig,
        data_dir: PathBuf,
        storage_dir: PathBuf,
        event_hub: EventHub,
    ) -> AppResult<Self> {
        let http_client = reqwest::Client::builder()
            .user_agent(concat!("imgimg/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AppError::Internal(format!("failed to create HTTP client: {e}")))?;

        let concurrency = config.effective_comfy_urls().len().max(4);
        let generation_queue = Arc::new(GenerationQueue::new(concurrency, event_hub.clone()));
        let storage = Arc::new(LocalStorage::new(storage_dir.clone()));
        let comfy_pool = Arc::new(ComfyPool::new(
            &config,
            http_client.clone(),
            storage.clone(),
            event_hub.clone(),
        ));
        let provider_health = ProviderHealthService::new();

        Ok(Self {
            db,
            config,
            data_dir,
            storage_dir,
            http_client,
            event_hub,
            generation_queue,
            storage,
            comfy_pool,
            provider_health,
            canvas_chat_cancellations: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        })
    }
}
