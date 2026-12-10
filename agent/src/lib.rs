pub mod api;
#[cfg(target_os = "linux")]
pub(crate) mod audio;
pub mod auth;
pub mod capture;
pub mod config;
pub mod desktop_protocol;
pub mod device;
pub mod error;
pub mod heartbeat;
pub mod lan;
#[cfg(target_os = "linux")]
pub(crate) mod portal_access;
#[cfg(target_os = "linux")]
pub(crate) mod remote_input;
#[cfg(target_os = "windows")]
mod remote_input_windows;
#[cfg(target_os = "linux")]
mod session_state;
pub mod signaling;
pub mod system;
#[cfg(target_os = "linux")]
pub(crate) mod video;
pub mod wallpaper;
#[cfg(target_os = "windows")]
mod windows_audio;

use std::time::Duration;

use serde::Serialize;
use tokio::sync::{mpsc, watch};
use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::{
    api::ApiClient,
    config::AgentConfig,
    error::{AgentError, Result},
    heartbeat::HeartbeatStatus,
};

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum BackendConnectionState {
    Connecting,
    Online,
    Offline,
    ServerError,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum AgentAuthenticationState {
    Checking,
    Registered,
    EnrollmentRequired,
    AuthenticationRequired,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum DeviceRegistrationState {
    Unknown,
    Registered,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopBackendState {
    pub connection: BackendConnectionState,
    pub authentication: AgentAuthenticationState,
    pub device_registration: DeviceRegistrationState,
}

impl DesktopBackendState {
    pub(crate) fn connecting() -> Self {
        Self {
            connection: BackendConnectionState::Connecting,
            authentication: AgentAuthenticationState::Checking,
            device_registration: DeviceRegistrationState::Unknown,
        }
    }

    pub(crate) fn for_stored_credential(connection: BackendConnectionState) -> Self {
        Self {
            connection,
            authentication: AgentAuthenticationState::Registered,
            device_registration: DeviceRegistrationState::Registered,
        }
    }
}

pub(crate) fn jittered_backoff(delay: Duration) -> Duration {
    let max_millis = delay.as_millis() as u64;
    let min_millis = max_millis / 2;
    Duration::from_millis(rand::random_range(min_millis..=max_millis))
}

pub async fn enroll(server_url: &str, token: Zeroizing<String>) -> Result<()> {
    let config = AgentConfig::new(server_url)?;
    enroll_with_config(config, token, true).await
}

pub async fn enroll_desktop(
    server_url: &str,
    token: Zeroizing<String>,
    allow_insecure_remote_http: bool,
) -> Result<()> {
    let config = AgentConfig::new_with_server_url_policy(server_url, allow_insecure_remote_http)?;
    enroll_with_config(config, token, false).await
}

async fn enroll_with_config(
    config: AgentConfig,
    token: Zeroizing<String>,
    save_config: bool,
) -> Result<()> {
    auth::validate_token(&token)?;
    let client = ApiClient::new(&config)?;
    client.heartbeat(&token, HeartbeatStatus::Online).await?;
    if save_config {
        config.save()?;
    }
    auth::store_token(&token)?;
    info!("Dispositivo autenticado y credencial guardada en el almacén seguro del sistema.");
    Ok(())
}

pub async fn run() -> Result<()> {
    run_with_ready(|| {}).await
}

pub async fn run_with_ready(on_ready: impl FnOnce() + Send) -> Result<()> {
    prepare_runtime().await;
    let config = AgentConfig::load()?;
    let (_remote_access_sender, remote_access) = watch::channel(true);
    run_with_config(config, on_ready, None, None, remote_access).await
}

pub(crate) async fn run_desktop_backend(
    server_url: &str,
    allow_insecure_remote_http: bool,
    backend_state_sender: mpsc::UnboundedSender<DesktopBackendState>,
    registered_device_id_sender: watch::Sender<Option<String>>,
    remote_access: watch::Receiver<bool>,
    on_ready: impl FnOnce() + Send,
) -> Result<()> {
    let config = AgentConfig::load_with_server_url_policy(server_url, allow_insecure_remote_http)?;
    run_with_config(
        config,
        on_ready,
        Some(backend_state_sender),
        Some(registered_device_id_sender),
        remote_access,
    )
    .await
}

pub(crate) async fn prepare_runtime() {
    #[cfg(target_os = "linux")]
    {
        register_portal_identity().await;
        session_state::start_monitors();
    }
}

async fn run_with_config(
    config: AgentConfig,
    on_ready: impl FnOnce() + Send,
    backend_state_sender: Option<mpsc::UnboundedSender<DesktopBackendState>>,
    registered_device_id_sender: Option<watch::Sender<Option<String>>>,
    remote_access: watch::Receiver<bool>,
) -> Result<()> {
    let token = Zeroizing::new(auth::load_token()?);
    auth::validate_token(&token)?;
    let client = ApiClient::new(&config)?;
    if let Some(sender) = &backend_state_sender {
        let _ = sender.send(DesktopBackendState::for_stored_credential(
            BackendConnectionState::Connecting,
        ));
    }
    on_ready();
    let signaling_token = Zeroizing::new(token.to_string());
    tokio::try_join!(
        heartbeat::run_with_backend_state(
            client.clone(),
            token,
            config.clone(),
            backend_state_sender,
            registered_device_id_sender,
            remote_access.clone()
        ),
        signaling::run(client, signaling_token, config, remote_access)
    )?;
    Ok(())
}

#[cfg(target_os = "linux")]
async fn register_portal_identity() {
    if ashpd::is_sandboxed().await {
        warn!(
            "El agente está dentro de un sandbox; XDG Desktop Portal conservará la identidad del sandbox."
        );
        return;
    }

    match ashpd::AppID::try_from("com.jremote.Agent") {
        Ok(app_id) => match ashpd::register_host_app(app_id).await {
            Ok(()) => info!("Identidad del agente registrada como com.jremote.Agent."),
            Err(error) => warn!(
                reason = %error,
                "El portal no permitió registrar la identidad de host; se usará la identidad detectada por el entorno."
            ),
        },
        Err(error) => warn!(
            reason = %error,
            "La identidad de aplicación configurada para el portal no es válida."
        ),
    }
}

pub(crate) async fn wait_or_shutdown(
    duration: Duration,
    shutdown: &mut std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send>>,
) -> Result<bool> {
    tokio::select! {
        result = shutdown.as_mut() => {
            result?;
            Ok(true)
        }
        () = tokio::time::sleep(duration) => Ok(false),
    }
}

pub(crate) fn report_shutdown() {
    info!(
        "Apagado ordenado; el backend marcará el dispositivo offline al vencer el umbral de inactividad."
    );
}

pub(crate) fn should_retry(error: &AgentError) -> bool {
    match error {
        AgentError::Api(error) => error.is_retryable(),
        AgentError::Signal(_) => false,
        _ => false,
    }
}

pub(crate) fn warn_retry(error: &AgentError) {
    warn!(reason = %error, "Heartbeat fallido; se reintentará con backoff.");
}

#[cfg(test)]
mod tests {
    use crate::{api::ApiError, error::AgentError, should_retry};

    #[test]
    fn retry_policy_retries_transient_errors_but_not_rejected_credentials() {
        assert!(should_retry(&AgentError::Api(ApiError::Transport)));
        assert!(should_retry(&AgentError::Api(ApiError::Status(429))));
        assert!(should_retry(&AgentError::Api(ApiError::Status(503))));
        assert!(!should_retry(&AgentError::Api(
            ApiError::CredentialRejected(401)
        )));
        assert!(!should_retry(&AgentError::Api(
            ApiError::CredentialRejected(403)
        )));
        assert!(!should_retry(&AgentError::Api(ApiError::Status(400))));
    }
}
