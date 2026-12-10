use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, BufWriter},
    sync::{mpsc, watch},
    task::JoinHandle,
};
use zeroize::Zeroizing;

use crate::{
    AgentAuthenticationState, BackendConnectionState, DesktopBackendState, DeviceRegistrationState,
    api::ApiError, error::AgentError, lan::discovery::LanIdentity, signaling::LanSessionManager,
    system::SystemInfo,
};

const PROTOCOL_VERSION: u32 = 3;

pub async fn run() -> crate::error::Result<()> {
    crate::prepare_runtime().await;
    let (sender, mut messages) = mpsc::unbounded_channel::<Value>();
    let initialized = Arc::new(AtomicBool::new(false));
    let (remote_access_sender, remote_access_receiver) = watch::channel(false);
    let (registered_device_id_sender, registered_device_id_receiver) = watch::channel(None);
    let lan_sessions = Arc::new(LanSessionManager::new());
    let development_mode = std::env::var("JREMOTE_DEVELOPMENT_MODE").as_deref() == Ok("true");
    let allow_insecure_remote_http =
        development_mode || std::env::var("JREMOTE_ALLOW_INSECURE_HTTP").as_deref() == Ok("true");
    let backend_url = match std::env::var("JREMOTE_BACKEND_URL") {
        Ok(value) => {
            match crate::config::validate_server_url_with_policy(&value, allow_insecure_remote_http)
            {
                Ok(url) => Some(url),
                Err(error) => {
                    emit(
                        &sender,
                        json!({
                            "type": "event",
                            "event": "diagnostic",
                            "message": format!("URL del backend no válida: {error}"),
                            "timestamp": timestamp()
                        }),
                    );
                    None
                }
            }
        }
        Err(_) => {
            emit(
                &sender,
                json!({
                    "type": "event",
                    "event": "diagnostic",
                    "message": "Electron no proporcionó la URL del backend al agente.",
                    "timestamp": timestamp()
                }),
            );
            None
        }
    };
    if backend_url.is_none() {
        emit_backend_state(
            &sender,
            DesktopBackendState {
                connection: BackendConnectionState::ServerError,
                authentication: AgentAuthenticationState::Checking,
                device_registration: DeviceRegistrationState::Unknown,
            },
        );
    }
    if backend_url
        .as_deref()
        .is_some_and(|url| url.starts_with("http://") && !crate::config::is_loopback_url(url))
    {
        emit(
            &sender,
            json!({
                "type": "event",
                "event": "diagnostic",
                "message": "Advertencia: el backend usa HTTP remoto sin cifrado en desarrollo.",
                "timestamp": timestamp()
            }),
        );
    }
    let (lan_identity, device_id) = match crate::lan::discovery::LanIdentity::load_or_create() {
        Ok(identity) => {
            emit_lan_status(&sender, "CONNECTING");
            let identity = Arc::new(identity);
            let device_id = identity.device_id().to_owned();
            (Some(identity), Some(device_id))
        }
        Err(error) => {
            emit_lan_status(&sender, "OFFLINE");
            emit(
                &sender,
                json!({
                    "type": "event",
                    "event": "diagnostic",
                    "message": format!("No se pudo preparar la identidad LAN: {error}"),
                    "timestamp": timestamp()
                }),
            );
            (None, None)
        }
    };
    emit(
        &sender,
        json!({
            "type": "event",
            "event": "status",
            "status": "starting",
            "timestamp": timestamp()
        }),
    );
    initialized.store(true, Ordering::Release);
    emit(
        &sender,
        json!({
            "type": "event",
            "event": "status",
            "status": "running",
            "timestamp": timestamp()
        }),
    );

    let mut backend_task = backend_url.as_ref().map(|url| {
        start_backend_task(
            sender.clone(),
            url.clone(),
            allow_insecure_remote_http,
            registered_device_id_sender.clone(),
            remote_access_receiver.clone(),
        )
    });

    if let Some(identity) = lan_identity.as_ref() {
        let signaling_sender = sender.clone();
        let signaling_identity = Arc::clone(identity);
        let signaling_sessions = Arc::clone(&lan_sessions);
        tokio::spawn(async move {
            if let Err(error) = crate::signaling::run_lan_listener(
                signaling_sender.clone(),
                signaling_identity,
                signaling_sessions,
            )
            .await
            {
                emit(
                    &signaling_sender,
                    json!({
                        "type": "event",
                        "event": "diagnostic",
                        "message": format!("Señalización LAN no disponible: {error}"),
                        "timestamp": timestamp()
                    }),
                );
            }
        });

        let lan_sender = sender.clone();
        let discovery_identity = Arc::clone(identity);
        tokio::spawn(async move {
            if let Err(error) = crate::lan::discovery::run(
                lan_sender.clone(),
                discovery_identity,
                registered_device_id_receiver,
            )
            .await
            {
                emit_lan_status(&lan_sender, "OFFLINE");
                emit(
                    &lan_sender,
                    json!({
                        "type": "event",
                        "event": "diagnostic",
                        "message": format!("Descubrimiento LAN no disponible: {error}"),
                        "timestamp": timestamp()
                    }),
                );
            }
        });
    }

    let stdin = BufReader::new(tokio::io::stdin());
    let mut lines = stdin.lines();
    let mut stdout = BufWriter::new(tokio::io::stdout());
    let shutdown = wait_for_shutdown();
    tokio::pin!(shutdown);

    loop {
        tokio::select! {
            line = lines.next_line() => {
                match line? {
                    Some(line) => {
                        let (response, enrolled) = if is_enrollment_request(&line) {
                            match backend_url.as_deref() {
                                Some(url) => {
                                    let response = handle_enrollment_request(
                                        &line,
                                        url,
                                        allow_insecure_remote_http,
                                    )
                                    .await;
                                    let enrolled = response["ok"] == true;
                                    (response, enrolled)
                                }
                                None => (
                                    enrollment_error(
                                        request_id(&line),
                                        "No hay una URL válida del backend configurada en Electron.",
                                    ),
                                    false,
                                ),
                            }
                        } else {
                            (
                                handle_request_with_lan(
                                    &line,
                                    &initialized,
                                    device_id.as_deref(),
                                    &remote_access_sender,
                                    lan_identity.as_deref(),
                                    Some(&lan_sessions),
                                ),
                                false,
                            )
                        };
                        if enrolled {
                            if let Some(task) = backend_task.take() {
                                task.abort();
                            }
                            if let Some(url) = backend_url.as_ref() {
                                backend_task = Some(start_backend_task(
                                    sender.clone(),
                                    url.clone(),
                                    allow_insecure_remote_http,
                                    registered_device_id_sender.clone(),
                                    remote_access_receiver.clone(),
                                ));
                            }
                        }
                        let should_shutdown = response["ok"] == true
                            && response["result"]["status"] == "stopping";
                        write_message(&mut stdout, &response).await?;
                        if should_shutdown {
                            break;
                        }
                    }
                    None => break,
                }
            }
            signal = &mut shutdown => {
                signal.map_err(AgentError::Signal)?;
                break;
            }
            message = messages.recv() => {
                let Some(message) = message else { break };
                write_message(&mut stdout, &message).await?;
            }
        }
    }

    if let Some(task) = backend_task {
        task.abort();
    }
    Ok(())
}

fn start_backend_task(
    sender: mpsc::UnboundedSender<Value>,
    backend_url: String,
    allow_insecure_remote_http: bool,
    registered_device_id_sender: watch::Sender<Option<String>>,
    remote_access: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        emit_backend_state(&sender, DesktopBackendState::connecting());
        let (state_sender, mut state_receiver) = mpsc::unbounded_channel();
        let event_sender = sender.clone();
        let state_forwarder = tokio::spawn(async move {
            while let Some(state) = state_receiver.recv().await {
                emit_backend_state(&event_sender, state);
            }
        });
        let result = crate::run_desktop_backend(
            &backend_url,
            allow_insecure_remote_http,
            state_sender,
            registered_device_id_sender,
            remote_access,
            || {},
        )
        .await;
        state_forwarder.abort();
        if let Err(error) = result {
            emit_backend_state(&sender, backend_state_for_error(&error));
            emit(
                &sender,
                json!({
                    "type": "event",
                    "event": "diagnostic",
                    "message": desktop_backend_error_message(&error),
                    "timestamp": timestamp()
                }),
            );
        }
    })
}

fn desktop_backend_error_message(error: &AgentError) -> String {
    match error {
        AgentError::CredentialMissing => {
            "El agente necesita autorización. Registra o vuelve a autorizar este dispositivo desde JRemote Desktop.".to_owned()
        }
        AgentError::InvalidCredentialFormat | AgentError::Api(ApiError::CredentialRejected(_)) => {
            "La credencial del agente no es válida. Vuelve a autorizar este dispositivo desde JRemote Desktop.".to_owned()
        }
        _ => format!("Conexión al backend no disponible: {error}"),
    }
}

fn backend_state_for_error(error: &AgentError) -> DesktopBackendState {
    match error {
        AgentError::CredentialMissing => DesktopBackendState {
            connection: BackendConnectionState::Connecting,
            authentication: AgentAuthenticationState::EnrollmentRequired,
            device_registration: DeviceRegistrationState::Unknown,
        },
        AgentError::InvalidCredentialFormat | AgentError::Api(ApiError::CredentialRejected(_)) => {
            DesktopBackendState {
                connection: match error {
                    AgentError::Api(ApiError::CredentialRejected(_)) => {
                        BackendConnectionState::Online
                    }
                    _ => BackendConnectionState::Connecting,
                },
                authentication: AgentAuthenticationState::AuthenticationRequired,
                device_registration: DeviceRegistrationState::Unknown,
            }
        }
        AgentError::Api(ApiError::Transport) => DesktopBackendState {
            connection: BackendConnectionState::Offline,
            authentication: AgentAuthenticationState::Registered,
            device_registration: DeviceRegistrationState::Registered,
        },
        AgentError::Api(ApiError::Status(status)) if *status >= 500 || *status == 429 => {
            DesktopBackendState::for_stored_credential(BackendConnectionState::ServerError)
        }
        _ => DesktopBackendState {
            connection: BackendConnectionState::ServerError,
            authentication: AgentAuthenticationState::Checking,
            device_registration: DeviceRegistrationState::Unknown,
        },
    }
}

fn emit_backend_state(sender: &mpsc::UnboundedSender<Value>, state: DesktopBackendState) {
    emit(
        sender,
        json!({
            "type": "event",
            "event": "backend-state",
            "data": state,
            "timestamp": timestamp()
        }),
    );
}

fn emit_lan_status(sender: &mpsc::UnboundedSender<Value>, status: &str) {
    emit(
        sender,
        json!({
            "type": "event",
            "event": "lan-status",
            "data": { "status": status },
            "timestamp": timestamp()
        }),
    );
}

fn is_enrollment_request(line: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct CommandProbe {
        command: Option<String>,
    }

    serde_json::from_str::<CommandProbe>(line)
        .ok()
        .and_then(|request| request.command)
        .is_some_and(|command| command == "enroll")
}

fn request_id(line: &str) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct RequestId {
        id: Option<String>,
    }

    serde_json::from_str::<RequestId>(line)
        .ok()
        .and_then(|request| request.id)
}

async fn handle_enrollment_request(
    line: &str,
    server_url: &str,
    allow_insecure_remote_http: bool,
) -> Value {
    let mut request = match serde_json::from_str::<Value>(line) {
        Ok(request) => request,
        Err(_) => return enrollment_error(None, "La solicitud de vinculación no es válida."),
    };
    let Some(id) = request.get("id").and_then(Value::as_str).map(str::to_owned) else {
        return enrollment_error(
            None,
            "La solicitud de vinculación no contiene un ID válido.",
        );
    };
    if request.get("type").and_then(Value::as_str) != Some("request")
        || request.get("command").and_then(Value::as_str) != Some("enroll")
    {
        return enrollment_error(Some(id), "La solicitud de vinculación no es válida.");
    }
    let token = match request.get_mut("token") {
        Some(Value::String(token)) if !token.is_empty() && token.len() <= 4096 => {
            Zeroizing::new(std::mem::take(token))
        }
        _ => return enrollment_error(Some(id), "La credencial inicial no es válida."),
    };

    match crate::enroll_desktop(server_url, token, allow_insecure_remote_http).await {
        Ok(()) => json!({
            "type": "response",
            "id": id,
            "ok": true,
            "result": { "enrolled": true }
        }),
        Err(error) => enrollment_error(Some(id), &error.to_string()),
    }
}

fn enrollment_error(id: Option<String>, message: &str) -> Value {
    json!({
        "type": "response",
        "id": id,
        "ok": false,
        "error": { "message": message }
    })
}

#[cfg(unix)]
async fn wait_for_shutdown() -> std::io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};

    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    tokio::select! {
        _ = terminate.recv() => Ok(()),
        _ = interrupt.recv() => Ok(()),
    }
}

#[cfg(not(unix))]
async fn wait_for_shutdown() -> std::io::Result<()> {
    tokio::signal::ctrl_c().await
}

fn handle_request(
    line: &str,
    initialized: &AtomicBool,
    device_id: Option<&str>,
    remote_access: &watch::Sender<bool>,
) -> Value {
    handle_request_with_lan(line, initialized, device_id, remote_access, None, None)
}

fn handle_request_with_lan(
    line: &str,
    initialized: &AtomicBool,
    device_id: Option<&str>,
    remote_access: &watch::Sender<bool>,
    lan_identity: Option<&LanIdentity>,
    lan_sessions: Option<&LanSessionManager>,
) -> Value {
    let request = match serde_json::from_str::<Value>(line) {
        Ok(request) => request,
        Err(_) => {
            return json!({
                "type": "event",
                "event": "error",
                "message": "El agente recibió una línea JSON no válida.",
                "timestamp": timestamp()
            });
        }
    };
    let Some(id) = request.get("id").and_then(Value::as_str) else {
        return json!({
            "type": "event",
            "event": "error",
            "message": "La solicitud del agente no contiene un identificador válido.",
            "timestamp": timestamp()
        });
    };

    let mut blocked_active_sessions = None;
    let response: std::result::Result<Value, String> = if request
        .get("type")
        .and_then(Value::as_str)
        != Some("request")
    {
        Err("El tipo de solicitud no es válido.".to_owned())
    } else {
        match request.get("command").and_then(Value::as_str) {
            Some("status") => Ok(json!({
                "status": if initialized.load(Ordering::Acquire) { "running" } else { "starting" },
                "activeSessionCount": crate::signaling::active_session_count(),
                "remoteAccessAllowed": *remote_access.borrow()
            })),
            Some("version") => Ok(json!({
                "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": PROTOCOL_VERSION
            })),
            Some("device-info") => {
                let info = SystemInfo::collect();
                Ok(json!({
                    "hostname": info.hostname,
                    "operatingSystem": info.operating_system,
                    "osVersion": info.os_version,
                    "deviceId": device_id
                }))
            }
            Some("wallpaper-local") => Ok(json!({
                "jpegBase64": crate::wallpaper::local_wallpaper()
                    .map(|jpeg| STANDARD.encode(jpeg))
            })),
            Some("wallpaper-save") => {
                let device_id = request.get("deviceId").and_then(Value::as_str);
                let jpeg_base64 = request.get("jpegBase64").and_then(Value::as_str);
                match (device_id, jpeg_base64) {
                    (Some(device_id), Some(jpeg_base64)) if jpeg_base64.len() <= 256 * 1024 => {
                        match STANDARD.decode(jpeg_base64) {
                            Ok(jpeg) => crate::wallpaper::store_for_device(device_id, &jpeg)
                                .map(|()| json!({ "saved": true })),
                            Err(_) => Err("La imagen de fondo codificada no es válida.".to_owned()),
                        }
                    }
                    _ => Err("La solicitud de guardado de fondo no es válida.".to_owned()),
                }
            }
            Some("wallpaper-load") => match request.get("deviceId").and_then(Value::as_str) {
                Some(device_id) => crate::wallpaper::load_for_device(device_id).map(|wallpaper| {
                    json!({
                        "jpegBase64": wallpaper.map(|jpeg| STANDARD.encode(jpeg))
                    })
                }),
                None => Err("El identificador del equipo no es válido.".to_owned()),
            },
            Some("set-remote-access") => {
                match request.get("remoteAccessAllowed").and_then(Value::as_bool) {
                    Some(allowed) => {
                        remote_access.send_replace(allowed);
                        Ok(json!({ "remoteAccessAllowed": allowed }))
                    }
                    None => Err("El permiso de acceso remoto no es válido.".to_owned()),
                }
            }
            Some("lan-identity") => lan_identity
                .map(|identity| {
                    json!({
                        "fingerprint": identity.device_id(),
                        "publicKey": identity.public_key()
                    })
                })
                .ok_or_else(|| "La identidad LAN no está disponible.".to_owned()),
            Some("lan-sign-message") => {
                match (lan_identity, request.get("message").and_then(Value::as_str)) {
                    (Some(identity), Some(message))
                        if message.len() <= 256 * 1024 && is_lan_signaling_message(message) =>
                    {
                        Ok(json!({
                            "fingerprint": identity.device_id(),
                            "publicKey": identity.public_key(),
                            "signature": identity.sign_message(message.as_bytes())
                        }))
                    }
                    (None, _) => Err("La identidad LAN no está disponible.".to_owned()),
                    _ => Err("El mensaje de señalización LAN no es válido.".to_owned()),
                }
            }
            Some("lan-session-response") => match (
                lan_sessions,
                request.get("sessionId").and_then(Value::as_str),
                request.get("allowed").and_then(Value::as_bool),
            ) {
                (Some(sessions), Some(session_id), Some(allowed)) => sessions
                    .respond_to_session(session_id, allowed)
                    .map(|()| json!({ "responded": true })),
                (None, _, _) => Err("La gestión de sesiones LAN no está disponible.".to_owned()),
                _ => Err("La respuesta a la solicitud LAN no es válida.".to_owned()),
            },
            Some("lan-control-response") => match (
                lan_sessions,
                request.get("sessionId").and_then(Value::as_str),
                request.get("allowed").and_then(Value::as_bool),
            ) {
                (Some(sessions), Some(session_id), Some(allowed)) => sessions
                    .set_control_access(session_id, allowed)
                    .map(|()| json!({ "updated": true })),
                (None, _, _) => Err("La gestión de sesiones LAN no está disponible.".to_owned()),
                _ => Err("La respuesta al control remoto no es válida.".to_owned()),
            },
            Some("shutdown") => {
                let allow_active_sessions =
                    request.get("allowActiveSessions").and_then(Value::as_bool) == Some(true);
                match crate::signaling::prepare_shutdown(allow_active_sessions) {
                    Ok(active_session_count) => Ok(json!({
                        "status": "stopping",
                        "activeSessionCount": active_session_count
                    })),
                    Err(active_session_count) => {
                        blocked_active_sessions = Some(active_session_count);
                        Err(
                            "Hay sesiones remotas activas. Confirma su cierre antes de continuar."
                                .to_owned(),
                        )
                    }
                }
            }
            _ => Err("El comando solicitado no está permitido.".to_owned()),
        }
    };

    match response {
        Ok(result) => json!({
            "type": "response",
            "id": id,
            "ok": true,
            "result": result
        }),
        Err(message) => {
            json!({
                "type": "response",
                "id": id,
                "ok": false,
                "error": {
                    "message": message,
                    "code": if blocked_active_sessions.is_some() { Some("ACTIVE_SESSIONS") } else { None },
                    "activeSessionCount": blocked_active_sessions
                }
            })
        }
    }
}

fn is_lan_signaling_message(message: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(message) else {
        return false;
    };
    let Some(session_id) = value.get("sessionId").and_then(Value::as_str) else {
        return false;
    };
    if !is_uuid(session_id) {
        return false;
    }
    match value.get("type").and_then(Value::as_str) {
        Some("offer") => value
            .get("description")
            .and_then(Value::as_object)
            .and_then(|description| description.get("sdp"))
            .and_then(Value::as_str)
            .is_some_and(|sdp| !sdp.is_empty() && sdp.len() <= 256 * 1024),
        Some("ice-candidate") => value.get("candidate").is_some(),
        Some("session-auth-proof") => {
            value.get("nonce").and_then(Value::as_str).is_some()
                && value
                    .get("peerName")
                    .and_then(Value::as_str)
                    .is_some_and(|name| !name.is_empty() && name.len() <= 320)
        }
        _ => false,
    }
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn emit(sender: &mpsc::UnboundedSender<Value>, value: Value) {
    let _ = sender.send(value);
}

async fn write_message(
    stdout: &mut BufWriter<tokio::io::Stdout>,
    message: &Value,
) -> crate::error::Result<()> {
    let mut line = serde_json::to_vec(message)
        .map_err(|_| AgentError::Configuration("No se pudo serializar un mensaje JSON Lines."))?;
    line.push(b'\n');
    stdout.write_all(&line).await?;
    stdout.flush().await?;
    Ok(())
}

fn timestamp() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use serde_json::json;
    use tokio::sync::watch;

    use super::handle_request;

    #[test]
    fn protocol_responds_to_version_and_status_requests() {
        let initialized = AtomicBool::new(true);
        let (remote_access, _) = watch::channel(false);
        let version = handle_request(
            r#"{"type":"request","id":"v1","command":"version"}"#,
            &initialized,
            None,
            &remote_access,
        );
        assert_eq!(version["type"], "response");
        assert_eq!(version["id"], "v1");
        assert_eq!(version["result"]["protocolVersion"], 3);
        assert_eq!(version["result"]["version"], env!("CARGO_PKG_VERSION"));

        let status = handle_request(
            r#"{"type":"request","id":"s1","command":"status"}"#,
            &initialized,
            None,
            &remote_access,
        );
        assert_eq!(status["result"]["status"], "running");
        assert_eq!(status["result"]["remoteAccessAllowed"], false);

        let device = handle_request(
            r#"{"type":"request","id":"d1","command":"device-info"}"#,
            &initialized,
            Some("stable-lan-identity"),
            &remote_access,
        );
        assert_eq!(device["result"]["deviceId"], "stable-lan-identity");
    }

    #[test]
    fn protocol_rejects_unknown_commands_and_malformed_json() {
        let initialized = AtomicBool::new(false);
        let (remote_access, _) = watch::channel(false);
        let unknown = handle_request(
            r#"{"type":"request","id":"x1","command":"unknown"}"#,
            &initialized,
            None,
            &remote_access,
        );
        assert_eq!(unknown["ok"], false);
        assert!(unknown["error"]["message"].is_string());

        let malformed = handle_request("{", &initialized, None, &remote_access);
        assert_eq!(malformed["event"], "error");
        assert_eq!(
            malformed["message"],
            json!("El agente recibió una línea JSON no válida.")
        );
    }

    #[test]
    fn protocol_stops_cleanly_when_no_remote_sessions_are_active() {
        let initialized = AtomicBool::new(true);
        let (remote_access, _) = watch::channel(false);
        let response = handle_request(
            r#"{"type":"request","id":"stop1","command":"shutdown","allowActiveSessions":false}"#,
            &initialized,
            None,
            &remote_access,
        );
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["status"], "stopping");
        assert_eq!(response["result"]["activeSessionCount"], 0);
    }

    #[test]
    fn protocol_updates_the_session_scoped_remote_access_permission() {
        let initialized = AtomicBool::new(true);
        let (remote_access, mut state) = watch::channel(false);
        let response = handle_request(
            r#"{"type":"request","id":"grant1","command":"set-remote-access","remoteAccessAllowed":true}"#,
            &initialized,
            None,
            &remote_access,
        );

        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["remoteAccessAllowed"], true);
        assert!(*state.borrow_and_update());
    }

    #[tokio::test]
    async fn enrollment_protoc9035ejects_invalid_credentials_before_saving_them() {
        let response = super::handle_enrollment_request(
            r#"{"type":"request","id":"enroll1","command":"enroll","token":"invalid"}"#,
            "http://localhost:9011",
            false,
        )
        .await;

        assert_eq!(response["type"], "response");
        assert_eq!(response["id"], "enroll1");
        assert_eq!(response["ok"], false);
        assert_eq!(
            response["error"]["message"],
            "La credencial no tiene el formato esperado."
        );
    }
}
