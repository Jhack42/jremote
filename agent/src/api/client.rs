use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{
    config::AgentConfig,
    error::{AgentError, Result},
    heartbeat::HeartbeatStatus,
};

const HEARTBEAT_PATH: &str = "api/jremote/agent/heartbeat";
const PENDING_SESSIONS_PATH: &str = "api/jremote/agent/sessions/pending";

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("Fallo de red o timeout al contactar con el backend.")]
    Transport,
    #[error("El backend rechazó la solicitud con HTTP {0}.")]
    Status(u16),
    #[error("El backend rechazó la credencial (HTTP {0}); no se reintentará.")]
    CredentialRejected(u16),
    #[error("El backend devolvió una respuesta inválida.")]
    InvalidResponse,
}

impl ApiError {
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::Transport => true,
            Self::Status(status) => *status == 429 || *status >= 500,
            Self::CredentialRejected(_) => false,
            Self::InvalidResponse => false,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatRequest {
    status: HeartbeatStatus,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatResponse {
    success: bool,
    device_public_id: String,
    status: String,
    last_seen_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSession {
    pub public_id: String,
}

#[derive(Clone)]
pub struct ApiClient {
    client: Client,
    server_url: Url,
    heartbeat_url: Url,
    pending_sessions_url: Url,
}

impl ApiClient {
    pub fn new(config: &AgentConfig) -> Result<Self> {
        let base_url = Url::parse(&config.server_url)
            .map_err(|_| AgentError::Configuration("La URL del backend no es válida."))?;
        let heartbeat_url = base_url
            .join(HEARTBEAT_PATH)
            .map_err(|_| AgentError::Configuration("No se pudo construir la URL de heartbeat."))?;
        let pending_sessions_url = base_url.join(PENDING_SESSIONS_PATH).map_err(|_| {
            AgentError::Configuration("No se pudo construir la URL de sesiones remotas.")
        })?;
        let client = Client::builder()
            .timeout(Duration::from_secs(config.request_timeout_seconds))
            .user_agent(concat!("jremote-agent/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| AgentError::Configuration("No se pudo inicializar el cliente HTTP."))?;
        Ok(Self {
            client,
            server_url: base_url,
            heartbeat_url,
            pending_sessions_url,
        })
    }

    pub fn signaling_url(&self, session_id: &str, role: &str) -> Result<Url> {
        if !is_uuid(session_id) || role != "agent" {
            return Err(AgentError::Configuration(
                "Identificador o rol de señalización no válido.",
            ));
        }
        let mut url = self
            .server_url
            .join(&format!("api/jremote/signaling/{session_id}/{role}"))
            .map_err(|_| {
                AgentError::Configuration("No se pudo construir la URL de señalización.")
            })?;
        let scheme = match url.scheme() {
            "https" => "wss",
            "http" => "ws",
            _ => {
                return Err(AgentError::Configuration(
                    "El esquema del backend no es válido para WebSocket.",
                ));
            }
        };
        url.set_scheme(scheme)
            .map_err(|_| AgentError::Configuration("No se pudo configurar WebSocket seguro."))?;
        Ok(url)
    }

    pub async fn pending_sessions(&self, token: &str) -> Result<Vec<PendingSession>> {
        let response = self
            .client
            .get(self.pending_sessions_url.clone())
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| ApiError::Transport)?;

        let status = response.status();
        if !status.is_success() {
            if status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                return Err(ApiError::CredentialRejected(status.as_u16()).into());
            }
            return Err(ApiError::Status(status.as_u16()).into());
        }

        response
            .json()
            .await
            .map_err(|_| ApiError::InvalidResponse.into())
    }

    pub async fn heartbeat(&self, token: &str, status: HeartbeatStatus) -> Result<String> {
        let response = self
            .client
            .post(self.heartbeat_url.clone())
            .bearer_auth(token)
            .json(&HeartbeatRequest { status })
            .send()
            .await
            .map_err(|_| ApiError::Transport)?;

        let status_code = response.status();
        if !status_code.is_success() {
            if status_code == reqwest::StatusCode::UNAUTHORIZED
                || status_code == reqwest::StatusCode::FORBIDDEN
            {
                return Err(ApiError::CredentialRejected(status_code.as_u16()).into());
            }
            return Err(ApiError::Status(status_code.as_u16()).into());
        }

        let response: HeartbeatResponse = response
            .json()
            .await
            .map_err(|_| ApiError::InvalidResponse)?;
        let expected_status = status.as_str();
        if !response.success
            || !is_uuid(&response.device_public_id)
            || response.status != expected_status
            || response.last_seen_at.is_empty()
        {
            return Err(ApiError::InvalidResponse.into());
        }
        Ok(response.device_public_id)
    }
}

fn is_uuid(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    parts.len() == 5
        && [8, 4, 4, 4, 12].iter().zip(parts).all(|(expected, part)| {
            part.len() == *expected && part.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}
