use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::error::{AgentError, Result};

const DEFAULT_HEARTBEAT_INTERVAL_SECONDS: u64 = 20;
const DEFAULT_REQUEST_TIMEOUT_SECONDS: u64 = 10;
const DEFAULT_AUDIO_BITRATE_BPS: u32 = 112_000;
const MIN_AUDIO_BITRATE_BPS: u32 = 96_000;
const MAX_AUDIO_BITRATE_BPS: u32 = 128_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentConfig {
    pub server_url: String,
    pub heartbeat_interval_seconds: u64,
    pub request_timeout_seconds: u64,
    pub audio_bitrate_bps: u32,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            server_url: String::new(),
            heartbeat_interval_seconds: DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
            request_timeout_seconds: DEFAULT_REQUEST_TIMEOUT_SECONDS,
            audio_bitrate_bps: DEFAULT_AUDIO_BITRATE_BPS,
        }
    }
}

impl AgentConfig {
    pub fn new(server_url: &str) -> Result<Self> {
        Self::new_with_server_url_policy(server_url, false)
    }

    pub fn new_with_server_url_policy(
        server_url: &str,
        allow_insecure_remote_http_dev: bool,
    ) -> Result<Self> {
        let server_url =
            validate_server_url_with_policy(server_url, allow_insecure_remote_http_dev)?;
        Ok(Self {
            server_url,
            ..Self::default()
        })
    }

    pub fn load() -> Result<Self> {
        let path = config_path()?;
        let contents = match fs::read_to_string(path) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(AgentError::Configuration(
                    "No existe la configuración; ejecuta `jremote-agent enroll`.",
                ));
            }
            Err(error) => return Err(AgentError::ConfigurationIo(error)),
        };
        let config: Self =
            toml::from_str(&contents).map_err(|_| AgentError::ConfigurationFormat)?;
        config.validate()?;
        Ok(config)
    }

    pub fn load_with_server_url(server_url: &str) -> Result<Self> {
        Self::load_with_server_url_policy(server_url, false)
    }

    pub fn load_with_server_url_policy(
        server_url: &str,
        allow_insecure_remote_http_dev: bool,
    ) -> Result<Self> {
        let path = config_path()?;
        let contents = match fs::read_to_string(path) {
            Ok(contents) => Some(contents),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(AgentError::ConfigurationIo(error)),
        };
        let mut config = match contents {
            Some(contents) => {
                toml::from_str(&contents).map_err(|_| AgentError::ConfigurationFormat)?
            }
            None => Self::default(),
        };
        config.server_url =
            validate_server_url_with_policy(server_url, allow_insecure_remote_http_dev)?;
        config.validate_with_policy(allow_insecure_remote_http_dev)?;
        Ok(config)
    }

    pub fn save(&self) -> Result<()> {
        self.validate()?;
        let path = config_path()?;
        let parent = path.parent().ok_or(AgentError::Configuration(
            "No se pudo resolver el directorio de configuración.",
        ))?;
        fs::create_dir_all(parent).map_err(AgentError::ConfigurationIo)?;
        set_private_directory_permissions(parent)?;

        let contents = toml::to_string(self).map_err(|_| AgentError::ConfigurationFormat)?;
        let mut options = OpenOptions::new();
        options.create(true).truncate(true).write(true);
        set_private_file_mode(&mut options);
        let mut file = options.open(&path).map_err(AgentError::ConfigurationIo)?;
        file.write_all(contents.as_bytes())
            .map_err(AgentError::ConfigurationIo)?;
        file.sync_all().map_err(AgentError::ConfigurationIo)?;
        set_private_file_permissions(&path)?;
        Ok(())
    }

    fn validate(&self) -> Result<()> {
        self.validate_with_policy(false)
    }

    fn validate_with_policy(&self, allow_insecure_remote_http_dev: bool) -> Result<()> {
        validate_server_url_with_policy(&self.server_url, allow_insecure_remote_http_dev)?;
        if self.heartbeat_interval_seconds == 0 || self.request_timeout_seconds == 0 {
            return Err(AgentError::Configuration(
                "Los intervalos de heartbeat y timeout deben ser mayores que cero.",
            ));
        }
        if !(MIN_AUDIO_BITRATE_BPS..=MAX_AUDIO_BITRATE_BPS).contains(&self.audio_bitrate_bps) {
            return Err(AgentError::Configuration(
                "El bitrate de audio debe estar entre 96000 y 128000 bps.",
            ));
        }
        Ok(())
    }
}

pub fn validate_server_url(value: &str) -> Result<String> {
    validate_server_url_with_policy(value, false)
}

pub fn validate_server_url_with_policy(
    value: &str,
    allow_insecure_remote_http_dev: bool,
) -> Result<String> {
    let mut url = Url::parse(value.trim())
        .map_err(|_| AgentError::Configuration("La URL del backend no es válida."))?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || (url.path() != "/" && !url.path().is_empty())
    {
        return Err(AgentError::Configuration(
            "Usa una URL base HTTP(S), sin credenciales, ruta, query ni fragmento.",
        ));
    }
    if url.scheme() == "http" && !is_loopback(&url) && !allow_insecure_remote_http_dev {
        return Err(AgentError::Configuration(
            "HTTP remoto requiere autorización explícita de desarrollo; usa HTTPS fuera de ese modo.",
        ));
    }
    url.set_path("/");
    Ok(url.to_string().trim_end_matches('/').to_owned())
}

pub fn is_loopback_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| is_loopback(&url))
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

pub fn user_config_dir() -> Result<PathBuf> {
    ProjectDirs::from("com", "JRemote", "Agent")
        .map(|dirs| dirs.config_dir().to_path_buf())
        .ok_or(AgentError::Configuration(
            "No se pudo resolver el directorio de configuración del usuario.",
        ))
}

fn config_path() -> Result<PathBuf> {
    Ok(user_config_dir()?.join("agent.toml"))
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .map_err(AgentError::ConfigurationIo)
}

#[cfg(not(unix))]
fn set_private_directory_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_private_file_mode(options: &mut OpenOptions) {
    use std::os::unix::fs::OpenOptionsExt;
    options.mode(0o600);
}

#[cfg(not(unix))]
fn set_private_file_mode(_options: &mut OpenOptions) {}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(AgentError::ConfigurationIo)
}

#[cfg(not(unix))]
fn set_private_file_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{AgentConfig, validate_server_url, validate_server_url_with_policy};
    use crate::error::AgentError;

    #[test]
    fn permits_https_backends_and_local_http() {
        assert_eq!(
            validate_server_url("https://remote.example/").unwrap(),
            "https://remote.example"
        );
        assert_eq!(
            validate_server_url("http://localhost:9011").unwrap(),
            "http://localhost:9011"
        );
    }

    #[test]
    fn rejects_plain_http_for_non_loopback_hosts() {
        assert!(matches!(
            validate_server_url("http://remote.example"),
            Err(AgentError::Configuration(_))
        ));
    }

    #[test]
    fn permits_remote_http_only_with_explicit_development_policy() {
        assert_eq!(
            validate_server_url_with_policy("http://192.168.1.100:9011", true).unwrap(),
            "http://192.168.1.100:9011"
        );
        assert!(validate_server_url_with_policy("http://192.168.1.100:9011", false).is_err());
        assert!(validate_server_url("http://192.168.1.100:9011").is_err());
    }

    #[test]
    fn rejects_urls_with_paths_or_embedded_credentials() {
        assert!(validate_server_url("https://remote.example/api").is_err());
        assert!(validate_server_url("https://user:pass@remote.example").is_err());
    }

    #[test]
    fn default_heartbeat_timing_is_configurable_and_validated() {
        let config = AgentConfig::new("https://remote.example").unwrap();
        assert_eq!(config.heartbeat_interval_seconds, 20);
        assert_eq!(config.request_timeout_seconds, 10);
        assert_eq!(config.audio_bitrate_bps, 112_000);
    }

    #[test]
    fn validates_configurable_audio_bitrate_range() {
        let mut config = AgentConfig::new("https://remote.example").unwrap();
        config.audio_bitrate_bps = 96_000;
        assert!(config.validate().is_ok());
        config.audio_bitrate_bps = 128_000;
        assert!(config.validate().is_ok());
        config.audio_bitrate_bps = 95_999;
        assert!(config.validate().is_err());
        config.audio_bitrate_bps = 128_001;
        assert!(config.validate().is_err());
    }
}
