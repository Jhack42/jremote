use std::{future::Future, pin::Pin, time::Duration};

use serde::Serialize;
use tracing::info;
use zeroize::Zeroizing;

use crate::{
    AgentAuthenticationState, BackendConnectionState, DesktopBackendState, DeviceRegistrationState,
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
    #[serde(rename = "OFFLINE")]
    Offline,
}

impl HeartbeatStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "ONLINE",
            Self::Busy => "BUSY",
            Self::Offline => "OFFLINE",
        }
    }
}

pub async fn run(client: ApiClient, token: Zeroizing<String>, config: AgentConfig) -> Result<()> {
    let (_remote_access_sender, remote_access) = tokio::sync::watch::channel(true);
    run_with_shutdown(
        client,
        token,
        config,
        Box::pin(shutdown_signal()),
        None,
        None,
        remote_access,
    )
    .await
}

pub(crate) async fn run_with_backend_state(
    client: ApiClient,
    token: Zeroizing<String>,
    config: AgentConfig,
    backend_state_sender: Option<tokio::sync::mpsc::UnboundedSender<DesktopBackendState>>,
    registered_device_id_sender: Option<tokio::sync::watch::Sender<Option<String>>>,
    remote_access: tokio::sync::watch::Receiver<bool>,
) -> Result<()> {
    run_with_shutdown(
        client,
        token,
        config,
        Box::pin(shutdown_signal()),
        backend_state_sender,
        registered_device_id_sender,
        remote_access,
    )
    .await
}

async fn run_with_shutdown(
    client: ApiClient,
    token: Zeroizing<String>,
    config: AgentConfig,
    mut shutdown: Pin<Box<dyn Future<Output = Result<()>> + Send>>,
    backend_state_sender: Option<tokio::sync::mpsc::UnboundedSender<DesktopBackendState>>,
    registered_device_id_sender: Option<tokio::sync::watch::Sender<Option<String>>>,
    mut remote_access: tokio::sync::watch::Receiver<bool>,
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
        let status = if *remote_access.borrow() {
            HeartbeatStatus::Online
        } else {
            HeartbeatStatus::Offline
        };
        tokio::select! {
            signal_result = shutdown.as_mut() => {
                signal_result?;
                crate::report_shutdown();
                return Ok(());
            }
            changed = remote_access.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
            }
            result = client.heartbeat(&token, status) => {
                match result {
                    Ok(device_public_id) => {
                        if let Some(sender) = &registered_device_id_sender {
                            let _ = sender.send_if_modified(|current| {
                                if current.as_ref() == Some(&device_public_id) {
                                    false
                                } else {
                                    *current = Some(device_public_id.clone());
                                    true
                                }
                            });
                        }
                        publish_backend_state(
                            &backend_state_sender,
                            DesktopBackendState::for_stored_credential(
                                BackendConnectionState::Online,
                            ),
                        );
                        info!(
                            heartbeat_status = status.as_str(),
                            "Heartbeat aceptado por el backend."
                        );
                        retry_delay = Duration::from_secs(1);
                        tokio::select! {
                            signal_result = shutdown.as_mut() => {
                                signal_result?;
                                crate::report_shutdown();
                                return Ok(());
                            }
                            changed = remote_access.changed() => {
                                if changed.is_err() {
                                    return Ok(());
                                }
                            }
                            () = tokio::time::sleep(interval) => {}
                        }
                    }
                    Err(error) if is_terminal(&error) => {
                        if matches!(error, AgentError::Api(ApiError::CredentialRejected(_))) {
                            if let Some(sender) = &registered_device_id_sender {
                                sender.send_replace(None);
                            }
                        }
                        publish_backend_state(
                            &backend_state_sender,
                            if matches!(
                                error,
                                AgentError::Api(ApiError::CredentialRejected(_))
                            ) {
                                DesktopBackendState {
                                    connection: BackendConnectionState::Online,
                                    authentication: AgentAuthenticationState::AuthenticationRequired,
                                    device_registration: DeviceRegistrationState::Registered,
                                }
                            } else {
                                DesktopBackendState::for_stored_credential(
                                    BackendConnectionState::ServerError,
                                )
                            },
                        );
                        return Err(error);
                    }
                    Err(error) if crate::should_retry(&error) => {
                        publish_backend_state(
                            &backend_state_sender,
                            DesktopBackendState::for_stored_credential(
                                match error {
                                    AgentError::Api(ApiError::Transport) => {
                                        BackendConnectionState::Offline
                                    }
                                    _ => BackendConnectionState::ServerError,
                                },
                            ),
                        );
                        crate::warn_retry(&error);
                        tokio::select! {
                            signal_result = shutdown.as_mut() => {
                                signal_result?;
                                crate::report_shutdown();
                                return Ok(());
                            }
                            changed = remote_access.changed() => {
                                if changed.is_err() {
                                    return Ok(());
                                }
                            }
                            () = tokio::time::sleep(crate::jittered_backoff(retry_delay)) => {}
                        }
                        retry_delay = retry_delay.saturating_mul(2).min(max_retry_delay);
                    }
                    Err(error) => {
                        publish_backend_state(
                            &backend_state_sender,
                            DesktopBackendState::for_stored_credential(
                                BackendConnectionState::ServerError,
                            ),
                        );
                        return Err(error);
                    }
                }
            }
        }
    }
}

fn publish_backend_state(
    sender: &Option<tokio::sync::mpsc::UnboundedSender<DesktopBackendState>>,
    state: DesktopBackendState,
) {
    if let Some(sender) = sender {
        let _ = sender.send(state);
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
            Arc, Mutex,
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
        assert_eq!(HeartbeatStatus::Offline.as_str(), "OFFLINE");
        assert_eq!(
            serde_json::to_string(&HeartbeatStatus::Online).unwrap(),
            "\"ONLINE\""
        );
        assert_eq!(
            serde_json::to_string(&HeartbeatStatus::Offline).unwrap(),
            "\"OFFLINE\""
        );
    }

    struct RecoverAfterOneFailure {
        requests: AtomicUsize,
    }

    struct EnableRemoteAccessAfterOfflineHeartbeat {
        statuses: Arc<Mutex<Vec<String>>>,
        remote_access_sender: tokio::sync::watch::Sender<bool>,
        shutdown: Mutex<Option<oneshot::Sender<()>>>,
    }

    impl Respond for EnableRemoteAccessAfterOfflineHeartbeat {
        fn respond(&self, request: &Request) -> ResponseTemplate {
            let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
            let status = body["status"].as_str().unwrap().to_owned();
            self.statuses.lock().unwrap().push(status.clone());

            if status == "OFFLINE" {
                self.remote_access_sender.send_replace(true);
            } else if let Some(shutdown) = self.shutdown.lock().unwrap().take() {
                let _ = shutdown.send(());
            }

            ResponseTemplate::new(200).set_body_json(json!({
                "success": true,
                "devicePublicId": "f991ba5e-2a56-4ca7-bc52-bf4ea769c756",
                "status": status,
                "lastSeenAt": "2026-12-04T20:00:00Z"
            }))
        }
    }

    #[tokio::test]
    async fn reports_online_after_remote_access_is_granted() {
        let server = MockServer::start().await;
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let (remote_access_sender, remote_access) = tokio::sync::watch::channel(false);
        let statuses = Arc::new(Mutex::new(Vec::new()));
        Mock::given(method("POST"))
            .and(path("/api/jremote/agent/heartbeat"))
            .respond_with(EnableRemoteAccessAfterOfflineHeartbeat {
                statuses: statuses.clone(),
                remote_access_sender,
                shutdown: Mutex::new(Some(shutdown_tx)),
            })
            .expect(2)
            .mount(&server)
            .await;

        let mut config = AgentConfig::new(&server.uri()).unwrap();
        config.heartbeat_interval_seconds = 60;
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
                None,
                None,
                remote_access,
            ),
        )
        .await
        .expect("heartbeat loop should observe the permission change")
        .unwrap();

        assert_eq!(*statuses.lock().unwrap(), ["OFFLINE", "ONLINE"]);
    }

    impl Respond for RecoverAfterOneFailure {
        fn respond(&self, _request: &Request) -> ResponseTemplate {
            if self.requests.fetch_add(1, Ordering::SeqCst) == 0 {
                return ResponseTemplate::new(503);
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
        let (_remote_access_sender, remote_access) = tokio::sync::watch::channel(true);
        let (registered_id_sender, mut registered_id_receiver) = tokio::sync::watch::channel(None);

        let heartbeat = tokio::spawn(run_with_shutdown(
            client,
            Zeroizing::new(TEST_TOKEN.to_owned()),
            config,
            shutdown,
            None,
            Some(registered_id_sender),
            remote_access,
        ));
        tokio::time::timeout(Duration::from_secs(5), registered_id_receiver.changed())
            .await
            .expect("heartbeat should recover and publish the registered ID")
            .unwrap();
        assert_eq!(
            registered_id_receiver.borrow().as_deref(),
            Some("f991ba5e-2a56-4ca7-bc52-bf4ea769c756")
        );
        shutdown_tx.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), heartbeat)
            .await
            .expect("heartbeat loop should stop after shutdown")
            .unwrap()
            .unwrap();
    }

    const TEST_TOKEN: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
}
