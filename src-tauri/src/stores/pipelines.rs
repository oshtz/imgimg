use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::db::models::Generation;
use crate::error::{AppError, AppResult};
use crate::providers::common::{build_data_url, infer_content_type, parse_data_url, url_extension};
use crate::providers::generation_dispatch::{replay_input, CreateGenerationInput};
use crate::services::storage::LocalStorage;
use crate::stores::{generation_store, library_store};
use crate::utils::ids::new_id;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStep {
    generation_id: String,
    prompt: String,
}

#[derive(Serialize)]
pub struct Pipeline {
    id: String,
    name: String,
    steps: Vec<Step>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    prompt: String,
    workflow_id: String,
    model_key: String,
    seed: i64,
    reference_count: usize,
    aspect_ratio: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
}

fn image_type(url: &str) -> AppResult<&'static str> {
    let mime = infer_content_type(url_extension(url).as_deref().unwrap_or_default());
    if !mime.starts_with("image/") {
        return Err(AppError::BadRequest(
            "This workflow requires an image.".into(),
        ));
    }
    Ok(mime)
}

async fn single_image(db: &SqlitePool, id: &str) -> AppResult<Generation> {
    let mut generation = generation_store::get(db, id)
        .await?
        .ok_or_else(|| AppError::NotFound("The source generation no longer exists.".into()))?;
    // Match the canvas's placeable assets. The store already filters inactive versions.
    generation.assets.retain(|asset| {
        !matches!(
            asset.asset_type.as_str(),
            "preview" | "placeholder" | "rembg"
        )
    });
    if generation.status != "succeeded"
        || generation.batch_size.unwrap_or(1) != 1
        || generation.assets.len() != 1
    {
        return Err(AppError::BadRequest(
            "Each step needs one successfully generated image.".into(),
        ));
    }
    image_type(&generation.assets[0].url)?;
    Ok(generation)
}

pub async fn save(
    db: &SqlitePool,
    storage: &LocalStorage,
    name: String,
    sources: Vec<SourceStep>,
) -> AppResult<Pipeline> {
    let name = name.trim().to_owned();
    if name.is_empty() || sources.is_empty() {
        return Err(AppError::BadRequest(
            "Enter a workflow name and include at least one step.".into(),
        ));
    }
    let mut steps = Vec::new();
    let mut inputs = Vec::new();
    for (index, source) in sources.into_iter().enumerate() {
        let generation = single_image(db, &source.generation_id).await?;
        let model_key = library_store::model_key(&generation);
        let seed = generation.seed;
        let mut input = replay_input(db, storage, generation, source.prompt, seed).await?;
        input.parent_generation_id = None;

        // Keep one ordered copy. The first slot of later steps is always
        // replaced by the preceding result, so its bytes need not be saved.
        let mut images = input
            .images
            .take()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| input.image.take().into_iter().collect());
        input.image = None;
        if index > 0 {
            let first = images.first_mut().ok_or_else(|| {
                AppError::BadRequest(format!("Step {} needs an image input.", index + 1))
            })?;
            first.clear();
        }
        for image in &mut images {
            if storage.is_storage_url(image) {
                *image = build_data_url(&storage.get_buffer(image).await?, image_type(image)?);
            }
        }
        steps.push(Step {
            prompt: input.prompt.clone(),
            workflow_id: input.workflow_id.clone(),
            model_key,
            seed,
            reference_count: images.len(),
            aspect_ratio: input.aspect_ratio.clone(),
            width: input.width,
            height: input.height,
        });
        input.images = Some(images);
        inputs.push(serde_json::to_string(&input)?);
    }

    let id = new_id("pipeline");
    let mut tx = db.begin().await?;
    sqlx::query("INSERT INTO saved_pipelines (id, name, steps) VALUES (?, ?, ?)")
        .bind(&id)
        .bind(&name)
        .bind(serde_json::to_string(&steps)?)
        .execute(&mut *tx)
        .await?;
    for (index, input) in inputs.into_iter().enumerate() {
        sqlx::query("INSERT INTO pipeline_inputs (pipeline_id, step, input) VALUES (?, ?, ?)")
            .bind(&id)
            .bind(index as i64)
            .bind(input)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Pipeline { id, name, steps })
}

pub async fn list(db: &SqlitePool) -> AppResult<Vec<Pipeline>> {
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, name, steps FROM saved_pipelines ORDER BY rowid DESC")
            .fetch_all(db)
            .await?;
    rows.into_iter()
        .map(|(id, name, steps)| {
            Ok(Pipeline {
                id,
                name,
                steps: serde_json::from_str(&steps)?,
            })
        })
        .collect()
}

pub async fn delete(db: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM saved_pipelines WHERE id = ?")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn step_input(
    db: &SqlitePool,
    storage: &LocalStorage,
    id: &str,
    index: usize,
    prompt: String,
    image: Option<String>,
    parent_generation_id: Option<String>,
) -> AppResult<CreateGenerationInput> {
    let json: String =
        sqlx::query_scalar("SELECT input FROM pipeline_inputs WHERE pipeline_id = ? AND step = ?")
            .bind(id)
            .bind(index as i64)
            .fetch_optional(db)
            .await?
            .ok_or_else(|| AppError::NotFound("This workflow step no longer exists.".into()))?;
    let mut input: CreateGenerationInput = serde_json::from_str(&json)?;
    // Downstream steps consume the actual stored output of the previous job.
    // Only the initial canvas selection may supply its own pixels.
    let replacement = if index > 0 {
        if image.is_some() {
            return Err(AppError::BadRequest(
                "Only the first step accepts a selected image.".into(),
            ));
        }
        let parent = parent_generation_id
            .as_deref()
            .ok_or_else(|| AppError::BadRequest("Wait for the previous step to finish.".into()))?;
        let previous = single_image(db, parent).await?;
        let url = &previous.assets[0].url;
        Some(build_data_url(
            &storage.get_buffer(url).await?,
            image_type(url)?,
        ))
    } else if let Some(image) = image {
        let (bytes, mime) = parse_data_url(&image)?;
        if bytes.is_empty() || !mime.starts_with("image/") {
            return Err(AppError::BadRequest("Select a valid image.".into()));
        }
        Some(image)
    } else if parent_generation_id.is_some() {
        return Err(AppError::BadRequest(
            "A parent requires an input image.".into(),
        ));
    } else {
        None
    };
    let images = input.images.get_or_insert_with(Vec::new);
    if let Some(image) = replacement {
        let slot = images
            .first_mut()
            .ok_or_else(|| AppError::BadRequest("This step has no image to replace.".into()))?;
        *slot = image;
    }
    input.image = images.first().cloned();
    input.parent_generation_id = parent_generation_id;
    input.set_prompt(prompt);
    Ok(input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::run_migrations;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;

    const IMG: &str = "data:image/png;base64,iVBORw==";

    fn generation(id: &str) -> Generation {
        serde_json::from_value(json!({
            "id":id, "userId":"local-user", "modelId":"ink.safetensors", "status":"succeeded",
            "workflowUsed":"replicate-image", "prompt":"fox", "seed":0, "batchSize":1,
            "width":960, "height":640, "createdAt":"2026-01-01", "updatedAt":"2026-01-01",
            "assets":[{"id":format!("asset_{id}"), "generationId":id, "type":"image",
                "url":"/storage/out.png", "isActive":true, "createdAt":"2026-01-01"}]
        }))
        .unwrap()
    }

    fn source(id: &str) -> SourceStep {
        SourceStep {
            generation_id: id.into(),
            prompt: "a [SUBJECT]".into(),
        }
    }

    async fn database(url: &str) -> SqlitePool {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .unwrap();
        run_migrations(&db, None).await.unwrap();
        db
    }

    #[tokio::test]
    async fn snapshot_survives_restart_and_deletion_of_sources_and_preserves_mapped_fields() {
        let root = std::env::temp_dir().join(new_id("pipeline"));
        let storage = LocalStorage::new(root.clone());
        let url = storage
            .save_buffer("root", "original.png", b"original")
            .await
            .unwrap();
        let db_url = format!("sqlite:{}?mode=rwc", root.join("db").display());
        let db = database(&db_url).await;
        let mut original = generation("root");
        original.image_input_url = Some(url.clone());
        for kind in ["preview", "placeholder", "rembg"] {
            let mut asset = original.assets[0].clone();
            asset.id = kind.into();
            asset.asset_type = kind.into();
            original.assets.push(asset);
        }
        generation_store::create(&db, &original).await.unwrap();

        let mut edit = generation("edit");
        edit.image_input_url = Some(IMG.into());
        edit.workflow_params = Some(json!({
            "_replicate_model":"owner/model", "_reference_count":2, "text":"fox", "quality":4
        }));
        let saved = json!({"images":[null,url], "file_input_keys":["images[]"], "prompt_field":"text", "aspect_ratio":"3:2"});
        generation_store::create_with_inputs(&db, &edit, Some(&saved.to_string()))
            .await
            .unwrap();
        let pipeline = save(
            &db,
            &storage,
            " Pair ".into(),
            vec![source("root"), source("edit")],
        )
        .await
        .unwrap();
        let id = &pipeline.id;
        let json = serde_json::to_value(&pipeline).unwrap();
        assert_eq!(
            json["steps"][1],
            json!({
                "prompt":"a [SUBJECT]", "workflowId":"replicate-image", "modelKey":"owner/model",
                "referenceCount":2, "seed":0, "aspectRatio":"3:2", "width":960, "height":640
            })
        );
        assert_eq!(json["name"], "Pair");
        assert!(!json.to_string().contains("data:"));
        let private: String =
            sqlx::query_scalar("SELECT input FROM pipeline_inputs WHERE step = 1")
                .fetch_one(&db)
                .await
                .unwrap();
        assert!(!private.contains(IMG));
        generation_store::delete(&db, "edit").await.unwrap();
        generation_store::delete(&db, "root").await.unwrap();
        storage.delete_generation_assets("root").await.unwrap();
        db.close().await;

        let db = database(&db_url).await;
        assert_eq!(
            serde_json::to_value(list(&db).await.unwrap()).unwrap(),
            json!([json])
        );
        let original_data = build_data_url(b"original", "image/png");
        let first = step_input(&db, &storage, id, 0, "a cat".into(), None, None)
            .await
            .unwrap();
        assert_eq!(first.image.as_deref(), Some(original_data.as_str()));
        assert_eq!(first.parent_generation_id, None);
        let replaced = step_input(&db, &storage, id, 0, "a cat".into(), Some(IMG.into()), None)
            .await
            .unwrap();
        assert_eq!(replaced.image.as_deref(), Some(IMG));
        let mut previous = generation("new");
        previous.assets[0].url = storage
            .save_buffer("new", "image.png", b"new")
            .await
            .unwrap();
        generation_store::create(&db, &previous).await.unwrap();
        let image = build_data_url(b"new", "image/png");
        let step = step_input(
            &db,
            &storage,
            id,
            1,
            "a lion".into(),
            None,
            Some("new".into()),
        )
        .await
        .unwrap();
        assert_eq!(step.parent_generation_id.as_deref(), Some("new"));
        assert_eq!(step.prompt, "a lion");
        assert_eq!(
            step.workflow_params,
            Some(json!({"text":"a lion","quality":4}))
        );
        assert_eq!(step.seed, Some(0));
        assert_eq!(step.model_id.as_deref(), Some("ink.safetensors"));
        assert_eq!(step.replicate_model.as_deref(), Some("owner/model"));
        assert_eq!(step.file_input_keys, Some(vec!["images[]".into()]));
        assert_eq!(step.image.as_deref(), Some(image.as_str()));
        assert_eq!(step.images, Some(vec![image, original_data]));
        delete(&db, id).await.unwrap();
        assert!(list(&db).await.unwrap().is_empty());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pipeline_inputs")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(count, 0);
        assert!(step_input(&db, &storage, id, 0, "a cat".into(), None, None)
            .await
            .is_err());
        db.close().await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn invalid_sources_leave_no_partial_pipeline() {
        let db = database("sqlite::memory:").await;
        let storage = LocalStorage::new(std::env::temp_dir().join(new_id("pipeline")));
        generation_store::create(&db, &generation("first"))
            .await
            .unwrap();
        assert!(save(&db, &storage, "Pair".into(), vec![]).await.is_err());
        assert!(save(&db, &storage, " ".into(), vec![source("first")])
            .await
            .is_err());
        let mut video = generation("video");
        video.assets[0].url = "x.mp4".into();
        let mut imported = generation("import");
        imported.workflow_used = "import".into();
        let mut batch = generation("batch");
        batch.batch_size = Some(2);
        let mut failed = generation("failed");
        failed.status = "failed".into();
        for mut gen in [video, imported, batch, failed] {
            gen.image_input_url = Some(IMG.into());
            generation_store::create(&db, &gen).await.unwrap();
            assert!(save(
                &db,
                &storage,
                "Pair".into(),
                vec![source("first"), source(&gen.id)]
            )
            .await
            .is_err());
        }
        assert!(save(
            &db,
            &storage,
            "Pair".into(),
            vec![source("first"), source("first")]
        )
        .await
        .is_err());
        assert!(list(&db).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn only_image_steps_accept_replacements_and_downstream_steps_require_a_new_parent() {
        let db = database("sqlite::memory:").await;
        let storage = LocalStorage::new(std::env::temp_dir().join(new_id("pipeline")));
        generation_store::create(&db, &generation("first"))
            .await
            .unwrap();
        let mut edit = generation("edit");
        edit.image_input_url = Some(IMG.into());
        generation_store::create(&db, &edit).await.unwrap();
        let pipeline = save(
            &db,
            &storage,
            "Pair".into(),
            vec![source("first"), source("edit")],
        )
        .await
        .unwrap();
        for (index, image, parent) in [
            (0, Some(IMG), None),
            (1, None, Some("first")),
            (1, None, None),
            (1, None, Some("missing")),
            (1, Some(IMG), Some("first")),
            (0, Some("data:audio/wav;base64,QQ=="), None),
            (0, Some("https://invalid.test"), None),
            (2, Some(IMG), Some("first")),
        ] {
            assert!(step_input(
                &db,
                &storage,
                &pipeline.id,
                index,
                "test".into(),
                image.map(str::to_string),
                parent.map(str::to_string)
            )
            .await
            .is_err());
        }
    }
}
