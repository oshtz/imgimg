//! The tools, implemented against the app's own stores and dispatcher.

use std::time::Duration;

use base64::Engine as _;
use futures::future::BoxFuture;
use serde_json::{json, Value};
use tauri::Manager;

use super::protocol::{ToolBackend, ToolError};
use crate::db::models::{Generation, WorkflowRecord};
use crate::providers::generation_dispatch::{self, CreateGenerationInput, DispatchContext};
use crate::services::storage::LocalStorage;
use crate::state::AppState;
use crate::stores::{generation_store, workflow_store};

const MAX_PROMPT_CHARS: usize = 10_000;
const MAX_COUNT: i64 = 4;
const MAX_WAIT_SECONDS: u64 = 600;
const MAX_SEARCH_LIMIT: i64 = 50;
/// Largest reference image read back from the library for an edit.
const MAX_REFERENCE_BYTES: usize = 20 * 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(750);

/// Runs tools against the running app.
pub struct AppBackend {
    app: tauri::AppHandle,
}

impl AppBackend {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl ToolBackend for AppBackend {
    fn call_tool<'a>(
        &'a self,
        name: &'a str,
        args: Value,
    ) -> BoxFuture<'a, Result<Value, ToolError>> {
        Box::pin(async move {
            let Some(state) = self.app.try_state::<AppState>() else {
                return Err(ToolError::Failed("imgimg is still starting up".into()));
            };
            match name {
                "list_models" => list_models(&state).await,
                "generate" => generate(&state, &args).await,
                "get_generation" => get_generation(&state, &args).await,
                "search_library" => search_library(&state, &args).await,
                other => Err(ToolError::InvalidArgs(format!("Unknown tool: {other}"))),
            }
        })
    }
}

fn failed(error: impl std::fmt::Display) -> ToolError {
    ToolError::Failed(error.to_string())
}

fn invalid(message: impl Into<String>) -> ToolError {
    ToolError::InvalidArgs(message.into())
}

// ── Argument parsing ──

fn optional_string(args: &Value, key: &str) -> Result<Option<String>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            let trimmed = value.trim();
            Ok((!trimmed.is_empty()).then(|| trimmed.to_string()))
        }
        Some(_) => Err(invalid(format!("{key} must be a string"))),
    }
}

fn required_string(args: &Value, key: &str) -> Result<String, ToolError> {
    optional_string(args, key)?.ok_or_else(|| invalid(format!("{key} is required")))
}

fn optional_integer(args: &Value, key: &str, min: i64, max: i64) -> Result<Option<i64>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => match value.as_i64() {
            Some(number) if (min..=max).contains(&number) => Ok(Some(number)),
            _ => Err(invalid(format!(
                "{key} must be a whole number from {min} to {max}"
            ))),
        },
    }
}

fn optional_bool(args: &Value, key: &str) -> Result<bool, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err(invalid(format!("{key} must be true or false"))),
    }
}

/// "16:9" and the like: two small positive whole numbers.
pub fn is_aspect_ratio(value: &str) -> bool {
    let Some((w, h)) = value.split_once(':') else {
        return false;
    };
    let ok = |part: &str| {
        !part.is_empty()
            && part.len() <= 2
            && part.bytes().all(|b| b.is_ascii_digit())
            && part.parse::<u32>().is_ok_and(|n| n > 0)
    };
    ok(w) && ok(h)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenerateArgs {
    pub prompt: String,
    pub workflow_id: String,
    pub model: Option<String>,
    pub aspect_ratio: Option<String>,
    pub count: i64,
    pub reference_generation_id: Option<String>,
    pub wait_seconds: u64,
}

pub fn parse_generate_args(args: &Value) -> Result<GenerateArgs, ToolError> {
    let prompt = required_string(args, "prompt")?;
    if prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(invalid(format!(
            "prompt is too long (limit {MAX_PROMPT_CHARS} characters)"
        )));
    }
    let aspect_ratio = optional_string(args, "aspect_ratio")?;
    if let Some(ratio) = &aspect_ratio {
        if !is_aspect_ratio(ratio) {
            return Err(invalid("aspect_ratio must look like \"16:9\""));
        }
    }
    Ok(GenerateArgs {
        prompt,
        workflow_id: required_string(args, "workflow_id")?,
        model: optional_string(args, "model")?,
        aspect_ratio,
        count: optional_integer(args, "count", 1, MAX_COUNT)?.unwrap_or(1),
        reference_generation_id: optional_string(args, "reference_generation_id")?,
        wait_seconds: optional_integer(args, "wait_seconds", 0, MAX_WAIT_SECONDS as i64)?
            .unwrap_or(0) as u64,
    })
}

// ── Workflows ──

fn meta_flag(workflow: &WorkflowRecord, key: &str) -> bool {
    workflow
        .meta
        .get(key)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// What a workflow produces, judged the same way the canvas does.
pub fn output_kind(workflow_id: &str, output_mode: &str) -> &'static str {
    let id = workflow_id.to_ascii_lowercase();
    if output_mode == "single_mesh" {
        return "3d model";
    }
    if output_mode == "single_audio"
        || ["audio", "music", "tts", "speech"]
            .iter()
            .any(|word| id.contains(word))
    {
        "audio"
    } else if id.contains("video") {
        "video"
    } else {
        "image"
    }
}

pub fn describe_workflow(workflow: &WorkflowRecord) -> Value {
    json!({
        "id": workflow.id,
        "label": workflow.label,
        "provider": workflow.engine,
        "produces": output_kind(&workflow.id, &workflow.output_mode),
        "dynamicModel": meta_flag(workflow, "dynamicModel"),
        "acceptsImage": meta_flag(workflow, "supportsImageInput") || meta_flag(workflow, "requiresImageInput"),
        "requiresImage": meta_flag(workflow, "requiresImageInput"),
    })
}

/// Which provider-model field a `model` argument fills in for this workflow.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ModelFields {
    pub replicate: Option<String>,
    pub fal: Option<String>,
    pub openrouter: Option<String>,
}

pub fn model_fields(
    workflow: &WorkflowRecord,
    model: Option<&str>,
) -> Result<ModelFields, ToolError> {
    let dynamic = meta_flag(workflow, "dynamicModel");
    match (dynamic, model) {
        (false, None) => Ok(ModelFields::default()),
        (false, Some(_)) => Err(invalid(format!(
            "{} uses a fixed model; leave out model",
            workflow.id
        ))),
        (true, None) => Err(invalid(format!(
            "{} needs a model, e.g. the provider's model name",
            workflow.id
        ))),
        (true, Some(model)) => {
            let model = Some(model.to_string());
            match workflow.engine.as_str() {
                "replicate" => Ok(ModelFields {
                    replicate: model,
                    ..Default::default()
                }),
                "fal" => Ok(ModelFields {
                    fal: model,
                    ..Default::default()
                }),
                "openrouter" => Ok(ModelFields {
                    openrouter: model,
                    ..Default::default()
                }),
                other => Err(invalid(format!("{other} workflows do not take a model"))),
            }
        }
    }
}

// ── Results ──

fn is_finished(status: &str) -> bool {
    !matches!(status, "queued" | "running" | "cancel_requested")
}

/// A generation as a client sees it: status, and files once there are any.
pub fn describe_generation(generation: &Generation, storage: &LocalStorage) -> Value {
    let files: Vec<Value> = generation
        .assets
        .iter()
        .filter(|asset| asset.is_active)
        .filter_map(|asset| {
            let path = storage.resolve_url_to_path(&asset.url)?;
            Some(json!({ "type": asset.asset_type, "path": path.to_string_lossy() }))
        })
        .collect();
    let mut out = json!({
        "id": generation.id,
        "status": generation.status,
        "finished": is_finished(&generation.status),
        "prompt": generation.prompt,
        "workflowId": generation.workflow_used,
        "createdAt": generation.created_at,
        "files": files,
        "favorite": generation.library.favorite,
        "tags": generation.library.tags,
    });
    if !generation.model_id.is_empty() {
        out["model"] = json!(generation.model_id);
    }
    if let Some(error) = &generation.error {
        out["error"] = json!(error);
    }
    if let Some(cost) = generation.library.cost_usd {
        out["costUsd"] = json!(cost);
        out["costSource"] = json!(generation.library.cost_source);
    }
    out
}

pub fn image_mime_for(url: &str) -> Option<&'static str> {
    let extension = url.rsplit('.').next()?.to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

async fn wait_for(
    state: &AppState,
    id: &str,
    wait_seconds: u64,
) -> Result<Option<Generation>, ToolError> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_seconds);
    loop {
        let generation = generation_store::get(&state.db, id).await.map_err(failed)?;
        match &generation {
            Some(found)
                if !is_finished(&found.status) && tokio::time::Instant::now() < deadline =>
            {
                tokio::time::sleep(POLL_INTERVAL).await;
            }
            _ => return Ok(generation),
        }
    }
}

// ── Tools ──

async fn list_models(state: &AppState) -> Result<Value, ToolError> {
    let workflows = workflow_store::list(&state.db).await.map_err(failed)?;
    let models: Vec<Value> = workflows.iter().map(describe_workflow).collect();
    Ok(json!({ "models": models }))
}

async fn reference_data_url(state: &AppState, generation_id: &str) -> Result<String, ToolError> {
    let generation = generation_store::get(&state.db, generation_id)
        .await
        .map_err(failed)?
        .ok_or_else(|| invalid(format!("No generation with id {generation_id}")))?;
    let (url, mime) = generation
        .assets
        .iter()
        .filter(|asset| asset.is_active)
        .find_map(|asset| image_mime_for(&asset.url).map(|mime| (asset.url.clone(), mime)))
        .ok_or_else(|| {
            invalid(format!(
                "{generation_id} has no image to use as a reference"
            ))
        })?;
    let bytes = state.storage.get_buffer(&url).await.map_err(failed)?;
    if bytes.len() > MAX_REFERENCE_BYTES {
        return Err(invalid("That reference image is too large to send"));
    }
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

async fn generate(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let parsed = parse_generate_args(args)?;
    let workflow = workflow_store::get_by_id(&state.db, &parsed.workflow_id)
        .await
        .map_err(failed)?
        .ok_or_else(|| {
            invalid(format!(
                "No model with id {}. Call list_models to see the ids.",
                parsed.workflow_id
            ))
        })?;
    let models = model_fields(&workflow, parsed.model.as_deref())?;

    let accepts_image =
        meta_flag(&workflow, "supportsImageInput") || meta_flag(&workflow, "requiresImageInput");
    let image = match &parsed.reference_generation_id {
        Some(_) if !accepts_image => {
            return Err(invalid(format!(
                "{} does not take a reference image",
                workflow.id
            )))
        }
        Some(id) => Some(reference_data_url(state, id).await?),
        None if meta_flag(&workflow, "requiresImageInput") => {
            return Err(invalid(format!(
                "{} needs reference_generation_id",
                workflow.id
            )))
        }
        None => None,
    };

    let input = CreateGenerationInput {
        prompt: parsed.prompt,
        workflow_id: workflow.id.clone(),
        model_id: parsed.model.clone(),
        seed: None,
        width: None,
        height: None,
        aspect_ratio: parsed.aspect_ratio,
        batch_size: Some(parsed.count),
        images: image.clone().map(|data_url| vec![data_url]),
        image,
        workflow_params: None,
        replicate_model: models.replicate,
        fal_model: models.fal,
        openrouter_model: models.openrouter,
        file_input_keys: None,
        prompt_field: None,
        preset_id: None,
        parent_generation_id: parsed.reference_generation_id,
        tool_id: None,
    };
    let ctx = DispatchContext::from_state(state);
    let started = generation_dispatch::dispatch_generation(&ctx, input)
        .await
        .map_err(failed)?;
    let latest = if parsed.wait_seconds > 0 {
        wait_for(state, &started.id, parsed.wait_seconds)
            .await?
            .unwrap_or(started)
    } else {
        started
    };
    Ok(describe_generation(&latest, &state.storage))
}

async fn get_generation(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let id = required_string(args, "id")?;
    let wait_seconds =
        optional_integer(args, "wait_seconds", 0, MAX_WAIT_SECONDS as i64)?.unwrap_or(0) as u64;
    let generation = wait_for(state, &id, wait_seconds)
        .await?
        .ok_or_else(|| invalid(format!("No generation with id {id}")))?;
    Ok(describe_generation(&generation, &state.storage))
}

async fn search_library(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let query = optional_string(args, "query")?;
    let filter = generation_store::GalleryLibraryFilter {
        favorites_only: optional_bool(args, "favorites_only")?,
        tag: optional_string(args, "tag")?,
        collection_id: None,
    };
    let limit = optional_integer(args, "limit", 1, MAX_SEARCH_LIMIT)?.unwrap_or(10);
    let result = generation_store::list_gallery_filtered(
        &state.db,
        None,
        None,
        query.as_deref(),
        &filter,
        limit,
        None,
    )
    .await
    .map_err(failed)?;
    let items: Vec<Value> = result
        .items
        .iter()
        .map(|generation| describe_generation(generation, &state.storage))
        .collect();
    Ok(json!({ "items": items, "more": result.next_cursor.is_some() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::{Asset, LibraryMeta};

    fn workflow(id: &str, engine: &str, meta: Value) -> WorkflowRecord {
        WorkflowRecord {
            id: id.into(),
            label: id.to_uppercase(),
            engine: engine.into(),
            output_mode: "single_image".into(),
            meta,
            template: json!({}),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn parses_a_minimal_generate_call() {
        let parsed =
            parse_generate_args(&json!({ "prompt": "  a cat  ", "workflow_id": "flux" })).unwrap();
        assert_eq!(
            parsed,
            GenerateArgs {
                prompt: "a cat".into(),
                workflow_id: "flux".into(),
                model: None,
                aspect_ratio: None,
                count: 1,
                reference_generation_id: None,
                wait_seconds: 0,
            }
        );
    }

    #[test]
    fn parses_every_generate_option() {
        let parsed = parse_generate_args(&json!({
            "prompt": "a cat", "workflow_id": "replicate-image", "model": "owner/name",
            "aspect_ratio": "16:9", "count": 4, "reference_generation_id": "gen_1", "wait_seconds": 120
        }))
        .unwrap();
        assert_eq!(parsed.model.as_deref(), Some("owner/name"));
        assert_eq!(parsed.aspect_ratio.as_deref(), Some("16:9"));
        assert_eq!(parsed.count, 4);
        assert_eq!(parsed.reference_generation_id.as_deref(), Some("gen_1"));
        assert_eq!(parsed.wait_seconds, 120);
    }

    #[test]
    fn rejects_bad_generate_arguments() {
        let bad = [
            json!({ "workflow_id": "flux" }),
            json!({ "prompt": "   ", "workflow_id": "flux" }),
            json!({ "prompt": "a cat" }),
            json!({ "prompt": 5, "workflow_id": "flux" }),
            json!({ "prompt": "a", "workflow_id": "flux", "count": 0 }),
            json!({ "prompt": "a", "workflow_id": "flux", "count": 5 }),
            json!({ "prompt": "a", "workflow_id": "flux", "count": 1.5 }),
            json!({ "prompt": "a", "workflow_id": "flux", "count": "2" }),
            json!({ "prompt": "a", "workflow_id": "flux", "aspect_ratio": "wide" }),
            json!({ "prompt": "a", "workflow_id": "flux", "aspect_ratio": "16:0" }),
            json!({ "prompt": "a", "workflow_id": "flux", "wait_seconds": 601 }),
            json!({ "prompt": "a", "workflow_id": "flux", "wait_seconds": -1 }),
            json!({ "prompt": "x".repeat(MAX_PROMPT_CHARS + 1), "workflow_id": "flux" }),
        ];
        for args in bad {
            assert!(
                matches!(parse_generate_args(&args), Err(ToolError::InvalidArgs(_))),
                "should reject {args}"
            );
        }
    }

    #[test]
    fn recognises_aspect_ratios() {
        for good in ["1:1", "16:9", "9:16", "4:5", "21:9"] {
            assert!(is_aspect_ratio(good), "{good}");
        }
        for bad in [
            "", "16", "16:", ":9", "16:9:1", "a:b", "0:1", "100:1", "-1:1", "1.5:1", " 1:1",
        ] {
            assert!(!is_aspect_ratio(bad), "{bad}");
        }
    }

    #[test]
    fn classifies_what_a_workflow_produces() {
        assert_eq!(output_kind("flux-dev", "single_image"), "image");
        assert_eq!(output_kind("fal-Video", "single_image"), "video");
        assert_eq!(output_kind("kie-music", "single_image"), "audio");
        assert_eq!(output_kind("anything", "single_audio"), "audio");
        assert_eq!(output_kind("fal-3d", "single_mesh"), "3d model");
    }

    #[test]
    fn describes_a_workflow_for_clients() {
        let described = describe_workflow(&workflow(
            "replicate-image",
            "replicate",
            json!({ "dynamicModel": true, "supportsImageInput": true }),
        ));
        assert_eq!(described["id"], "replicate-image");
        assert_eq!(described["provider"], "replicate");
        assert_eq!(described["produces"], "image");
        assert_eq!(described["dynamicModel"], true);
        assert_eq!(described["acceptsImage"], true);
        assert_eq!(described["requiresImage"], false);
        // The template (which can be large) is never sent.
        assert!(described.get("template").is_none());
    }

    #[test]
    fn maps_a_model_to_the_right_provider_field() {
        let dynamic = json!({ "dynamicModel": true });
        assert_eq!(
            model_fields(&workflow("r", "replicate", dynamic.clone()), Some("a/b"))
                .unwrap()
                .replicate
                .as_deref(),
            Some("a/b")
        );
        assert_eq!(
            model_fields(&workflow("f", "fal", dynamic.clone()), Some("fal-ai/x"))
                .unwrap()
                .fal
                .as_deref(),
            Some("fal-ai/x")
        );
        assert_eq!(
            model_fields(&workflow("o", "openrouter", dynamic.clone()), Some("g/m"))
                .unwrap()
                .openrouter
                .as_deref(),
            Some("g/m")
        );
        assert_eq!(
            model_fields(&workflow("c", "comfyui", json!({})), None).unwrap(),
            ModelFields::default()
        );
        // A dynamic workflow needs a model; a fixed one must not be given one.
        assert!(model_fields(&workflow("r", "replicate", dynamic.clone()), None).is_err());
        assert!(model_fields(&workflow("c", "comfyui", json!({})), Some("x")).is_err());
        assert!(model_fields(&workflow("k", "kie", dynamic), Some("x")).is_err());
    }

    #[test]
    fn describes_a_generation_with_file_paths() {
        let storage = LocalStorage::new(std::path::PathBuf::from("/data/storage"));
        let asset = |id: &str, url: &str, active: bool| Asset {
            id: id.into(),
            generation_id: "gen_1".into(),
            asset_type: "image".into(),
            url: url.into(),
            item_index: None,
            created_at: String::new(),
            is_active: active,
            prompt: None,
        };
        let generation = Generation {
            id: "gen_1".into(),
            user_id: "local-user".into(),
            model_id: "owner/name".into(),
            prompt: "a cat".into(),
            seed: 1,
            workflow_used: "replicate-image".into(),
            status: "succeeded".into(),
            created_at: "2026-12-04T10:00:00Z".into(),
            updated_at: "2026-12-04T10:00:05Z".into(),
            job_id: None,
            error: None,
            assets: vec![
                asset("a1", "/storage/gen_1_out.png", true),
                asset("a2", "/storage/gen_1_old.png", false),
                asset("a3", "https://elsewhere.example/x.png", true),
            ],
            batch_size: Some(1),
            width: None,
            height: None,
            image_input_url: None,
            workflow_params: None,
            library: LibraryMeta {
                favorite: true,
                tags: vec!["cats".into()],
                cost_usd: Some(0.04),
                cost_source: Some("provider".into()),
                ..Default::default()
            },
        };
        let described = describe_generation(&generation, &storage);
        assert_eq!(described["status"], "succeeded");
        assert_eq!(described["finished"], true);
        assert_eq!(described["model"], "owner/name");
        assert_eq!(described["favorite"], true);
        assert_eq!(described["tags"][0], "cats");
        assert_eq!(described["costUsd"], 0.04);
        assert_eq!(described["costSource"], "provider");
        // Only active files that live in our storage are listed.
        let files = described["files"].as_array().unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0]["path"]
            .as_str()
            .unwrap()
            .ends_with("gen_1_out.png"));
        assert!(described.get("error").is_none());

        let running = Generation {
            status: "running".into(),
            model_id: String::new(),
            error: Some("boom".into()),
            library: LibraryMeta::default(),
            ..generation
        };
        let described = describe_generation(&running, &storage);
        assert_eq!(described["finished"], false);
        assert_eq!(described["error"], "boom");
        assert!(described.get("model").is_none());
        assert!(described.get("costUsd").is_none());
    }

    #[test]
    fn only_image_files_can_be_references() {
        assert_eq!(image_mime_for("/storage/a.PNG"), Some("image/png"));
        assert_eq!(image_mime_for("/storage/a.jpeg"), Some("image/jpeg"));
        assert_eq!(image_mime_for("/storage/a.webp"), Some("image/webp"));
        assert_eq!(image_mime_for("/storage/a.mp4"), None);
        assert_eq!(image_mime_for("/storage/a.thumb"), None);
    }

    #[test]
    fn knows_when_a_generation_is_finished() {
        for status in ["queued", "running", "cancel_requested"] {
            assert!(!is_finished(status));
        }
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            assert!(is_finished(status));
        }
    }
}
