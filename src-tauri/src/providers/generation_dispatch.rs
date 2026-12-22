//! Generation job dispatch — routes to correct provider based on workflow engine.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::db::models::Generation;
use crate::error::{AppError, AppResult};
use crate::providers::comfy_pool::ComfyPool;
use crate::providers::comfy_proxy::{
    ComfyProxy, FullSetParams, RemoveBackgroundParams, SimpleImageParams,
};
use crate::providers::fal_proxy::FalProxy;
use crate::providers::kie_proxy::{kie_status_url, KieProxy};
use crate::providers::openrouter_proxy::{ImageGenParams, OpenRouterProxy};
use crate::providers::remote_job::{AssetSlot, RemoteJob, RemoteJobGuard, RemoteProvider};
use crate::providers::replicate_proxy::ReplicateProxy;
use crate::providers::workflow_manager::{self, Engine, InjectParams};
use crate::services::event_hub::EventHub;
use crate::services::queue::GenerationQueue;
use crate::services::storage::LocalStorage;
use crate::stores::admin_settings;
use crate::stores::generation_store;
use crate::stores::library_store;
use crate::stores::preset_settings;
use crate::stores::remote_job_store;
use crate::utils::ids::new_id;
use crate::utils::time::now_iso;

/// Input for creating a generation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGenerationInput {
    pub prompt: String,
    pub workflow_id: String,
    pub model_id: Option<String>,
    pub seed: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub aspect_ratio: Option<String>,
    pub batch_size: Option<i64>,
    pub image: Option<String>,
    pub images: Option<Vec<String>>,
    pub workflow_params: Option<serde_json::Value>,
    pub replicate_model: Option<String>,
    pub fal_model: Option<String>,
    pub openrouter_model: Option<String>,
    pub file_input_keys: Option<Vec<String>>,
    pub prompt_field: Option<String>,
    pub preset_id: Option<String>,
    /// Generation this one was derived from (edit, variation, tool run).
    #[serde(default)]
    pub parent_generation_id: Option<String>,
    /// Named tool that produced this generation (e.g. "relight").
    #[serde(default)]
    pub tool_id: Option<String>,
}

/// Stored privately in SQLite. A null slot points at the existing primary image
/// so the same data URL isn't persisted twice. Order and repeated inputs matter.
#[derive(Serialize, Deserialize)]
struct RecipeInputs {
    images: Option<Vec<Option<String>>>,
    file_input_keys: Option<Vec<String>>,
    prompt_field: Option<String>,
    aspect_ratio: Option<String>,
}

fn private_param(key: &str) -> bool {
    matches!(
        key,
        "_replicate_model"
            | "_fal_model"
            | "_openrouter_model"
            | "_reference_count"
            | "image_inputs"
    )
}

// History metadata belongs to the originating run and is never a model input.
fn provider_param(key: &str) -> bool {
    !private_param(key) && !matches!(key, "aspect_ratio" | "compare_group_id")
}

impl CreateGenerationInput {
    pub(crate) fn set_prompt(&mut self, prompt: String) {
        // Dynamic models merge their parameters after template injection.
        if let Some(value) = self
            .workflow_params
            .as_mut()
            .and_then(|params| params.get_mut(self.prompt_field.as_deref().unwrap_or("prompt")))
        {
            *value = prompt.clone().into();
        }
        self.prompt = prompt;
    }

    fn references(&self) -> &[String] {
        self.images
            .as_deref()
            .filter(|list| !list.is_empty())
            .unwrap_or(self.image.as_slice())
    }

    fn resolve_settings(&mut self, engine: Engine, template: &serde_json::Value) -> AppResult<()> {
        if matches!(engine, Engine::Replicate | Engine::Fal) {
            if let Some(params) = &mut self.workflow_params {
                self.seed = params["seed"].as_i64().or(self.seed);
                if let (Some(w), Some(h)) = (params["width"].as_i64(), params["height"].as_i64()) {
                    self.width = Some(w);
                    self.height = Some(h);
                    self.aspect_ratio = None;
                    if let Some(fields) = params.as_object_mut() {
                        fields.remove("image_size");
                        fields.remove("aspect_ratio");
                    }
                }
            }
        }
        (self.width, self.height) =
            resolve_dimensions(self.width, self.height, self.aspect_ratio.as_deref());
        if engine == Engine::ComfyUI {
            let graph = template.get("prompt").unwrap_or(template).to_string();
            if graph.contains("__WIDTH__") {
                self.width.get_or_insert(1024);
            }
            if graph.contains("__HEIGHT__") {
                self.height.get_or_insert(1024);
            }
            let slots = usize::from(graph.contains("__IMAGE__"))
                + usize::from(graph.contains("__IMAGE_2__"));
            if self.references().len() != slots {
                return Err(AppError::BadRequest(format!(
                    "This ComfyUI workflow needs {slots} reference image(s)."
                )));
            }
        }
        Ok(())
    }

    fn inject_params(&self, seed: i64, batch_size: i64) -> InjectParams {
        let wp = self.workflow_params.as_ref();
        let number = |key: &str| wp.and_then(|p| p[key].as_i64());
        let images = self.references();
        InjectParams {
            prompt: self.prompt.clone(),
            seed,
            width: self.width,
            height: self.height,
            batch_size: Some(batch_size),
            aspect_ratio: self.aspect_ratio.clone(),
            image: images.first().cloned(),
            image2: images.get(1).cloned(),
            lora_name: self.model_id.clone().filter(|s| !s.trim().is_empty()),
            expand_left: number("expand_left"),
            expand_right: number("expand_right"),
            expand_top: number("expand_top"),
            expand_bottom: number("expand_bottom"),
            denoise: wp.and_then(|p| p["denoise"].as_f64()),
            edge_blend: number("edge_blend"),
            ..Default::default()
        }
    }

    fn recipe_inputs(&self) -> AppResult<String> {
        Ok(serde_json::to_string(&RecipeInputs {
            images: self.images.as_ref().map(|images| {
                images
                    .iter()
                    .map(|image| (Some(image) != self.image.as_ref()).then(|| image.clone()))
                    .collect()
            }),
            file_input_keys: self.file_input_keys.clone(),
            prompt_field: self.prompt_field.clone(),
            aspect_ratio: self.aspect_ratio.clone(),
        })?)
    }

    fn stored_params(&self) -> serde_json::Value {
        let mut obj = self
            .workflow_params
            .as_ref()
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        obj.retain(|key, _| !private_param(key));
        obj.insert("_reference_count".into(), self.references().len().into());
        for (key, value) in [
            ("aspect_ratio", &self.aspect_ratio),
            ("_replicate_model", &self.replicate_model),
            ("_fal_model", &self.fal_model),
            ("_openrouter_model", &self.openrouter_model),
        ] {
            if let Some(value) = value {
                obj.insert(key.into(), value.clone().into());
            }
        }
        serde_json::Value::Object(obj)
    }
}

/// Retry and Replay both use the resolved prompt and references, never the current preset.
pub async fn restore_input(
    db: &sqlx::SqlitePool,
    storage: &LocalStorage,
    generation: Generation,
) -> AppResult<CreateGenerationInput> {
    let mut params = generation.workflow_params.unwrap_or_default();
    let string = |key: &str| params[key].as_str().map(str::to_owned);
    let replicate_model = string("_replicate_model");
    let fal_model = string("_fal_model");
    let openrouter_model = string("_openrouter_model");
    let expected = params["_reference_count"].as_u64();
    let image = generation.image_input_url;
    let missing = || {
        AppError::NotFound(
            "An original reference image is missing. Restore it before running again.".into(),
        )
    };
    let saved = generation_store::recipe_inputs(db, &generation.id).await?;
    let (images, file_input_keys, prompt_field, aspect_ratio) = match saved {
        Some(json) => {
            let saved: RecipeInputs = serde_json::from_str(&json)?;
            let images = saved
                .images
                .map(|images| {
                    images
                        .into_iter()
                        .map(|value| value.or_else(|| image.clone()).ok_or_else(missing))
                        .collect::<AppResult<Vec<_>>>()
                })
                .transpose()?;
            (
                images,
                saved.file_input_keys,
                saved.prompt_field,
                saved.aspect_ratio,
            )
        }
        None => {
            // Older records only stored a primary image or an image_inputs array.
            let aspect = string("aspect_ratio");
            let images = params
                .get_mut("image_inputs")
                .map(|v| serde_json::from_value::<Vec<String>>(v.take()))
                .transpose()?;
            (images, None, None, aspect)
        }
    };
    if let Some(obj) = params.as_object_mut() {
        obj.retain(|key, _| provider_param(key));
    }
    let input = CreateGenerationInput {
        prompt: generation.prompt,
        workflow_id: generation.workflow_used,
        model_id: Some(generation.model_id),
        seed: Some(generation.seed),
        width: generation.width,
        height: generation.height,
        aspect_ratio,
        batch_size: generation.batch_size,
        image,
        images,
        workflow_params: params
            .as_object()
            .is_some_and(|p| !p.is_empty())
            .then_some(params),
        replicate_model,
        fal_model,
        openrouter_model,
        file_input_keys,
        prompt_field,
        preset_id: None,
        parent_generation_id: generation.library.parent_generation_id,
        tool_id: generation.library.tool_id,
    };
    if expected.is_some_and(|n| n != input.references().len() as u64) {
        return Err(missing());
    }
    for reference in input.image.iter().chain(input.images.iter().flatten()) {
        if reference.trim().is_empty()
            || (storage.is_storage_url(reference)
                && !storage
                    .resolve_url_to_path(reference)
                    .is_some_and(|path| path.is_file()))
        {
            return Err(missing());
        }
    }
    Ok(input)
}

pub async fn replay_input(
    db: &sqlx::SqlitePool,
    storage: &LocalStorage,
    generation: Generation,
    prompt: String,
    seed: i64,
) -> AppResult<CreateGenerationInput> {
    if generation.status != "succeeded" || generation.workflow_used == "import" {
        return Err(AppError::BadRequest(
            "Only successful generations can be replayed.".into(),
        ));
    }

    let parent = generation.id.clone();
    let mut input = restore_input(db, storage, generation).await?;
    input.set_prompt(prompt);
    if let Some(value) = input
        .workflow_params
        .as_mut()
        .and_then(|params| params.get_mut("seed"))
    {
        *value = seed.into();
    }
    input.seed = Some(seed);
    input.parent_generation_id = Some(parent);
    Ok(input)
}

/// Event payload for generation status updates.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationEvent {
    pub generation_id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<Vec<crate::db::models::Asset>>,
}

/// Shared state needed by dispatch jobs.
#[derive(Clone)]
pub struct DispatchContext {
    pub db: sqlx::SqlitePool,
    pub event_hub: EventHub,
    pub storage: Arc<LocalStorage>,
    pub comfy_pool: Arc<ComfyPool>,
    pub generation_queue: Arc<GenerationQueue>,
    pub http_client: reqwest::Client,
    pub config: crate::config::AppConfig,
}

impl DispatchContext {
    pub fn from_state(state: &crate::state::AppState) -> Self {
        Self {
            db: state.db.clone(),
            event_hub: state.event_hub.clone(),
            storage: state.storage.clone(),
            comfy_pool: state.comfy_pool.clone(),
            generation_queue: state.generation_queue.clone(),
            http_client: state.http_client.clone(),
            config: state.config.clone(),
        }
    }
}

/// Create a generation and dispatch it for execution.
pub async fn dispatch_generation(
    ctx: &DispatchContext,
    input: CreateGenerationInput,
) -> AppResult<Generation> {
    // Generate IDs
    let gen_id = new_id("gen");
    let job_id = new_id("job");
    let now = now_iso();

    // Load workflow template
    let template = workflow_manager::load_template(&ctx.db, &input.workflow_id).await?;
    let engine = workflow_manager::detect_engine(&template);
    let meta = workflow_manager::get_meta(&template);

    // ── Apply preset (prefix, suffix, reference images) ──
    let mut input = input;
    if let Some(ref preset_id) = input.preset_id {
        if let Ok(Some(preset)) =
            preset_settings::get_preset_by_id(&ctx.db, "default", preset_id).await
        {
            // Strip #tag references from the prompt (e.g., "#my-preset" → "")
            let tag_pattern = format!("#{}", slug_for_matching(&preset.name));
            let cleaned_prompt = strip_preset_tags(&input.prompt, &tag_pattern);

            // Build final prompt: prefix + user prompt + suffix
            let mut parts: Vec<&str> = Vec::new();
            let prefix = preset.prompt_prefix.trim();
            let suffix = preset.prompt_suffix.trim();
            let user_prompt = cleaned_prompt.trim();
            if !prefix.is_empty() {
                parts.push(prefix);
            }
            if !user_prompt.is_empty() {
                parts.push(user_prompt);
            }
            if !suffix.is_empty() {
                parts.push(suffix);
            }
            input.prompt = parts.join(" ");

            // Merge preset images into image inputs, respecting maxImageInputs from workflow meta
            if !preset.image_urls.is_empty() {
                let max_images = meta
                    .get("maxImageInputs")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(14) as usize;
                let existing_images = input
                    .images
                    .take()
                    .filter(|images| !images.is_empty())
                    .unwrap_or_else(|| input.image.clone().into_iter().collect());
                let existing_count = existing_images.len();
                let mut all_images = existing_images;
                // Only add as many preset images as the model can accept
                let remaining_slots = max_images.saturating_sub(existing_count);
                all_images.extend(preset.image_urls.iter().take(remaining_slots).cloned());
                input.images = Some(all_images);
            }
        }
    }

    if let Some(primary) = input.images.as_ref().and_then(|images| images.first()) {
        if input.image.as_ref() != Some(primary) {
            input.image = Some(primary.clone());
        }
    }
    input.resolve_settings(engine, &template)?;
    let (width, height) = (input.width, input.height);
    let seed = input.seed.unwrap_or_else(|| {
        use std::time::{SystemTime, UNIX_EPOCH};
        let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        (d.as_millis() % 2_147_483_647) as i64
    });

    let batch_size = input.batch_size.unwrap_or(1);

    // Create generation record
    let generation = Generation {
        id: gen_id.clone(),
        user_id: "local-user".into(),
        model_id: input.model_id.clone().unwrap_or_default(),
        prompt: input.prompt.clone(),
        seed,
        workflow_used: input.workflow_id.clone(),
        status: "queued".into(),
        created_at: now.clone(),
        updated_at: now,
        job_id: Some(job_id.clone()),
        error: None,
        assets: vec![],
        batch_size: Some(batch_size),
        width,
        height,
        image_input_url: input.image.clone(),
        workflow_params: Some(input.stored_params()),
        library: Default::default(),
    };

    generation_store::create_with_inputs(&ctx.db, &generation, Some(&input.recipe_inputs()?))
        .await?;
    library_store::set_lineage(
        &ctx.db,
        &gen_id,
        input.parent_generation_id.as_deref(),
        input.tool_id.as_deref(),
    )
    .await?;
    let cost_model_key = library_store::model_key(&generation);
    let mut generation = generation;
    generation.library.parent_generation_id = input
        .parent_generation_id
        .clone()
        .filter(|parent| !parent.trim().is_empty() && parent != &gen_id);
    generation.library.tool_id = input.tool_id.clone().filter(|tool| !tool.trim().is_empty());

    let inject_params = input.inject_params(seed, batch_size);

    // A ComfyUI upload belongs to the queued job and its chosen server.
    let injected = if engine == Engine::ComfyUI {
        template
    } else {
        workflow_manager::inject(&template, &inject_params)
    };

    // Route to correct queue based on engine
    let gen_id_clone = gen_id.clone();
    let job_id_clone = job_id.clone();
    let ctx_db = ctx.db.clone();
    let ctx_eh = ctx.event_hub.clone();
    let ctx_storage = ctx.storage.clone();
    let ctx_pool = ctx.comfy_pool.clone();
    let ctx_http = ctx.http_client.clone();
    let ctx_config = ctx.config.clone();
    let job_ctx = ctx.clone();
    let output_mode = meta
        .get("outputMode")
        .and_then(|v| v.as_str())
        .unwrap_or("single_image")
        .to_string();

    let job = async move {
        // Update status to running
        let running = generation_store::mark_job_running(&ctx_db, &gen_id_clone, &job_id_clone)
            .await
            .map_err(|error| error.to_string())?;
        if !running {
            return Ok(());
        }
        ctx_eh.emit_generation_event(&GenerationEvent {
            generation_id: gen_id_clone.clone(),
            status: "running".into(),
            error: None,
            assets: None,
        });
        let started = std::time::Instant::now();

        let result = match engine {
            Engine::ComfyUI => {
                run_comfy_job(
                    &ctx_pool,
                    &gen_id_clone,
                    inject_params,
                    &injected,
                    &output_mode,
                )
                .await
            }
            Engine::OpenRouter => {
                let proxy = OpenRouterProxy::new(
                    ctx_http.clone(),
                    ctx_config.clone(),
                    ctx_storage.clone(),
                    ctx_db.clone(),
                );
                run_openrouter_job(&proxy, &gen_id_clone, &input, batch_size, &meta).await
            }
            Engine::Replicate => {
                let proxy = ReplicateProxy::new(
                    ctx_http.clone(),
                    ctx_config.clone(),
                    ctx_storage.clone(),
                    ctx_db.clone(),
                );
                run_replicate_job(&proxy, &gen_id_clone, None, &injected, &meta, &input).await
            }
            Engine::Fal => {
                let proxy = FalProxy::new(
                    ctx_http.clone(),
                    ctx_config.clone(),
                    ctx_storage.clone(),
                    ctx_db.clone(),
                );
                run_fal_job(&proxy, &gen_id_clone, None, &injected, &meta, &input).await
            }
            Engine::Kie => {
                let proxy = KieProxy::new(
                    ctx_http.clone(),
                    ctx_config.clone(),
                    ctx_storage.clone(),
                    ctx_db.clone(),
                );
                run_kie_job(&proxy, &gen_id_clone, None, &injected, &meta).await
            }
        };

        finish_generation(
            &job_ctx,
            &gen_id_clone,
            &job_id_clone,
            &cost_model_key,
            Some(started),
            result,
        )
        .await
    };

    ctx.generation_queue.enqueue(job_id.clone(), job).await;

    Ok(generation)
}

/// Store a run's outcome and tell the frontend about it.
async fn finish_generation(
    ctx: &DispatchContext,
    generation_id: &str,
    job_id: &str,
    cost_model_key: &str,
    started: Option<std::time::Instant>,
    result: AppResult<Vec<crate::db::models::Asset>>,
) -> Result<(), String> {
    let result = result.and_then(|assets| {
        if assets.is_empty() {
            Err(AppError::ProviderError("No images were generated".into()))
        } else {
            Ok(assets)
        }
    });
    let assets = match result {
        Ok(assets) => assets,
        Err(error) => {
            let message = error.to_string();
            let failed = generation_store::finish_job(
                &ctx.db,
                generation_id,
                job_id,
                "failed",
                Some(&message),
            )
            .await;
            if failed.unwrap_or(false) {
                ctx.event_hub.emit_generation_event(&GenerationEvent {
                    generation_id: generation_id.into(),
                    status: "failed".into(),
                    error: Some(message.clone()),
                    assets: None,
                });
            }
            return Err(message);
        }
    };

    generation_store::upsert_assets(&ctx.db, generation_id, &assets)
        .await
        .map_err(|e| e.to_string())?;
    // Spend bookkeeping is best-effort: it must never fail a
    // generation that actually produced output.
    if let Some(started) = started {
        let elapsed_ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
        if let Err(error) = library_store::record_duration(&ctx.db, generation_id, elapsed_ms).await
        {
            log::warn!("Could not record duration for {generation_id}: {error}");
        }
    }
    if let Err(error) =
        library_store::apply_estimate_if_missing(&ctx.db, generation_id, cost_model_key, 1).await
    {
        log::warn!("Could not estimate cost for {generation_id}: {error}");
    }
    let completed = generation_store::finish_job(&ctx.db, generation_id, job_id, "succeeded", None)
        .await
        .map_err(|e| e.to_string())?;
    forget_stored_jobs(ctx, generation_id).await;
    if completed {
        ctx.event_hub.emit_generation_event(&GenerationEvent {
            generation_id: generation_id.into(),
            status: "succeeded".into(),
            error: None,
            assets: Some(assets),
        });
    }
    Ok(())
}

// ── Picking up jobs a provider already accepted ──

/// Call once a generation's results are in the library, never before.
async fn forget_stored_jobs(ctx: &DispatchContext, generation_id: &str) {
    if let Err(error) = remote_job_store::forget_collected(&ctx.db, generation_id).await {
        log::warn!("Could not forget the finished jobs of {generation_id}: {error}");
    }
}

async fn remote_guard(ctx: &DispatchContext, mut job: RemoteJob) -> AppResult<RemoteJobGuard> {
    let (http, config, storage, db) = (
        ctx.http_client.clone(),
        ctx.config.clone(),
        ctx.storage.clone(),
        ctx.db.clone(),
    );
    let remote = match job.provider {
        RemoteProvider::Replicate => {
            ReplicateProxy::new(http, config, storage, db)
                .remote_context()
                .await?
        }
        RemoteProvider::Fal => {
            FalProxy::new(http, config, storage, db)
                .remote_context()
                .await?
        }
        RemoteProvider::Kie => {
            // v0.5.0 recorded an address that does not exist.
            job.status_url = kie_status_url(&job.remote_id);
            KieProxy::new(http, config, storage, db)
                .remote_context()
                .await?
        }
    };
    Ok(RemoteJobGuard::new(remote, job))
}

/// Stop whatever a provider is still running for a generation.
pub async fn cancel_remote_jobs(ctx: &DispatchContext, generation_id: &str) -> AppResult<()> {
    for job in remote_job_store::for_generation(&ctx.db, generation_id).await? {
        match remote_guard(ctx, job.clone()).await {
            // Dropping the guard cancels the job.
            Ok(guard) => drop(guard),
            // Without a key there is nobody to ask, but it can be forgotten.
            Err(error) => {
                log::warn!("Could not cancel a remote job of {generation_id}: {error}");
                remote_job_store::delete(&ctx.db, &job).await?;
            }
        }
    }
    Ok(())
}

/// Continue a failed or interrupted generation whose job the provider still
/// has. Returns None when there is none and it has to run again from scratch.
pub async fn retry_remote_jobs(
    ctx: &DispatchContext,
    generation: &Generation,
) -> AppResult<Option<Generation>> {
    let jobs = remote_job_store::for_generation(&ctx.db, &generation.id).await?;
    if jobs.is_empty() {
        return Ok(None);
    }
    // A job that refills a slot belongs to the generation it came from. Any
    // other retry is a new entry, like one that starts over.
    if jobs.iter().any(|job| job.slot.is_some()) {
        return follow_remote_jobs(ctx, generation, jobs).await.map(Some);
    }

    let mut retry = generation.clone();
    retry.id = new_id("gen");
    retry.status = "queued".into();
    retry.error = None;
    retry.job_id = None;
    retry.assets = vec![];
    retry.created_at = now_iso();
    retry.updated_at = retry.created_at.clone();
    let inputs = generation_store::recipe_inputs(&ctx.db, &generation.id).await?;
    generation_store::create_with_inputs(&ctx.db, &retry, inputs.as_deref()).await?;
    library_store::set_lineage(
        &ctx.db,
        &retry.id,
        retry.library.parent_generation_id.as_deref(),
        retry.library.tool_id.as_deref(),
    )
    .await?;
    let mut moved = Vec::with_capacity(jobs.len());
    for mut job in jobs {
        job.generation_id = retry.id.clone();
        remote_job_store::save(&ctx.db, &job).await?;
        moved.push(job);
    }
    follow_remote_jobs(ctx, &retry, moved).await.map(Some)
}

/// Queue the wait for jobs that are already running at a provider.
async fn follow_remote_jobs(
    ctx: &DispatchContext,
    generation: &Generation,
    jobs: Vec<RemoteJob>,
) -> AppResult<Generation> {
    let id = generation.id.clone();
    let job_id = new_id("job");
    generation_store::update_status(&ctx.db, &id, "queued", Some(Some(&job_id)), Some(None))
        .await?;

    let cost_model_key = library_store::model_key(generation);
    let job_ctx = ctx.clone();
    let (run_id, run_job_id) = (id.clone(), job_id.clone());
    // Owned by the queued work, so cancelling before its turn cancels them too.
    let mut guards = Vec::with_capacity(jobs.len());
    let mut setup_error = None;
    for job in jobs {
        match remote_guard(ctx, job).await {
            Ok(guard) => guards.push(guard),
            Err(error) => setup_error = Some(error),
        }
    }
    ctx.generation_queue
        .enqueue(job_id, async move {
            let guards = guards;
            let running = generation_store::mark_job_running(&job_ctx.db, &run_id, &run_job_id)
                .await
                .map_err(|error| error.to_string())?;
            if !running {
                return Ok(());
            }
            job_ctx.event_hub.emit_generation_event(&GenerationEvent {
                generation_id: run_id.clone(),
                status: "running".into(),
                error: None,
                assets: None,
            });
            let mut assets = Vec::new();
            let mut failure = setup_error;
            for guard in guards {
                match guard.collect().await {
                    Ok(asset) => {
                        // Keep each result even if a later one fails.
                        if let Err(error) =
                            generation_store::upsert_asset(&job_ctx.db, &run_id, &asset).await
                        {
                            failure.get_or_insert(error);
                        } else {
                            assets.push(asset);
                        }
                    }
                    Err(error) => {
                        failure.get_or_insert(error);
                    }
                }
            }
            // Another job failed, so Retry starts over: these are stored and done.
            if failure.is_some() && !assets.is_empty() {
                forget_stored_jobs(&job_ctx, &run_id).await;
            }
            let result = failure.map_or(Ok(assets), Err);
            finish_generation(
                &job_ctx,
                &run_id,
                &run_job_id,
                &cost_model_key,
                None,
                result,
            )
            .await
        })
        .await;

    generation_store::get(&ctx.db, &id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Generation not found: {id}")))
}

/// After a restart, keep waiting for jobs that providers were still running.
/// This never submits anything, so it cannot cost money.
pub async fn resume_unfinished(ctx: &DispatchContext) -> AppResult<()> {
    for (id, status) in remote_job_store::unfinished_generations(&ctx.db).await? {
        let result = async {
            if status == "cancel_requested" {
                cancel_remote_jobs(ctx, &id).await?;
                return generation_store::update_status(
                    &ctx.db,
                    &id,
                    "cancelled",
                    None,
                    Some(None),
                )
                .await;
            }
            let Some(generation) = generation_store::get(&ctx.db, &id).await? else {
                return Ok(());
            };
            let jobs = remote_job_store::for_generation(&ctx.db, &id).await?;
            follow_remote_jobs(ctx, &generation, jobs).await?;
            log::info!("Waiting again for generation {id}");
            Ok(())
        }
        .await;
        if let Err(error) = result {
            log::warn!("Could not resume generation {id}: {error}");
            generation_store::update_status(
                &ctx.db,
                &id,
                "interrupted",
                None,
                Some(Some(
                    "The app closed before this operation finished. Retry it when ready.",
                )),
            )
            .await?;
        }
    }
    Ok(())
}

// ── Engine-specific job runners ──

async fn prepare_comfy_workflow(
    proxy: &ComfyProxy,
    template: &serde_json::Value,
    params: &mut InjectParams,
) -> AppResult<serde_json::Value> {
    for image in [&mut params.image, &mut params.image2]
        .into_iter()
        .flatten()
    {
        if image.starts_with("data:") || image.starts_with("/storage/") {
            *image = proxy.upload_image(image).await?;
        } else if image.starts_with("http://") || image.starts_with("https://") {
            return Err(AppError::BadRequest(
                "Import the remote image before using it in ComfyUI.".into(),
            ));
        }
    }
    let workflow = workflow_manager::inject(template, params);
    workflow_manager::validate_injected(
        workflow.get("prompt").unwrap_or(&workflow),
        &Engine::ComfyUI,
    )?;
    Ok(workflow)
}

async fn run_comfy_job(
    pool: &ComfyPool,
    generation_id: &str,
    mut params: InjectParams,
    template: &serde_json::Value,
    output_mode: &str,
) -> AppResult<Vec<crate::db::models::Asset>> {
    let mut acquired = pool.acquire().await?;
    let workflow = prepare_comfy_workflow(acquired.proxy, template, &mut params).await?;

    let result = if output_mode == "full_set" {
        acquired
            .proxy
            .generate_full_set(FullSetParams {
                generation_id: generation_id.to_string(),
                prompt: params.prompt,
                seed: params.seed,
                workflow,
                on_preview: None,
                on_asset: None,
                expected_item_count: None,
            })
            .await
    } else {
        acquired
            .proxy
            .generate_simple_image(SimpleImageParams {
                generation_id: generation_id.to_string(),
                prompt: params.prompt,
                seed: params.seed,
                width: params.width.unwrap_or(1024),
                height: params.height.unwrap_or(1024),
                batch_size: params.batch_size.unwrap_or(1),
                workflow,
                on_preview: None,
                item_index: None,
                filename_prefix: None,
                asset_type: None,
            })
            .await
    };

    acquired.release().await;
    result
}

async fn run_openrouter_job(
    proxy: &OpenRouterProxy,
    generation_id: &str,
    input: &CreateGenerationInput,
    batch_size: i64,
    meta: &serde_json::Value,
) -> AppResult<Vec<crate::db::models::Asset>> {
    let model = input
        .openrouter_model
        .clone()
        .or_else(|| meta["model"].as_str().map(str::to_owned));

    let filenames: Vec<String> = (0..batch_size)
        .map(|i| format!("image_{}.png", i))
        .collect();

    proxy
        .generate_images(ImageGenParams {
            prompt: input.prompt.clone(),
            prompts: None,
            batch_size,
            aspect_ratio: input.aspect_ratio.clone(),
            width: None,
            height: None,
            seed: None,
            requested_filenames: filenames,
            generation_id: generation_id.to_string(),
            image: input.image.clone(),
            images: input.images.clone(),
            system_prompt: None,
            start_item_index: if batch_size > 1 { Some(0) } else { None },
            model,
        })
        .await
}

/// Asset type to store a provider result under. 3D models get their own type
/// so the canvas and the library show them as models; everything else keeps
/// the generic "image" type (video and audio are told apart by extension).
fn output_asset_type(meta: &serde_json::Value) -> &'static str {
    let mode = meta.get("outputMode").and_then(|v| v.as_str());
    let default_type = meta.get("defaultAssetType").and_then(|v| v.as_str());
    if mode == Some("single_mesh")
        || default_type == Some(crate::providers::common::MESH_ASSET_TYPE)
    {
        crate::providers::common::MESH_ASSET_TYPE
    } else {
        "image"
    }
}

/// An OpenAPI file slot may be a mask or another media type, not a reference.
fn image_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    ![
        "mask",
        "audio",
        "sound",
        "music",
        "depth",
        "normal_map",
        "model_url",
        "lora",
    ]
    .iter()
    .any(|part| key.contains(part))
        && (!key.contains("video") || key.contains("image") || key.contains("frame"))
}

/// Build the actual schema-mapped payload for both cloud adapters.
fn cloud_input<'a>(
    engine: Engine,
    workflow: &serde_json::Value,
    meta: &'a serde_json::Value,
    request: &'a CreateGenerationInput,
) -> AppResult<(serde_json::Value, Vec<&'a str>)> {
    let mut obj = workflow
        .get("prompt")
        .and_then(|p| p.get("template"))
        .or_else(|| workflow.get("input"))
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    // Replicate dynamic models only accept schema-declared parameters, including seed.
    if engine == Engine::Replicate && request.replicate_model.is_some() {
        obj.retain(|k, _| {
            k == "prompt"
                || k == "aspect_ratio"
                || Some(k.as_str()) == request.prompt_field.as_deref()
        });
    }
    if let Some(field) = &request.prompt_field {
        if let Some(prompt) = obj.remove("prompt") {
            obj.insert(field.clone(), prompt);
        }
    }
    if let Some(params) = request.workflow_params.as_ref().and_then(|p| p.as_object()) {
        for (key, value) in params {
            if provider_param(key) {
                obj.insert(key.clone(), value.clone());
            }
        }
        if params.contains_key("width") || params.contains_key("height") {
            obj.remove("aspect_ratio");
            obj.remove("image_size");
        } else if params.contains_key("image_size") {
            obj.remove("aspect_ratio");
        }
    }
    // Only translate template ratios. A schema-provided size is already a model value.
    if engine == Engine::Fal
        && request
            .workflow_params
            .as_ref()
            .and_then(|p| p.get("image_size"))
            .is_none()
    {
        if let Some(size) = obj.get_mut("image_size") {
            if let Some(ratio) = size.as_str() {
                *size = map_aspect_ratio_to_fal_size(ratio).into();
            }
        }
    }

    let refs = request.references();
    let keys: Vec<&str> = if let Some(keys) = &request.file_input_keys {
        keys.iter().map(String::as_str).collect()
    } else if let Some(keys) = meta[engine.as_str()]["fileInputKeys"].as_array() {
        keys.iter().filter_map(|k| k.as_str()).collect()
    } else if engine == Engine::Fal {
        vec!["image_url"]
    } else {
        vec!["image"]
    };

    let mut scalar = refs.iter();
    let mut has_array = false;
    if !refs.is_empty() {
        for key in keys.iter().copied().filter(|key| image_key(key)) {
            if let Some(name) = key.strip_suffix("[]") {
                obj.insert(name.to_owned(), serde_json::json!(refs));
                has_array = true;
            } else if let Some(image) = scalar.next() {
                obj.insert(key.to_owned(), image.clone().into());
            }
        }
        if !has_array && scalar.next().is_some() {
            return Err(AppError::BadRequest(
                "The model does not have enough reference image inputs.".into(),
            ));
        }
    }
    let file_keys = keys
        .into_iter()
        .map(|key| key.strip_suffix("[]").unwrap_or(key))
        .collect();
    Ok((serde_json::Value::Object(obj), file_keys))
}

async fn run_replicate_job(
    proxy: &ReplicateProxy,
    generation_id: &str,
    slot: Option<AssetSlot>,
    workflow: &serde_json::Value,
    meta: &serde_json::Value,
    request: &CreateGenerationInput,
) -> AppResult<Vec<crate::db::models::Asset>> {
    let replicate_model = request
        .replicate_model
        .as_deref()
        .or_else(|| meta["replicate"]["model"].as_str())
        .or_else(|| meta["model"].as_str())
        .or(request.model_id.as_deref())
        .unwrap_or_default();
    let (input, file_input_keys) = cloud_input(Engine::Replicate, workflow, meta, request)?;

    let asset = proxy
        .generate_and_save(
            generation_id,
            output_asset_type(meta),
            slot,
            &input,
            replicate_model,
            &file_input_keys,
        )
        .await?;

    Ok(vec![asset])
}

async fn run_fal_job(
    proxy: &FalProxy,
    generation_id: &str,
    slot: Option<AssetSlot>,
    workflow: &serde_json::Value,
    meta: &serde_json::Value,
    request: &CreateGenerationInput,
) -> AppResult<Vec<crate::db::models::Asset>> {
    let endpoint = request
        .fal_model
        .as_deref()
        .or_else(|| meta["fal"]["endpoint"].as_str())
        .ok_or_else(|| AppError::BadRequest("fal workflow missing endpoint/model".into()))?;
    let output_path = meta["fal"]["outputPath"].as_str();
    let (input, file_input_keys) = cloud_input(Engine::Fal, workflow, meta, request)?;

    let asset = proxy
        .generate_and_save(
            generation_id,
            output_asset_type(meta),
            slot,
            &input,
            endpoint,
            &file_input_keys,
            output_path,
        )
        .await?;

    Ok(vec![asset])
}

async fn run_kie_job(
    proxy: &KieProxy,
    generation_id: &str,
    slot: Option<AssetSlot>,
    workflow: &serde_json::Value,
    meta: &serde_json::Value,
) -> AppResult<Vec<crate::db::models::Asset>> {
    let endpoint = meta
        .get("kie")
        .and_then(|k| k.get("endpoint"))
        .and_then(|e| e.as_str())
        .ok_or_else(|| AppError::BadRequest("kie workflow missing endpoint".into()))?;

    let input = workflow
        .get("prompt")
        .and_then(|p| p.get("template"))
        .or_else(|| workflow.get("input"))
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));

    let asset = proxy
        .generate_and_save(generation_id, "image", slot, &input, endpoint)
        .await?;

    Ok(vec![asset])
}

/// Resolve width/height from explicit values or aspect ratio.
/// Convert a preset name to a slug for tag matching (lowercase, only alphanumeric + dash).
fn slug_for_matching(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Strip all #preset-tag references from the prompt text.
fn strip_preset_tags(prompt: &str, tag_slug: &str) -> String {
    let mut result = prompt.to_string();
    // Remove exact #slug matches (case-insensitive)
    let pattern = format!("#{}", tag_slug);
    // Simple case-insensitive removal
    let lower = result.to_lowercase();
    let pat_lower = pattern.to_lowercase();
    if let Some(pos) = lower.find(&pat_lower) {
        // Check word boundary: next char should be whitespace/punctuation/end
        let end = pos + pattern.len();
        let at_boundary = end >= result.len()
            || !result[end..].starts_with(|c: char| c.is_alphanumeric() || c == '-' || c == '_');
        if at_boundary {
            result = format!("{}{}", &result[..pos], &result[end..]);
        }
    }
    // Clean up double spaces
    while result.contains("  ") {
        result = result.replace("  ", " ");
    }
    result.trim().to_string()
}

fn resolve_dimensions(
    width: Option<i64>,
    height: Option<i64>,
    aspect_ratio: Option<&str>,
) -> (Option<i64>, Option<i64>) {
    if width.is_some() && height.is_some() {
        return (width, height);
    }

    if let Some(ar) = aspect_ratio {
        if let Some((w, h)) = workflow_manager::aspect_ratio_to_size(ar) {
            return (Some(w), Some(h));
        }
    }

    (width, height)
}

/// Dispatch a regeneration job for a specific item.
pub async fn dispatch_regenerate(
    ctx: &DispatchContext,
    generation_id: &str,
    item_index: Option<i64>,
    asset_type: Option<&str>,
    seed: Option<i64>,
) -> AppResult<crate::db::models::Asset> {
    let gen = generation_store::get(&ctx.db, generation_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Generation not found: {generation_id}")))?;

    let template = workflow_manager::load_template(&ctx.db, &gen.workflow_used).await?;
    let meta = workflow_manager::get_meta(&template);
    let engine = workflow_manager::detect_engine(&template);

    // Use regen workflow if specified, otherwise use the original
    let regen_workflow_id = meta
        .get("regenWorkflow")
        .and_then(|v| v.as_str())
        .unwrap_or(&gen.workflow_used);

    let regen_template = workflow_manager::load_template(&ctx.db, regen_workflow_id).await?;
    let regen_meta = workflow_manager::get_meta(&regen_template);

    let effective_seed = seed.unwrap_or(gen.seed);
    let item_idx = item_index.unwrap_or(0);
    let at = asset_type.unwrap_or("square");
    let slot = Some(AssetSlot {
        asset_type: at.to_string(),
        item_index,
    });

    let same_workflow = regen_workflow_id == gen.workflow_used;
    let mut input = restore_input(&ctx.db, &ctx.storage, gen).await?;
    if same_workflow {
        input.resolve_settings(engine, &regen_template)?;
    }
    if let Some(value) = input
        .workflow_params
        .as_mut()
        .and_then(|params| params.get_mut("seed"))
    {
        *value = effective_seed.into();
    }
    let mut inject_params = input.inject_params(effective_seed, 1);
    inject_params.item_index = Some(item_idx);
    let injected = if engine == Engine::ComfyUI {
        regen_template
    } else {
        workflow_manager::inject(&regen_template, &inject_params)
    };

    let assets = match engine {
        Engine::ComfyUI => {
            let mut acquired = ctx.comfy_pool.acquire().await?;
            let injected =
                prepare_comfy_workflow(acquired.proxy, &injected, &mut inject_params).await?;
            let asset = acquired
                .proxy
                .regenerate_item(
                    generation_id,
                    &input.prompt,
                    effective_seed,
                    item_idx,
                    &injected,
                    None,
                )
                .await?;
            acquired.release().await;
            vec![asset]
        }
        Engine::Replicate => {
            let proxy = ReplicateProxy::new(
                ctx.http_client.clone(),
                ctx.config.clone(),
                ctx.storage.clone(),
                ctx.db.clone(),
            );
            run_replicate_job(&proxy, generation_id, slot, &injected, &regen_meta, &input).await?
        }
        Engine::Fal => {
            let proxy = FalProxy::new(
                ctx.http_client.clone(),
                ctx.config.clone(),
                ctx.storage.clone(),
                ctx.db.clone(),
            );
            run_fal_job(&proxy, generation_id, slot, &injected, &regen_meta, &input).await?
        }
        Engine::OpenRouter => {
            let proxy = OpenRouterProxy::new(
                ctx.http_client.clone(),
                ctx.config.clone(),
                ctx.storage.clone(),
                ctx.db.clone(),
            );
            run_openrouter_job(&proxy, generation_id, &input, 1, &regen_meta).await?
        }
        Engine::Kie => {
            let proxy = KieProxy::new(
                ctx.http_client.clone(),
                ctx.config.clone(),
                ctx.storage.clone(),
                ctx.db.clone(),
            );
            run_kie_job(&proxy, generation_id, slot, &injected, &regen_meta).await?
        }
    };

    let asset = assets
        .into_iter()
        .next()
        .ok_or_else(|| AppError::ProviderError("Regeneration produced no assets".into()))?;

    // Store with correct type and item index so it fills the right slot
    let mut stored_asset = asset.clone();
    stored_asset.asset_type = at.to_string();
    stored_asset.item_index = item_index;
    generation_store::upsert_asset(&ctx.db, generation_id, &stored_asset).await?;
    forget_stored_jobs(ctx, generation_id).await;

    Ok(stored_asset)
}

/// Dispatch an inpainting job.
pub async fn dispatch_inpaint(
    ctx: &DispatchContext,
    generation_id: &str,
    asset_type: &str,
    item_index: Option<i64>,
    prompt: &str,
    seed: Option<i64>,
    image_data_url: &str,
    mask_data_url: &str,
) -> AppResult<crate::db::models::Asset> {
    // Load inpaint workflow from settings
    let settings = admin_settings::get_settings(&ctx.db).await?;
    let inpaint_wf_id = settings.inpaint_workflow_id.ok_or_else(|| {
        AppError::BadRequest(
            "Inpaint workflow not configured. Set it in Settings > Feature Workflows.".into(),
        )
    })?;
    let template = workflow_manager::load_template(&ctx.db, &inpaint_wf_id).await?;

    let mut acquired = ctx.comfy_pool.acquire().await?;

    // Upload image and mask to ComfyUI
    let image_filename = acquired.proxy.upload_image(image_data_url).await?;
    let mask_filename = acquired.proxy.upload_image(mask_data_url).await?;

    let effective_seed = seed.unwrap_or_else(|| {
        use std::time::{SystemTime, UNIX_EPOCH};
        let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        (d.as_millis() % 2_147_483_647) as i64
    });

    let inject_params = InjectParams {
        prompt: prompt.to_string(),
        seed: effective_seed,
        image: Some(image_filename),
        mask: Some(mask_filename),
        item_index,
        ..Default::default()
    };

    let injected = workflow_manager::inject(&template, &inject_params);

    let assets = acquired
        .proxy
        .generate_simple_image(crate::providers::comfy_proxy::SimpleImageParams {
            generation_id: generation_id.to_string(),
            prompt: prompt.to_string(),
            seed: effective_seed,
            width: 1024,
            height: 1024,
            batch_size: 1,
            workflow: injected,
            on_preview: None,
            item_index,
            filename_prefix: Some(format!("inpaint_{}", asset_type)),
            asset_type: Some(asset_type.to_string()),
        })
        .await?;

    acquired.release().await;

    let asset = assets
        .into_iter()
        .next()
        .ok_or_else(|| AppError::ProviderError("No output from inpaint".into()))?;

    generation_store::upsert_asset(&ctx.db, generation_id, &asset).await?;

    Ok(asset)
}

/// Dispatch a background removal job.
pub async fn dispatch_remove_background(
    ctx: &DispatchContext,
    generation_id: &str,
    item_index: i64,
    _rembg_workflow: serde_json::Value,
) -> AppResult<crate::db::models::Asset> {
    // Load the rembg workflow from settings
    let settings = admin_settings::get_settings(&ctx.db).await?;
    let rembg_wf_id = settings.rembg_workflow_id.ok_or_else(|| {
        AppError::BadRequest(
            "Remove background workflow not configured. Set it in Settings > Feature Workflows."
                .into(),
        )
    })?;
    let template = workflow_manager::load_template(&ctx.db, &rembg_wf_id).await?;

    // Get the source asset to extract its image URL
    let gen = generation_store::get(&ctx.db, generation_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Generation not found: {generation_id}")))?;

    let source_asset = gen
        .assets
        .iter()
        .find(|a| {
            a.item_index == Some(item_index) && a.asset_type != "rembg" && a.asset_type != "preview"
        })
        .or_else(|| {
            gen.assets
                .iter()
                .find(|a| a.asset_type != "rembg" && a.asset_type != "preview")
        })
        .ok_or_else(|| AppError::NotFound("No source asset found for rembg".into()))?;

    let image_url = &source_asset.url;

    // Convert the source image to a data URL for uploading to ComfyUI
    let image_bytes = ctx.storage.get_buffer(image_url).await?;
    let ext = image_url.rsplit('.').next().unwrap_or("png");
    let mime = match ext {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    };
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &image_bytes);
    let image_data_url = format!("data:{};base64,{}", mime, b64);

    let mut acquired = ctx.comfy_pool.acquire().await?;

    // Upload the source image to ComfyUI
    let image_filename = acquired.proxy.upload_image(&image_data_url).await?;

    let seed = {
        use std::time::{SystemTime, UNIX_EPOCH};
        let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        (d.as_millis() % 2_147_483_647) as i64
    };

    let inject_params = InjectParams {
        prompt: String::new(),
        seed,
        image: Some(image_filename),
        ..Default::default()
    };

    let injected = workflow_manager::inject(&template, &inject_params);

    let asset = acquired
        .proxy
        .remove_background(RemoveBackgroundParams {
            generation_id: generation_id.to_string(),
            workflow: injected,
            on_preview: None,
            item_index,
        })
        .await?;

    acquired.release().await;

    // Store asset in DB
    generation_store::upsert_asset(&ctx.db, generation_id, &asset).await?;

    Ok(asset)
}

/// Map aspect ratio strings (e.g. "1:1", "16:9") to fal.ai image_size enum values.
/// For any "W:H" input not in the lookup table, snap to the closest fal enum
/// by ratio so the user-picked aspect is preserved as best fal supports it.
fn map_aspect_ratio_to_fal_size(value: &str) -> &str {
    // Already a valid fal enum — pass through.
    if matches!(
        value,
        "square"
            | "square_hd"
            | "landscape_4_3"
            | "landscape_16_9"
            | "portrait_4_3"
            | "portrait_16_9"
    ) {
        return value;
    }

    // Direct hits for common ratios.
    match value {
        "1:1" => return "square_hd",
        "4:3" | "3:2" => return "landscape_4_3",
        "16:9" | "21:9" | "19:9" | "8:5" | "16:10" => return "landscape_16_9",
        "3:4" | "2:3" => return "portrait_4_3",
        "9:16" | "9:21" | "9:19" | "5:8" | "10:16" => return "portrait_16_9",
        _ => {}
    }

    // Algorithmic fallback for arbitrary "W:H" — snap to the closest fal enum.
    if let Some((w_str, h_str)) = value.split_once(':') {
        if let (Ok(w), Ok(h)) = (w_str.parse::<f64>(), h_str.parse::<f64>()) {
            if w > 0.0 && h > 0.0 {
                let ratio = w / h;
                let candidates: &[(&str, f64)] = &[
                    ("portrait_16_9", 9.0 / 16.0),
                    ("portrait_4_3", 3.0 / 4.0),
                    ("square_hd", 1.0),
                    ("landscape_4_3", 4.0 / 3.0),
                    ("landscape_16_9", 16.0 / 9.0),
                ];
                let mut best = "square_hd";
                let mut best_diff = f64::INFINITY;
                for (name, r) in candidates {
                    let d = (ratio - r).abs();
                    if d < best_diff {
                        best_diff = d;
                        best = name;
                    }
                }
                return best;
            }
        }
    }

    "square_hd"
}

#[cfg(test)]
mod fal_size_tests {

    #[test]
    fn three_d_workflows_store_their_result_as_a_mesh() {
        use super::output_asset_type;
        use serde_json::json;
        assert_eq!(
            output_asset_type(&json!({ "outputMode": "single_mesh" })),
            "mesh"
        );
        assert_eq!(
            output_asset_type(&json!({ "defaultAssetType": "mesh" })),
            "mesh"
        );
        assert_eq!(
            output_asset_type(
                &json!({ "outputMode": "single_image", "defaultAssetType": "video" })
            ),
            "image"
        );
        assert_eq!(output_asset_type(&json!({})), "image");
    }

    use super::map_aspect_ratio_to_fal_size;

    #[test]
    fn passes_through_valid_fal_enums() {
        assert_eq!(map_aspect_ratio_to_fal_size("square_hd"), "square_hd");
        assert_eq!(
            map_aspect_ratio_to_fal_size("landscape_16_9"),
            "landscape_16_9"
        );
    }

    #[test]
    fn maps_known_ratios() {
        assert_eq!(map_aspect_ratio_to_fal_size("1:1"), "square_hd");
        assert_eq!(map_aspect_ratio_to_fal_size("16:9"), "landscape_16_9");
        assert_eq!(map_aspect_ratio_to_fal_size("9:16"), "portrait_16_9");
        assert_eq!(map_aspect_ratio_to_fal_size("4:3"), "landscape_4_3");
        assert_eq!(map_aspect_ratio_to_fal_size("3:4"), "portrait_4_3");
    }

    #[test]
    fn snaps_unsupported_ratios_to_closest_enum() {
        // Used to fall through to "square_hd" for everything non-matching.
        assert_eq!(map_aspect_ratio_to_fal_size("4:5"), "portrait_4_3");
        assert_eq!(map_aspect_ratio_to_fal_size("5:4"), "landscape_4_3");
        assert_eq!(map_aspect_ratio_to_fal_size("1:2"), "portrait_16_9");
        assert_eq!(map_aspect_ratio_to_fal_size("2:1"), "landscape_16_9");
        assert_eq!(map_aspect_ratio_to_fal_size("7:4"), "landscape_16_9");
    }

    #[test]
    fn invalid_input_falls_back_to_square() {
        assert_eq!(map_aspect_ratio_to_fal_size("garbage"), "square_hd");
        assert_eq!(map_aspect_ratio_to_fal_size("1:0"), "square_hd");
    }
}

#[cfg(test)]
mod recipe_tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn fixture() -> (sqlx::SqlitePool, LocalStorage, Generation) {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::migrations::run_migrations(&db, None)
            .await
            .unwrap();
        let storage = LocalStorage::new(std::env::temp_dir().join(new_id("recipe")));
        let generation = serde_json::from_value(json!({
            "id":"gen_original", "userId":"local-user", "modelId":"lora",
            "status":"succeeded", "workflowUsed":"replicate-image", "assets":[],
            "prompt":"prefix fox suffix", "seed":42, "batchSize":2, "width":1280, "height":720,
            "createdAt":"2026-01-01", "updatedAt":"2026-01-01", "imageInputUrl":"data:primary"
        }))
        .unwrap();
        (db, storage, generation)
    }

    #[tokio::test]
    async fn replay_restores_private_inputs_and_changes_only_prompt_seed_and_parent() {
        let (db, storage, mut generation) = fixture().await;
        let original: CreateGenerationInput = serde_json::from_value(json!({
            "prompt":generation.prompt, "workflowId":generation.workflow_used,
            "image":generation.image_input_url, "images":["data:primary","data:preset","data:primary"],
            "fileInputKeys":["references[]"], "promptField":"text", "presetId":"preset",
            "aspectRatio":"16:9", "replicateModel":"owner/model",
            "workflowParams":{"quality":8,"denoise":0.45,"use_filter":false}
        })).unwrap();
        let saved = original.recipe_inputs().unwrap();
        assert!(!saved.contains("data:primary"));
        generation.workflow_params = Some(original.stored_params());
        generation_store::create_with_inputs(&db, &generation, Some(&saved))
            .await
            .unwrap();
        library_store::set_lineage(&db, &generation.id, Some("older"), Some("relight"))
            .await
            .unwrap();

        let row = generation_store::get(&db, &generation.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.workflow_params.as_ref().unwrap()["_reference_count"], 3);
        assert!(!serde_json::to_string(&row).unwrap().contains("data:preset"));
        let retry = restore_input(&db, &storage, row.clone()).await.unwrap();
        assert_eq!(retry.prompt, generation.prompt);
        assert_eq!(retry.seed, Some(42));
        assert_eq!(retry.parent_generation_id.as_deref(), Some("older"));
        assert_eq!(retry.images, original.images);

        let replay = replay_input(&db, &storage, row, "wolf".into(), 0)
            .await
            .unwrap();
        assert_eq!(replay.prompt, "wolf");
        assert_eq!(replay.seed, Some(0));
        assert_eq!(replay.parent_generation_id, Some(generation.id));
        assert_eq!(replay.tool_id.as_deref(), Some("relight"));
        assert_eq!(replay.image, original.image);
        assert_eq!(replay.images, original.images);
        assert_eq!(replay.prompt_field, original.prompt_field);
        assert_eq!(replay.file_input_keys, original.file_input_keys);
        assert_eq!(replay.aspect_ratio, original.aspect_ratio);
        assert_eq!(replay.replicate_model, original.replicate_model);
        assert_eq!(replay.workflow_params, original.workflow_params);
        assert_eq!(replay.model_id.as_deref(), Some("lora"));
        assert_eq!(
            (replay.width, replay.height, replay.batch_size),
            (Some(1280), Some(720), Some(2))
        );
        let injected = json!({"input":{"prompt":replay.prompt, "seed":42, "aspect_ratio":replay.aspect_ratio}});
        let (payload, _) = cloud_input(
            Engine::Replicate,
            &injected,
            &serde_json::Value::Null,
            &replay,
        )
        .unwrap();
        assert_eq!(
            payload,
            json!({
                "text":"wolf", "references":["data:primary","data:preset","data:primary"],
                "aspect_ratio":"16:9", "denoise":0.45, "quality":8, "use_filter":false
            })
        );
        assert!(replay.preset_id.is_none());
    }

    #[tokio::test]
    async fn legacy_inputs_keep_order_and_private_keys_stay_out_of_provider_params() {
        let (db, storage, mut generation) = fixture().await;
        generation.workflow_params = Some(json!({
            "image_inputs":["data:a","data:b"], "_fal_model":"fal/model",
            "aspect_ratio":"4:3","seed":42,"other":true,"compare_group_id":"old-group"
        }));
        generation_store::create(&db, &generation).await.unwrap();
        let replay = replay_input(&db, &storage, generation.clone(), "wolf".into(), 7)
            .await
            .unwrap();
        assert_eq!(replay.images.unwrap(), ["data:a", "data:b"]);
        assert_eq!(replay.fal_model.as_deref(), Some("fal/model"));
        assert_eq!(replay.aspect_ratio.as_deref(), Some("4:3"));
        assert_eq!(replay.workflow_params, Some(json!({"seed":7,"other":true})));

        generation.workflow_params = None;
        let single = restore_input(&db, &storage, generation).await.unwrap();
        assert_eq!(single.image.as_deref(), Some("data:primary"));
        assert!(single.images.is_none());
    }

    #[tokio::test]
    async fn refuses_unfinished_imported_and_missing_references_before_dispatch() {
        let (db, storage, mut generation) = fixture().await;
        generation.image_input_url = Some("/storage/missing.png".into());
        generation_store::create(&db, &generation).await.unwrap();
        let result = replay_input(&db, &storage, generation.clone(), "wolf".into(), 7).await;
        assert!(
            matches!(result, Err(AppError::NotFound(message)) if message.contains("reference"))
        );
        generation.workflow_used = "import".into();
        let result = replay_input(&db, &storage, generation.clone(), "wolf".into(), 7).await;
        assert!(matches!(result, Err(AppError::BadRequest(_))));
        generation.workflow_used = "replicate-image".into();
        generation.status = "running".into();
        let result = replay_input(&db, &storage, generation, "wolf".into(), 7).await;
        assert!(matches!(result, Err(AppError::BadRequest(_))));
    }
}

#[cfg(test)]
mod payload_tests {
    use super::*;
    use serde_json::json;

    fn request() -> CreateGenerationInput {
        serde_json::from_value(json!({
            "workflowId":"test", "prompt":"fox", "modelId":"style.safetensors",
            "image":"data:image/png;base64,Zmlyc3Q=",
            "images":["data:image/png;base64,Zmlyc3Q=","data:image/png;base64,c2Vjb25k"],
            "width":1280, "height":768, "seed":0
        }))
        .unwrap()
    }

    #[test]
    fn dynamic_cloud_payloads_preserve_slot_order_and_explicit_dimensions() {
        for engine in [Engine::Replicate, Engine::Fal] {
            let mut input = request();
            input.prompt_field = Some("text".into());
            if engine == Engine::Replicate {
                input.replicate_model = Some("owner/model".into());
            } else {
                input.fal_model = Some("fal/model".into());
            }
            input.file_input_keys = Some(
                [
                    "start_image",
                    "mask",
                    "audio_url",
                    "video",
                    "video_end_frame",
                    "unused_image",
                ]
                .map(String::from)
                .to_vec(),
            );
            input.aspect_ratio = Some("16:9".into());
            input.workflow_params = Some(json!({
                "width":896,"height":1152,"seed":0,"quality":8,"_reference_count":2,"_fal_model":"private",
                "compare_group_id":"row-1"
            }));
            assert_eq!(input.stored_params()["compare_group_id"], "row-1");
            let template = json!({"prompt":{"template":{
                "prompt":"__PROMPT__","aspect_ratio":"__ASPECT_RATIO__","image_size":"__ASPECT_RATIO__","seed":"__SEED__"
            }}});
            input.resolve_settings(engine, &template).unwrap();
            assert_eq!(
                (input.width, input.height, input.aspect_ratio.as_deref()),
                (Some(896), Some(1152), None)
            );
            let injected =
                workflow_manager::inject(&template, &input.inject_params(input.seed.unwrap(), 1));
            let (payload, _) =
                cloud_input(engine, &injected, &serde_json::Value::Null, &input).unwrap();
            assert_eq!(
                payload,
                json!({
                    "text":"fox", "start_image":input.references()[0], "video_end_frame":input.references()[1],
                    "width":896,"height":1152,"seed":0,"quality":8
                })
            );
        }
    }

    #[test]
    fn explicit_model_size_overrides_template_ratio_without_remapping() {
        let mut input = request();
        input.image = None;
        input.images = None;
        input.workflow_params = Some(json!({"image_size":"wide"}));
        let template = json!({"input":{"aspect_ratio":"__ASPECT_RATIO__", "image_size":"1:1"}});
        for engine in [Engine::Fal, Engine::Replicate] {
            let (payload, _) =
                cloud_input(engine, &template, &serde_json::Value::Null, &input).unwrap();
            assert_eq!(payload, json!({"image_size":"wide"}));
        }
    }

    #[test]
    fn cloud_array_fields_keep_every_reference_and_reject_silent_drops() {
        let mut input = request();
        for engine in [Engine::Replicate, Engine::Fal] {
            input.file_input_keys = Some(vec!["image_urls[]".into(), "mask_urls[]".into()]);
            let empty = json!({});
            let (payload, keys) = cloud_input(engine, &empty, &empty, &input).unwrap();
            assert_eq!(payload, json!({"image_urls":input.images}));
            assert_eq!(keys[0], "image_urls");
            for keys in [vec![], vec!["mask".into()], vec!["image".into()]] {
                input.file_input_keys = Some(keys);
                assert!(matches!(
                    cloud_input(engine, &empty, &empty, &input),
                    Err(AppError::BadRequest(_))
                ));
            }
        }
    }

    #[test]
    fn comfy_requires_the_right_number_of_inputs_and_resolves_numeric_defaults() {
        let mut input = request();
        let template = json!({"prompt":{"1":{"inputs":{
            "width":"__WIDTH__", "height":"__HEIGHT__", "image":"__IMAGE__"
        }}}});
        assert!(input.resolve_settings(Engine::ComfyUI, &template).is_err());
        input.images = Some(vec![]);
        input.width = None;
        input.height = None;
        input.resolve_settings(Engine::ComfyUI, &template).unwrap();
        let graph = workflow_manager::inject(&template, &input.inject_params(0, 1));
        assert_eq!(
            graph["prompt"]["1"]["inputs"],
            json!({"image":input.image,"width":1024,"height":1024})
        );
        input.image = None;
        assert!(input.resolve_settings(Engine::ComfyUI, &template).is_err());
    }

    #[tokio::test]
    async fn comfy_uploads_and_submits_both_references_to_one_server() {
        use http_body_util::{BodyExt, Full};
        use hyper::{body::Bytes, server::conn::http1, service::service_fn, Response};
        use hyper_util::rt::TokioIo;
        use std::convert::Infallible;
        use tokio::net::TcpListener;

        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = ComfyProxy::new(
            format!("http://{}", server.local_addr().unwrap()),
            reqwest::Client::builder().no_proxy().build().unwrap(),
            Arc::new(LocalStorage::new(
                std::env::temp_dir().join(new_id("payload")),
            )),
            crate::config::AppConfig::default(),
        );
        let worker = tokio::spawn(async move {
            for index in 0..3 {
                let (stream, _) = server.accept().await.unwrap();
                http1::Builder::new().keep_alive(false).serve_connection(
                    TokioIo::new(stream), service_fn(move |req:hyper::Request<hyper::body::Incoming>| async move {
                        let (parts, body) = req.into_parts();
                        let bytes = body.collect().await.unwrap().to_bytes();
                        let response = if index < 2 {
                            assert_eq!(parts.uri.path(),"/upload/image");
                            let name = ["first","second"][index];
                            assert!(String::from_utf8_lossy(&bytes).contains(name));
                            json!({"name":format!("{name}.png"),"subfolder":"inputs"})
                        } else {
                            assert_eq!(parts.uri.path(),"/prompt");
                            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                            assert_eq!(body["prompt"]["1"]["inputs"],json!({
                                "first":"inputs/first.png","last":"inputs/second.png","text":"fox",
                                "width":1280,"height":768,"seed":0,"lora_name":"style.safetensors"
                            }));
                            json!({"prompt_id":"accepted"})
                        };
                        Ok::<_, Infallible>(Response::new(Full::new(Bytes::from(response.to_string()))))
                    })
                ).await.unwrap();
            }
        });
        let template = json!({"prompt":{"1":{"class_type":"Fixture","inputs":{
            "first":"__IMAGE__", "last":"__IMAGE_2__", "text":"__PROMPT__",
            "width":"__WIDTH__", "height":"__HEIGHT__", "seed":"__SEED__", "lora_name":"__LORA_NAME__"
        }}}});
        let mut input = request();
        input.resolve_settings(Engine::ComfyUI, &template).unwrap();
        let mut params = input.inject_params(input.seed.unwrap(), 1);
        let workflow = prepare_comfy_workflow(&proxy, &template, &mut params)
            .await
            .unwrap();
        let accepted = proxy.submit_prompt(&workflow, "fixture").await.unwrap();
        assert_eq!(accepted.prompt_id, "accepted");
        accepted.disarm();
        worker.await.unwrap();
    }
}
