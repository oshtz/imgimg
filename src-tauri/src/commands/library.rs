//! Library commands: favourites, tags, collections, spend and lineage.

use tauri::State;

use crate::db::models::{Generation, LibraryMeta};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::stores::generation_store;
use crate::stores::library_store::{self, Collection, ModelPrice, SpendSummary, TagCount};

#[tauri::command]
pub async fn set_generation_favorite(
    state: State<'_, AppState>,
    id: String,
    favorite: bool,
) -> AppResult<()> {
    library_store::set_favorite(&state.db, &id, favorite).await
}

#[tauri::command]
pub async fn set_generation_tags(
    state: State<'_, AppState>,
    id: String,
    tags: Vec<String>,
) -> AppResult<Vec<String>> {
    library_store::set_tags(&state.db, &id, &tags).await
}

#[tauri::command]
pub async fn list_library_tags(state: State<'_, AppState>) -> AppResult<Vec<TagCount>> {
    library_store::list_tags(&state.db).await
}

#[tauri::command]
pub async fn list_collections(state: State<'_, AppState>) -> AppResult<Vec<Collection>> {
    library_store::list_collections(&state.db).await
}

#[tauri::command]
pub async fn create_collection(state: State<'_, AppState>, name: String) -> AppResult<Collection> {
    library_store::create_collection(&state.db, &name).await
}

#[tauri::command]
pub async fn rename_collection(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> AppResult<()> {
    library_store::rename_collection(&state.db, &id, &name).await
}

#[tauri::command]
pub async fn delete_collection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    library_store::delete_collection(&state.db, &id).await
}

#[tauri::command]
pub async fn set_collection_membership(
    state: State<'_, AppState>,
    collection_id: String,
    generation_ids: Vec<String>,
    member: bool,
) -> AppResult<()> {
    library_store::set_collection_membership(&state.db, &collection_id, &generation_ids, member)
        .await
}

#[tauri::command]
pub async fn list_model_prices(state: State<'_, AppState>) -> AppResult<Vec<ModelPrice>> {
    library_store::list_model_prices(&state.db).await
}

#[tauri::command]
pub async fn set_model_price(
    state: State<'_, AppState>,
    model_key: String,
    usd_per_run: Option<f64>,
) -> AppResult<()> {
    library_store::set_model_price(&state.db, &model_key, usd_per_run).await
}

#[tauri::command]
pub async fn get_spend_summary(state: State<'_, AppState>) -> AppResult<SpendSummary> {
    library_store::spend_summary(&state.db, chrono::Utc::now()).await
}

/// Generations derived from the given one (edits, variations, tool runs).
#[tauri::command]
pub async fn list_generation_children(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Vec<Generation>> {
    let child_ids = library_store::list_children(&state.db, &id).await?;
    let mut children = Vec::with_capacity(child_ids.len());
    for child_id in child_ids {
        if let Some(generation) = generation_store::get(&state.db, &child_id).await? {
            children.push(generation);
        }
    }
    Ok(children)
}

/// Largest file `import_media` accepts, after decoding.
const MAX_IMPORT_BYTES: usize = 300 * 1024 * 1024;

/// Map an import's MIME type to the asset kind and file extension it is stored
/// under. Anything not listed is refused: imports end up in the storage
/// directory that the webview can read, so only inert media belongs there.
pub(crate) fn import_kind_for_mime(mime: &str) -> Option<(&'static str, &'static str)> {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    Some(match mime.as_str() {
        "image/png" => ("image", "png"),
        "image/jpeg" | "image/jpg" => ("image", "jpg"),
        "image/webp" => ("image", "webp"),
        "image/gif" => ("image", "gif"),
        "video/mp4" => ("video", "mp4"),
        "video/webm" => ("video", "webm"),
        "video/quicktime" => ("video", "mov"),
        "audio/mpeg" | "audio/mp3" => ("audio", "mp3"),
        "audio/wav" | "audio/x-wav" | "audio/wave" => ("audio", "wav"),
        "audio/ogg" => ("audio", "ogg"),
        "audio/flac" | "audio/x-flac" => ("audio", "flac"),
        "audio/mp4" | "audio/x-m4a" | "audio/aac" => ("audio", "m4a"),
        _ => return None,
    })
}

/// 3D file types the board can show, by file extension. Browsers have no
/// reliable MIME type for these, so the name decides and the bytes are checked.
const MESH_EXTENSIONS: [&str; 5] = ["glb", "gltf", "obj", "fbx", "stl"];

/// The asset kind and extension for a dropped 3D file, from its name.
pub(crate) fn import_kind_for_mesh_name(
    file_name: Option<&str>,
) -> Option<(&'static str, &'static str)> {
    let name = file_name?.trim();
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let (stem, ext) = base.rsplit_once('.')?;
    if stem.is_empty() {
        return None;
    }
    let ext = ext.to_ascii_lowercase();
    MESH_EXTENSIONS
        .iter()
        .find(|known| **known == ext)
        .map(|known| ("mesh", *known))
}

/// Whether the bytes plausibly are the 3D format the name claims. Like other
/// imports these files land where the webview can read them, so a file that is
/// really something else (a web page, a script) is turned away.
pub(crate) fn looks_like_mesh(ext: &str, bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(1024)];
    let head_text = String::from_utf8_lossy(head).to_ascii_lowercase();
    let markup = head_text.contains("<html")
        || head_text.contains("<script")
        || head_text.contains("<svg")
        || head_text.contains("<!doctype");
    match ext {
        "glb" => bytes.len() >= 12 && &bytes[..4] == b"glTF",
        "gltf" => serde_json::from_slice::<serde_json::Value>(bytes)
            .ok()
            .and_then(|value| value.get("asset").map(|asset| asset.is_object()))
            .unwrap_or(false),
        "fbx" => head.starts_with(b"Kaydara FBX Binary") || (!markup && head_text.contains("fbx")),
        // Binary STL has no signature: an 80-byte header, then a triangle count
        // that must agree with the file's length.
        "stl" => {
            if !markup && head_text.trim_start().starts_with("solid") {
                return true;
            }
            if bytes.len() < 84 {
                return false;
            }
            let count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
            count
                .checked_mul(50)
                .and_then(|size| size.checked_add(84))
                .is_some_and(|expected| expected == bytes.len())
        }
        // OBJ is plain text made of short keyword lines; it needs at least one vertex.
        "obj" => {
            !markup
                && String::from_utf8_lossy(bytes)
                    .lines()
                    .any(|line| line.trim_start().starts_with("v "))
        }
        _ => false,
    }
}

/// A short, single-line label for an imported file, safe to show as a prompt.
pub(crate) fn import_label(file_name: Option<&str>) -> String {
    let raw = file_name.unwrap_or("").trim();
    // Keep only the final path component and drop control characters.
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control()).take(120).collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "Imported file".to_string()
    } else {
        clean.to_string()
    }
}

/// Store a dropped or pasted image, video, audio or 3D file in the library so
/// it survives restarts and can be used like any generated asset.
#[tauri::command]
pub async fn import_media(
    state: State<'_, AppState>,
    data_url: String,
    file_name: Option<String>,
) -> AppResult<Generation> {
    let (bytes, mime) = crate::providers::common::parse_data_url(&data_url)?;
    if bytes.is_empty() {
        return Err(AppError::BadRequest("The file is empty.".into()));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(AppError::BadRequest(
            "The file is too large to import (limit 300 MB).".into(),
        ));
    }
    let (kind, ext) = import_kind_for_mime(&mime)
        .or_else(|| import_kind_for_mesh_name(file_name.as_deref()))
        .ok_or_else(|| {
            AppError::BadRequest(format!("Files of type '{mime}' cannot be imported."))
        })?;
    if kind == "mesh" && !looks_like_mesh(ext, &bytes) {
        return Err(AppError::BadRequest(format!(
            "This does not look like a .{ext} 3D file."
        )));
    }

    // Image dimensions are cheap to read from the header; other kinds report
    // theirs once the canvas has loaded them.
    let (width, height) = if kind == "image" {
        image::ImageReader::new(std::io::Cursor::new(&bytes))
            .with_guessed_format()
            .ok()
            .and_then(|reader| reader.into_dimensions().ok())
            .map(|(w, h)| (Some(i64::from(w)), Some(i64::from(h))))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };

    let id = crate::utils::ids::new_id("gen");
    let now = crate::utils::time::now_iso();
    let generation = Generation {
        id: id.clone(),
        user_id: "local-user".into(),
        model_id: String::new(),
        prompt: import_label(file_name.as_deref()),
        seed: 0,
        workflow_used: "import".into(),
        status: "succeeded".into(),
        created_at: now.clone(),
        updated_at: now,
        job_id: None,
        error: None,
        assets: vec![],
        batch_size: Some(1),
        width,
        height,
        image_input_url: None,
        workflow_params: None,
        library: LibraryMeta::default(),
    };
    generation_store::create(&state.db, &generation).await?;

    let stored = async {
        let asset = state
            .storage
            .write_binary_asset(&id, kind, Some(0), &format!("import.{ext}"), &bytes)
            .await?;
        generation_store::upsert_asset(&state.db, &id, &asset).await
    }
    .await;
    if let Err(err) = stored {
        // Do not leave a "succeeded" generation with no file behind.
        let _ = state.storage.delete_generation_assets(&id).await;
        let _ = generation_store::delete(&state.db, &id).await;
        return Err(err);
    }

    generation_store::get(&state.db, &id)
        .await?
        .ok_or_else(|| AppError::Internal("Imported file could not be read back.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_kind_accepts_known_media_and_rejects_the_rest() {
        assert_eq!(import_kind_for_mime("image/png"), Some(("image", "png")));
        assert_eq!(import_kind_for_mime("IMAGE/JPEG"), Some(("image", "jpg")));
        assert_eq!(
            import_kind_for_mime("video/mp4; codecs=avc1"),
            Some(("video", "mp4"))
        );
        assert_eq!(import_kind_for_mime("audio/x-wav"), Some(("audio", "wav")));
        assert_eq!(import_kind_for_mime("image/svg+xml"), None);
        assert_eq!(import_kind_for_mime("text/html"), None);
        assert_eq!(import_kind_for_mime("application/octet-stream"), None);
        assert_eq!(import_kind_for_mime(""), None);
    }

    #[test]
    fn mesh_files_are_recognised_by_name_only() {
        assert_eq!(
            import_kind_for_mesh_name(Some("Chair.GLB")),
            Some(("mesh", "glb"))
        );
        assert_eq!(
            import_kind_for_mesh_name(Some("/Users/me/models/robot.v2.fbx")),
            Some(("mesh", "fbx"))
        );
        assert_eq!(
            import_kind_for_mesh_name(Some("C:\\m\\part.stl")),
            Some(("mesh", "stl"))
        );
        assert_eq!(
            import_kind_for_mesh_name(Some("scene.gltf")),
            Some(("mesh", "gltf"))
        );
        assert_eq!(
            import_kind_for_mesh_name(Some("thing.obj")),
            Some(("mesh", "obj"))
        );
        assert_eq!(import_kind_for_mesh_name(Some("page.html")), None);
        assert_eq!(import_kind_for_mesh_name(Some("scene.blend")), None);
        assert_eq!(import_kind_for_mesh_name(Some(".glb")), None);
        assert_eq!(import_kind_for_mesh_name(Some("glb")), None);
        assert_eq!(import_kind_for_mesh_name(None), None);
    }

    #[test]
    fn mesh_bytes_must_match_the_format_the_name_claims() {
        let mut glb = b"glTF".to_vec();
        glb.extend_from_slice(&[2, 0, 0, 0, 12, 0, 0, 0]);
        assert!(looks_like_mesh("glb", &glb));
        assert!(!looks_like_mesh(
            "glb",
            b"<html><script>alert(1)</script></html>"
        ));
        assert!(!looks_like_mesh("glb", b"glT"));

        assert!(looks_like_mesh("gltf", br#"{"asset":{"version":"2.0"}}"#));
        assert!(!looks_like_mesh("gltf", br#"{"hello":1}"#));
        assert!(!looks_like_mesh("gltf", b"<html></html>"));

        assert!(looks_like_mesh(
            "obj",
            b"# cube\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
        ));
        assert!(!looks_like_mesh(
            "obj",
            b"<html><body>v 1 2 3</body></html>"
        ));
        assert!(!looks_like_mesh("obj", b"just some words"));

        assert!(looks_like_mesh("stl", b"solid part\nendsolid part\n"));
        let mut stl = vec![0u8; 80];
        stl.extend_from_slice(&1u32.to_le_bytes());
        stl.extend_from_slice(&[0u8; 50]);
        assert!(looks_like_mesh("stl", &stl));
        stl.push(0);
        assert!(!looks_like_mesh("stl", &stl));
        assert!(!looks_like_mesh(
            "stl",
            b"<!doctype html><script>solid</script>"
        ));

        assert!(looks_like_mesh("fbx", b"Kaydara FBX Binary  \0\x1a\0"));
        assert!(looks_like_mesh("fbx", b"; FBX 7.4.0 project file\n"));
        assert!(!looks_like_mesh("fbx", b"<html>fbx</html>"));

        assert!(!looks_like_mesh("exe", b"MZ"));
    }

    #[test]
    fn import_label_keeps_only_a_clean_file_name() {
        assert_eq!(import_label(Some("photo.png")), "photo.png");
        assert_eq!(
            import_label(Some("/Users/me/Pictures/photo.png")),
            "photo.png"
        );
        assert_eq!(import_label(Some("C:\\Users\\me\\photo.png")), "photo.png");
        assert_eq!(import_label(Some("a\nb\u{7}.png")), "ab.png");
        assert_eq!(import_label(Some("   ")), "Imported file");
        assert_eq!(import_label(None), "Imported file");
        assert_eq!(import_label(Some(&"x".repeat(500))).chars().count(), 120);
    }
}
