//! Back up the library (database and media files) to a ZIP, and restore it.
//!
//! A restore is unpacked and checked while the app runs, but only swapped in at
//! the next start, before the database is opened. The library it replaces is
//! moved aside, never deleted.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, SqlitePool};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::config::{db_path, storage_dir as storage_path};
use crate::db::migrations::{snapshot_database, LATEST_SCHEMA_VERSION};
use crate::error::{AppError, AppResult};
use crate::utils::time::now_iso;

const FORMAT: u32 = 1;
const MANIFEST: &str = "manifest.json";
const DB: &str = "imgimg.db";
const STORAGE: &str = "storage";
const PENDING_DIR: &str = "restore-pending";
/// Written last, so an unfinished unpack is never applied. Holds the name of
/// the folder the current library moves to.
const READY: &str = "ready";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: u32,
    app_version: String,
    schema_version: i64,
    created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub files: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    pub restored: bool,
    /// Where the previous library went, or why the restore did not happen.
    pub detail: String,
}

fn zip_error(error: zip::result::ZipError) -> AppError {
    match error {
        zip::result::ZipError::Io(error) => error.into(),
        other => AppError::BadRequest(format!("This is not a readable backup: {other}")),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| AppError::Internal(format!("Backup task failed: {error}")))?
}

fn remove_dir_if_present(path: &Path) -> std::io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

// ── Back up ──

pub async fn create_backup(
    pool: &SqlitePool,
    data_dir: &Path,
    storage_dir: &Path,
    destination: PathBuf,
) -> AppResult<BackupSummary> {
    if destination.extension().and_then(|value| value.to_str()) != Some("zip") {
        return Err(AppError::BadRequest("A backup must be a .zip file".into()));
    }
    // Snapshot first: every file the copy mentions already exists by then.
    let snapshot = data_dir.join(format!("backup-{}.db", uuid::Uuid::new_v4()));
    let result = async {
        snapshot_database(pool, &snapshot).await?;
        let (snapshot, storage_dir) = (snapshot.clone(), storage_dir.to_path_buf());
        blocking(move || {
            let part = PathBuf::from(format!("{}.part", destination.display()));
            let result = write_archive(&part, &snapshot, &storage_dir).and_then(|summary| {
                fs::rename(&part, &destination)?;
                Ok(summary)
            });
            if result.is_err() {
                let _ = fs::remove_file(&part);
            }
            result
        })
        .await
    }
    .await;
    let _ = fs::remove_file(&snapshot);
    result
}

fn write_archive(target: &Path, snapshot: &Path, storage_dir: &Path) -> AppResult<BackupSummary> {
    let mut media = Vec::new();
    for entry in fs::read_dir(storage_dir)? {
        let entry = entry?;
        let path = entry.path();
        let unfinished = path.extension().is_some_and(|value| value == "part");
        if entry.file_type()?.is_file() && !unfinished {
            media.push(path);
        }
    }
    media.sort();

    let packed = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    // Images, video and audio are already compressed.
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut zip = ZipWriter::new(File::create(target)?);

    let manifest = Manifest {
        format: FORMAT,
        app_version: env!("CARGO_PKG_VERSION").into(),
        schema_version: LATEST_SCHEMA_VERSION,
        created_at: now_iso(),
    };
    zip.start_file(MANIFEST, packed).map_err(zip_error)?;
    zip.write_all(&serde_json::to_vec_pretty(&manifest)?)?;

    let mut summary = BackupSummary { files: 0, bytes: 0 };
    summary.bytes += add_file(&mut zip, DB, snapshot, packed)?;
    for path in media {
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        match add_file(&mut zip, &format!("{STORAGE}/{name}"), &path, stored) {
            Ok(bytes) => {
                summary.files += 1;
                summary.bytes += bytes;
            }
            // Deleted in the app since the folder was listed.
            Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    zip.finish().map_err(zip_error)?.sync_all()?;
    Ok(summary)
}

fn add_file(
    zip: &mut ZipWriter<File>,
    name: &str,
    path: &Path,
    options: SimpleFileOptions,
) -> AppResult<u64> {
    let mut source = File::open(path)?;
    let large = source.metadata()?.len() >= u64::from(u32::MAX);
    zip.start_file(name, options.large_file(large))
        .map_err(zip_error)?;
    Ok(std::io::copy(&mut source, zip)?)
}

// ── Restore ──

/// Unpack and check a backup, ready for [`apply_pending_restore`].
pub async fn prepare_restore(pool: &SqlitePool, data_dir: &Path, source: PathBuf) -> AppResult<()> {
    let running: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM generations WHERE status IN ('queued', 'running', 'cancel_requested')",
    )
    .fetch_one(pool)
    .await?;
    if running > 0 {
        return Err(AppError::BadRequest(
            "Wait for running generations to finish, or cancel them, before restoring.".into(),
        ));
    }

    let pending = data_dir.join(PENDING_DIR);
    let result = async {
        let target = pending.clone();
        blocking(move || unpack(&source, &target)).await?;
        check_database(&pending.join(DB)).await?;
        let kept = format!(
            "library-before-restore-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S")
        );
        let mut ready = File::create(pending.join(READY))?;
        ready.write_all(kept.as_bytes())?;
        ready.sync_all()?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = remove_dir_if_present(&pending);
    }
    result
}

fn unpack(source: &Path, target: &Path) -> AppResult<()> {
    let mut archive = ZipArchive::new(File::open(source)?).map_err(zip_error)?;
    let manifest: Manifest = {
        let mut entry = archive
            .by_name(MANIFEST)
            .map_err(|_| AppError::BadRequest("This ZIP is not an imgimg backup.".into()))?;
        let mut text = String::new();
        entry.read_to_string(&mut text)?;
        serde_json::from_str(&text)?
    };
    if manifest.format > FORMAT || manifest.schema_version > LATEST_SCHEMA_VERSION {
        return Err(AppError::BadRequest(format!(
            "This backup was made by a newer imgimg ({}). Update the app first.",
            manifest.app_version
        )));
    }

    remove_dir_if_present(target)?;
    fs::create_dir_all(target.join(STORAGE))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(zip_error)?;
        let name = entry.name().map_err(zip_error)?.into_owned();
        if entry.is_dir() || name == MANIFEST {
            continue;
        }
        let path = target.join(entry_path(&name)?);
        let mut file = File::create_new(path)?;
        // Reading to the end also checks the entry's checksum.
        std::io::copy(&mut entry, &mut file)?;
        file.sync_all()?;
    }
    Ok(())
}

/// Backups hold one database and a flat media folder. Refuse anything else, so
/// a crafted ZIP cannot write elsewhere.
fn entry_path(name: &str) -> AppResult<PathBuf> {
    if name == DB {
        return Ok(PathBuf::from(DB));
    }
    if let Some(file) = name.strip_prefix("storage/") {
        let mut parts = Path::new(file).components();
        let plain = matches!(parts.next(), Some(Component::Normal(part)) if part == file)
            && parts.next().is_none();
        if plain && !file.contains(['/', '\\', ':']) {
            return Ok(Path::new(STORAGE).join(file));
        }
    }
    Err(AppError::BadRequest(format!(
        "This backup contains an unexpected file: {name}"
    )))
}

async fn check_database(path: &Path) -> AppResult<()> {
    let damaged = || AppError::BadRequest("The database in this backup is damaged.".into());
    if !path.is_file() {
        return Err(damaged());
    }
    let mut db = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .connect()
        .await
        .map_err(|_| damaged())?;
    let health: String = sqlx::query_scalar("PRAGMA quick_check(1)")
        .fetch_one(&mut db)
        .await
        .map_err(|_| damaged())?;
    let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
        .fetch_one(&mut db)
        .await
        .map_err(|_| damaged())?;
    sqlx::Connection::close(db).await?;
    if health != "ok" {
        return Err(damaged());
    }
    if version > LATEST_SCHEMA_VERSION {
        return Err(AppError::BadRequest(
            "This backup was made by a newer imgimg. Update the app first.".into(),
        ));
    }
    Ok(())
}

/// Swap in a prepared restore. Call before opening the database.
///
/// Safe to repeat after a crash part-way. If a move fails, the old library is
/// put back and the outcome says so; an error means neither library is in place,
/// and the app must not start and create an empty one.
pub fn apply_pending_restore(data_dir: &Path) -> AppResult<Option<RestoreOutcome>> {
    let pending = data_dir.join(PENDING_DIR);
    let Ok(kept_name) = fs::read_to_string(pending.join(READY)) else {
        // Never finished unpacking.
        let _ = remove_dir_if_present(&pending);
        return Ok(None);
    };
    let kept = data_dir.join(&kept_name);

    if let Err(error) = swap_in(data_dir, &pending, &kept) {
        log::error!("Restore failed, putting the previous library back: {error}");
        put_back(data_dir, &pending, &kept)?;
        let _ = remove_dir_if_present(&pending);
        return Ok(Some(RestoreOutcome {
            restored: false,
            detail: error.to_string(),
        }));
    }
    if let Err(error) = remove_dir_if_present(&pending) {
        log::warn!("Could not remove {}: {error}", pending.display());
    }
    log::info!(
        "Restored library; the previous one is in {}",
        kept.display()
    );
    Ok(Some(RestoreOutcome {
        restored: true,
        detail: kept.display().to_string(),
    }))
}

fn swap_in(data_dir: &Path, pending: &Path, kept: &Path) -> std::io::Result<()> {
    fs::create_dir_all(kept)?;
    if pending.join(DB).exists() {
        // SQLite's side files belong to the old database.
        for name in ["imgimg.db-wal", "imgimg.db-shm"] {
            move_if_present(&data_dir.join(name), &kept.join(name))?;
        }
    }
    for (name, current) in [(DB, db_path(data_dir)), (STORAGE, storage_path(data_dir))] {
        // Already in place if an earlier attempt was cut short.
        if pending.join(name).exists() {
            move_if_present(&current, &kept.join(name))?;
            fs::rename(pending.join(name), &current)?;
        }
    }
    Ok(())
}

fn put_back(data_dir: &Path, pending: &Path, kept: &Path) -> std::io::Result<()> {
    for name in [DB, STORAGE, "imgimg.db-wal", "imgimg.db-shm"] {
        if kept.join(name).exists() {
            move_if_present(&data_dir.join(name), &pending.join(name))?;
            fs::rename(kept.join(name), data_dir.join(name))?;
        }
    }
    let _ = fs::remove_dir(kept);
    Ok(())
}

/// Move without ever replacing something that is already there.
fn move_if_present(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.exists() {
        return Ok(());
    }
    if to.exists() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("{} already exists", to.display()),
        ));
    }
    fs::rename(from, to)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::run_migrations;
    use sqlx::sqlite::SqlitePoolOptions;

    struct Library {
        dir: PathBuf,
        pool: SqlitePool,
    }

    impl Drop for Library {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    async fn open(dir: &Path) -> SqlitePool {
        let options = SqliteConnectOptions::new()
            .filename(db_path(dir))
            .create_if_missing(true);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        run_migrations(&pool, None).await.unwrap();
        pool
    }

    async fn library(marker: &str) -> Library {
        let dir = std::env::temp_dir().join(format!("imgimg-backup-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join(STORAGE)).unwrap();
        fs::write(dir.join(STORAGE).join(format!("{marker}.png")), marker).unwrap();
        let pool = open(&dir).await;
        set_marker(&pool, marker).await;
        Library { dir, pool }
    }

    async fn set_marker(pool: &SqlitePool, marker: &str) {
        sqlx::query("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('marker', ?)")
            .bind(marker)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn marker(pool: &SqlitePool) -> String {
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'marker'")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn back_up(library: &Library) -> PathBuf {
        let zip = library.dir.join("backup.zip");
        let storage = library.dir.join(STORAGE);
        create_backup(&library.pool, &library.dir, &storage, zip.clone())
            .await
            .unwrap();
        zip
    }

    fn zip_with(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    fn manifest(schema_version: i64) -> Vec<u8> {
        serde_json::to_vec(&Manifest {
            format: FORMAT,
            app_version: "9.9.9".into(),
            schema_version,
            created_at: now_iso(),
        })
        .unwrap()
    }

    #[tokio::test]
    async fn restores_a_backup_and_keeps_the_library_it_replaces() {
        let old = library("old").await;
        fs::write(old.dir.join(STORAGE).join("half.part"), "x").unwrap();
        let zip = back_up(&old).await;
        assert!(!fs::read_dir(&old.dir).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("backup-")));

        let new = library("new").await;
        prepare_restore(&new.pool, &new.dir, zip).await.unwrap();
        // Nothing changes until the next start.
        assert_eq!(marker(&new.pool).await, "new");
        new.pool.close().await;

        let outcome = apply_pending_restore(&new.dir).unwrap().unwrap();
        assert!(outcome.restored);
        let restored = open(&new.dir).await;
        assert_eq!(marker(&restored).await, "old");
        restored.close().await;
        assert!(new.dir.join("storage/old.png").exists());
        assert!(!new.dir.join("storage/new.png").exists());
        assert!(!new.dir.join("storage/half.part").exists());

        let kept = PathBuf::from(outcome.detail);
        assert!(kept.join("storage/new.png").exists());
        let kept_pool = open(&kept).await;
        assert_eq!(marker(&kept_pool).await, "new");
        kept_pool.close().await;
        assert!(apply_pending_restore(&new.dir).unwrap().is_none());
    }

    #[tokio::test]
    async fn finishes_a_swap_that_was_cut_short() {
        let old = library("old").await;
        let zip = back_up(&old).await;
        let new = library("new").await;
        prepare_restore(&new.pool, &new.dir, zip).await.unwrap();
        new.pool.close().await;

        // As if the app died after moving only the old database away.
        let pending = new.dir.join(PENDING_DIR);
        let kept = new
            .dir
            .join(fs::read_to_string(pending.join(READY)).unwrap());
        fs::create_dir_all(&kept).unwrap();
        fs::rename(db_path(&new.dir), kept.join(DB)).unwrap();

        assert!(apply_pending_restore(&new.dir).unwrap().unwrap().restored);
        let restored = open(&new.dir).await;
        assert_eq!(marker(&restored).await, "old");
        restored.close().await;
        assert!(kept.join(DB).exists() && kept.join("storage/new.png").exists());
    }

    #[tokio::test]
    async fn puts_the_library_back_when_a_move_fails() {
        let old = library("old").await;
        let zip = back_up(&old).await;
        let new = library("new").await;
        prepare_restore(&new.pool, &new.dir, zip).await.unwrap();
        new.pool.close().await;
        let pending = new.dir.join(PENDING_DIR);
        // A file where the library folder should go makes the first step fail.
        let kept = new
            .dir
            .join(fs::read_to_string(pending.join(READY)).unwrap());
        fs::write(&kept, "in the way").unwrap();

        let outcome = apply_pending_restore(&new.dir).unwrap().unwrap();
        assert!(!outcome.restored);
        let pool = open(&new.dir).await;
        assert_eq!(marker(&pool).await, "new");
        pool.close().await;
        assert!(new.dir.join("storage/new.png").exists());
        assert!(!pending.exists());
    }

    #[tokio::test]
    async fn put_back_undoes_a_partial_swap() {
        let old = library("old").await;
        let zip = back_up(&old).await;
        let new = library("new").await;
        prepare_restore(&new.pool, &new.dir, zip).await.unwrap();
        new.pool.close().await;
        let (pending, kept) = (new.dir.join(PENDING_DIR), new.dir.join("kept"));
        fs::create_dir_all(&kept).unwrap();
        fs::rename(db_path(&new.dir), kept.join(DB)).unwrap();
        fs::rename(pending.join(DB), db_path(&new.dir)).unwrap();
        fs::rename(new.dir.join(STORAGE), kept.join(STORAGE)).unwrap();

        put_back(&new.dir, &pending, &kept).unwrap();
        let pool = open(&new.dir).await;
        assert_eq!(marker(&pool).await, "new");
        pool.close().await;
        assert!(new.dir.join("storage/new.png").exists());
        assert!(!kept.exists());
    }

    #[tokio::test]
    async fn refuses_files_that_are_not_usable_backups() {
        let library = library("mine").await;
        let zip = library.dir.join("bad.zip");
        let current = manifest(LATEST_SCHEMA_VERSION);
        let newer = manifest(LATEST_SCHEMA_VERSION + 1);
        let cases: [(&[(&str, &[u8])], &str); 5] = [
            (&[("photo.png", b"x")], "not an imgimg backup"),
            (&[(MANIFEST, &newer)], "newer imgimg"),
            (&[(MANIFEST, &current)], "damaged"),
            (&[(MANIFEST, &current), (DB, b"not sqlite")], "damaged"),
            (
                &[(MANIFEST, &current), ("storage/../../evil", b"x")],
                "unexpected file",
            ),
        ];
        for (entries, expected) in cases {
            zip_with(&zip, entries);
            let error = prepare_restore(&library.pool, &library.dir, zip.clone())
                .await
                .unwrap_err()
                .to_string();
            assert!(error.contains(expected), "{error}");
            assert!(!library.dir.join(PENDING_DIR).exists());
        }
        fs::write(&zip, "not a zip").unwrap();
        assert!(prepare_restore(&library.pool, &library.dir, zip)
            .await
            .is_err());
    }

    #[test]
    fn only_accepts_plain_media_names() {
        assert!(entry_path("storage/gen_1.png").is_ok());
        for name in [
            "storage/",
            "storage/..",
            "storage/a/b.png",
            "storage/a\\b.png",
            "storage/C:x",
            "/etc/passwd",
            "config.json",
        ] {
            assert!(entry_path(name).is_err(), "{name}");
        }
    }
}
