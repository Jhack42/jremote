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
#[cfg(target_os = "linux")]
mod session_state;
pub mod signaling;
pub mod system;
#[cfg(target_os = "linux")]
pub(crate) mod video;

use std::time::Duration;

use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::{
    api::ApiClient,
    config::AgentConfig,
    error::{AgentError, Result},
    heartbeat::HeartbeatStatus,
};

pub async fn enroll(server_url: &str, token: Zeroizing<String>) -> Result<()> {
    auth::validate_token(&token)?;
    let config = AgentConfig::new(server_url)?;
    let client = ApiClient::new(&config)?;

    client.heartbeat(&token, HeartbeatStatus::Online).await?;
    config.save()?;
    auth::store_token(&token)?;
    info!("Dispositivo autenticado y credencial guardada en el almacén seguro del sistema.");
    Ok(())
}

pub async fn run() -> Result<()> {
    run_with_ready(|| {}).await
}

pub async fn run_with_ready(on_ready: impl FnOnce() + Send) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        register_portal_identity().await;
        session_state::start_monitors();
    }

    let config = AgentConfig::load()?;
    let token = Zeroizing::new(auth::load_token()?);
    auth::validate_token(&token)?;
    let client = ApiClient::new(&config)?;
    on_ready();
    let signaling_token = Zeroizing::new(token.to_string());
    tokio::try_join!(
        heartbeat::run(client.clone(), token, config.clone()),
        signaling::run(client, signaling_token, config)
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
