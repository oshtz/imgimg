//! Library metadata for generations: favourites, tags, collections, spend and
//! lineage. Everything here lives in side tables keyed by generation id, so the
//! `generations` row shape (and every query over it) stays unchanged.

use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite, SqlitePool};

use crate::db::models::{Generation, LibraryMeta};
use crate::error::{AppError, AppResult};
use crate::utils::ids::new_id;
use crate::utils::time::now_iso;

const MAX_TAGS_PER_GENERATION: usize = 24;
const MAX_TAG_LENGTH: usize = 40;
const MAX_COLLECTION_NAME_LENGTH: usize = 80;
/// SQLite's default bound-parameter ceiling is far above this; chunking keeps
/// `IN (...)` lists comfortably small.
const ID_CHUNK: usize = 400;

pub const COST_SOURCE_PROVIDER: &str = "provider";
pub const COST_SOURCE_ESTIMATE: &str = "estimate";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub tag: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelPrice {
    pub model_key: String,
    pub usd_per_run: f64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpend {
    pub model_key: String,
    pub usd: f64,
    pub runs: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpendSummary {
    pub today_usd: f64,
    pub last7_days_usd: f64,
    pub last30_days_usd: f64,
    pub all_time_usd: f64,
    /// Share of the all-time figure that came from the user's price book
    /// rather than from a provider-reported cost.
    pub estimated_usd: f64,
    /// Succeeded generations with no cost recorded at all.
    pub unpriced_runs: i64,
    pub by_model: Vec<ModelSpend>,
}

// ── Normalisation ──

/// Normalise free-form tag input: trimmed, lower-cased, inner whitespace
/// collapsed, de-duplicated, sorted, and bounded in count and length.
pub fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    for raw in tags {
        let collapsed = raw
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        let tag: String = collapsed
            .trim_matches(|c: char| c == '#' || c == ',')
            .chars()
            .take(MAX_TAG_LENGTH)
            .collect();
        let tag = tag.trim().to_string();
        if !tag.is_empty() {
            seen.insert(tag);
        }
    }
    seen.into_iter().take(MAX_TAGS_PER_GENERATION).collect()
}

/// The key a generation's spend is grouped and priced under: the provider
/// model when one was chosen at run time, otherwise the workflow.
pub fn model_key(generation: &Generation) -> String {
    let from_params = |key: &str| {
        generation
            .workflow_params
            .as_ref()
            .and_then(|params| params.get(key))
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    from_params("_replicate_model")
        .or_else(|| from_params("_fal_model"))
        .or_else(|| from_params("_openrouter_model"))
        .unwrap_or_else(|| generation.workflow_used.clone())
}

// ── Hydration ──

/// Fill in `library` for each generation with batched queries.
pub async fn hydrate(pool: &SqlitePool, generations: &mut [Generation]) -> AppResult<()> {
    if generations.is_empty() {
        return Ok(());
    }
    let ids: Vec<String> = generations.iter().map(|g| g.id.clone()).collect();
    let mut metas: HashMap<String, LibraryMeta> = HashMap::new();

    for chunk in ids.chunks(ID_CHUNK) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "SELECT generation_id, favorite, cost_usd, cost_source, duration_ms,
                    parent_generation_id, tool_id
             FROM generation_meta WHERE generation_id IN (",
        );
        push_ids(&mut query, chunk);
        let rows: Vec<(
            String,
            bool,
            Option<f64>,
            Option<String>,
            Option<i64>,
            Option<String>,
            Option<String>,
        )> = query.build_query_as().fetch_all(pool).await?;
        for (id, favorite, cost_usd, cost_source, duration_ms, parent, tool_id) in rows {
            let meta = metas.entry(id).or_default();
            meta.favorite = favorite;
            meta.cost_usd = cost_usd;
            meta.cost_source = cost_source;
            meta.duration_ms = duration_ms;
            meta.parent_generation_id = parent;
            meta.tool_id = tool_id;
        }

        let mut query = QueryBuilder::<Sqlite>::new(
            "SELECT generation_id, tag FROM generation_tags WHERE generation_id IN (",
        );
        push_ids(&mut query, chunk);
        query.push(" ORDER BY tag ASC");
        let rows: Vec<(String, String)> = query.build_query_as().fetch_all(pool).await?;
        for (id, tag) in rows {
            metas.entry(id).or_default().tags.push(tag);
        }

        let mut query = QueryBuilder::<Sqlite>::new(
            "SELECT generation_id, collection_id FROM collection_items WHERE generation_id IN (",
        );
        push_ids(&mut query, chunk);
        query.push(" ORDER BY added_at ASC");
        let rows: Vec<(String, String)> = query.build_query_as().fetch_all(pool).await?;
        for (id, collection_id) in rows {
            metas
                .entry(id)
                .or_default()
                .collection_ids
                .push(collection_id);
        }
    }

    for generation in generations.iter_mut() {
        if let Some(meta) = metas.remove(&generation.id) {
            generation.library = meta;
        }
    }
    Ok(())
}

fn push_ids(query: &mut QueryBuilder<'_, Sqlite>, ids: &[String]) {
    let mut separated = query.separated(", ");
    for id in ids {
        separated.push_bind(id.clone());
    }
    separated.push_unseparated(")");
}

async fn ensure_generation_exists(pool: &SqlitePool, generation_id: &str) -> AppResult<()> {
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM generations WHERE id = ?")
        .bind(generation_id)
        .fetch_one(pool)
        .await?;
    if exists == 0 {
        return Err(AppError::NotFound(format!(
            "Generation not found: {generation_id}"
        )));
    }
    Ok(())
}

// ── Favourites & tags ──

pub async fn set_favorite(pool: &SqlitePool, generation_id: &str, favorite: bool) -> AppResult<()> {
    ensure_generation_exists(pool, generation_id).await?;
    sqlx::query(
        "INSERT INTO generation_meta (generation_id, favorite, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(generation_id) DO UPDATE SET
           favorite = excluded.favorite, updated_at = excluded.updated_at",
    )
    .bind(generation_id)
    .bind(favorite)
    .bind(now_iso())
    .execute(pool)
    .await?;
    Ok(())
}

/// Replace a generation's tags. Returns the normalised set that was stored.
pub async fn set_tags(
    pool: &SqlitePool,
    generation_id: &str,
    tags: &[String],
) -> AppResult<Vec<String>> {
    ensure_generation_exists(pool, generation_id).await?;
    let normalized = normalize_tags(tags);
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM generation_tags WHERE generation_id = ?")
        .bind(generation_id)
        .execute(&mut *tx)
        .await?;
    for tag in &normalized {
        sqlx::query("INSERT OR IGNORE INTO generation_tags (generation_id, tag) VALUES (?, ?)")
            .bind(generation_id)
            .bind(tag)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(normalized)
}

pub async fn list_tags(pool: &SqlitePool) -> AppResult<Vec<TagCount>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT tag, COUNT(*) AS uses FROM generation_tags
         GROUP BY tag ORDER BY uses DESC, tag ASC LIMIT 500",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(tag, count)| TagCount { tag, count })
        .collect())
}

// ── Collections ──

fn clean_collection_name(name: &str) -> AppResult<String> {
    let cleaned: String = name
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_COLLECTION_NAME_LENGTH)
        .collect();
    if cleaned.is_empty() {
        return Err(AppError::BadRequest("Collection name is required".into()));
    }
    Ok(cleaned)
}

pub async fn list_collections(pool: &SqlitePool) -> AppResult<Vec<Collection>> {
    let rows: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT c.id, c.name, c.created_at,
                (SELECT COUNT(*) FROM collection_items i
                  INNER JOIN generations g ON g.id = i.generation_id
                  WHERE i.collection_id = c.id) AS item_count
         FROM collections c ORDER BY c.name COLLATE NOCASE ASC, c.created_at ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, created_at, item_count)| Collection {
            id,
            name,
            created_at,
            item_count,
        })
        .collect())
}

pub async fn create_collection(pool: &SqlitePool, name: &str) -> AppResult<Collection> {
    let name = clean_collection_name(name)?;
    let id = new_id("col");
    let created_at = now_iso();
    sqlx::query("INSERT INTO collections (id, name, created_at) VALUES (?, ?, ?)")
        .bind(&id)
        .bind(&name)
        .bind(&created_at)
        .execute(pool)
        .await?;
    Ok(Collection {
        id,
        name,
        created_at,
        item_count: 0,
    })
}

pub async fn rename_collection(pool: &SqlitePool, id: &str, name: &str) -> AppResult<()> {
    let name = clean_collection_name(name)?;
    let result = sqlx::query("UPDATE collections SET name = ? WHERE id = ?")
        .bind(&name)
        .bind(id)
        .execute(pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("Collection not found: {id}")));
    }
    Ok(())
}

/// Delete a collection. The generations in it are left untouched.
pub async fn delete_collection(pool: &SqlitePool, id: &str) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM collection_items WHERE collection_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM collections WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Add or remove generations from a collection.
pub async fn set_collection_membership(
    pool: &SqlitePool,
    collection_id: &str,
    generation_ids: &[String],
    member: bool,
) -> AppResult<()> {
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM collections WHERE id = ?")
        .bind(collection_id)
        .fetch_one(pool)
        .await?;
    if exists == 0 {
        return Err(AppError::NotFound(format!(
            "Collection not found: {collection_id}"
        )));
    }
    let mut tx = pool.begin().await?;
    for generation_id in generation_ids {
        if member {
            sqlx::query(
                "INSERT OR IGNORE INTO collection_items (collection_id, generation_id, added_at)
                 SELECT ?, id, ? FROM generations WHERE id = ?",
            )
            .bind(collection_id)
            .bind(now_iso())
            .bind(generation_id)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                "DELETE FROM collection_items WHERE collection_id = ? AND generation_id = ?",
            )
            .bind(collection_id)
            .bind(generation_id)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

// ── Lineage ──

/// Record what a generation was derived from and which tool produced it.
pub async fn set_lineage(
    pool: &SqlitePool,
    generation_id: &str,
    parent_generation_id: Option<&str>,
    tool_id: Option<&str>,
) -> AppResult<()> {
    let parent = parent_generation_id
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != generation_id);
    let tool = tool_id.map(str::trim).filter(|value| !value.is_empty());
    if parent.is_none() && tool.is_none() {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO generation_meta (generation_id, parent_generation_id, tool_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(generation_id) DO UPDATE SET
           parent_generation_id = excluded.parent_generation_id,
           tool_id = excluded.tool_id,
           updated_at = excluded.updated_at",
    )
    .bind(generation_id)
    .bind(parent)
    .bind(tool)
    .bind(now_iso())
    .execute(pool)
    .await?;
    Ok(())
}

/// Generations derived from `generation_id`, newest first.
pub async fn list_children(pool: &SqlitePool, generation_id: &str) -> AppResult<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT m.generation_id FROM generation_meta m
         INNER JOIN generations g ON g.id = m.generation_id
         WHERE m.parent_generation_id = ?
         ORDER BY g.created_at DESC LIMIT 200",
    )
    .bind(generation_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}

// ── Spend ──

pub async fn record_duration(
    pool: &SqlitePool,
    generation_id: &str,
    duration_ms: i64,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO generation_meta (generation_id, duration_ms, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(generation_id) DO UPDATE SET
           duration_ms = excluded.duration_ms, updated_at = excluded.updated_at",
    )
    .bind(generation_id)
    .bind(duration_ms.max(0))
    .bind(now_iso())
    .execute(pool)
    .await?;
    Ok(())
}

/// Add spend a provider reported for this generation. Accumulates, because one
/// generation can make several provider calls. A provider figure always
/// replaces an earlier estimate.
pub async fn add_provider_cost(pool: &SqlitePool, generation_id: &str, usd: f64) -> AppResult<()> {
    if !usd.is_finite() || usd < 0.0 {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO generation_meta (generation_id, cost_usd, cost_source, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(generation_id) DO UPDATE SET
           cost_usd = CASE WHEN generation_meta.cost_source = ?3
                           THEN COALESCE(generation_meta.cost_usd, 0) + ?2
                           ELSE ?2 END,
           cost_source = ?3,
           updated_at = ?4",
    )
    .bind(generation_id)
    .bind(usd)
    .bind(COST_SOURCE_PROVIDER)
    .bind(now_iso())
    .execute(pool)
    .await?;
    Ok(())
}

/// When the provider reported nothing, fall back to the user's price book.
/// Returns the estimate that was stored, if any.
pub async fn apply_estimate_if_missing(
    pool: &SqlitePool,
    generation_id: &str,
    model_key: &str,
    runs: i64,
) -> AppResult<Option<f64>> {
    let existing: Option<(Option<f64>,)> =
        sqlx::query_as("SELECT cost_usd FROM generation_meta WHERE generation_id = ?")
            .bind(generation_id)
            .fetch_optional(pool)
            .await?;
    if matches!(existing, Some((Some(_),))) {
        return Ok(None);
    }
    let price: Option<(f64,)> =
        sqlx::query_as("SELECT usd_per_run FROM model_prices WHERE model_key = ?")
            .bind(model_key)
            .fetch_optional(pool)
            .await?;
    let Some((usd_per_run,)) = price else {
        return Ok(None);
    };
    let estimate = usd_per_run * runs.max(1) as f64;
    sqlx::query(
        "INSERT INTO generation_meta (generation_id, cost_usd, cost_source, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(generation_id) DO UPDATE SET
           cost_usd = excluded.cost_usd,
           cost_source = excluded.cost_source,
           updated_at = excluded.updated_at",
    )
    .bind(generation_id)
    .bind(estimate)
    .bind(COST_SOURCE_ESTIMATE)
    .bind(now_iso())
    .execute(pool)
    .await?;
    Ok(Some(estimate))
}

pub async fn list_model_prices(pool: &SqlitePool) -> AppResult<Vec<ModelPrice>> {
    let rows: Vec<(String, f64, String)> = sqlx::query_as(
        "SELECT model_key, usd_per_run, updated_at FROM model_prices ORDER BY model_key ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(model_key, usd_per_run, updated_at)| ModelPrice {
            model_key,
            usd_per_run,
            updated_at,
        })
        .collect())
}

/// Set (or, with `None`, clear) the price the user pays per run of a model.
pub async fn set_model_price(
    pool: &SqlitePool,
    model_key: &str,
    usd_per_run: Option<f64>,
) -> AppResult<()> {
    let model_key = model_key.trim();
    if model_key.is_empty() {
        return Err(AppError::BadRequest("Model is required".into()));
    }
    match usd_per_run {
        None => {
            sqlx::query("DELETE FROM model_prices WHERE model_key = ?")
                .bind(model_key)
                .execute(pool)
                .await?;
        }
        Some(price) => {
            if !price.is_finite() || !(0.0..=10_000.0).contains(&price) {
                return Err(AppError::BadRequest(
                    "Price must be between 0 and 10000 USD".into(),
                ));
            }
            sqlx::query(
                "INSERT INTO model_prices (model_key, usd_per_run, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(model_key) DO UPDATE SET
                   usd_per_run = excluded.usd_per_run, updated_at = excluded.updated_at",
            )
            .bind(model_key)
            .bind(price)
            .bind(now_iso())
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

/// Totals for the spend panel. `now` is injected so tests are deterministic.
pub async fn spend_summary(
    pool: &SqlitePool,
    now: chrono::DateTime<chrono::Utc>,
) -> AppResult<SpendSummary> {
    let rows: Vec<(
        String,
        String,
        Option<String>,
        String,
        Option<f64>,
        Option<String>,
    )> = sqlx::query_as(
        "SELECT g.created_at, g.workflow_used, g.workflow_params, g.status,
                    m.cost_usd, m.cost_source
             FROM generations g
             LEFT JOIN generation_meta m ON m.generation_id = g.id
             WHERE g.status = 'succeeded'",
    )
    .fetch_all(pool)
    .await?;

    let fmt =
        |moment: chrono::DateTime<chrono::Utc>| moment.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let start_of_today = fmt(now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|naive| naive.and_utc())
        .unwrap_or(now));
    let seven_days_ago = fmt(now - chrono::Duration::days(7));
    let thirty_days_ago = fmt(now - chrono::Duration::days(30));

    let mut summary = SpendSummary::default();
    let mut by_model: HashMap<String, (f64, i64)> = HashMap::new();

    for (created_at, workflow_used, workflow_params, _status, cost_usd, cost_source) in rows {
        let Some(cost) = cost_usd else {
            summary.unpriced_runs += 1;
            continue;
        };
        summary.all_time_usd += cost;
        if cost_source.as_deref() == Some(COST_SOURCE_ESTIMATE) {
            summary.estimated_usd += cost;
        }
        // ISO-8601 UTC strings of equal precision order lexicographically.
        if created_at >= start_of_today {
            summary.today_usd += cost;
        }
        if created_at >= seven_days_ago {
            summary.last7_days_usd += cost;
        }
        if created_at >= thirty_days_ago {
            summary.last30_days_usd += cost;
        }

        let params: Option<serde_json::Value> = workflow_params
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok());
        let key = ["_replicate_model", "_fal_model", "_openrouter_model"]
            .iter()
            .find_map(|field| {
                params
                    .as_ref()
                    .and_then(|value| value.get(*field))
                    .and_then(|value| value.as_str())
                    .filter(|value| !value.trim().is_empty())
                    .map(str::to_string)
            })
            .unwrap_or(workflow_used);
        let entry = by_model.entry(key).or_insert((0.0, 0));
        entry.0 += cost;
        entry.1 += 1;
    }

    let mut models: Vec<ModelSpend> = by_model
        .into_iter()
        .map(|(model_key, (usd, runs))| ModelSpend {
            model_key,
            usd,
            runs,
        })
        .collect();
    models.sort_by(|a, b| {
        b.usd
            .partial_cmp(&a.usd)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.model_key.cmp(&b.model_key))
    });
    models.truncate(50);
    summary.by_model = models;
    Ok(summary)
}

// ── Cleanup ──

pub async fn delete_for_generation(pool: &SqlitePool, generation_id: &str) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM generation_meta WHERE generation_id = ?")
        .bind(generation_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM generation_tags WHERE generation_id = ?")
        .bind(generation_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM collection_items WHERE generation_id = ?")
        .bind(generation_id)
        .execute(&mut *tx)
        .await?;
    // Children keep their own record but lose the dangling parent pointer.
    sqlx::query(
        "UPDATE generation_meta SET parent_generation_id = NULL WHERE parent_generation_id = ?",
    )
    .bind(generation_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::generation_store;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::migrations::run_migrations(&pool, None)
            .await
            .unwrap();
        pool
    }

    fn generation(id: &str, workflow: &str, created_at: &str) -> Generation {
        Generation {
            id: id.into(),
            user_id: "local-user".into(),
            model_id: String::new(),
            prompt: "a prompt".into(),
            seed: 1,
            workflow_used: workflow.into(),
            status: "succeeded".into(),
            created_at: created_at.into(),
            updated_at: created_at.into(),
            job_id: None,
            error: None,
            assets: vec![],
            batch_size: Some(1),
            width: None,
            height: None,
            image_input_url: None,
            workflow_params: None,
            library: LibraryMeta::default(),
        }
    }

    #[test]
    fn tags_are_normalized_deduplicated_and_bounded() {
        let input = vec![
            "  Hero  Shot ".to_string(),
            "hero shot".to_string(),
            "#Launch,".to_string(),
            "   ".to_string(),
            "x".repeat(80),
        ];
        let tags = normalize_tags(&input);
        assert_eq!(tags.len(), 3);
        assert!(tags.contains(&"hero shot".to_string()));
        assert!(tags.contains(&"launch".to_string()));
        assert!(tags.iter().all(|tag| tag.chars().count() <= MAX_TAG_LENGTH));

        let many: Vec<String> = (0..60).map(|i| format!("tag-{i:02}")).collect();
        assert_eq!(normalize_tags(&many).len(), MAX_TAGS_PER_GENERATION);
    }

    #[test]
    fn model_key_prefers_the_provider_model_over_the_workflow() {
        let mut gen = generation("gen_1", "replicate-image", "2026-01-01T00:00:00.000Z");
        assert_eq!(model_key(&gen), "replicate-image");
        gen.workflow_params = Some(serde_json::json!({ "_fal_model": "fal-ai/some-model" }));
        assert_eq!(model_key(&gen), "fal-ai/some-model");
        gen.workflow_params = Some(serde_json::json!({ "_replicate_model": "  " }));
        assert_eq!(model_key(&gen), "replicate-image");
    }

    #[tokio::test]
    async fn favourites_tags_and_collections_hydrate_onto_generations() {
        let pool = pool().await;
        let created = "2026-01-01T00:00:00.000Z";
        generation_store::create(&pool, &generation("gen_a", "w1", created))
            .await
            .unwrap();
        generation_store::create(&pool, &generation("gen_b", "w1", created))
            .await
            .unwrap();

        set_favorite(&pool, "gen_a", true).await.unwrap();
        let stored = set_tags(&pool, "gen_a", &["Hero".into(), "launch".into()])
            .await
            .unwrap();
        assert_eq!(stored, vec!["hero".to_string(), "launch".to_string()]);
        let collection = create_collection(&pool, "  Spring   launch ")
            .await
            .unwrap();
        assert_eq!(collection.name, "Spring launch");
        set_collection_membership(
            &pool,
            &collection.id,
            &["gen_a".into(), "missing".into()],
            true,
        )
        .await
        .unwrap();

        let loaded = generation_store::get(&pool, "gen_a")
            .await
            .unwrap()
            .unwrap();
        assert!(loaded.library.favorite);
        assert_eq!(loaded.library.tags, vec!["hero", "launch"]);
        assert_eq!(loaded.library.collection_ids, vec![collection.id.clone()]);

        let untouched = generation_store::get(&pool, "gen_b")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(untouched.library, LibraryMeta::default());

        let collections = list_collections(&pool).await.unwrap();
        assert_eq!(collections[0].item_count, 1);
        assert_eq!(
            list_tags(&pool).await.unwrap()[0],
            TagCount {
                tag: "hero".into(),
                count: 1
            }
        );

        set_collection_membership(&pool, &collection.id, &["gen_a".into()], false)
            .await
            .unwrap();
        assert_eq!(list_collections(&pool).await.unwrap()[0].item_count, 0);
        delete_collection(&pool, &collection.id).await.unwrap();
        assert!(list_collections(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn gallery_filters_by_favourite_tag_and_collection() {
        use crate::stores::generation_store::{list_gallery_filtered, GalleryLibraryFilter};

        let pool = pool().await;
        for (id, created) in [
            ("gen_a", "2026-01-01T00:00:01.000Z"),
            ("gen_b", "2026-01-01T00:00:02.000Z"),
            ("gen_c", "2026-01-01T00:00:03.000Z"),
        ] {
            generation_store::create(&pool, &generation(id, "w1", created))
                .await
                .unwrap();
        }
        set_favorite(&pool, "gen_a", true).await.unwrap();
        set_favorite(&pool, "gen_c", true).await.unwrap();
        set_tags(&pool, "gen_b", &["Hero".into()]).await.unwrap();
        set_tags(&pool, "gen_c", &["hero".into()]).await.unwrap();
        let collection = create_collection(&pool, "Picks").await.unwrap();
        set_collection_membership(&pool, &collection.id, &["gen_b".into()], true)
            .await
            .unwrap();

        let ids = |filter: GalleryLibraryFilter| {
            let pool = pool.clone();
            async move {
                list_gallery_filtered(&pool, None, None, None, &filter, 50, None)
                    .await
                    .unwrap()
                    .items
                    .into_iter()
                    .map(|generation| generation.id)
                    .collect::<Vec<_>>()
            }
        };

        assert_eq!(
            ids(GalleryLibraryFilter {
                favorites_only: true,
                ..Default::default()
            })
            .await,
            vec!["gen_c", "gen_a"]
        );
        // Tag matching is case-insensitive on input.
        assert_eq!(
            ids(GalleryLibraryFilter {
                tag: Some(" HERO ".into()),
                ..Default::default()
            })
            .await,
            vec!["gen_c", "gen_b"]
        );
        assert_eq!(
            ids(GalleryLibraryFilter {
                collection_id: Some(collection.id.clone()),
                ..Default::default()
            })
            .await,
            vec!["gen_b"]
        );
        assert_eq!(
            ids(GalleryLibraryFilter {
                favorites_only: true,
                tag: Some("hero".into()),
                ..Default::default()
            })
            .await,
            vec!["gen_c"]
        );
        assert_eq!(ids(GalleryLibraryFilter::default()).await.len(), 3);
    }

    #[tokio::test]
    async fn metadata_writes_reject_unknown_generations() {
        let pool = pool().await;
        assert!(matches!(
            set_favorite(&pool, "nope", true).await,
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            set_tags(&pool, "nope", &["a".into()]).await,
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            create_collection(&pool, "   ").await,
            Err(AppError::BadRequest(_))
        ));
    }

    #[tokio::test]
    async fn provider_cost_accumulates_and_overrides_estimates() {
        let pool = pool().await;
        let created = "2026-01-01T00:00:00.000Z";
        generation_store::create(&pool, &generation("gen_a", "w1", created))
            .await
            .unwrap();

        // No price recorded yet: nothing to estimate from.
        assert_eq!(
            apply_estimate_if_missing(&pool, "gen_a", "w1", 1)
                .await
                .unwrap(),
            None
        );
        set_model_price(&pool, "w1", Some(0.04)).await.unwrap();
        let estimate = apply_estimate_if_missing(&pool, "gen_a", "w1", 2)
            .await
            .unwrap();
        assert_eq!(estimate, Some(0.08));

        // A provider-reported figure replaces the estimate, then accumulates.
        add_provider_cost(&pool, "gen_a", 0.03).await.unwrap();
        add_provider_cost(&pool, "gen_a", 0.02).await.unwrap();
        add_provider_cost(&pool, "gen_a", f64::NAN).await.unwrap();
        let loaded = generation_store::get(&pool, "gen_a")
            .await
            .unwrap()
            .unwrap();
        assert!((loaded.library.cost_usd.unwrap() - 0.05).abs() < 1e-9);
        assert_eq!(loaded.library.cost_source.as_deref(), Some("provider"));

        // An existing cost is never overwritten by an estimate.
        assert_eq!(
            apply_estimate_if_missing(&pool, "gen_a", "w1", 1)
                .await
                .unwrap(),
            None
        );

        assert!(set_model_price(&pool, "w1", Some(-1.0)).await.is_err());
        set_model_price(&pool, "w1", None).await.unwrap();
        assert!(list_model_prices(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn spend_summary_buckets_by_window_and_model() {
        let pool = pool().await;
        let now = chrono::DateTime::parse_from_rfc3339("2026-06-15T12:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);

        let mut today = generation("gen_today", "w1", "2026-06-15T08:00:00.000Z");
        today.workflow_params = Some(serde_json::json!({ "_replicate_model": "owner/model" }));
        generation_store::create(&pool, &today).await.unwrap();
        generation_store::create(
            &pool,
            &generation("gen_week", "w1", "2026-06-10T08:00:00.000Z"),
        )
        .await
        .unwrap();
        generation_store::create(
            &pool,
            &generation("gen_old", "w2", "2026-01-01T08:00:00.000Z"),
        )
        .await
        .unwrap();
        generation_store::create(
            &pool,
            &generation("gen_unpriced", "w2", "2026-06-15T09:00:00.000Z"),
        )
        .await
        .unwrap();

        add_provider_cost(&pool, "gen_today", 0.10).await.unwrap();
        add_provider_cost(&pool, "gen_week", 0.20).await.unwrap();
        set_model_price(&pool, "w2", Some(0.50)).await.unwrap();
        apply_estimate_if_missing(&pool, "gen_old", "w2", 1)
            .await
            .unwrap();

        let summary = spend_summary(&pool, now).await.unwrap();
        assert!((summary.today_usd - 0.10).abs() < 1e-9);
        assert!((summary.last7_days_usd - 0.30).abs() < 1e-9);
        assert!((summary.last30_days_usd - 0.30).abs() < 1e-9);
        assert!((summary.all_time_usd - 0.80).abs() < 1e-9);
        assert!((summary.estimated_usd - 0.50).abs() < 1e-9);
        assert_eq!(summary.unpriced_runs, 1);
        assert_eq!(summary.by_model[0].model_key, "w2");
        assert!(summary
            .by_model
            .iter()
            .any(|entry| entry.model_key == "owner/model" && entry.runs == 1));
    }

    #[tokio::test]
    async fn lineage_is_recorded_and_cleared_when_the_parent_is_deleted() {
        let pool = pool().await;
        let created = "2026-01-01T00:00:00.000Z";
        generation_store::create(&pool, &generation("gen_parent", "w1", created))
            .await
            .unwrap();
        generation_store::create(&pool, &generation("gen_child", "w1", created))
            .await
            .unwrap();

        set_lineage(&pool, "gen_child", Some("gen_parent"), Some("relight"))
            .await
            .unwrap();
        // Self-parenting and empty input are ignored.
        set_lineage(&pool, "gen_parent", Some("gen_parent"), None)
            .await
            .unwrap();

        let child = generation_store::get(&pool, "gen_child")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            child.library.parent_generation_id.as_deref(),
            Some("gen_parent")
        );
        assert_eq!(child.library.tool_id.as_deref(), Some("relight"));
        assert_eq!(
            list_children(&pool, "gen_parent").await.unwrap(),
            vec!["gen_child".to_string()]
        );

        generation_store::delete(&pool, "gen_parent").await.unwrap();
        let child = generation_store::get(&pool, "gen_child")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(child.library.parent_generation_id, None);
        assert_eq!(child.library.tool_id.as_deref(), Some("relight"));
    }
}
