use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use serde::de::DeserializeOwned;

use crate::db::models::Asset;
use crate::error::{AppError, AppResult};
use crate::services::storage::LocalStorage;

pub const MAX_PROVIDER_ASSET_BYTES: u64 = 512 * 1024 * 1024;

// ── HTTP Helpers ──

/// Perform an HTTP GET and deserialize JSON response.
pub async fn get_json<T: DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    headers: Option<HeaderMap>,
    timeout_ms: u64,
) -> AppResult<T> {
    let mut req = client.get(url);
    if let Some(h) = headers {
        req = req.headers(h);
    }
    if timeout_ms > 0 {
        req = req.timeout(Duration::from_millis(timeout_ms));
    }
    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::ProviderError(format!(
            "HTTP {status} from {url}: {body}"
        )));
    }
    let data = resp.json::<T>().await?;
    Ok(data)
}

/// Perform an HTTP POST with JSON body and deserialize response.
pub async fn post_json<T: DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    headers: Option<HeaderMap>,
    body: &serde_json::Value,
    timeout_ms: u64,
) -> AppResult<T> {
    let mut req = client.post(url).json(body);
    if let Some(h) = headers {
        req = req.headers(h);
    }
    if timeout_ms > 0 {
        req = req.timeout(Duration::from_millis(timeout_ms));
    }
    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let body_text = resp.text().await.unwrap_or_default();
        return Err(AppError::ProviderError(format!(
            "HTTP {status} from POST {url}: {body_text}"
        )));
    }
    let data = resp.json::<T>().await?;
    Ok(data)
}

/// Download raw bytes from a URL with optional auth headers.
pub async fn download_bytes(
    client: &reqwest::Client,
    url: &str,
    headers: Option<HeaderMap>,
    timeout_ms: u64,
) -> AppResult<(Vec<u8>, String)> {
    let mut req = client.get(url);
    if let Some(h) = headers {
        req = req.headers(h);
    }
    if timeout_ms > 0 {
        req = req.timeout(Duration::from_millis(timeout_ms));
    }
    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::ProviderError(format!(
            "HTTP {status} downloading {url}: {body}"
        )));
    }
    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    if resp
        .content_length()
        .is_some_and(|length| length > MAX_PROVIDER_ASSET_BYTES)
    {
        return Err(AppError::ProviderError(format!(
            "Download exceeds the {} MiB limit",
            MAX_PROVIDER_ASSET_BYTES / (1024 * 1024)
        )));
    }
    use futures::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if bytes.len().saturating_add(chunk.len()) as u64 > MAX_PROVIDER_ASSET_BYTES {
            return Err(AppError::ProviderError(format!(
                "Download exceeds the {} MiB limit",
                MAX_PROVIDER_ASSET_BYTES / (1024 * 1024)
            )));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, content_type))
}

pub async fn download_asset(
    client: &reqwest::Client,
    storage: &LocalStorage,
    url: &str,
    headers: Option<HeaderMap>,
    timeout_ms: u64,
    generation_id: &str,
    asset_type: &str,
    item_index: Option<i64>,
    filename: &str,
) -> AppResult<Asset> {
    let mut request = client.get(url);
    if let Some(headers) = headers {
        request = request.headers(headers);
    }
    if timeout_ms > 0 {
        request = request.timeout(Duration::from_millis(timeout_ms));
    }
    let response = request.send().await?;
    let status = response.status();
    // Temporary, so callers can tell it from a file that is gone.
    if status.is_server_error() {
        response.error_for_status_ref()?;
    }
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::ProviderError(format!(
            "HTTP {status} downloading {url}: {body}"
        )));
    }
    let from_header = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(extension_from_content_type)
        .unwrap_or("bin");
    let path = std::path::Path::new(filename);
    // Storage buckets often send a generic type ("application/octet-stream");
    // then the extension the caller worked out from the URL is the better guess.
    let extension = match path.extension().and_then(|value| value.to_str()) {
        Some(named) if from_header == "bin" && named != "bin" => named,
        _ => from_header,
    };
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("asset");
    let filename = format!("{stem}.{extension}");
    storage
        .write_response_asset(
            generation_id,
            asset_type,
            item_index,
            &filename,
            response,
            MAX_PROVIDER_ASSET_BYTES,
        )
        .await
}

// ── Data URL ──

/// Parse a data URL into (bytes, content_type).
/// Supports `data:<mime>;base64,<data>` format.
pub fn parse_data_url(data_url: &str) -> AppResult<(Vec<u8>, String)> {
    let stripped = data_url
        .strip_prefix("data:")
        .ok_or_else(|| AppError::BadRequest("Not a data URL".into()))?;

    let (mime, encoded) = stripped
        .split_once(";base64,")
        .ok_or_else(|| AppError::BadRequest("Data URL missing ;base64, marker".into()))?;

    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded)
        .map_err(|e| AppError::BadRequest(format!("Invalid base64 in data URL: {e}")))?;

    Ok((bytes, mime.to_string()))
}

/// Build a data URL from bytes and content type.
pub fn build_data_url(bytes: &[u8], content_type: &str) -> String {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{content_type};base64,{encoded}")
}

// ── Content Type / Extension ──

/// Infer MIME content type from a file extension.
pub fn infer_content_type(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "obj" => "model/obj",
        "stl" => "model/stl",
        "fbx" => "application/vnd.autodesk.fbx",
        _ => "application/octet-stream",
    }
}

/// File types the canvas can show as a 3D model.
pub const MESH_EXTENSIONS: &[&str] = &["glb", "gltf", "obj", "fbx", "stl"];

/// Asset type stored for 3D model output.
pub const MESH_ASSET_TYPE: &str = "mesh";

/// Lower-cased extension of a URL's path, ignoring query and fragment.
pub fn url_extension(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let name = path.rsplit('/').next().unwrap_or(path);
    let (stem, ext) = name.rsplit_once('.')?;
    if stem.is_empty() || ext.is_empty() {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

/// Every http(s) URL in a provider's output, in document order.
fn collect_output_urls(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(text) => {
            if text.starts_with("https://") || text.starts_with("http://") {
                out.push(text.clone());
            }
        }
        serde_json::Value::Array(items) => {
            items.iter().for_each(|item| collect_output_urls(item, out))
        }
        serde_json::Value::Object(map) => {
            map.values().for_each(|item| collect_output_urls(item, out))
        }
        _ => {}
    }
}

/// The file to keep from a provider's output. Outputs can be one URL, a list,
/// or an object holding several files (a 3D model often comes with preview
/// videos and point clouds): take the first URL with one of the `preferred`
/// extensions, otherwise the first URL there is.
pub fn pick_output_url(output: &serde_json::Value, preferred: &[&str]) -> Option<String> {
    let mut urls = Vec::new();
    collect_output_urls(output, &mut urls);
    urls.iter()
        .find(|url| url_extension(url).is_some_and(|ext| preferred.contains(&ext.as_str())))
        .or_else(|| urls.first())
        .cloned()
}

/// Extensions to prefer when picking the output file for an asset type.
pub fn preferred_output_extensions(asset_type: &str) -> &'static [&'static str] {
    if asset_type == MESH_ASSET_TYPE {
        MESH_EXTENSIONS
    } else {
        &[]
    }
}

/// File extension for a provider output URL. Unknown or missing extensions
/// fall back to what the asset type almost always is (3D providers send glb).
pub fn output_extension(url: &str, asset_type: &str) -> String {
    let content_type = infer_content_type(url_extension(url).as_deref().unwrap_or(""));
    match extension_from_content_type(content_type) {
        "bin" if asset_type == MESH_ASSET_TYPE => "glb".to_string(),
        ext => ext.to_string(),
    }
}

/// Infer file extension from a content type string.
pub fn extension_from_content_type(content_type: &str) -> &'static str {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or(content_type)
        .trim();
    match ct {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "audio/mpeg" => "mp3",
        "audio/wav" => "wav",
        "audio/ogg" => "ogg",
        "model/gltf-binary" => "glb",
        "model/gltf+json" => "gltf",
        "model/obj" => "obj",
        "model/stl" | "model/x.stl-binary" | "model/x.stl-ascii" | "application/sla" => "stl",
        "application/vnd.autodesk.fbx" => "fbx",
        _ => "bin",
    }
}

/// Detect image format from first few bytes (magic numbers).
pub fn detect_image_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 4 {
        return None;
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.starts_with(b"GIF8") {
        Some("gif")
    } else {
        None
    }
}

// ── Auth header builders ──

/// Build a Bearer auth header map.
/// Returns an error if the token contains characters that can't be sent in an HTTP header
/// (non-visible ASCII, control chars). The user sees "API token contains invalid characters"
/// instead of a panic when they paste a corrupted key.
pub fn bearer_headers(token: &str) -> AppResult<HeaderMap> {
    let mut headers = HeaderMap::new();
    let value = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| AppError::BadRequest("API token contains invalid characters".into()))?;
    headers.insert(reqwest::header::AUTHORIZATION, value);
    Ok(headers)
}

/// Build a Key auth header map (used by fal.ai). See `bearer_headers` for error semantics.
pub fn key_headers(api_key: &str) -> AppResult<HeaderMap> {
    let mut headers = HeaderMap::new();
    let value = HeaderValue::from_str(&format!("Key {api_key}"))
        .map_err(|_| AppError::BadRequest("API key contains invalid characters".into()))?;
    headers.insert(reqwest::header::AUTHORIZATION, value);
    Ok(headers)
}

// ── Polling helper ──

/// Poll a URL until a condition is met or timeout expires.
pub async fn poll_until<T, F>(
    client: &reqwest::Client,
    url: &str,
    headers: Option<HeaderMap>,
    timeout_ms: u64,
    poll_interval_ms: u64,
    check: F,
) -> AppResult<T>
where
    T: DeserializeOwned,
    F: Fn(&T) -> PollResult,
{
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);

    loop {
        let data: T = get_json(client, url, headers.clone(), timeout_ms).await?;

        match check(&data) {
            PollResult::Done => return Ok(data),
            PollResult::Failed(msg) => {
                return Err(AppError::ProviderError(msg));
            }
            PollResult::Continue => {}
        }

        if tokio::time::Instant::now() >= deadline {
            return Err(AppError::Timeout(format!(
                "Polling timed out after {timeout_ms}ms for {url}"
            )));
        }

        tokio::time::sleep(Duration::from_millis(poll_interval_ms)).await;
    }
}

pub enum PollResult {
    Done,
    Continue,
    Failed(String),
}

// ── Timestamp helper for unique filenames ──

/// Generate a timestamp suffix for unique filenames (milliseconds since epoch).
pub fn timestamp_suffix() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

#[cfg(test)]
mod output_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn url_extension_ignores_query_and_needs_a_name() {
        assert_eq!(
            url_extension("https://x.test/a/model.GLB?sig=1").as_deref(),
            Some("glb")
        );
        assert_eq!(
            url_extension("https://x.test/a/model.glb#frag").as_deref(),
            Some("glb")
        );
        assert_eq!(url_extension("https://x.test/a/file"), None);
        assert_eq!(url_extension("https://x.test/a/.hidden"), None);
    }

    #[test]
    fn picks_the_mesh_out_of_an_output_with_several_files() {
        let output = json!({
            "color_video": "https://r.test/preview.mp4",
            "gaussian_ply": "https://r.test/points.ply",
            "model_file": "https://r.test/model.glb",
            "seed": 4
        });
        assert_eq!(
            pick_output_url(&output, MESH_EXTENSIONS).as_deref(),
            Some("https://r.test/model.glb")
        );
        // Without a preference the first file wins, as before.
        assert_eq!(
            pick_output_url(&output, &[]).as_deref(),
            Some("https://r.test/preview.mp4")
        );
    }

    #[test]
    fn picks_from_strings_lists_and_nested_file_objects() {
        assert_eq!(
            pick_output_url(&json!("https://r.test/a.png"), &[]).as_deref(),
            Some("https://r.test/a.png")
        );
        assert_eq!(
            pick_output_url(
                &json!(["https://r.test/a.png", "https://r.test/b.png"]),
                &[]
            )
            .as_deref(),
            Some("https://r.test/a.png")
        );
        let fal = json!({ "model_mesh": { "url": "https://f.test/m.glb", "file_name": "m.glb" }, "seed": 1 });
        assert_eq!(
            pick_output_url(&fal, MESH_EXTENSIONS).as_deref(),
            Some("https://f.test/m.glb")
        );
        assert_eq!(
            pick_output_url(&json!({ "seed": 1, "note": "done" }), &[]),
            None
        );
    }

    #[test]
    fn mesh_output_gets_a_mesh_extension() {
        assert_eq!(
            output_extension("https://f.test/m.glb", MESH_ASSET_TYPE),
            "glb"
        );
        assert_eq!(
            output_extension("https://f.test/m.stl", MESH_ASSET_TYPE),
            "stl"
        );
        assert_eq!(
            output_extension("https://f.test/download", MESH_ASSET_TYPE),
            "glb"
        );
        assert_eq!(output_extension("https://f.test/download", "image"), "bin");
        assert_eq!(output_extension("https://f.test/a.png", "image"), "png");
        assert_eq!(extension_from_content_type("model/gltf-binary"), "glb");
        assert_eq!(preferred_output_extensions("image"), &[] as &[&str]);
    }
}
