use std::{future::Future, pin::Pin, time::Duration};

use serde::Serialize;
use tracing::info;
use zeroize::Zeroizing;

use crate::{
    api::{ApiClient, ApiError},
    config::AgentConfig,
    error::{AgentError, Result},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum HeartbeatStatus {
    #[serde(rename = "ONLINE")]
    Online,
    #[serde(rename = "BUSY")]
    Busy,
}

impl HeartbeatStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "ONLINE",
            Self::Busy => "BUSY",
        }
    }
}

pub async fn run(client: ApiClient, token: Zeroizing<String>, config: AgentConfig) -> Result<()> {
    run_with_shutdown(client, token, config, Box::pin(shutdown_signal())).await
}

async fn run_with_shutdown(
    client: ApiClient,
    token: Zeroizing<String>,
    config: AgentConfig,
    mut shutdown: Pin<Box<dyn Future<Output = Result<()>> + Send>>,
) -> Result<()> {
    let interval = Duration::from_secs(config.heartbeat_interval_seconds);
    let mut retry_delay = Duration::from_secs(1);
    let max_retry_delay = interval.min(Duration::from_secs(30));

    info!(
        heartbeat_interval_seconds = config.heartbeat_interval_seconds,
        request_timeout_seconds = config.request_timeout_seconds,
        "Agente iniciado."
    );

    loop {
        tokio::select! {
            signal_result = shutdown.as_mut() => {
                signal_result?;
                crate::report_shutdown();
                return Ok(());
            }
            result = client.heartbeat(&token, HeartbeatStatus::Online) => {
                match result {
                    Ok(()) => {
                        info!("Heartbeat aceptado por el backend.");
                        retry_delay = Duration::from_secs(1);
                        if crate::wait_or_shutdown(interval, &mut shutdown).await? {
                            crate::report_shutdown();
                            return Ok(());
                        }
                    }
                    Err(error) if is_terminal(&error) => return Err(error),
                    Err(error) if crate::should_retry(&error) => {
                        crate::warn_retry(&error);
                        if crate::wait_or_shutdown(retry_delay, &mut shutdown).await? {
                            crate::report_shutdown();
                            return Ok(());
                        }
                        retry_delay = retry_delay.saturating_mul(2).min(max_retry_delay);
                    }
                    Err(error) => return Err(error),
                }
            }
        }
    }
}

fn is_terminal(error: &AgentError) -> bool {
    match error {
        AgentError::Api(ApiError::Status(status)) => (400..500).contains(status) && *status != 429,
        AgentError::Api(ApiError::CredentialRejected(_)) => true,
        _ => false,
    }
}

#[cfg(unix)]
async fn shutdown_signal() -> Result<()> {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(AgentError::Signal)?;
    tokio::select! {
        result = tokio::signal::ctrl_c() => result.map_err(AgentError::Signal),
        _ = terminate.recv() => Ok(()),
    }
}

#[cfg(not(unix))]
async fn shutdown_signal() -> Result<()> {
    tokio::signal::ctrl_c().await.map_err(AgentError::Signal)
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Mutex,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use serde_json::json;
    use tokio::sync::oneshot;
    use wiremock::{
        Mock, MockServer, Request, Respond, ResponseTemplate,
        matchers::{method, path},
    };
    use zeroize::Zeroizing;

    use crate::{api::ApiClient, config::AgentConfig};

    use super::{HeartbeatStatus, run_with_shutdown};

    #[test]
    fn only_supported_status_values_are_serialized() {
        assert_eq!(HeartbeatStatus::Online.as_str(), "ONLINE");
        assert_eq!(HeartbeatStatus::Busy.as_str(), "BUSY");
        assert_eq!(
            serde_json::to_string(&HeartbeatStatus::Online).unwrap(),
            "\"ONLINE\""
        );
    }

    struct RecoverAfterOneFailure {
        requests: AtomicUsize,
        shutdown: Mutex<Option<oneshot::Sender<()>>>,
    }

    impl Respond for RecoverAfterOneFailure {
        fn respond(&self, _request: &Request) -> ResponseTemplate {
            if self.requests.fetch_add(1, Ordering::SeqCst) == 0 {
                return ResponseTemplate::new(503);
            }
            if let Some(shutdown) = self.shutdown.lock().unwrap().take() {
                let _ = shutdown.send(());
            }
            ResponseTemplate::new(200).set_body_json(json!({
                "success": true,
                "devicePublicId": "f991ba5e-2a56-4ca7-bc52-bf4ea769c756",
                "status": "ONLINE",
                "lastSeenAt": "2026-12-04T20:00:00Z"
            }))
        }
    }

    #[tokio::test]
    async fn retries_a_transient_backend_failure_and_recovers() {
        let server = MockServer::start().await;
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        Mock::given(method("POST"))
            .and(path("/api/jremote/agent/heartbeat"))
            .respond_with(RecoverAfterOneFailure {
                requests: AtomicUsize::new(0),
                shutdown: Mutex::new(Some(shutdown_tx)),
            })
            .expect(2)
            .mount(&server)
            .await;

        let mut config = AgentConfig::new(&server.uri()).unwrap();
        config.heartbeat_interval_seconds = 1;
        config.request_timeout_seconds = 1;
        let client = ApiClient::new(&config).unwrap();
        let shutdown = Box::pin(async move {
            let _ = shutdown_rx.await;
            Ok(())
        });

        tokio::time::timeout(
            Duration::from_secs(5),
            run_with_shutdown(
                client,
                Zeroizing::new(TEST_TOKEN.to_owned()),
                config,
                shutdown,
            ),
        )
        .await
        .expect("heartbeat loop should recover and stop")
        .unwrap();
    }

    const TEST_TOKEN: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
}
