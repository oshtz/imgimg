//! Jobs a cloud provider has accepted but whose result is not stored yet.
//!
//! A row exists from the moment the provider returns an ID until the result is
//! saved, the provider reports a failure, or the user cancels. While it exists
//! the job can be picked up again without paying for it twice.

use sqlx::SqlitePool;

use crate::error::AppResult;
use crate::providers::remote_job::RemoteJob;

pub async fn save(pool: &SqlitePool, job: &RemoteJob) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO remote_jobs (provider, remote_id, generation_id, data) VALUES (?, ?, ?, ?)
         ON CONFLICT (provider, remote_id) DO UPDATE SET
           generation_id = excluded.generation_id, data = excluded.data",
    )
    .bind(job.provider.as_str())
    .bind(&job.remote_id)
    .bind(&job.generation_id)
    .bind(serde_json::to_string(job)?)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete(pool: &SqlitePool, job: &RemoteJob) -> AppResult<()> {
    sqlx::query("DELETE FROM remote_jobs WHERE provider = ? AND remote_id = ?")
        .bind(job.provider.as_str())
        .bind(&job.remote_id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Note that a job's output is downloaded and only has to be stored.
pub async fn mark_collected(pool: &SqlitePool, job: &RemoteJob) -> AppResult<()> {
    let job = RemoteJob {
        collected: true,
        ..job.clone()
    };
    save(pool, &job).await
}

/// Drop the jobs of a generation whose output is now in the library.
pub async fn forget_collected(pool: &SqlitePool, generation_id: &str) -> AppResult<()> {
    sqlx::query(
        "DELETE FROM remote_jobs WHERE generation_id = ? AND json_extract(data, '$.collected')",
    )
    .bind(generation_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn for_generation(pool: &SqlitePool, generation_id: &str) -> AppResult<Vec<RemoteJob>> {
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT data FROM remote_jobs WHERE generation_id = ? ORDER BY created_at, remote_id",
    )
    .bind(generation_id)
    .fetch_all(pool)
    .await?;
    rows.iter()
        .map(|(data,)| Ok(serde_json::from_str(data)?))
        .collect()
}

/// Generations that were active when the app closed and have a job to pick up,
/// with their status.
pub async fn unfinished_generations(pool: &SqlitePool) -> AppResult<Vec<(String, String)>> {
    Ok(sqlx::query_as(
        "SELECT id, status FROM generations
         WHERE status IN ('queued', 'running', 'cancel_requested')
           AND id IN (SELECT generation_id FROM remote_jobs)
         ORDER BY created_at",
    )
    .fetch_all(pool)
    .await?)
}
