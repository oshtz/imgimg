use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const DEFAULT_PORT: u16 = 47821;
const FILE_NAME: &str = "mcp.json";
const MIN_TOKEN_LEN: usize = 32;

/// What the server needs to run, and what a client needs to connect. Lives in
/// `<data dir>/mcp.json`, readable only by the user, so the CLI can find it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub token: String,
}

fn default_port() -> u16 {
    DEFAULT_PORT
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
            token: new_token(),
        }
    }
}

/// A fresh bearer token: 64 hex characters from two random UUIDs (244 random bits).
pub fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Ports below 1024 need elevated rights and are never appropriate here.
pub fn validate_port(port: u16) -> AppResult<u16> {
    if port < 1024 {
        return Err(AppError::BadRequest(
            "Choose a port between 1024 and 65535".into(),
        ));
    }
    Ok(port)
}

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE_NAME)
}

/// Load the settings, falling back to "off, with a new token" when the file
/// is missing or unusable. A weak or missing token is replaced.
pub fn load(data_dir: &Path) -> McpSettings {
    let mut settings = std::fs::read_to_string(settings_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<McpSettings>(&raw).ok())
        .unwrap_or_default();
    if settings.token.len() < MIN_TOKEN_LEN || !settings.token.is_ascii() {
        settings.token = new_token();
    }
    if validate_port(settings.port).is_err() {
        settings.port = DEFAULT_PORT;
    }
    settings
}

/// Write the settings so only the current user can read them.
pub fn save(data_dir: &Path, settings: &McpSettings) -> AppResult<()> {
    let path = settings_path(data_dir);
    let temp = data_dir.join(format!("{FILE_NAME}.tmp"));
    let json = serde_json::to_string_pretty(settings)?;
    write_private(&temp, json.as_bytes())?;
    std::fs::rename(&temp, &path)?;
    Ok(())
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    // Remove any stale temp file first: `mode` only applies when creating.
    let _ = std::fs::remove_file(path);
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    // On Windows the app data folder is already private to the user account.
    std::fs::write(path, bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("imgimg-mcp-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tokens_are_long_random_and_distinct() {
        let a = new_token();
        let b = new_token();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn missing_file_means_disabled_with_a_token() {
        let dir = temp_dir("missing");
        let settings = load(&dir);
        assert!(!settings.enabled);
        assert_eq!(settings.port, DEFAULT_PORT);
        assert_eq!(settings.token.len(), 64);
        // Loading does not create the file.
        assert!(!settings_path(&dir).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn settings_round_trip() {
        let dir = temp_dir("roundtrip");
        let settings = McpSettings {
            enabled: true,
            port: 50123,
            token: new_token(),
        };
        save(&dir, &settings).unwrap();
        assert_eq!(load(&dir), settings);
        // Saving again over an existing file works.
        save(&dir, &settings).unwrap();
        assert_eq!(load(&dir), settings);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn settings_file_is_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("perms");
        save(&dir, &McpSettings::default()).unwrap();
        let mode = std::fs::metadata(settings_path(&dir))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn weak_tokens_and_bad_ports_are_replaced() {
        let dir = temp_dir("weak");
        std::fs::write(
            settings_path(&dir),
            r#"{"enabled":true,"port":80,"token":"short"}"#,
        )
        .unwrap();
        let settings = load(&dir);
        assert!(settings.enabled);
        assert_eq!(settings.port, DEFAULT_PORT);
        assert_eq!(settings.token.len(), 64);

        std::fs::write(settings_path(&dir), "not json").unwrap();
        assert!(!load(&dir).enabled);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn privileged_ports_are_refused() {
        assert!(validate_port(80).is_err());
        assert!(validate_port(1023).is_err());
        assert_eq!(validate_port(1024).unwrap(), 1024);
        assert_eq!(validate_port(65535).unwrap(), 65535);
    }
}
