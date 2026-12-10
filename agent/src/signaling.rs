use std::{
    collections::{HashMap, HashSet},
    hash::{Hash, Hasher},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct ActiveSessionState {
    count: usize,
    accepting: bool,
}

static ACTIVE_SESSION_STATE: OnceLock<Mutex<ActiveSessionState>> = OnceLock::new();

pub fn active_session_count() -> usize {
    active_session_state()
        .lock()
        .expect("active session state poisoned")
        .count
}

pub fn prepare_shutdown(allow_active_sessions: bool) -> std::result::Result<usize, usize> {
    let mut state = active_session_state()
        .lock()
        .expect("active session state poisoned");
    if !shutdown_is_allowed(state.count, allow_active_sessions) {
        return Err(state.count);
    }
    state.accepting = false;
    Ok(state.count)
}

fn active_session_state() -> &'static Mutex<ActiveSessionState> {
    ACTIVE_SESSION_STATE.get_or_init(|| {
        Mutex::new(ActiveSessionState {
            count: 0,
            accepting: true,
        })
    })
}

fn shutdown_is_allowed(active_session_count: usize, allow_active_sessions: bool) -> bool {
    active_session_count == 0 || allow_active_sessions
}

fn register_active_session() -> bool {
    let mut state = active_session_state()
        .lock()
        .expect("active session state poisoned");
    if !state.accepting {
        return false;
    }
    state.count += 1;
    true
}

fn finish_active_session() {
    let mut state = active_session_state()
        .lock()
        .expect("active session state poisoned");
    state.count = state.count.saturating_sub(1);
}

#[cfg(target_os = "linux")]
use std::os::unix::fs::PermissionsExt;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use bytes::{BufMut, BytesMut};
use futures_util::{SinkExt, StreamExt};
use ring::rand::{SecureRandom, SystemRandom};
#[cfg(target_os = "linux")]
use rtc::media::Sample;
use rtc::{
    interceptor::{BandwidthEstimator, EstimatorStats, Gcc, PacketReport, Registry},
    media_stream::MediaStreamTrack,
    peer_connection::configuration::{
        interceptor_registry::{
            CongestionFeedback, configure_congestion_control, register_default_interceptors,
        },
        media_engine::{MIME_TYPE_H264, MIME_TYPE_OPUS, MediaEngine},
    },
    rtp_transceiver::{
        SSRC,
        rtp_sender::{
            RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
            RtpCodecKind,
        },
    },
};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpListener,
    sync::{mpsc, oneshot, watch},
    time::{MissedTickBehavior, interval},
};
use tokio_tungstenite::{
    WebSocketStream, accept_async, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};
use tracing::{debug, info, warn};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent, RTCDataChannelState},
    media_stream::track_local::{TrackLocal, static_sample::TrackLocalStaticSample},
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
        RTCIceCandidateInit, RTCIceConnectionState, RTCIceGatheringState, RTCIceServer,
        RTCPeerConnectionIceEvent, RTCPeerConnectionState, RTCSessionDescription,
    },
    rtp_transceiver::RtpSender,
};
use zeroize::Zeroizing;

#[cfg(target_os = "linux")]
use crate::remote_input;
#[cfg(target_os = "windows")]
use crate::remote_input_windows;
#[cfg(target_os = "windows")]
use crate::windows_audio;
use crate::{
    api::{ApiClient, ApiError},
    capture::CaptureManager,
    config::AgentConfig,
    error::{AgentError, Result},
    lan::discovery::{LanIdentity, fingerprint_for_public_key, verify_message_signature},
};

const SESSION_POLL_INTERVAL: Duration = Duration::from_secs(2);
const MAX_AGENT_PROGRESS_EVENTS: usize = 64;
const LAN_SIGNALING_PORT: u16 = 48_764;
const LAN_APPROVAL_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_PENDING_LAN_SESSIONS: usize = 8;

pub struct LanSessionManager {
    pending_sessions: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    active_controls: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl LanSessionManager {
    pub fn new() -> Self {
        Self {
            pending_sessions: Mutex::new(HashMap::new()),
            active_controls: Mutex::new(HashMap::new()),
        }
    }

    pub fn respond_to_session(
        &self,
        session_id: &str,
        allowed: bool,
    ) -> std::result::Result<(), String> {
        let sender = self
            .pending_sessions
            .lock()
            .map_err(|_| "No se pudo acceder a las solicitudes LAN pendientes.".to_owned())?
            .remove(session_id)
            .ok_or_else(|| "La solicitud LAN ya venció o fue respondida.".to_owned())?;
        sender
            .send(allowed)
            .map_err(|_| "La solicitud LAN ya no está activa.".to_owned())
    }

    pub fn set_control_access(
        &self,
        session_id: &str,
        allowed: bool,
    ) -> std::result::Result<(), String> {
        let control = self
            .active_controls
            .lock()
            .map_err(|_| "No se pudo acceder a la sesión LAN activa.".to_owned())?
            .get(session_id)
            .cloned()
            .ok_or_else(|| "La sesión LAN ya no está activa.".to_owned())?;
        control.store(allowed, Ordering::Release);
        Ok(())
    }

    fn begin_session_request(
        &self,
        session_id: &str,
    ) -> std::result::Result<oneshot::Receiver<bool>, String> {
        let mut pending = self
            .pending_sessions
            .lock()
            .map_err(|_| "No se pudo registrar la solicitud LAN.".to_owned())?;
        if pending.len() >= MAX_PENDING_LAN_SESSIONS {
            return Err("Hay demasiadas solicitudes LAN pendientes.".to_owned());
        }
        if pending.contains_key(session_id) {
            return Err("El identificador de sesión LAN ya está en uso.".to_owned());
        }
        let (sender, receiver) = oneshot::channel();
        pending.insert(session_id.to_owned(), sender);
        Ok(receiver)
    }

    fn cancel_session_request(&self, session_id: &str) {
        if let Ok(mut pending) = self.pending_sessions.lock() {
            pending.remove(session_id);
        }
    }

    fn register_control(&self, session_id: &str) -> std::result::Result<Arc<AtomicBool>, String> {
        let mut controls = self
            .active_controls
            .lock()
            .map_err(|_| "No se pudo registrar el control de la sesión LAN.".to_owned())?;
        let control = Arc::new(AtomicBool::new(false));
        if controls.contains_key(session_id) {
            return Err("El identificador de sesión LAN ya está en uso.".to_owned());
        }
        controls.insert(session_id.to_owned(), Arc::clone(&control));
        Ok(control)
    }

    fn remove_control(&self, session_id: &str) {
        if let Ok(mut controls) = self.active_controls.lock() {
            controls.remove(session_id);
        }
    }
}

#[derive(Clone)]
struct AgentProgress {
    started_at: Instant,
    sequence: Arc<AtomicU64>,
    events: Arc<Mutex<Vec<(u64, String)>>>,
}

impl AgentProgress {
    fn new() -> Self {
        Self {
            started_at: Instant::now(),
            sequence: Arc::new(AtomicU64::new(0)),
            events: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn record(&self, stage: &str, status: &str, message: &str, details: Value) {
        let mut events = self
            .events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let elapsed_ms = self
            .started_at
            .elapsed()
            .as_millis()
            .min(u128::from(u64::MAX)) as u64;
        let payload = json!({
            "type": "agent-progress",
            "version": 1,
            "sequence": sequence,
            "stage": stage,
            "status": status,
            "message": message,
            "elapsedMs": elapsed_ms,
            "details": details
        })
        .to_string();
        events.push((sequence, payload));
        if events.len() > MAX_AGENT_PROGRESS_EVENTS {
            events.remove(0);
        }
    }

    fn events_after(&self, sequence: u64) -> Vec<(u64, String)> {
        self.events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .filter(|(event_sequence, _)| *event_sequence > sequence)
            .cloned()
            .collect()
    }
}

fn agent_environment_payload() -> Value {
    let operating_system = match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        _ => "Otro",
    };
    let os_name = sysinfo::System::name().unwrap_or_else(|| operating_system.to_owned());
    let session_type = std::env::var("XDG_SESSION_TYPE").ok();
    json!({
        "operatingSystem": operating_system,
        "osName": os_name,
        "osVersion": sysinfo::System::os_version(),
        "sessionType": session_type
    })
}

fn access_capabilities_payload(
    portal_status: &str,
    portal_detail: Option<&str>,
    capture_provider: Option<&str>,
) -> Value {
    let environment = agent_environment_payload();
    #[cfg(target_os = "linux")]
    let (screen_locked, login_session_active, system_suspended, display_power_save_mode) = {
        let session = crate::session_state::snapshot();
        (
            session.locked,
            session.login_session_active,
            session.suspended,
            session.display_power_save_mode,
        )
    };
    #[cfg(not(target_os = "linux"))]
    let (screen_locked, login_session_active, system_suspended, display_power_save_mode): (
        Option<bool>,
        Option<bool>,
        Option<bool>,
        Option<i32>,
    ) = (None, None, None, None);

    #[cfg(target_os = "linux")]
    let rdp_component_detected = executable_in_path("grdctl");
    #[cfg(not(target_os = "linux"))]
    let rdp_component_detected = false;

    let portal_status = if cfg!(target_os = "linux") {
        if portal_status == "ready"
            && capture_provider.is_some_and(|provider| provider != "xdg-desktop-portal/pipewire")
        {
            "not-selected"
        } else {
            portal_status
        }
    } else {
        "unsupported"
    };
    let portal_detail = if portal_status == "not-selected" {
        Some("CaptureManager seleccionó otro proveedor; XDG Portal no se utilizó.")
    } else if portal_status == "unsupported" && !cfg!(target_os = "linux") {
        Some("XDG Desktop Portal solo está disponible en Linux.")
    } else {
        portal_detail
    };
    let portal_detail =
        portal_detail.unwrap_or("Esperando el resultado de la comprobación XDG Portal.");
    let gnome_detail = "JRemote no tiene una integración GNOME/Mutter soportada para capturar o controlar la pantalla bloqueada.";
    let rdp_status = if !cfg!(target_os = "linux") {
        "unsupported"
    } else if rdp_component_detected {
        "detected"
    } else {
        "not-detected"
    };
    let rdp_configuration = if rdp_component_detected {
        "unknown"
    } else {
        "not-detected"
    };
    let rdp_detail = if !cfg!(target_os = "linux") {
        "GNOME Remote Desktop no está disponible en este sistema operativo."
    } else if rdp_component_detected {
        "Se detectó grdctl; JRemote no inspecciona credenciales ni confirma si el modo está configurado."
    } else {
        "No se detectó grdctl en PATH. La configuración de RDP no se ha comprobado."
    };

    json!({
        "type": "access-capabilities",
        "version": 1,
        "host": {
            "operatingSystem": environment["operatingSystem"],
            "osName": environment["osName"],
            "osVersion": environment["osVersion"],
            "sessionType": environment["sessionType"],
            "screenLocked": screen_locked,
            "loginSessionActive": login_session_active,
            "systemSuspended": system_suspended,
            "displayPowerSaveMode": display_power_save_mode
        },
        "methods": {
            "xdgPortal": {
                "status": portal_status,
                "startable": false,
                "detail": bounded_detail(portal_detail.to_owned()),
                "captureProvider": capture_provider
            },
            "gnomeMutter": {
                "status": "unsupported",
                "configured": false,
                "startable": false,
                "detail": gnome_detail
            },
            "rdp": {
                "componentStatus": rdp_status,
                "configuration": rdp_configuration,
                "detail": rdp_detail,
                "desktopSharing": {
                    "componentStatus": rdp_status,
                    "configuration": rdp_configuration,
                    "transportImplemented": false,
                    "startable": false
                },
                "remoteLogin": {
                    "componentStatus": rdp_status,
                    "configuration": rdp_configuration,
                    "transportImplemented": false,
                    "startable": false
                },
                "headless": {
                    "componentStatus": rdp_status,
                    "configuration": rdp_configuration,
                    "transportImplemented": false,
                    "startable": false
                }
            }
        }
    })
}

#[cfg(target_os = "linux")]
fn executable_in_path(executable: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|directory| {
            std::fs::metadata(directory.join(executable)).is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            })
        })
    })
}

async fn announce_access_capabilities(
    channel: &Arc<dyn DataChannel>,
    session_id: &str,
    portal_status: &str,
    portal_detail: Option<&str>,
    capture_provider: Option<&str>,
) {
    let payload =
        access_capabilities_payload(portal_status, portal_detail, capture_provider).to_string();
    if let Err(error) = channel.send_text(&payload).await {
        warn!(
            session_id,
            reason = %error,
            "No se pudo enviar el inventario de métodos de acceso al visor."
        );
    }
}

pub async fn run(
    client: ApiClient,
    token: Zeroizing<String>,
    config: AgentConfig,
    mut remote_access: watch::Receiver<bool>,
) -> Result<()> {
    let (finished_tx, mut finished_rx) = mpsc::unbounded_channel::<String>();
    let mut active_sessions = HashSet::new();
    let mut retry_delay = Duration::from_secs(1);
    let mut next_poll = tokio::time::Instant::now();

    loop {
        if !*remote_access.borrow() {
            tokio::select! {
                changed = remote_access.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
                Some(session_id) = finished_rx.recv() => {
                    if active_sessions.remove(&session_id) {
                        finish_active_session();
                    }
                }
            }
            continue;
        }

        tokio::time::sleep_until(next_poll).await;
        let next_delay = match client.pending_sessions(&token).await {
            Ok(sessions) => {
                retry_delay = Duration::from_secs(1);
                debug!(
                    pending_sessions = sessions.len(),
                    "Consulta de sesiones remotas completada."
                );
                for session in sessions {
                    if !*remote_access.borrow() {
                        break;
                    }
                    if !active_sessions.insert(session.public_id.clone()) {
                        continue;
                    }
                    if !register_active_session() {
                        active_sessions.remove(&session.public_id);
                        continue;
                    }
                    info!(
                        session_id = %session.public_id,
                        "Sesión remota pendiente detectada; iniciando señalización."
                    );
                    let client = client.clone();
                    let token = Zeroizing::new(token.to_string());
                    let finished = finished_tx.clone();
                    let session_id = session.public_id;
                    let config = config.clone();
                    let remote_access = remote_access.clone();
                    tokio::spawn(async move {
                        match run_session(client, token, config, session_id.clone(), remote_access)
                            .await
                        {
                            Ok(()) => {
                                info!(session_id, "Canal de señalización de sesión finalizado.")
                            }
                            Err(error) => {
                                warn!(session_id, reason = %error, "La sesión remota terminó con un error.");
                            }
                        }
                        let _ = finished.send(session_id);
                    });
                }
                SESSION_POLL_INTERVAL
            }
            Err(error @ AgentError::Api(ApiError::CredentialRejected(_))) => return Err(error),
            Err(error) => {
                warn!(reason = %error, "No se pudieron consultar sesiones remotas; se reintentará.");
                let delay = crate::jittered_backoff(retry_delay);
                retry_delay = retry_delay.saturating_mul(2).min(Duration::from_secs(30));
                delay
            }
        };
        next_poll = tokio::time::Instant::now() + next_delay;

        tokio::select! {
            _ = tokio::time::sleep_until(next_poll) => {}
            Some(session_id) = finished_rx.recv() => {
                if active_sessions.remove(&session_id) {
                    finish_active_session();
                }
            }
            changed = remote_access.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
            }
        }
    }
}

pub async fn run_lan_listener(
    sender: mpsc::UnboundedSender<Value>,
    identity: Arc<LanIdentity>,
    sessions: Arc<LanSessionManager>,
) -> Result<()> {
    let address = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), LAN_SIGNALING_PORT);
    let listener = TcpListener::bind(address).await.map_err(|error| {
        AgentError::RemoteSession(format!("No se pudo abrir señalización LAN: {error}"))
    })?;
    info!(
        address = %address,
        "Señalización WebRTC LAN activa; cada sesión requiere aprobación local."
    );

    loop {
        let (stream, peer_address) = listener
            .accept()
            .await
            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
        if !is_lan_peer_address(peer_address.ip()) {
            warn!(peer = %peer_address, "Se rechazó una conexión de señalización fuera de una red local.");
            continue;
        }

        let sender = sender.clone();
        let identity = Arc::clone(&identity);
        let sessions = Arc::clone(&sessions);
        tokio::spawn(async move {
            if let Err(error) =
                handle_lan_connection(stream, peer_address, sender, identity, sessions).await
            {
                warn!(
                    peer = %peer_address,
                    reason = %error,
                    "La conexión de señalización LAN terminó con un error."
                );
            }
        });
    }
}

async fn handle_lan_connection(
    stream: tokio::net::TcpStream,
    peer_address: SocketAddr,
    sender: mpsc::UnboundedSender<Value>,
    identity: Arc<LanIdentity>,
    sessions: Arc<LanSessionManager>,
) -> Result<()> {
    let mut websocket = accept_async(stream)
        .await
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let hello = receive_lan_json(&mut websocket).await?;
    let session_id = hello
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|value| is_session_id(value))
        .ok_or_else(|| AgentError::RemoteSession("El identificador LAN no es válido.".to_owned()))?
        .to_owned();
    if hello.get("type").and_then(Value::as_str) != Some("session-hello") {
        return Err(AgentError::RemoteSession(
            "La conexión LAN no comenzó con un saludo válido.".to_owned(),
        ));
    }

    let mut nonce = [0u8; 32];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| AgentError::RemoteSession("No se pudo generar el reto LAN.".to_owned()))?;
    let nonce = URL_SAFE_NO_PAD.encode(nonce);
    let challenge = format!("jremote-challenge-v1|{session_id}|{nonce}");
    send_lan_json(
        &mut websocket,
        json!({
            "type": "challenge",
            "sessionId": session_id,
            "nonce": nonce,
            "fingerprint": identity.device_id(),
            "publicKey": identity.public_key(),
            "signature": identity.sign_message(challenge.as_bytes())
        }),
    )
    .await?;

    let auth = receive_lan_json(&mut websocket).await?;
    let peer_name = auth
        .get("peerName")
        .and_then(Value::as_str)
        .map(safe_lan_peer_name)
        .ok_or_else(|| {
            AgentError::RemoteSession("El nombre del equipo remoto no es válido.".to_owned())
        })?;
    let peer_fingerprint = auth
        .get("fingerprint")
        .and_then(Value::as_str)
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| {
            AgentError::RemoteSession("La identidad LAN remota no es válida.".to_owned())
        })?;
    let peer_public_key = auth
        .get("publicKey")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AgentError::RemoteSession("Falta la clave pública de la identidad LAN.".to_owned())
        })?;
    let peer_signature = auth
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AgentError::RemoteSession("Falta la firma de la identidad LAN.".to_owned())
        })?;
    let proof = auth.get("proof").and_then(Value::as_str).ok_or_else(|| {
        AgentError::RemoteSession("Falta la prueba firmada de identidad LAN.".to_owned())
    })?;
    let proof_value: Value = serde_json::from_str(proof)
        .map_err(|error| AgentError::RemoteSession(format!("Prueba LAN no válida: {error}")))?;
    if auth.get("type").and_then(Value::as_str) != Some("session-auth")
        || auth.get("sessionId").and_then(Value::as_str) != Some(&session_id)
        || proof_value.get("type").and_then(Value::as_str) != Some("session-auth-proof")
        || proof_value.get("sessionId").and_then(Value::as_str) != Some(&session_id)
        || proof_value.get("nonce").and_then(Value::as_str) != Some(nonce.as_str())
        || proof_value.get("peerName").and_then(Value::as_str) != Some(peer_name.as_str())
        || fingerprint_for_public_key(peer_public_key).as_deref()
            != Some(peer_fingerprint.to_ascii_lowercase().as_str())
    {
        return Err(AgentError::RemoteSession(
            "La identidad LAN remota no coincide con la clave pública.".to_owned(),
        ));
    }
    if !verify_message_signature(peer_public_key, proof.as_bytes(), peer_signature) {
        return Err(AgentError::RemoteSession(
            "La firma de identidad de la solicitud LAN no es válida.".to_owned(),
        ));
    }

    info!(
        session_id,
        peer = %peer_address,
        fingerprint = peer_fingerprint,
        "Solicitud LAN autenticada; esperando aprobación local."
    );
    let approval = sessions
        .begin_session_request(&session_id)
        .map_err(AgentError::RemoteSession)?;
    let _ = sender.send(json!({
        "type": "event",
        "event": "lan-session-request",
        "timestamp": unix_time_millis().to_string(),
        "data": {
            "sessionId": session_id,
            "peerName": peer_name,
            "peerIp": peer_address.ip().to_string(),
            "peerFingerprint": peer_fingerprint
        }
    }));

    let allowed = match timeout(LAN_APPROVAL_TIMEOUT, approval).await {
        Ok(Ok(allowed)) => allowed,
        Ok(Err(_)) => {
            sessions.cancel_session_request(&session_id);
            return Err(AgentError::RemoteSession(
                "La solicitud LAN dejó de estar activa.".to_owned(),
            ));
        }
        Err(_) => {
            sessions.cancel_session_request(&session_id);
            let _ = sender.send(json!({
                "type": "event",
                "event": "lan-session-expired",
                "timestamp": unix_time_millis().to_string(),
                "data": { "sessionId": session_id }
            }));
            send_lan_error(
                &mut websocket,
                &session_id,
                "La solicitud de acceso LAN venció.",
            )
            .await;
            return Ok(());
        }
    };
    if !allowed {
        info!(session_id, peer = %peer_address, "El usuario rechazó la solicitud de sesión LAN.");
        send_lan_error(
            &mut websocket,
            &session_id,
            "El usuario rechazó la conexión LAN.",
        )
        .await;
        return Ok(());
    }
    if !register_active_session() {
        send_lan_error(&mut websocket, &session_id, "El agente está cerrándose.").await;
        return Ok(());
    }

    let control_authorized = match sessions.register_control(&session_id) {
        Ok(control) => control,
        Err(error) => {
            finish_active_session();
            return Err(AgentError::RemoteSession(error));
        }
    };
    let ready = json!({ "type": "ready", "sessionId": session_id });
    if let Err(error) = send_signed_lan_signal(&mut websocket, &identity, ready).await {
        sessions.remove_control(&session_id);
        finish_active_session();
        return Err(AgentError::RemoteSession(error.to_string()));
    }

    let (remote_access_sender, remote_access) = watch::channel(true);
    let progress = AgentProgress::new();
    progress.record(
        "agent-session",
        "started",
        "El usuario anfitrión aprobó una sesión directa en la red local.",
        json!({
            "transport": "lan",
            "peerIp": peer_address.ip().to_string(),
            "peerFingerprint": peer_fingerprint
        }),
    );
    progress.record(
        "agent-environment",
        "completed",
        "Sistema operativo del agente detectado.",
        agent_environment_payload(),
    );
    let result = run_session_with_websocket(
        AgentConfig::default(),
        session_id.clone(),
        remote_access,
        websocket,
        progress,
        Some(sender.clone()),
        Some(identity),
        Some(peer_public_key.to_owned()),
        Some(control_authorized),
        Some((
            peer_name,
            peer_address.ip().to_string(),
            peer_fingerprint.to_owned(),
        )),
    )
    .await;
    remote_access_sender.send_replace(false);
    sessions.remove_control(&session_id);
    finish_active_session();
    let _ = sender.send(json!({
        "type": "event",
        "event": "lan-session-ended",
        "timestamp": unix_time_millis().to_string(),
        "data": { "sessionId": session_id }
    }));
    result
}

async fn receive_lan_json<S>(websocket: &mut WebSocketStream<S>) -> Result<Value>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let message = timeout(Duration::from_secs(10), websocket.next())
        .await
        .map_err(|_| {
            AgentError::RemoteSession("La conexión LAN agotó el tiempo de espera.".to_owned())
        })?
        .ok_or_else(|| AgentError::RemoteSession("El visor cerró la conexión LAN.".to_owned()))?
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let Message::Text(payload) = message else {
        return Err(AgentError::RemoteSession(
            "El visor envió un mensaje LAN con formato no válido.".to_owned(),
        ));
    };
    if payload.len() > 16 * 1024 {
        return Err(AgentError::RemoteSession(
            "El mensaje inicial de señalización LAN supera el tamaño permitido.".to_owned(),
        ));
    }
    serde_json::from_str(payload.as_str())
        .map_err(|error| AgentError::RemoteSession(format!("JSON LAN no válido: {error}")))
}

fn unwrap_signed_lan_signal(payload: &str, public_key: &str) -> Result<String> {
    let envelope: Value = serde_json::from_str(payload)
        .map_err(|error| AgentError::RemoteSession(format!("Sobre LAN no válido: {error}")))?;
    let message = envelope
        .get("payload")
        .and_then(Value::as_str)
        .ok_or_else(|| AgentError::RemoteSession("Falta la señal LAN firmada.".to_owned()))?;
    let signature = envelope
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| AgentError::RemoteSession("Falta la firma de la señal LAN.".to_owned()))?;
    if envelope.get("type").and_then(Value::as_str) != Some("signed-signal")
        || !verify_message_signature(public_key, message.as_bytes(), signature)
    {
        return Err(AgentError::RemoteSession(
            "La firma de la señalización LAN no es válida.".to_owned(),
        ));
    }
    Ok(message.to_owned())
}

async fn send_lan_json<S>(websocket: &mut WebSocketStream<S>, value: Value) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    websocket
        .send(Message::Text(value.to_string().into()))
        .await
        .map_err(|error| AgentError::RemoteSession(error.to_string()))
}

async fn send_signed_lan_signal<S>(
    websocket: &mut WebSocketStream<S>,
    identity: &LanIdentity,
    signal: Value,
) -> std::result::Result<(), tokio_tungstenite::tungstenite::Error>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let payload = signal.to_string();
    let signature = identity.sign_message(payload.as_bytes());
    let envelope = json!({
        "type": "signed-signal",
        "payload": payload,
        "signature": signature
    });
    websocket
        .send(Message::Text(envelope.to_string().into()))
        .await
}

async fn send_lan_error<S>(websocket: &mut WebSocketStream<S>, session_id: &str, message: &str)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let _ = send_lan_json(
        websocket,
        json!({ "type": "error", "sessionId": session_id, "message": message }),
    )
    .await;
}

fn is_session_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn unix_time_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

fn is_lan_peer_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            address.is_private()
                || address.is_loopback()
                || (address.octets()[0] == 169 && address.octets()[1] == 254)
        }
        IpAddr::V6(_) => false,
    }
}

fn safe_lan_peer_name(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .filter(|character| !character.is_control())
        .take(80)
        .collect();
    if cleaned.is_empty() {
        "Equipo JRemote".to_owned()
    } else {
        cleaned
    }
}

async fn run_session(
    client: ApiClient,
    token: Zeroizing<String>,
    config: AgentConfig,
    session_id: String,
    mut remote_access: watch::Receiver<bool>,
) -> Result<()> {
    if !*remote_access.borrow() {
        return Ok(());
    }

    let progress = AgentProgress::new();
    progress.record(
        "agent-session",
        "started",
        "El agente recibió la solicitud de sesión.",
        json!({}),
    );
    progress.record(
        "agent-environment",
        "completed",
        "Sistema operativo del agente detectado.",
        agent_environment_payload(),
    );
    let url = client
        .signaling_url(&session_id, "agent")
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let authorization = format!("Bearer {}", token.as_str());
    request.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&authorization)
            .map_err(|error| AgentError::RemoteSession(error.to_string()))?,
    );

    let (websocket, _) = connect_async(request)
        .await
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    progress.record(
        "backend-signaling",
        "completed",
        "El agente conectó su WebSocket de señalización con el backend.",
        json!({ "transport": "websocket" }),
    );
    info!(
        session_id,
        role = "agent",
        "Conectado al canal de señalización de la sesión remota."
    );
    run_session_with_websocket(
        config,
        session_id,
        remote_access,
        websocket,
        progress,
        None,
        None,
        None,
        None,
        None,
    )
    .await
}

async fn run_session_with_websocket<S>(
    config: AgentConfig,
    session_id: String,
    mut remote_access: watch::Receiver<bool>,
    websocket: WebSocketStream<S>,
    progress: AgentProgress,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    local_identity: Option<Arc<LanIdentity>>,
    expected_peer_public_key: Option<String>,
    control_authorized_override: Option<Arc<AtomicBool>>,
    requester: Option<(String, String, String)>,
) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut websocket_sender, mut websocket_receiver) = websocket.split();
    let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<OutboundMessage>();
    let writer_session_id = session_id.clone();
    tokio::spawn(async move {
        while let Some(message) = outbound_rx.recv().await {
            let message_type = message_type(&message.payload);
            let payload = if let Some(identity) = local_identity.as_ref() {
                let signature = identity.sign_message(message.payload.as_bytes());
                json!({
                    "type": "signed-signal",
                    "payload": message.payload,
                    "signature": signature
                })
                .to_string()
            } else {
                message.payload
            };
            let result = websocket_sender
                .send(Message::Text(payload.into()))
                .await
                .map_err(|error| error.to_string());
            if let Some(completion) = message.completion {
                let _ = completion.send(result.clone());
            }
            if let Err(reason) = result {
                warn!(
                    session_id = writer_session_id,
                    message_type, reason, "No se pudo enviar señalización al visor."
                );
                break;
            }
            if message_type != "ice-candidate" {
                info!(
                    session_id = writer_session_id,
                    message_type, "Señalización enviada al backend."
                );
            }
        }
    });

    let mut peer: Option<Box<dyn PeerConnection>> = None;
    let control_authorized =
        control_authorized_override.unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
    let mut control_expiration_task: Option<tokio::task::JoinHandle<()>> = None;
    let mut pending_candidates = Vec::new();
    let result = async {
        loop {
            if !*remote_access.borrow() {
                break;
            }
            let message = tokio::select! {
                changed = remote_access.changed() => {
                    if changed.is_err() || !*remote_access.borrow() {
                        info!(session_id, "Se revocó el acceso remoto de la sesión.");
                        break;
                    }
                    continue;
                }
                message = websocket_receiver.next() => message,
            };
            let Some(message) = message else {
                break;
            };
            let message = message.map_err(|error| AgentError::RemoteSession(error.to_string()))?;
            if let Message::Text(payload) = message {
                let payload = if let Some(public_key) = expected_peer_public_key.as_deref() {
                    unwrap_signed_lan_signal(payload.as_str(), public_key)?
                } else {
                    payload.to_string()
                };
                let signal: Value = serde_json::from_str(&payload)
                    .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                match signal.get("type").and_then(Value::as_str) {
                    Some("offer") => {
                        info!(session_id, "Oferta WebRTC recibida del visor.");
                        progress.record(
                            "webrtc-offer",
                            "completed",
                            "El agente recibió la oferta WebRTC del visor.",
                            json!({}),
                        );
                        let description = signal.get("description").ok_or_else(|| {
                            AgentError::RemoteSession(
                                "La oferta WebRTC no contiene una descripción.".to_owned(),
                            )
                        })?;
                        let sdp =
                            description
                                .get("sdp")
                                .and_then(Value::as_str)
                                .ok_or_else(|| {
                                    AgentError::RemoteSession(
                                        "La oferta WebRTC no contiene SDP.".to_owned(),
                                    )
                                })?;
                        info!(
                            session_id,
                            offered_video_codecs = ?sdp_video_codecs(sdp),
                            "Códecs de vídeo recibidos en la oferta SDP."
                        );
                        if description.get("type").and_then(Value::as_str) != Some("offer") {
                            return Err(AgentError::RemoteSession(
                                "El tipo de descripción WebRTC no es offer.".to_owned(),
                            ));
                        }

                        if let Some(previous_peer) = peer.take() {
                            info!(
                                session_id,
                                "Cerrando PeerConnection anterior para renegociar."
                            );
                            let _ = previous_peer.close().await;
                        }
                        let next_peer = create_peer(
                            &session_id,
                            outbound_tx.clone(),
                            config.audio_bitrate_bps,
                            Arc::clone(&control_authorized),
                            progress.clone(),
                            local_event_sender.clone(),
                            requester.clone(),
                        )
                        .await?;
                        progress.record(
                            "webrtc-peer",
                            "active",
                            "PeerConnection del agente creada; aplicando la oferta.",
                            json!({}),
                        );
                        info!(
                            session_id,
                            "PeerConnection creado; aplicando oferta remota."
                        );
                        let offer = RTCSessionDescription::offer(sdp.to_owned())
                            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        next_peer
                            .set_remote_description(offer)
                            .await
                            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        progress.record(
                            "webrtc-offer",
                            "completed",
                            "La oferta del visor quedó aplicada en el agente.",
                            json!({}),
                        );
                        for candidate in pending_candidates.drain(..) {
                            next_peer
                                .add_ice_candidate(candidate)
                                .await
                                .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        }
                        info!(
                            session_id,
                            "Oferta remota aplicada; creando respuesta WebRTC."
                        );
                        let answer = next_peer
                            .create_answer(None)
                            .await
                            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        next_peer
                            .set_local_description(answer)
                            .await
                            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        let local_description =
                            next_peer.local_description().await.ok_or_else(|| {
                                AgentError::RemoteSession(
                                    "No se generó la respuesta WebRTC.".to_owned(),
                                )
                            })?;
                        let negotiated_video_codecs = sdp_video_codecs(&local_description.sdp);
                        info!(
                            session_id,
                            negotiated_video_codecs = ?negotiated_video_codecs,
                            h264_negotiated = negotiated_video_codecs
                                .iter()
                                .any(|codec| codec.to_ascii_lowercase().starts_with("h264/")),
                            "Respuesta SDP preparada; ICE continúa mediante trickle."
                        );
                        progress.record(
                            "webrtc-answer",
                            "completed",
                            "El agente preparó la respuesta SDP; ICE continúa negociándose.",
                            json!({
                                "videoCodecs": negotiated_video_codecs
                            }),
                        );
                        peer = Some(next_peer);
                        let answer = json!({
                            "type": "answer",
                            "sessionId": session_id,
                            "description": {
                                "type": "answer",
                                "sdp": local_description.sdp
                            }
                        });
                        queue_signal(&outbound_tx, answer.to_string())
                            .map_err(AgentError::RemoteSession)?;
                    }
                    Some("close") => {
                        let reason = signal
                            .get("reason")
                            .and_then(|value| value.as_str())
                            .unwrap_or("");
                        info!(session_id, reason, "El backend cerró la sesión.");
                        break;
                    }
                    Some("error") => {
                        let status = signal
                            .get("status")
                            .and_then(|value| value.as_u64())
                            .unwrap_or_default();
                        let reason = signal
                            .get("message")
                            .and_then(|value| value.as_str())
                            .unwrap_or("");
                        warn!(
                            session_id,
                            status, reason, "El backend rechazó la señalización."
                        );
                        break;
                    }
                    Some("ready") => {
                        progress.record(
                            "agent-session",
                            "completed",
                            "El agente confirmó que la sesión remota está lista para negociar WebRTC.",
                            json!({}),
                        );
                        progress.record(
                            "agent-pairing",
                            "completed",
                            "El backend confirmó el emparejamiento entre visor y agente.",
                            json!({}),
                        );
                        info!(
                            session_id,
                            "El backend confirmó que visor y agente están emparejados."
                        );
                    }
                    Some("control-access") => {
                        let allowed = signal
                            .get("allowed")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let expires_at = signal.get("expiresAt").and_then(Value::as_u64);
                        let remaining = expires_at.map(|expires_at| {
                            let now = SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map(|duration| duration.as_millis() as u64)
                                .unwrap_or_default();
                            expires_at.saturating_sub(now)
                        });
                        let allowed = allowed && remaining.is_none_or(|duration| duration > 0);
                        control_authorized.store(allowed, Ordering::Release);
                        if let Some(task) = control_expiration_task.take() {
                            task.abort();
                        }
                        if let Some(remaining) = remaining.filter(|_| allowed) {
                            let authorization = Arc::clone(&control_authorized);
                            control_expiration_task = Some(tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(remaining)).await;
                                authorization.store(false, Ordering::Release);
                            }));
                        }
                        info!(
                            session_id,
                            allowed,
                            expires_at = expires_at.unwrap_or_default(),
                            "El backend actualizó el permiso de control remoto para esta sesión."
                        );
                    }
                    Some("ice-candidate") => {
                        let candidate_value = signal.get("candidate").ok_or_else(|| {
                            AgentError::RemoteSession(
                                "El mensaje ICE no contiene un candidato.".to_owned(),
                            )
                        })?;
                        if candidate_value.is_null() {
                            debug!(session_id, "Finalizó la recolección ICE del visor.");
                            continue;
                        }
                        let candidate: RTCIceCandidateInit =
                            serde_json::from_value(candidate_value.clone()).map_err(|error| {
                                AgentError::RemoteSession(format!(
                                    "Candidato ICE del visor no válido: {error}"
                                ))
                            })?;
                        if let Some(peer) = peer.as_ref() {
                            peer.add_ice_candidate(candidate)
                                .await
                                .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
                        } else {
                            pending_candidates.push(candidate);
                        }
                        debug!(session_id, "Candidato ICE del visor aplicado.");
                    }
                    None => {
                        warn!(session_id, "Mensaje del backend sin tipo de señalización.");
                    }
                    Some(_) => {
                        return Err(AgentError::RemoteSession(
                            "El servidor envió un mensaje de señalización no compatible."
                                .to_owned(),
                        ));
                    }
                }
            } else if let Message::Close(frame) = message {
                if let Some(frame) = frame {
                    info!(
                        session_id,
                        close_code = %frame.code,
                        close_reason = %frame.reason,
                        "El WebSocket de señalización se cerró."
                    );
                } else {
                    info!(
                        session_id,
                        "El WebSocket de señalización se cerró sin detalle."
                    );
                }
                break;
            }
        }
        Ok(())
    }
    .await;

    if let Some(task) = control_expiration_task {
        task.abort();
        let _ = task.await;
    }

    if let Err(error) = &result {
        let detail = bounded_detail(error.to_string());
        warn!(session_id, reason = %detail, "Falló el procesamiento de la sesión remota.");
        let payload = json!({
            "type": "error",
            "sessionId": session_id,
            "message": detail
        });
        if let Err(send_error) = send_signal_and_wait(&outbound_tx, payload.to_string()).await {
            warn!(
                session_id,
                reason = %send_error,
                "No se pudo reportar el error de sesión al backend."
            );
        }
    }

    if let Some(peer) = peer {
        let _ = peer.close().await;
    }
    result
}

async fn create_peer(
    session_id: &str,
    outbound: OutboundSender,
    audio_bitrate_bps: u32,
    control_authorized: Arc<AtomicBool>,
    progress: AgentProgress,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    requester: Option<(String, String, String)>,
) -> Result<Box<dyn PeerConnection>> {
    let (estimator, target_bitrate) =
        ReportingEstimator::new(Gcc::new(4_000_000.0, 300_000.0, 8_000_000.0));
    let mut media_engine = MediaEngine::default();
    media_engine
        .register_default_codecs()
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let codec = RTCRtpCodec {
        mime_type: MIME_TYPE_H264.to_owned(),
        clock_rate: 90_000,
        channels: 0,
        sdp_fmtp_line: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e02a"
            .to_owned(),
        rtcp_feedback: vec![],
    };
    media_engine
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: codec.clone(),
                payload_type: 126,
            },
            RtpCodecKind::Video,
        )
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let registry = configure_congestion_control(
        Registry::new(),
        estimator,
        CongestionFeedback::Twcc,
        &mut media_engine,
    )
    .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let registry = register_default_interceptors(registry, &mut media_engine)
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let session_handler = Arc::new(SessionPeerHandler {
        session_id: session_id.to_owned(),
        outbound,
        video_session: OnceLock::new(),
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        audio_session: OnceLock::new(),
        #[cfg(target_os = "linux")]
        remote_input_hub: Arc::new(remote_input::RemoteInputHub::new()),
        #[cfg(target_os = "windows")]
        remote_control_enabled: Arc::new(AtomicBool::new(false)),
        audio_bitrate_bps,
        control_authorized,
        local_event_sender,
        requester,
        control_request_reported: Arc::new(AtomicBool::new(false)),
        progress,
    });
    let handler: Arc<dyn PeerConnectionEventHandler> = session_handler.clone();
    let configuration = RTCConfigurationBuilder::default()
        .with_ice_servers(vec![RTCIceServer {
            urls: vec!["stun:stun.l.google.com:19302".to_owned()],
            ..Default::default()
        }])
        .build();
    let peer = PeerConnectionBuilder::new()
        .with_configuration(configuration)
        .with_media_engine(media_engine)
        .with_interceptor_registry(registry)
        .with_handler(handler)
        .with_data_channel_send_buffer_limit(4 * 1024 * 1024)
        .with_udp_addrs(vec!["0.0.0.0:0"])
        .build()
        .await
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    let ssrc = video_ssrc(session_id);
    let track = Arc::new(
        TrackLocalStaticSample::new(
            Instant::now(),
            MediaStreamTrack::new(
                "jremote-screen".to_owned(),
                "jremote-screen".to_owned(),
                "JRemote screen".to_owned(),
                RtpCodecKind::Video,
                vec![RTCRtpEncodingParameters {
                    rtp_coding_parameters: RTCRtpCodingParameters {
                        ssrc: Some(ssrc),
                        ..Default::default()
                    },
                    codec,
                    ..Default::default()
                }],
            ),
        )
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?,
    );
    let sender = peer
        .add_track(Arc::clone(&track) as Arc<dyn TrackLocal>)
        .await
        .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
    info!(
        session_id,
        track_id = "jremote-screen",
        media_kind = "video",
        codec = "H264",
        "Pista de vídeo añadida al PeerConnection."
    );
    session_handler
        .video_session
        .set(VideoSession {
            track,
            sender,
            ssrc,
            target_bitrate,
        })
        .map_err(|_| {
            AgentError::RemoteSession(
                "No se pudo registrar la pista H.264 de la sesión.".to_owned(),
            )
        })?;
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let ssrc = audio_ssrc(session_id);
        let codec = RTCRtpCodec {
            mime_type: MIME_TYPE_OPUS.to_owned(),
            clock_rate: 48_000,
            channels: 2,
            sdp_fmtp_line: "minptime=10;useinbandfec=1".to_owned(),
            rtcp_feedback: vec![],
        };
        let track = Arc::new(
            TrackLocalStaticSample::new(
                Instant::now(),
                MediaStreamTrack::new(
                    "jremote-system-audio".to_owned(),
                    "jremote-screen".to_owned(),
                    "JRemote system audio".to_owned(),
                    RtpCodecKind::Audio,
                    vec![RTCRtpEncodingParameters {
                        rtp_coding_parameters: RTCRtpCodingParameters {
                            ssrc: Some(ssrc),
                            ..Default::default()
                        },
                        codec,
                        ..Default::default()
                    }],
                ),
            )
            .map_err(|error| AgentError::RemoteSession(error.to_string()))?,
        );
        let sender = peer
            .add_track(Arc::clone(&track) as Arc<dyn TrackLocal>)
            .await
            .map_err(|error| AgentError::RemoteSession(error.to_string()))?;
        session_handler
            .audio_session
            .set(AudioSession {
                track,
                sender,
                ssrc,
            })
            .map_err(|_| {
                AgentError::RemoteSession(
                    "No se pudo registrar la pista Opus de audio del sistema.".to_owned(),
                )
            })?;
        info!(
            session_id,
            track_id = "jremote-system-audio",
            media_kind = "audio",
            codec = "Opus",
            sample_rate = 48_000,
            channels = 2,
            "Pista de audio del sistema añadida al PeerConnection."
        );
    }
    Ok(Box::new(peer))
}

fn sdp_video_codecs(sdp: &str) -> Vec<String> {
    let mut in_video_section = false;
    let mut codecs = Vec::new();
    for line in sdp.lines() {
        if line.starts_with("m=") {
            in_video_section = line.starts_with("m=video ");
        } else if in_video_section && let Some(codec) = line.strip_prefix("a=rtpmap:") {
            let Some((_, name)) = codec.split_once(' ') else {
                continue;
            };
            if !codecs.iter().any(|existing| existing == name) {
                codecs.push(name.to_owned());
            }
        }
    }
    codecs
}

#[derive(Clone)]
struct SessionPeerHandler {
    session_id: String,
    outbound: OutboundSender,
    progress: AgentProgress,
    video_session: OnceLock<VideoSession>,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    audio_session: OnceLock<AudioSession>,
    #[cfg(target_os = "linux")]
    remote_input_hub: Arc<remote_input::RemoteInputHub>,
    #[cfg(target_os = "windows")]
    remote_control_enabled: Arc<AtomicBool>,
    audio_bitrate_bps: u32,
    control_authorized: Arc<AtomicBool>,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    requester: Option<(String, String, String)>,
    control_request_reported: Arc<AtomicBool>,
}

fn report_local_control_request(
    sender: Option<&mpsc::UnboundedSender<Value>>,
    reported: &AtomicBool,
    session_id: &str,
    requester: Option<&(String, String, String)>,
) {
    let Some(sender) = sender else {
        return;
    };
    if reported.swap(true, Ordering::AcqRel) {
        return;
    }
    let (peer_name, peer_ip, peer_fingerprint) = requester
        .map(|(name, ip, fingerprint)| (name.as_str(), ip.as_str(), fingerprint.as_str()))
        .unwrap_or(("Equipo remoto", "desconocido", ""));
    let _ = sender.send(json!({
        "type": "event",
        "event": "lan-control-request",
        "timestamp": unix_time_millis().to_string(),
        "data": {
            "sessionId": session_id,
            "peerName": peer_name,
            "peerIp": peer_ip,
            "peerFingerprint": peer_fingerprint
        }
    }));
    info!(
        session_id,
        peer_ip, "El visor solicitó control remoto; se requiere aprobación local."
    );
}

#[derive(Clone)]
struct VideoSession {
    track: Arc<TrackLocalStaticSample>,
    sender: Arc<dyn RtpSender>,
    ssrc: SSRC,
    target_bitrate: Arc<AtomicU64>,
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
#[derive(Clone)]
struct AudioSession {
    track: Arc<TrackLocalStaticSample>,
    sender: Arc<dyn RtpSender>,
    ssrc: SSRC,
}

struct ReportingEstimator<E: BandwidthEstimator> {
    inner: E,
    target: Arc<AtomicU64>,
}

impl<E: BandwidthEstimator> ReportingEstimator<E> {
    fn new(inner: E) -> (Self, Arc<AtomicU64>) {
        let target = Arc::new(AtomicU64::new(inner.target_bitrate().to_bits()));
        (
            Self {
                inner,
                target: Arc::clone(&target),
            },
            target,
        )
    }

    fn publish(&self) {
        self.target
            .store(self.inner.target_bitrate().to_bits(), Ordering::Relaxed);
    }
}

impl<E: BandwidthEstimator> BandwidthEstimator for ReportingEstimator<E> {
    fn on_reports(&mut self, now: Instant, reports: &[PacketReport]) {
        self.inner.on_reports(now, reports);
        self.publish();
    }

    fn target_bitrate(&self) -> f64 {
        self.inner.target_bitrate()
    }

    fn handle_timeout(&mut self, now: Instant) {
        self.inner.handle_timeout(now);
        self.publish();
    }

    fn poll_timeout(&self) -> Option<Instant> {
        self.inner.poll_timeout()
    }

    fn stats(&self) -> EstimatorStats {
        self.inner.stats()
    }
}

fn video_ssrc(session_id: &str) -> SSRC {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    session_id.hash(&mut hasher);
    (hasher.finish() as u32).max(1)
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn audio_ssrc(session_id: &str) -> SSRC {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    session_id.hash(&mut hasher);
    "audio".hash(&mut hasher);
    let ssrc = (hasher.finish() as u32).max(1);
    if ssrc == video_ssrc(session_id) {
        ssrc.wrapping_add(1).max(1)
    } else {
        ssrc
    }
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for SessionPeerHandler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        let candidate = match event.candidate.to_json() {
            Ok(candidate) => candidate,
            Err(error) => {
                warn!(
                    session_id = %self.session_id,
                    reason = %error,
                    "No se pudo serializar el candidato ICE local."
                );
                return;
            }
        };
        let payload = json!({
            "type": "ice-candidate",
            "sessionId": self.session_id,
            "candidate": candidate
        });
        if let Err(error) = queue_signal(&self.outbound, payload.to_string()) {
            warn!(
                session_id = %self.session_id,
                reason = %error,
                "No se pudo enviar el candidato ICE local."
            );
        }
    }

    async fn on_ice_connection_state_change(&self, state: RTCIceConnectionState) {
        info!(session_id = %self.session_id, state = ?state, "Cambio de estado ICE.");
        let state_name = format!("{state:?}");
        let normalized_state = state_name.to_ascii_lowercase();
        let status = match normalized_state.as_str() {
            "connected" | "completed" => "completed",
            "failed" => "error",
            "disconnected" | "closed" => "warning",
            "checking" => "active",
            _ => "info",
        };
        self.progress.record(
            "ice-connectivity",
            status,
            &format!("ICE del agente: {state_name}."),
            json!({ "state": state_name }),
        );
    }

    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        debug!(session_id = %self.session_id, state = ?state, "Cambio de estado de recolección ICE.");
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        info!(session_id = %self.session_id, state = ?state, "Cambio de estado del PeerConnection.");
        let state_name = format!("{state:?}");
        let payload = match state {
            RTCPeerConnectionState::Connected => Some(json!({
                "type": "peer-state",
                "sessionId": self.session_id,
                "state": "connected"
            })),
            RTCPeerConnectionState::Failed => Some(json!({
                "type": "peer-state",
                "sessionId": self.session_id,
                "state": "failed",
                "message": "El PeerConnection del agente pasó al estado failed."
            })),
            _ => None,
        };
        match state {
            RTCPeerConnectionState::Connected => {
                self.progress.record(
                    "webrtc-peer",
                    "completed",
                    "La PeerConnection del agente está conectada.",
                    json!({ "state": state_name }),
                );
                self.progress.record(
                    "webrtc-peer-state",
                    "completed",
                    "La PeerConnection del agente está conectada.",
                    json!({ "state": state_name }),
                );
            }
            RTCPeerConnectionState::Failed => {
                self.progress.record(
                    "webrtc-peer",
                    "error",
                    "La PeerConnection del agente falló.",
                    json!({ "state": state_name }),
                );
                self.progress.record(
                    "webrtc-peer-state",
                    "error",
                    "La PeerConnection del agente falló.",
                    json!({ "state": state_name }),
                );
            }
            _ => {}
        }
        if let Some(payload) = payload {
            if let Err(error) = queue_signal(&self.outbound, payload.to_string()) {
                warn!(
                    session_id = %self.session_id,
                    reason = %error,
                    "No se pudo informar el estado del PeerConnection al backend."
                );
            }
        }
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let channel_label = match channel.label().await {
            Ok(label) => label,
            Err(error) => {
                warn!(
                    session_id = %self.session_id,
                    reason = %error,
                    "No se pudo identificar el DataChannel recibido."
                );
                return;
            }
        };
        #[cfg(target_os = "linux")]
        if channel_label == "jremote-pointer-v1" {
            let hub = Arc::clone(&self.remote_input_hub);
            hub.set_pointer_channel(Some(Arc::clone(&channel)));
            let session_id = self.session_id.clone();
            tokio::spawn(remote_input::receive_pointer_channel(
                channel, hub, session_id,
            ));
            return;
        }
        #[cfg(target_os = "windows")]
        if channel_label == "jremote-pointer-v1" {
            let control_authorized = Arc::clone(&self.control_authorized);
            let control_enabled = Arc::clone(&self.remote_control_enabled);
            let session_id = self.session_id.clone();
            tokio::spawn(remote_input_windows::receive_pointer_channel(
                channel,
                control_authorized,
                control_enabled,
                session_id,
            ));
            return;
        }
        if channel_label == "jremote-wallpaper-v1" {
            let session_id = self.session_id.clone();
            tokio::spawn(exchange_wallpaper_channel(channel, session_id));
            return;
        }
        if channel_label != "jremote-screen-v1" {
            warn!(
                session_id = %self.session_id,
                channel_label,
                "Se ignoró un DataChannel con etiqueta no reconocida."
            );
            return;
        }
        let session_id = self.session_id.clone();
        let outbound = self.outbound.clone();
        let progress = self.progress.clone();
        let video_session = self.video_session.get().cloned();
        let control_authorized = Arc::clone(&self.control_authorized);
        let local_event_sender = self.local_event_sender.clone();
        let requester = self.requester.clone();
        let control_request_reported = Arc::clone(&self.control_request_reported);
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        let audio_session = self.audio_session.get().cloned();
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        let audio_bitrate_bps = self.audio_bitrate_bps;
        #[cfg(target_os = "linux")]
        let remote_input_hub = Arc::clone(&self.remote_input_hub);
        #[cfg(target_os = "windows")]
        let remote_control_enabled = Arc::clone(&self.remote_control_enabled);
        info!(session_id, "Canal de datos recibido desde el visor.");
        tokio::spawn(async move {
            #[cfg(target_os = "linux")]
            let (audio_stop_tx, audio_task) = {
                let (stop_tx, stop_rx) = oneshot::channel();
                let audio_session_id = session_id.clone();
                let audio_task = tokio::spawn(async move {
                    if let Some(audio_session) = audio_session {
                        send_system_audio(
                            audio_session,
                            audio_bitrate_bps,
                            audio_session_id,
                            stop_rx,
                        )
                        .await;
                    }
                });
                (stop_tx, audio_task)
            };
            #[cfg(target_os = "linux")]
            let mut audio_stop_tx = Some(audio_stop_tx);
            #[cfg(target_os = "windows")]
            let (mut audio_stop_tx, audio_task) = {
                let (stop_tx, stop_rx) = oneshot::channel();
                let audio_session_id = session_id.clone();
                let audio_task = tokio::spawn(async move {
                    if let Some(audio_session) = audio_session {
                        windows_audio::send_system_audio(
                            audio_session.track,
                            audio_session.sender,
                            audio_session.ssrc,
                            audio_bitrate_bps,
                            audio_session_id,
                            stop_rx,
                        )
                        .await;
                    }
                });
                (Some(stop_tx), audio_task)
            };
            if let Err(error) = send_screen(
                Arc::clone(&channel),
                &session_id,
                video_session,
                control_authorized,
                progress,
                local_event_sender,
                requester,
                control_request_reported,
                #[cfg(target_os = "linux")]
                remote_input_hub,
                #[cfg(target_os = "windows")]
                remote_control_enabled,
                #[cfg(target_os = "linux")]
                &mut audio_stop_tx,
                #[cfg(target_os = "windows")]
                &mut audio_stop_tx,
            )
            .await
            {
                if data_channel_is_closing(channel.as_ref()).await {
                    info!(
                        session_id,
                        reason = %error,
                        "Se detuvo el envío de pantalla al cerrarse el canal remoto."
                    );
                } else {
                    warn!(session_id, reason = %error, "No se pudo capturar o enviar la pantalla remota.");
                    let payload = json!({
                        "type": "error",
                        "sessionId": session_id,
                        "message": error
                    })
                    .to_string();
                    if let Err(send_error) = queue_signal(&outbound, payload) {
                        warn!(
                            session_id,
                            reason = %send_error,
                            "No se pudo notificar el error de captura al backend."
                        );
                    }
                }
            }
            #[cfg(target_os = "linux")]
            {
                if let Some(stop_tx) = audio_stop_tx.take() {
                    let _ = stop_tx.send(());
                }
                if let Err(error) = audio_task.await {
                    warn!(session_id, reason = %error, "Falló la tarea de audio del sistema.");
                }
            }
            #[cfg(target_os = "windows")]
            {
                if let Some(stop_tx) = audio_stop_tx.take() {
                    let _ = stop_tx.send(());
                }
                if let Err(error) = audio_task.await {
                    warn!(session_id, reason = %error, "Falló la tarea WASAPI de audio del sistema.");
                }
            }
        });
    }
}

#[cfg(target_os = "linux")]
enum AudioCaptureEvent {
    Packet {
        data: bytes::Bytes,
        duration: Duration,
    },
    Failed(String),
}

#[cfg(target_os = "linux")]
fn run_audio_capture(
    bitrate_bps: u32,
    stop: Arc<std::sync::atomic::AtomicBool>,
    events: mpsc::Sender<AudioCaptureEvent>,
) {
    let mut capture = match crate::audio::AudioEncoder::initialize(bitrate_bps) {
        Ok(capture) => capture,
        Err(error) => {
            let _ = events.blocking_send(AudioCaptureEvent::Failed(error));
            return;
        }
    };
    while !stop.load(Ordering::Acquire) {
        match capture.try_pull_packet(Duration::from_millis(100)) {
            Ok(Some((data, duration))) => {
                if events
                    .blocking_send(AudioCaptureEvent::Packet { data, duration })
                    .is_err()
                {
                    return;
                }
            }
            Ok(None) => {}
            Err(error) => {
                let _ = events.blocking_send(AudioCaptureEvent::Failed(error));
                return;
            }
        }
    }
}

#[cfg(target_os = "linux")]
async fn send_system_audio(
    audio: AudioSession,
    bitrate_bps: u32,
    session_id: String,
    mut stop: oneshot::Receiver<()>,
) {
    let payload_type = match audio.sender.get_parameters().await {
        Ok(parameters) => parameters
            .rtp_parameters
            .codecs
            .iter()
            .find(|codec| {
                codec
                    .rtp_codec
                    .mime_type
                    .eq_ignore_ascii_case(MIME_TYPE_OPUS)
            })
            .map(|codec| codec.payload_type),
        Err(error) => {
            warn!(
                session_id,
                reason = %error,
                "No se pudieron consultar los parámetros RTP de audio."
            );
            return;
        }
    };
    let Some(payload_type) = payload_type else {
        warn!(session_id, "No se negoció un payload RTP para Opus.");
        return;
    };
    info!(
        session_id,
        track_id = "jremote-system-audio",
        ssrc = audio.ssrc,
        payload_type,
        bitrate_bps,
        "Iniciando envío de audio del sistema por RTP."
    );

    loop {
        let (events_tx, mut events_rx) = mpsc::channel(5);
        let stop_capture = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop_capture);
        let worker = tokio::task::spawn_blocking(move || {
            run_audio_capture(bitrate_bps, worker_stop, events_tx)
        });
        let capture_error = loop {
            tokio::select! {
                _ = &mut stop => {
                    stop_capture.store(true, Ordering::Release);
                    drop(events_rx);
                    if let Err(error) = worker.await {
                        warn!(session_id, reason = %error, "Falló el cierre del worker PipeWire de audio.");
                    }
                    info!(session_id, "Envío de audio del sistema detenido.");
                    return;
                }
                event = events_rx.recv() => {
                    match event {
                        Some(AudioCaptureEvent::Packet { data, duration }) => {
                            let now = Instant::now();
                            let sample = Sample {
                                data,
                                timestamp: now,
                                duration,
                                ..Sample::new(now)
                            };
                            if let Err(error) = audio.track.write_sample(
                                audio.ssrc,
                                payload_type,
                                &sample,
                                &[],
                            ).await {
                                stop_capture.store(true, Ordering::Release);
                                drop(events_rx);
                                if let Err(join_error) = worker.await {
                                    warn!(session_id, reason = %join_error, "Falló el cierre del worker PipeWire de audio.");
                                }
                                warn!(
                                    session_id,
                                    reason = %error,
                                    "No se pudo enviar audio Opus por RTP."
                                );
                                return;
                            }
                        }
                        Some(AudioCaptureEvent::Failed(error)) => break error,
                        None => break "El worker de captura de audio terminó.".to_owned(),
                    }
                }
            }
        };
        stop_capture.store(true, Ordering::Release);
        drop(events_rx);
        if let Err(error) = worker.await {
            warn!(session_id, reason = %error, "Falló el worker PipeWire de audio.");
        }
        warn!(
            session_id,
            reason = %capture_error,
            "Se reiniciará la captura de audio del monitor de salida."
        );
        tokio::select! {
            _ = &mut stop => {
                info!(session_id, "Envío de audio del sistema detenido.");
                return;
            }
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
        }
    }
}

async fn exchange_wallpaper_channel(channel: Arc<dyn DataChannel>, session_id: String) {
    let mut source_device_id: Option<String> = None;
    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnOpen) => {
                if let Some(jpeg) = crate::wallpaper::local_wallpaper() {
                    if let Err(error) = channel.send(BytesMut::from(jpeg.as_slice())).await {
                        warn!(
                            session_id,
                            reason = %error,
                            "No se pudo enviar el fondo de pantalla al visor."
                        );
                        break;
                    }
                    info!(session_id, "Se envió la miniatura del fondo de pantalla.");
                }
            }
            Some(DataChannelEvent::OnMessage(message)) if message.is_string => {
                let metadata = serde_json::from_slice::<Value>(&message.data);
                source_device_id = metadata
                    .ok()
                    .filter(|value| {
                        value.get("type").and_then(Value::as_str) == Some("wallpaper-meta")
                            && value.get("version").and_then(Value::as_u64) == Some(1)
                    })
                    .and_then(|value| {
                        value
                            .get("deviceId")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                    })
                    .filter(|device_id| crate::wallpaper::is_device_id(device_id));
                if source_device_id.is_none() {
                    warn!(
                        session_id,
                        "Se ignoró metadato de wallpaper con formato o ID no válido."
                    );
                }
            }
            Some(DataChannelEvent::OnMessage(message)) => {
                if message.data.len() > crate::wallpaper::MAX_WALLPAPER_BYTES {
                    source_device_id = None;
                    warn!(
                        session_id,
                        "Se rechazó un wallpaper que supera el tamaño permitido."
                    );
                    continue;
                }
                if let Some(device_id) = source_device_id.take()
                    && let Err(error) =
                        crate::wallpaper::store_for_device(&device_id, &message.data)
                {
                    warn!(
                        session_id,
                        reason = %error,
                        "No se pudo guardar el wallpaper recibido."
                    );
                }
            }
            Some(DataChannelEvent::OnClose) | None => {
                info!(session_id, "Canal de intercambio de wallpaper cerrado.");
                break;
            }
            Some(DataChannelEvent::OnError) => {
                warn!(
                    session_id,
                    "El canal de intercambio de wallpaper informó un error."
                );
                break;
            }
            _ => {}
        }
    }
}

async fn send_screen(
    channel: Arc<dyn DataChannel>,
    session_id: &str,
    video_session: Option<VideoSession>,
    control_authorized: Arc<AtomicBool>,
    progress: AgentProgress,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    requester: Option<(String, String, String)>,
    control_request_reported: Arc<AtomicBool>,
    #[cfg(target_os = "linux")] remote_input_hub: Arc<remote_input::RemoteInputHub>,
    #[cfg(target_os = "linux")] audio_stop_tx: &mut Option<oneshot::Sender<()>>,
    #[cfg(target_os = "windows")] remote_control_enabled: Arc<AtomicBool>,
    #[cfg(target_os = "windows")] audio_stop_tx: &mut Option<oneshot::Sender<()>>,
) -> std::result::Result<(), String> {
    let label = channel.label().await.map_err(|error| error.to_string())?;
    info!(session_id, channel_label = %label, "Validando canal de datos de pantalla.");
    if label != "jremote-screen-v1" {
        return Err("Canal de datos remoto no reconocido.".to_owned());
    }

    wait_for_screen_channel_open(&channel, session_id).await?;
    #[cfg(target_os = "linux")]
    crate::session_state::refresh_login_session_state().await;
    let mut last_progress_sequence = 0;
    progress.record(
        "screen-data-channel",
        "completed",
        "El canal de pantalla WebRTC quedó abierto en el agente.",
        json!({}),
    );
    flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id).await;
    announce_access_capabilities(
        &channel,
        session_id,
        if cfg!(target_os = "linux") {
            "checking"
        } else {
            "unsupported"
        },
        None,
        None,
    )
    .await;
    progress.record(
        "capture-manager",
        "active",
        "CaptureManager está eligiendo e inicializando el proveedor de pantalla.",
        json!({}),
    );
    flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id).await;
    let capture = match CaptureManager::initialize().await {
        Ok(capture) => capture,
        Err(error) => {
            progress.record(
                "capture-manager",
                "error",
                &format!("CaptureManager no pudo iniciar la captura: {error}"),
                json!({ "captureProvider": "unknown" }),
            );
            flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id)
                .await;
            announce_access_capabilities(&channel, session_id, "unavailable", Some(&error), None)
                .await;
            #[cfg(any(target_os = "linux", target_os = "windows"))]
            if let Some(stop_tx) = audio_stop_tx.take() {
                let _ = stop_tx.send(());
            }
            return wait_for_screen_channel_close(&channel, session_id).await;
        }
    };
    let provider = capture.provider_name();
    announce_access_capabilities(
        &channel,
        session_id,
        "ready",
        Some("CaptureManager inicializó correctamente la captura de pantalla."),
        Some(provider),
    )
    .await;
    let provider_label = match provider {
        "xdg-desktop-portal/pipewire" => "PipeWire (XDG Desktop Portal)",
        "xcap" => "XCap",
        other => other,
    };
    info!(
        session_id,
        provider, "Proveedor de captura de pantalla seleccionado."
    );
    progress.record(
        "capture-provider",
        "completed",
        &format!("CaptureManager eligió {provider_label}."),
        json!({
            "captureProvider": provider,
            "captureProviderLabel": provider_label
        }),
    );
    progress.record(
        "capture-manager",
        "completed",
        "CaptureManager quedó inicializado con el proveedor elegido.",
        json!({ "captureProvider": provider }),
    );
    flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id).await;
    #[cfg(target_os = "linux")]
    {
        send_screen_linux(
            channel,
            session_id,
            capture,
            video_session,
            control_authorized,
            progress,
            last_progress_sequence,
            remote_input_hub,
            local_event_sender,
            requester,
            control_request_reported,
        )
        .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = video_session;
        #[cfg(not(target_os = "windows"))]
        let _ = control_authorized;
        send_screen_jpeg(
            channel,
            session_id,
            capture,
            progress,
            last_progress_sequence,
            local_event_sender,
            requester,
            control_request_reported,
            #[cfg(target_os = "windows")]
            control_authorized,
            #[cfg(target_os = "windows")]
            remote_control_enabled,
            #[cfg(target_os = "windows")]
            audio_stop_tx,
        )
        .await
    }
}

#[cfg(not(target_os = "linux"))]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct JpegVideoSettings {
    width: u32,
    height: u32,
    fps: u32,
    quality: u8,
}

#[cfg(not(target_os = "linux"))]
impl JpegVideoSettings {
    fn from_command(command: &Value) -> Option<Self> {
        match command.get("type").and_then(Value::as_str)? {
            "video-settings" => {
                let height = command
                    .get("height")
                    .and_then(Value::as_u64)
                    .and_then(|height| u32::try_from(height).ok())?;
                let fps = command
                    .get("fps")
                    .and_then(Value::as_u64)
                    .and_then(|fps| u32::try_from(fps).ok())?;
                let width = match height {
                    360 => 640,
                    480 => 854,
                    720 => 1280,
                    900 => 1600,
                    1080 => 1920,
                    _ => return None,
                };
                if !matches!(fps, 15 | 24 | 30 | 45 | 60) {
                    return None;
                }
                Some(Self {
                    width,
                    height,
                    fps,
                    quality: 65,
                })
            }
            "quality" => match command.get("profile").and_then(Value::as_str)? {
                "balanced" | "quality" => Some(Self {
                    width: 1920,
                    height: 1080,
                    fps: 30,
                    quality: 65,
                }),
                "performance" | "smooth" => Some(Self {
                    width: 1920,
                    height: 1080,
                    fps: 60,
                    quality: 65,
                }),
                "economy" => Some(Self {
                    width: 1280,
                    height: 720,
                    fps: 30,
                    quality: 55,
                }),
                _ => None,
            },
            _ => None,
        }
    }
}

#[cfg(not(target_os = "linux"))]
impl Default for JpegVideoSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30,
            quality: 65,
        }
    }
}

async fn data_channel_is_closing(channel: &dyn DataChannel) -> bool {
    matches!(
        channel.ready_state().await,
        Ok(RTCDataChannelState::Closing | RTCDataChannelState::Closed)
    )
}

async fn wait_for_screen_channel_open(
    channel: &Arc<dyn DataChannel>,
    session_id: &str,
) -> std::result::Result<(), String> {
    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnOpen) => return Ok(()),
            Some(DataChannelEvent::OnClose) | None => {
                return Err("El canal de pantalla se cerró antes de abrirse.".to_owned());
            }
            Some(DataChannelEvent::OnError) => {
                return Err("El canal de pantalla falló antes de abrirse.".to_owned());
            }
            Some(DataChannelEvent::OnMessage(_)) => {}
            _ => {}
        }
        debug!(
            session_id,
            "Esperando apertura del canal de pantalla WebRTC."
        );
    }
}

async fn wait_for_screen_channel_close(
    channel: &Arc<dyn DataChannel>,
    session_id: &str,
) -> std::result::Result<(), String> {
    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnClose) | None => {
                info!(
                    session_id,
                    "Se cerró el canal de pantalla mientras la captura no estaba disponible."
                );
                return Ok(());
            }
            Some(DataChannelEvent::OnError) => {
                return Err(
                    "El canal de pantalla falló mientras la captura no estaba disponible."
                        .to_owned(),
                );
            }
            Some(DataChannelEvent::OnMessage(_)) => {}
            _ => {}
        }
    }
}

async fn flush_agent_progress(
    channel: &Arc<dyn DataChannel>,
    progress: &AgentProgress,
    last_sequence: &mut u64,
    session_id: &str,
) {
    for (sequence, payload) in progress.events_after(*last_sequence) {
        *last_sequence = sequence;
        if let Err(error) = channel.send_text(&payload).await {
            warn!(
                session_id,
                sequence,
                reason = %error,
                "No se pudo enviar un evento de progreso del agente."
            );
            break;
        }
    }
}

#[cfg(not(target_os = "linux"))]
async fn send_screen_jpeg(
    channel: Arc<dyn DataChannel>,
    session_id: &str,
    mut capture: CaptureManager,
    progress: AgentProgress,
    mut last_progress_sequence: u64,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    requester: Option<(String, String, String)>,
    control_request_reported: Arc<AtomicBool>,
    #[cfg(target_os = "windows")] control_authorized: Arc<AtomicBool>,
    #[cfg(target_os = "windows")] remote_control_enabled: Arc<AtomicBool>,
    #[cfg(target_os = "windows")] audio_stop_tx: &mut Option<oneshot::Sender<()>>,
) -> std::result::Result<(), String> {
    let mut settings = JpegVideoSettings::default();
    let mut ticker = interval(Duration::from_secs_f64(1.0 / f64::from(settings.fps)));
    let mut progress_ticker = interval(Duration::from_millis(250));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    progress_ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut opened = true;
    let mut frame_id = 0_u32;
    let mut consecutive_capture_errors = 0_u8;
    let mut reported_first_capture_frame = false;
    #[cfg(target_os = "windows")]
    let mut last_cursor_diagnostics: Option<(Option<bool>, Option<String>)> = None;
    #[cfg(target_os = "windows")]
    let mut input_sequence = 0_u64;
    #[cfg(target_os = "windows")]
    let mut cursor_mode = remote_input_windows::CursorMode::Smooth;
    #[cfg(target_os = "windows")]
    let mut _cursor_visibility_guard: Option<remote_input_windows::CursorVisibilityGuard> = None;
    #[cfg(target_os = "windows")]
    let mut pressed_keys = HashSet::new();
    #[cfg(target_os = "windows")]
    let mut pressed_buttons = HashSet::new();
    progress.record(
        "screen-capture",
        "active",
        "El agente inició la captura de frames con el proveedor seleccionado.",
        json!({ "captureProvider": capture.provider_name() }),
    );
    flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id).await;
    channel
        .send_text(
            &json!({
                "type": "video-mode",
                "mode": "jpeg",
                "profile": "custom",
                "height": settings.height,
                "fps": settings.fps
            })
            .to_string(),
        )
        .await
        .map_err(|error| format!("No se pudo informar el modo JPEG al visor: {error}"))?;

    let result = loop {
        tokio::select! {
            biased;
            _ = progress_ticker.tick() => {
                flush_agent_progress(
                    &channel,
                    &progress,
                    &mut last_progress_sequence,
                    session_id,
                )
                .await;
            }
            event = channel.poll() => {
                match event {
                    Some(DataChannelEvent::OnOpen) => {
                        opened = true;
                        info!(session_id, "Canal WebRTC de pantalla listo.");
                    }
                    Some(DataChannelEvent::OnClose) | None => {
                        info!(session_id, "Canal WebRTC de pantalla cerrado.");
                        break Ok(());
                    }
                    Some(DataChannelEvent::OnError) => {
                        break Err("El canal WebRTC de pantalla informó un error.".to_owned());
                    }
                    Some(DataChannelEvent::OnMessage(message)) if message.is_string => {
                        match serde_json::from_slice::<Value>(&message.data) {
                            Ok(command) => {
                                #[cfg(target_os = "windows")]
                                if command.get("type").and_then(Value::as_str) == Some("remote-input") {
                                    match remote_input_windows::parse_message(
                                        &message.data,
                                        input_sequence,
                                    ) {
                                        Ok((sequence, input)) => {
                                            input_sequence = sequence;
                                            match input {
                                                remote_input_windows::RemoteInputCommand::Enable { cursor_mode: requested_cursor_mode } => {
                                                    if !control_authorized.load(Ordering::Acquire) {
                                                        report_local_control_request(
                                                            local_event_sender.as_ref(),
                                                            &control_request_reported,
                                                            &session_id,
                                                            requester.as_ref(),
                                                        );
                                                        remote_control_enabled.store(false, Ordering::Release);
                                                        release_remote_input(&mut pressed_keys, &mut pressed_buttons);
                                                        _cursor_visibility_guard = None;
                                                        cursor_mode = remote_input_windows::CursorMode::Smooth;
                                                        send_remote_input_status(&channel, session_id, "denied", Some("control-not-authorized")).await;
                                                        progress.record(
                                                            "remote-input",
                                                            "error",
                                                            "Windows rechazó el control remoto porque la sesión no está autorizada.",
                                                            json!({
                                                                "authorized": false,
                                                                "inputMethod": "SendInput",
                                                                "cursorMode": requested_cursor_mode.as_str()
                                                            }),
                                                        );
                                                        flush_agent_progress(
                                                            &channel,
                                                            &progress,
                                                            &mut last_progress_sequence,
                                                            session_id,
                                                        )
                                                        .await;
                                                        continue;
                                                    }
                                                    if cursor_mode != requested_cursor_mode {
                                                        _cursor_visibility_guard = None;
                                                        cursor_mode = requested_cursor_mode;
                                                        if cursor_mode == remote_input_windows::CursorMode::Native {
                                                            match remote_input_windows::ensure_cursor_visible() {
                                                                Ok(guard) => _cursor_visibility_guard = Some(guard),
                                                                Err(error) => {
                                                                    remote_control_enabled.store(false, Ordering::Release);
                                                                    release_remote_input(&mut pressed_keys, &mut pressed_buttons);
                                                                    cursor_mode = remote_input_windows::CursorMode::Smooth;
                                                                    send_remote_input_status(
                                                                        &channel,
                                                                        session_id,
                                                                        "error",
                                                                        Some("cursor-visibility-failed"),
                                                                    )
                                                                    .await;
                                                                    progress.record(
                                                                        "remote-input",
                                                                        "error",
                                                                        &format!("No se activó el modo nativo porque no se pudo hacer visible el cursor de Windows: {error}"),
                                                                        json!({
                                                                            "cursorMode": requested_cursor_mode.as_str(),
                                                                            "cursorVisibility": "failed",
                                                                            "inputMethod": "SendInput"
                                                                        }),
                                                                    );
                                                                    flush_agent_progress(
                                                                        &channel,
                                                                        &progress,
                                                                        &mut last_progress_sequence,
                                                                        session_id,
                                                                    )
                                                                    .await;
                                                                    continue;
                                                                }
                                                            }
                                                        }
                                                    }
                                                    send_remote_input_status(&channel, session_id, "requesting", None).await;
                                                    remote_control_enabled.store(true, Ordering::Release);
                                                    send_remote_input_status(&channel, session_id, "ready", None).await;
                                                    progress.record(
                                                        "remote-input",
                                                        "completed",
                                                        &format!(
                                                            "Control remoto de Windows habilitado en modo {} mediante SendInput.",
                                                            cursor_mode.as_str()
                                                        ),
                                                        json!({
                                                            "authorized": true,
                                                            "inputMethod": "SendInput",
                                                            "cursorMode": cursor_mode.as_str(),
                                                            "cursorCapture": "GetCursorInfo/DrawIconEx",
                                                            "cursorPosition": "GetPhysicalCursorPos"
                                                        }),
                                                    );
                                                    flush_agent_progress(
                                                        &channel,
                                                        &progress,
                                                        &mut last_progress_sequence,
                                                        session_id,
                                                    )
                                                    .await;
                                                    match remote_input_windows::current_pointer_position() {
                                                        Ok(position) => {
                                                            let acknowledgement = json!({
                                                                "type": "remote-pointer-ack",
                                                                "v": 1,
                                                                "seq": 0,
                                                                "status": "position",
                                                                "appliedX": position.x,
                                                                "appliedY": position.y,
                                                                "screenWidth": position.screen_width,
                                                                "screenHeight": position.screen_height,
                                                                "inputMethod": "SendInput",
                                                                "cursorMode": cursor_mode.as_str(),
                                                                "appliedAtUnixMs": SystemTime::now()
                                                                    .duration_since(UNIX_EPOCH)
                                                                    .unwrap_or_default()
                                                                    .as_secs_f64() * 1000.0
                                                            });
                                                            if let Err(error) = channel
                                                                .send_text(&acknowledgement.to_string())
                                                                .await
                                                            {
                                                                warn!(
                                                                    session_id,
                                                                    reason = %error,
                                                                    "No se pudo informar la posición inicial del cursor Windows."
                                                                );
                                                            }
                                                        }
                                                        Err(error) => {
                                                            progress.record(
                                                                "remote-pointer",
                                                                "warning",
                                                                &format!("No se pudo leer la posición inicial del cursor Windows: {error}"),
                                                                json!({ "inputMethod": "GetPhysicalCursorPos" }),
                                                            );
                                                            flush_agent_progress(
                                                                &channel,
                                                                &progress,
                                                                &mut last_progress_sequence,
                                                                session_id,
                                                            )
                                                            .await;
                                                        }
                                                    }
                                                }
                                                remote_input_windows::RemoteInputCommand::Disable => {
                                                    remote_control_enabled.store(false, Ordering::Release);
                                                    release_remote_input(&mut pressed_keys, &mut pressed_buttons);
                                                    _cursor_visibility_guard = None;
                                                    cursor_mode = remote_input_windows::CursorMode::Smooth;
                                                    send_remote_input_status(&channel, session_id, "disabled", None).await;
                                                    progress.record(
                                                        "remote-input",
                                                        "info",
                                                        "El visor desactivó el control remoto de Windows.",
                                                        json!({ "authorized": control_authorized.load(Ordering::Acquire) }),
                                                    );
                                                    flush_agent_progress(
                                                        &channel,
                                                        &progress,
                                                        &mut last_progress_sequence,
                                                        session_id,
                                                    )
                                                    .await;
                                                }
                                                input if control_authorized.load(Ordering::Acquire)
                                                    && remote_control_enabled.load(Ordering::Acquire) =>
                                                {
                                                    let result = match input {
                                                        remote_input_windows::RemoteInputCommand::PointerButton { button, pressed } => {
                                                            match (pressed, pressed_buttons.contains(&button)) {
                                                                (true, false) => {
                                                                    let result = remote_input_windows::set_button(button, true);
                                                                    if result.is_ok() {
                                                                        pressed_buttons.insert(button);
                                                                    }
                                                                    result
                                                                }
                                                                (false, true) => {
                                                                    let result = remote_input_windows::set_button(button, false);
                                                                    if result.is_ok() {
                                                                        pressed_buttons.remove(&button);
                                                                    }
                                                                    result
                                                                }
                                                                _ => Ok(())
                                                            }
                                                        }
                                                        remote_input_windows::RemoteInputCommand::PointerScroll { dx, dy } => {
                                                            remote_input_windows::scroll(dx, dy)
                                                        }
                                                        remote_input_windows::RemoteInputCommand::KeyboardKey { code, pressed } => {
                                                            match (pressed, pressed_keys.contains(&code)) {
                                                                (true, false) => {
                                                                    let result = remote_input_windows::set_key(&code, true);
                                                                    if result.is_ok() {
                                                                        pressed_keys.insert(code);
                                                                    }
                                                                    result
                                                                }
                                                                (false, true) => {
                                                                    let result = remote_input_windows::set_key(&code, false);
                                                                    if result.is_ok() {
                                                                        pressed_keys.remove(&code);
                                                                    }
                                                                    result
                                                                }
                                                                _ => Ok(())
                                                            }
                                                        }
                                                        remote_input_windows::RemoteInputCommand::Enable {
                                                            cursor_mode: _,
                                                        }
                                                        | remote_input_windows::RemoteInputCommand::Disable => unreachable!(),
                                                    };
                                                    if let Err(error) = result {
                                                        warn!(session_id, reason = %error, "No se pudo aplicar un evento de control remoto en Windows.");
                                                    }
                                                }
                                                _ => {}
                                            }
                                        }
                                        Err(reason) => warn!(
                                            session_id,
                                            reason,
                                            "Se rechazó un mensaje de control remoto de Windows no válido."
                                        ),
                                    }
                                    continue;
                                }
                                let is_video_setting = matches!(
                                    command.get("type").and_then(Value::as_str),
                                    Some("video-settings" | "quality")
                                );
                                if let Some(requested) = JpegVideoSettings::from_command(&command)
                                {
                                    if requested == settings {
                                        continue;
                                    }
                                    settings = requested;
                                    ticker = interval(Duration::from_secs_f64(
                                        1.0 / f64::from(settings.fps),
                                    ));
                                    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                                    info!(
                                        session_id,
                                        height = settings.height,
                                        fps = settings.fps,
                                        "Se actualizaron las preferencias de vídeo JPEG."
                                    );
                                    channel
                                        .send_text(
                                            &json!({
                                                "type": "video-mode",
                                                "mode": "jpeg",
                                                "profile": "custom",
                                                "height": settings.height,
                                                "fps": settings.fps
                                            })
                                            .to_string(),
                                        )
                                        .await
                                        .map_err(|error| {
                                            format!(
                                                "No se pudo confirmar el modo JPEG al visor: {error}"
                                            )
                                        })?;
                                } else if is_video_setting {
                                    warn!(
                                        session_id,
                                        "El visor solicitó una resolución o FPS no compatibles."
                                    );
                                }
                            }
                            Err(error) => warn!(
                                session_id,
                                reason = %error,
                                "Se ignoró un mensaje de control con formato no válido."
                            ),
                        }
                    }
                    Some(DataChannelEvent::OnMessage(_)) => {}
                    _ => {}
                }
            }
            _ = ticker.tick(), if opened => {
                #[cfg(target_os = "windows")]
                if remote_control_enabled.load(Ordering::Acquire)
                    && !control_authorized.load(Ordering::Acquire)
                {
                    remote_control_enabled.store(false, Ordering::Release);
                    release_remote_input(&mut pressed_keys, &mut pressed_buttons);
                    _cursor_visibility_guard = None;
                    cursor_mode = remote_input_windows::CursorMode::Smooth;
                    send_remote_input_status(&channel, session_id, "disabled", Some("control-access-expired")).await;
                }
                let jpeg = match capture
                    .next_jpeg_with_settings(settings.width, settings.height, settings.quality)
                    .await
                {
                    Ok(jpeg) => {
                        if consecutive_capture_errors > 0 {
                            progress.record(
                                "screen-capture",
                                "completed",
                                "El proveedor volvió a entregar un frame de captura.",
                                json!({ "captureProvider": capture.provider_name() }),
                            );
                        }
                        consecutive_capture_errors = 0;
                        jpeg
                    }
                    Err(error) => {
                        consecutive_capture_errors = consecutive_capture_errors.saturating_add(1);
                        warn!(
                            session_id,
                            provider = capture.provider_name(),
                            consecutive_errors = consecutive_capture_errors,
                            reason = %error,
                            "Falló un frame; se conserva el proveedor y se reintentará."
                        );
                        if consecutive_capture_errors == 1 {
                            progress.record(
                                "screen-capture",
                                "warning",
                                &format!("El proveedor no entregó un frame: {error}"),
                                json!({ "captureProvider": capture.provider_name() }),
                            );
                            flush_agent_progress(
                                &channel,
                                &progress,
                                &mut last_progress_sequence,
                                session_id,
                            )
                            .await;
                        }
                        if consecutive_capture_errors >= 20 {
                            break Err(format!(
                                "El proveedor {} falló 20 capturas consecutivas: {error}",
                                capture.provider_name()
                            ));
                        }
                        continue;
                    }
                };
                #[cfg(target_os = "windows")]
                {
                    let diagnostics = capture.diagnostics();
                    let current = (
                        diagnostics.cursor_visible,
                        diagnostics.cursor_error.clone(),
                    );
                    if last_cursor_diagnostics.as_ref() != Some(&current) {
                        last_cursor_diagnostics = Some(current);
                        let (status, message) = match (
                            diagnostics.cursor_visible,
                            diagnostics.cursor_error.as_deref(),
                        ) {
                            (Some(true), _) => (
                                "completed",
                                "Windows detectó e integró el cursor del sistema en los frames.",
                            ),
                            (Some(false), _) => (
                                "warning",
                                "Windows informa que el cursor está oculto; se mostrará el cursor confirmado por el agente.",
                            ),
                            (_, Some(_)) => (
                                "warning",
                                "No se pudo integrar el cursor del sistema en la captura.",
                            ),
                            _ => ("active", "Esperando el estado del cursor de Windows."),
                        };
                        progress.record(
                            "remote-pointer",
                            status,
                            message,
                            json!({
                                "captureProvider": capture.provider_name(),
                                "cursorVisible": diagnostics.cursor_visible,
                                "cursorError": diagnostics.cursor_error.clone(),
                                "cursorCapture": "GetCursorInfo/DrawIconEx"
                            }),
                        );
                        flush_agent_progress(
                            &channel,
                            &progress,
                            &mut last_progress_sequence,
                            session_id,
                        )
                        .await;
                        if let Err(error) = channel
                            .send_text(
                                &json!({
                                    "type": "capture-status",
                                    "state": "ready",
                                    "captureDiagnostics": {
                                        "cursorVisible": diagnostics.cursor_visible,
                                        "cursorError": diagnostics.cursor_error
                                    }
                                })
                                .to_string(),
                            )
                            .await
                        {
                            warn!(
                                session_id,
                                reason = %error,
                                "No se pudo informar el estado del cursor Windows."
                            );
                        }
                    }
                }
                flush_agent_progress(
                    &channel,
                    &progress,
                    &mut last_progress_sequence,
                    session_id,
                )
                .await;
                if !reported_first_capture_frame {
                    reported_first_capture_frame = true;
                    progress.record(
                        "screen-capture",
                        "completed",
                        "El proveedor entregó un frame; la captura quedó confirmada por el agente.",
                        json!({ "captureProvider": capture.provider_name() }),
                    );
                    flush_agent_progress(
                        &channel,
                        &progress,
                        &mut last_progress_sequence,
                        session_id,
                    )
                    .await;
                }
                if let Err(error) = send_frame(&channel, frame_id, &jpeg).await {
                    break Err(format!("Envío del frame {frame_id} fallido: {error}"));
                }
                if frame_id == 0 {
                    progress.record(
                        "first-frame-sent",
                        "completed",
                        "El agente envió el primer frame de pantalla por WebRTC.",
                        json!({
                            "captureProvider": capture.provider_name(),
                            "transport": "data-channel/jpeg"
                        }),
                    );
                    flush_agent_progress(
                        &channel,
                        &progress,
                        &mut last_progress_sequence,
                        session_id,
                    )
                    .await;
                }
                if frame_id == 0 || frame_id % 100 == 0 {
                    info!(
                        session_id,
                        frame_id,
                        bytes = jpeg.len(),
                        "Frame de pantalla enviado por WebRTC."
                    );
                }
                frame_id = frame_id.wrapping_add(1);
            }
        }
    };
    #[cfg(target_os = "windows")]
    {
        remote_control_enabled.store(false, Ordering::Release);
        release_remote_input(&mut pressed_keys, &mut pressed_buttons);
        _cursor_visibility_guard = None;
        if let Some(stop_tx) = audio_stop_tx.take() {
            let _ = stop_tx.send(());
        }
    }
    capture.shutdown().await;
    result
}

#[cfg(target_os = "windows")]
async fn send_remote_input_status(
    channel: &Arc<dyn DataChannel>,
    session_id: &str,
    state: &str,
    detail: Option<&str>,
) {
    let mut payload = json!({
        "type": "remote-input-status",
        "state": state
    });
    if let Some(detail) = detail {
        payload["detail"] = json!(detail);
    }
    if let Err(error) = channel.send_text(&payload.to_string()).await {
        warn!(session_id, reason = %error, "No se pudo informar el estado del control remoto en Windows.");
    }
}

#[cfg(target_os = "windows")]
fn release_remote_input(keys: &mut HashSet<String>, buttons: &mut HashSet<i32>) {
    for key in keys.drain() {
        if let Err(error) = remote_input_windows::set_key(&key, false) {
            warn!(reason = %error, "No se pudo liberar una tecla remota de Windows.");
        }
    }
    for button in buttons.drain() {
        if let Err(error) = remote_input_windows::set_button(button, false) {
            warn!(reason = %error, "No se pudo liberar un botón remoto de Windows.");
        }
    }
}

#[cfg(target_os = "linux")]
async fn send_screen_linux(
    channel: Arc<dyn DataChannel>,
    session_id: &str,
    mut capture: CaptureManager,
    video_session: Option<VideoSession>,
    control_authorized: Arc<AtomicBool>,
    progress: AgentProgress,
    mut last_progress_sequence: u64,
    remote_input_hub: Arc<remote_input::RemoteInputHub>,
    local_event_sender: Option<mpsc::UnboundedSender<Value>>,
    requester: Option<(String, String, String)>,
    control_request_reported: Arc<AtomicBool>,
) -> std::result::Result<(), String> {
    use crate::video::{H264Encoder, VideoProfile, VideoSettings};

    let mut profile = VideoSettings::default();
    let mut ticker = interval(Duration::from_secs_f64(1.0 / f64::from(profile.fps())));
    let mut progress_ticker = interval(Duration::from_millis(250));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    progress_ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut current_capture_fps = profile.fps();
    let mut opened = true;
    let mut frame_id = 0_u32;
    let mut consecutive_capture_errors = 0_u8;
    let mut reported_first_capture_frame = false;
    let mut encoder_attempted = false;
    let mut input_dimensions = None;
    let (input_tx, input_rx) = mpsc::channel(64);
    let input_channel = Arc::clone(&channel);
    let (pointer_updates, pointer_channel) = remote_input_hub.subscribe();
    let portal_access = capture.portal_access();
    let portal_persistence_status = portal_access
        .as_ref()
        .map(|access| access.persistence_status());
    let mut input_task = tokio::spawn(remote_input::run(
        input_channel,
        input_rx,
        pointer_updates,
        pointer_channel,
        Arc::clone(&control_authorized),
        portal_access.clone(),
    ));
    let mut input_sequence = 0_u64;
    let portal_capture = capture.provider_name() == "xdg-desktop-portal/pipewire";
    let mut capture_recovering = false;
    let mut capture_recovery_attempts = 0_u32;
    let mut capture_recovery_deadline = Instant::now();
    let mut encoder: Option<Arc<H264Encoder>> = None;
    let mut encoder_stop = None;
    let mut encoder_task = None;
    let mut pending_profile = None;
    let mut current_bitrate_bps = 0;
    let mut jpeg_fallback_requested = false;
    let mut video_failure_reason: Option<String> = None;
    let mut reported_first_media = false;
    let (encoder_error_tx, mut encoder_error_rx) = mpsc::unbounded_channel::<String>();
    let metrics = Arc::new(VideoMetrics::default());
    let mut capture_count = 0_u64;
    let mut frame_wait_time_ns = 0_u64;
    let mut submit_count = 0_u64;
    let mut submit_time_ns = 0_u64;
    let mut metrics_started = Instant::now();
    let mut portal_revocation_check = interval(Duration::from_secs(1));
    portal_revocation_check.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut process_metrics_system = sysinfo::System::new();
    let process_pid = match sysinfo::get_current_pid() {
        Ok(pid) => Some(pid),
        Err(error) => {
            warn!(reason = %error, "No se pudo identificar el proceso para medir CPU y memoria.");
            None
        }
    };
    if let Some(pid) = process_pid {
        process_metrics_system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    }
    progress.record(
        "screen-capture",
        "active",
        "El agente inició la captura con el proveedor seleccionado.",
        json!({ "captureProvider": capture.provider_name() }),
    );
    if let Some(state) = portal_persistence_status {
        let payload = json!({
            "type": "portal-persistence-status",
            "state": state
        });
        if let Err(error) = channel.send_text(&payload.to_string()).await {
            warn!(
                session_id,
                reason = %error,
                "No se pudo informar el estado de persistencia del portal al visor."
            );
        }
    }
    flush_agent_progress(&channel, &progress, &mut last_progress_sequence, session_id).await;

    let result = loop {
        tokio::select! {
            _ = progress_ticker.tick() => {
                flush_agent_progress(
                    &channel,
                    &progress,
                    &mut last_progress_sequence,
                    session_id,
                )
                .await;
            }
            event = channel.poll() => {
                match event {
                    Some(DataChannelEvent::OnOpen) => {
                        opened = true;
                        info!(session_id, "Canal WebRTC de control listo.");
                        if let Some(state) = portal_persistence_status {
                            let payload = json!({
                                "type": "portal-persistence-status",
                                "state": state
                            });
                            if let Err(error) = channel.send_text(&payload.to_string()).await {
                                warn!(
                                    session_id,
                                    reason = %error,
                                    "No se pudo informar el estado de persistencia del portal al visor."
                                );
                            }
                        }
                    }
                    Some(DataChannelEvent::OnClose) | None => {
                        info!(session_id, "Canal WebRTC de control cerrado.");
                        break Ok(());
                    }
                    Some(DataChannelEvent::OnError) => {
                        if data_channel_is_closing(channel.as_ref()).await {
                            info!(session_id, "Se cerró el canal WebRTC durante la finalización de la sesión.");
                            break Ok(());
                        }
                        break Err("El canal WebRTC de control informó un error.".to_owned());
                    }
                    Some(DataChannelEvent::OnMessage(message)) if message.is_string => {
                        match serde_json::from_slice::<Value>(&message.data) {
                            Ok(command) => {
                                match command.get("type").and_then(Value::as_str) {
                                    Some("quality") => {
                                        let requested = command
                                            .get("profile")
                                            .and_then(Value::as_str)
                                            .and_then(VideoProfile::parse)
                                            .map(VideoProfile::settings);
                                        if let Some(requested) = requested {
                                            pending_profile = Some(requested);
                                        } else {
                                            warn!(session_id, "El visor solicitó un perfil de vídeo no compatible.");
                                        }
                                    }
                                    Some("video-settings") => {
                                        let requested = command
                                            .get("height")
                                            .and_then(Value::as_u64)
                                            .and_then(|height| u32::try_from(height).ok())
                                            .zip(
                                                command
                                                    .get("fps")
                                                    .and_then(Value::as_u64)
                                                    .and_then(|fps| u32::try_from(fps).ok()),
                                            )
                                            .and_then(|(height, fps)| {
                                                VideoSettings::custom(height, fps)
                                            });
                                        if let Some(requested) = requested {
                                            if requested == profile {
                                                if let Some(active_encoder) = encoder.as_ref() {
                                                    announce_video_mode(
                                                        &channel,
                                                        json!({
                                                            "type": "video-mode",
                                                            "mode": "h264",
                                                            "profile": profile.name(),
                                                            "encoder": active_encoder.factory(),
                                                            "bitrateControl": active_encoder.bitrate_control()
                                                        }),
                                                    )
                                                    .await?;
                                                } else if jpeg_fallback_requested {
                                                    announce_video_mode(
                                                        &channel,
                                                        json!({
                                                            "type": "video-mode",
                                                            "mode": "jpeg",
                                                            "profile": profile.name()
                                                        }),
                                                    )
                                                    .await?;
                                                } else if encoder_attempted {
                                                    announce_video_mode(
                                                        &channel,
                                                        json!({
                                                            "type": "video-mode",
                                                            "mode": "unavailable",
                                                            "reason": video_failure_reason
                                                        }),
                                                    )
                                                    .await?;
                                                }
                                            } else {
                                                pending_profile = Some(requested);
                                            }
                                        } else {
                                            warn!(session_id, "El visor solicitó una resolución o FPS no compatibles.");
                                        }
                                    }
                                    Some("video-transport")
                                        if command.get("mode").and_then(Value::as_str) == Some("jpeg") =>
                                    {
                                        if !encoder_attempted || encoder.is_some() {
                                            warn!(
                                                session_id,
                                                "Se ignoró el fallback JPEG porque H.264 no ha fallado."
                                            );
                                        } else {
                                            jpeg_fallback_requested = true;
                                            ticker = interval(Duration::from_millis(250));
                                            ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                                            info!(
                                                session_id,
                                                reason = video_failure_reason.as_deref().unwrap_or("fallo H.264"),
                                                "El visor habilitó explícitamente el transporte JPEG de compatibilidad."
                                            );
                                            progress.record(
                                                "video-transport",
                                                "warning",
                                                "El visor eligió el transporte JPEG de compatibilidad.",
                                                json!({ "transport": "data-channel/jpeg" }),
                                            );
                                            flush_agent_progress(
                                                &channel,
                                                &progress,
                                                &mut last_progress_sequence,
                                                session_id,
                                            )
                                            .await;
                                            announce_video_mode(
                                                &channel,
                                                json!({
                                                    "type": "video-mode",
                                                    "mode": "jpeg",
                                                    "reason": video_failure_reason
                                                }),
                                            )
                                            .await?;
                                        }
                                    }
                                    Some("remote-input") => {
                                        if !control_authorized.load(Ordering::Acquire) {
                                            if command.get("action").and_then(Value::as_str)
                                                == Some("enable")
                                            {
                                                report_local_control_request(
                                                    local_event_sender.as_ref(),
                                                    &control_request_reported,
                                                    &session_id,
                                                    requester.as_ref(),
                                                );
                                                let _ = channel
                                                    .send_text(
                                                        &json!({
                                                            "type": "remote-input-status",
                                                            "state": "denied",
                                                            "detail": "control-not-authorized"
                                                        })
                                                        .to_string(),
                                                    )
                                                    .await;
                                            }
                                            continue;
                                        }
                                        match remote_input::parse_message(
                                            &message.data,
                                            input_sequence,
                                        ) {
                                            Ok((sequence, input)) => {
                                                input_sequence = sequence;
                                                if input_tx.send(input).await.is_err() {
                                                    warn!(
                                                        session_id,
                                                        "No se pudo encolar un evento de control remoto."
                                                    );
                                                }
                                            }
                                            Err(reason) => warn!(
                                                session_id,
                                                reason,
                                                "Se rechazó un mensaje de entrada remota no válido."
                                            ),
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            Err(error) => warn!(
                                session_id,
                                reason = %error,
                                "Se ignoró un mensaje de control con formato no válido."
                            ),
                        }
                    }
                    Some(DataChannelEvent::OnMessage(_)) => {}
                    _ => {}
                }
            }
            Some(error) = encoder_error_rx.recv(), if encoder.is_some() => {
                if data_channel_is_closing(channel.as_ref()).await {
                    info!(session_id, reason = %error, "Se descartó el error de vídeo porque el canal ya se está cerrando.");
                    break Ok(());
                }
                warn!(
                    session_id,
                    reason = %error,
                    "El encoder RTP falló; se conserva la sesión y se activa el transporte JPEG."
                );
                stop_video_output(&mut encoder, &mut encoder_stop, &mut encoder_task).await;
                encoder_attempted = true;
                video_failure_reason = Some(error.clone());
                current_bitrate_bps = 0;
                ticker = interval(Duration::from_secs(1));
                ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                announce_video_mode(
                    &channel,
                    json!({"type": "video-mode", "mode": "unavailable", "reason": error}),
                )
                .await?;
            }
            _ = portal_revocation_check.tick(), if portal_access.is_some() => {
                if let Some(access) = &portal_access {
                    match access.is_revoked().await {
                        Ok(true) => {
                            if let Err(error) = access.close().await {
                                warn!(session_id, reason = %error, "No se pudo cerrar el portal revocado.");
                            }
                            break Err("El permiso persistente del portal fue revocado.".to_owned());
                        }
                        Ok(false) => {}
                        Err(error) => {
                            if let Err(close_error) = access.close().await {
                                warn!(session_id, reason = %close_error, "No se pudo cerrar la sesión al fallar la comprobación de revocación.");
                            }
                            break Err(error);
                        }
                    }
                }
            }
            _ = ticker.tick(), if opened => {
                if let Some(requested) = pending_profile.take()
                    && requested != profile
                {
                    profile = requested;
                    current_capture_fps = profile.fps();
                    ticker = interval(Duration::from_secs_f64(1.0 / f64::from(profile.fps())));
                    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                    if let (Some((width, height)), Some(video)) =
                        (input_dimensions, video_session.as_ref())
                        && encoder.is_some()
                    {
                        stop_video_output(&mut encoder, &mut encoder_stop, &mut encoder_task).await;
                        match initialize_video_output(
                            width,
                            height,
                            profile,
                            video.clone(),
                            session_id,
                            Arc::clone(&metrics),
                            encoder_error_tx.clone(),
                        )
                        .await
                        {
                            Ok((next_encoder, next_stop, next_task)) => {
                                current_bitrate_bps =
                                    if next_encoder.bitrate_control() == "constant-qp" {
                                        0
                                    } else {
                                        current_target_bitrate(video, profile)
                                    };
                                let bitrate_updated = current_bitrate_bps > 0
                                    && next_encoder.set_bitrate(current_bitrate_bps);
                                encoder = Some(next_encoder);
                                encoder_stop = Some(next_stop);
                                encoder_task = Some(next_task);
                                info!(
                                    session_id,
                                    profile = profile.name(),
                                    width = profile.width(),
                                    height = profile.height(),
                                    fps = profile.fps(),
                                    target_bitrate_bps = (current_bitrate_bps > 0)
                                        .then_some(current_bitrate_bps),
                                    bitrate_control = encoder.as_ref().map(|value| value.bitrate_control()),
                                    bitrate_updated,
                                    "Se actualizó el perfil de vídeo sin reiniciar WebRTC."
                                );
                                announce_video_mode(
                                    &channel,
                                    json!({
                                        "type": "video-mode",
                                        "mode": "h264",
                                        "profile": profile.name(),
                                        "encoder": encoder.as_ref().map(|value| value.factory()),
                                        "bitrateControl": encoder.as_ref().map(|value| value.bitrate_control())
                                    }),
                                )
                                .await?;
                            }
                            Err(error) => {
                                encoder_attempted = true;
                                video_failure_reason = Some(error.clone());
                                ticker = interval(Duration::from_secs(1));
                                ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                                warn!(session_id, reason = %error, "No se pudo reconfigurar H.264; el canal de control sigue activo y JPEG requiere autorización.");
                                announce_video_mode(
                                    &channel,
                                    json!({"type": "video-mode", "mode": "unavailable", "reason": error}),
                                )
                                .await?;
                            }
                        }
                    } else if jpeg_fallback_requested {
                        announce_video_mode(
                            &channel,
                            json!({
                                "type": "video-mode",
                                "mode": "jpeg",
                                "profile": profile.name()
                            }),
                        )
                        .await?;
                    }
                }

                if let Some(video) = video_session.as_ref() {
                    let target_fps = target_capture_fps(
                        profile,
                        current_target_bitrate(video, profile),
                    );
                    if target_fps.abs_diff(current_capture_fps) >= 3 {
                        current_capture_fps = target_fps;
                        ticker = interval(Duration::from_secs_f64(
                            1.0 / f64::from(current_capture_fps),
                        ));
                        ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                        info!(
                            session_id,
                            profile = profile.name(),
                            target_fps = current_capture_fps,
                            "Se adaptó la frecuencia de captura al bitrate estimado por WebRTC."
                        );
                    }
                }

                if portal_capture
                    && capture_recovering
                    && Instant::now() < capture_recovery_deadline
                {
                    continue;
                }

                let capture_started = Instant::now();
                let frame = match capture.next_frame().await {
                    Ok(frame) => {
                        consecutive_capture_errors = 0;
                        capture_recovery_attempts = 0;
                        if capture_recovering {
                            progress.record(
                                "capture-recovery",
                                "completed",
                                "El agente volvió a recibir frames después de recuperar la captura.",
                                json!({
                                    "captureProvider": capture.provider_name(),
                                    "recoveryMs": capture.diagnostics().last_recovery_ms
                                }),
                            );
                            flush_agent_progress(
                                &channel,
                                &progress,
                                &mut last_progress_sequence,
                                session_id,
                            )
                            .await;
                            announce_video_mode(
                                &channel,
                                json!({
                                    "type": "capture-status",
                                    "state": "ready",
                                    "captureDiagnostics": capture_diagnostics_payload(
                                        &capture,
                                        portal_access.as_ref(),
                                        portal_persistence_status
                                    )
                                }),
                            )
                            .await?;
                            capture_recovering = false;
                        }
                        frame
                    }
                    Err(error) => {
                        consecutive_capture_errors = consecutive_capture_errors.saturating_add(1);
                        warn!(
                            session_id,
                            provider = capture.provider_name(),
                            consecutive_errors = consecutive_capture_errors,
                            reason = %error,
                            "Falló un frame; se conserva el proveedor y se reintentará."
                        );
                        if portal_capture {
                            if !capture_recovering {
                                progress.record(
                                    "capture-recovery",
                                    "active",
                                    "PipeWire dejó de entregar un frame; el agente conserva WebRTC e intenta recuperar la captura.",
                                    json!({
                                        "captureProvider": capture.provider_name(),
                                        "attempt": capture_recovery_attempts.saturating_add(1),
                                        "reason": error
                                    }),
                                );
                                flush_agent_progress(
                                    &channel,
                                    &progress,
                                    &mut last_progress_sequence,
                                    session_id,
                                )
                                .await;
                            }
                            announce_video_mode(
                                &channel,
                                json!({
                                    "type": "capture-status",
                                    "state": "recovering",
                                    "reason": error,
                                    "captureDiagnostics": capture_diagnostics_payload(
                                        &capture,
                                        portal_access.as_ref(),
                                        portal_persistence_status
                                    )
                                }),
                            )
                            .await?;
                            capture_recovering = true;
                            if consecutive_capture_errors >= 3
                                && Instant::now() >= capture_recovery_deadline
                            {
                                let closed = capture
                                    .portal_access()
                                    .is_some_and(|access| access.session_closed());
                                if closed {
                                    if consecutive_capture_errors == 3 {
                                        progress.record(
                                            "capture-recovery",
                                            "error",
                                            "El portal cerró la sesión autorizada; la captura no puede reanudarse en esta sesión.",
                                            json!({ "captureProvider": capture.provider_name() }),
                                        );
                                        flush_agent_progress(
                                            &channel,
                                            &progress,
                                            &mut last_progress_sequence,
                                            session_id,
                                        )
                                        .await;
                                        announce_video_mode(
                                            &channel,
                                            json!({
                                                "type": "capture-status",
                                                "state": "unavailable",
                                                "reason": "portal-session-closed",
                                                "captureDiagnostics": capture_diagnostics_payload(
                                                    &capture,
                                                    portal_access.as_ref(),
                                                    portal_persistence_status
                                                )
                                            }),
                                        )
                                        .await?;
                                    }
                                    capture_recovery_deadline =
                                        Instant::now() + Duration::from_secs(30);
                                } else {
                                    capture_recovery_attempts =
                                        capture_recovery_attempts.saturating_add(1);
                                    match tokio::time::timeout(
                                        Duration::from_secs(15),
                                        capture.recover(),
                                    )
                                    .await
                                    {
                                        Ok(Ok(true)) => {
                                            info!(
                                                session_id,
                                                attempt = capture_recovery_attempts,
                                                "Se reinició el stream PipeWire sin cerrar WebRTC."
                                            );
                                            progress.record(
                                                "capture-recovery",
                                                "active",
                                                "El agente reabrió PipeWire; espera el primer frame para confirmar la recuperación.",
                                                json!({
                                                    "captureProvider": capture.provider_name(),
                                                    "attempt": capture_recovery_attempts
                                                }),
                                            );
                                        }
                                        Ok(Ok(false)) => {
                                            warn!(session_id, "El proveedor no ofrece recuperación de captura.");
                                            progress.record(
                                                "capture-recovery",
                                                "warning",
                                                "El proveedor actual no ofrece recuperación automática de captura.",
                                                json!({ "captureProvider": capture.provider_name() }),
                                            );
                                        }
                                        Ok(Err(recovery_error)) => warn!(
                                            session_id,
                                            attempt = capture_recovery_attempts,
                                            reason = %recovery_error,
                                            "No se pudo reabrir PipeWire; se conservará WebRTC y se reintentará."
                                        ),
                                        Err(_) => warn!(
                                            session_id,
                                            attempt = capture_recovery_attempts,
                                            "La recuperación de PipeWire agotó 15 segundos; se conservará WebRTC."
                                        ),
                                    }
                                    capture_recovery_deadline = Instant::now()
                                        + capture_recovery_delay(capture_recovery_attempts);
                                    flush_agent_progress(
                                        &channel,
                                        &progress,
                                        &mut last_progress_sequence,
                                        session_id,
                                    )
                                    .await;
                                }
                            }
                            continue;
                        }
                        if consecutive_capture_errors >= 20 {
                            break Err(format!(
                                "El proveedor {} falló 20 capturas consecutivas: {error}",
                                capture.provider_name()
                            ));
                        }
                        continue;
                    }
                };
                let capture_elapsed = capture_started.elapsed();
                if !reported_first_capture_frame {
                    reported_first_capture_frame = true;
                    progress.record(
                        "screen-capture",
                        "completed",
                        "El proveedor entregó un frame; la captura quedó confirmada por el agente.",
                        json!({ "captureProvider": capture.provider_name() }),
                    );
                    flush_agent_progress(
                        &channel,
                        &progress,
                        &mut last_progress_sequence,
                        session_id,
                    )
                    .await;
                }
                capture_count += 1;
                frame_wait_time_ns = frame_wait_time_ns
                    .saturating_add(capture_elapsed.as_nanos().min(u64::MAX as u128) as u64);

                if !encoder_attempted && let Some(video) = video_session.as_ref() {
                    input_dimensions = Some(frame.dimensions());
                    match initialize_video_output(
                        frame.width(),
                        frame.height(),
                        profile,
                        video.clone(),
                        session_id,
                        Arc::clone(&metrics),
                        encoder_error_tx.clone(),
                    )
                    .await
                    {
                        Ok((next_encoder, next_stop, next_task)) => {
                        current_bitrate_bps =
                            if next_encoder.bitrate_control() == "constant-qp" {
                                0
                            } else {
                                current_target_bitrate(video, profile)
                            };
                        let bitrate_updated = current_bitrate_bps > 0
                            && next_encoder.set_bitrate(current_bitrate_bps);
                            info!(
                                session_id,
                                provider = capture.provider_name(),
                                encoder = next_encoder.factory(),
                                bitrate_control = next_encoder.bitrate_control(),
                                bitrate_updated,
                                profile = profile.name(),
                                width = profile.width(),
                                height = profile.height(),
                                fps = profile.fps(),
                                target_bitrate_bps = (current_bitrate_bps > 0)
                                    .then_some(current_bitrate_bps),
                                "H.264 RTP seleccionado tras superar la prueba de codificación."
                            );
                            encoder = Some(next_encoder);
                            encoder_stop = Some(next_stop);
                            encoder_task = Some(next_task);
                            encoder_attempted = true;
                            let encoder_name = encoder
                                .as_ref()
                                .map(|value| value.factory())
                                .unwrap_or("desconocido");
                            progress.record(
                                "video-encoder",
                                "completed",
                                &format!("El agente seleccionó el encoder H.264 {encoder_name}."),
                                json!({
                                    "encoder": encoder_name,
                                    "captureProvider": capture.provider_name(),
                                    "transport": "webrtc/rtp"
                                }),
                            );
                            flush_agent_progress(
                                &channel,
                                &progress,
                                &mut last_progress_sequence,
                                session_id,
                            )
                            .await;
                            announce_video_mode(
                                &channel,
                                json!({
                                    "type": "video-mode",
                                    "mode": "h264",
                                    "encoder": encoder.as_ref().map(|value| value.factory()),
                                    "bitrateControl": encoder.as_ref().map(|value| value.bitrate_control()),
                                    "profile": profile.name()
                                }),
                            )
                            .await?;
                        }
                        Err(error) => {
                            encoder_attempted = true;
                            video_failure_reason = Some(error.clone());
                            progress.record(
                                "video-encoder",
                                "warning",
                                &format!("H.264 no está disponible: {error}"),
                                json!({ "captureProvider": capture.provider_name() }),
                            );
                            flush_agent_progress(
                                &channel,
                                &progress,
                                &mut last_progress_sequence,
                                session_id,
                            )
                            .await;
                            ticker = interval(Duration::from_secs(1));
                            ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                            warn!(
                                session_id,
                                reason = %error,
                                "H.264 no está disponible; el canal de control sigue activo y JPEG queda pendiente de autorización."
                            );
                            announce_video_mode(
                                &channel,
                                json!({"type": "video-mode", "mode": "unavailable", "reason": error}),
                            )
                            .await?;
                        }
                    }
                }

                if let (Some(video), Some(active_encoder)) =
                    (video_session.as_ref(), encoder.as_ref())
                {
                    let target_bitrate = if active_encoder.bitrate_control() == "constant-qp" {
                        0
                    } else {
                        current_target_bitrate(video, profile)
                    };
                    if target_bitrate > 0
                        && target_bitrate.abs_diff(current_bitrate_bps) >= 200_000
                        && active_encoder.set_bitrate(target_bitrate)
                    {
                        current_bitrate_bps = target_bitrate;
                        info!(
                            session_id,
                            bitrate_bps = current_bitrate_bps,
                            target_bitrate_bps = f64::from_bits(
                                video.target_bitrate.load(Ordering::Relaxed)
                            ) as u64,
                            "Se ajustó el bitrate del encoder según la estimación de congestión WebRTC."
                        );
                    }
                    let submit_started = Instant::now();
                    if let Err(error) = active_encoder.push_frame(frame) {
                        warn!(session_id, reason = %error, "No se pudo entregar el frame al encoder H.264.");
                        progress.record(
                            "video-encoder",
                            "error",
                            &format!("El encoder H.264 dejó de aceptar frames: {error}"),
                            json!({ "captureProvider": capture.provider_name() }),
                        );
                        flush_agent_progress(
                            &channel,
                            &progress,
                            &mut last_progress_sequence,
                            session_id,
                        )
                        .await;
                        stop_video_output(&mut encoder, &mut encoder_stop, &mut encoder_task).await;
                        encoder_attempted = true;
                        video_failure_reason = Some(error.clone());
                        ticker = interval(Duration::from_secs(1));
                        ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
                        announce_video_mode(
                            &channel,
                            json!({"type": "video-mode", "mode": "unavailable", "reason": error}),
                        )
                        .await?;
                    } else {
                        submit_count += 1;
                        submit_time_ns = submit_time_ns
                            .saturating_add(submit_started.elapsed().as_nanos().min(u64::MAX as u128) as u64);
                    }
                } else if jpeg_fallback_requested {
                    let jpeg = match CaptureManager::encode_jpeg_frame(
                        frame,
                        profile.width(),
                        profile.height(),
                        65,
                    )
                    .await
                    {
                        Ok(jpeg) => jpeg,
                        Err(error) => {
                            warn!(session_id, reason = %error, "No se pudo codificar el frame JPEG.");
                            continue;
                        }
                    };
                    if let Err(error) = send_frame(&channel, frame_id, &jpeg).await {
                        break Err(format!("Envío del frame JPEG {frame_id} fallido: {error}"));
                    }
                    if frame_id == 0 {
                        progress.record(
                            "first-frame-sent",
                            "completed",
                            "El agente envió el primer frame JPEG por WebRTC DataChannel.",
                            json!({
                                "captureProvider": capture.provider_name(),
                                "transport": "data-channel/jpeg"
                            }),
                        );
                        flush_agent_progress(
                            &channel,
                            &progress,
                            &mut last_progress_sequence,
                            session_id,
                        )
                        .await;
                    }
                    frame_id = frame_id.wrapping_add(1);
                }

                if metrics_started.elapsed() >= Duration::from_secs(5) {
                    let elapsed = metrics_started.elapsed().as_secs_f64();
                    let process_metrics = process_pid.and_then(|pid| {
                        process_metrics_system
                            .refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
                        process_metrics_system
                            .process(pid)
                            .map(|process| (process.cpu_usage(), process.memory()))
                    });
                    let encoded = metrics.encoded_frames.swap(0, Ordering::Relaxed);
                    let sent = metrics.sent_frames.swap(0, Ordering::Relaxed);
                    if !reported_first_media && sent > 0 {
                        reported_first_media = true;
                        progress.record(
                            "first-frame-sent",
                            "completed",
                            "El agente confirmó frames escritos en el transporte RTP de vídeo.",
                            json!({
                                "captureProvider": capture.provider_name(),
                                "transport": "webrtc/rtp",
                                "frames": sent
                            }),
                        );
                        flush_agent_progress(
                            &channel,
                            &progress,
                            &mut last_progress_sequence,
                            session_id,
                        )
                        .await;
                    }
                    let queue_ms_avg = metrics.average_ms(
                        &metrics.queue_latency_count,
                        &metrics.queue_latency_ns,
                    );
                    let scale_ms_avg =
                        metrics.average_ms(&metrics.scale_count, &metrics.scale_ns);
                    let conversion_ms_avg =
                        metrics.average_ms(&metrics.conversion_count, &metrics.conversion_ns);
                    let encode_ms_avg =
                        metrics.average_ms(&metrics.encode_count, &metrics.encode_ns);
                    let pipeline_ms_avg =
                        metrics.average_ms(&metrics.pipeline_count, &metrics.pipeline_ns);
                    let capture_fps = capture_count as f64 / elapsed;
                    let encoded_fps = encoded as f64 / elapsed;
                    let rtp_sent_fps = sent as f64 / elapsed;
                    let rtp_write_count =
                        metrics.rtp_write_count.swap(0, Ordering::Relaxed);
                    let rtp_write_ns =
                        metrics.rtp_write_ns.swap(0, Ordering::Relaxed);
                    let rtp_write_ms_avg = if rtp_write_count == 0 { 0.0 } else {
                        rtp_write_ns as f64 / rtp_write_count as f64 / 1_000_000.0
                    };
                    let encoder_factory = encoder.as_ref().map(|value| value.factory());
                    let gpu_usage_percent = gpu_usage_percent();
                    let video_mode = if encoder.is_some() {
                        "h264"
                    } else if jpeg_fallback_requested {
                        "jpeg"
                    } else if encoder_attempted {
                        "unavailable"
                    } else {
                        "initializing"
                    };
                    info!(
                        session_id,
                        video_mode,
                        provider = capture.provider_name(),
                        capture_fps,
                        target_fps = current_capture_fps,
                        frame_wait_ms_avg = if capture_count == 0 { 0.0 } else {
                            frame_wait_time_ns as f64 / capture_count as f64 / 1_000_000.0
                        },
                        encoder_submit_ms_avg = if submit_count == 0 { 0.0 } else {
                            submit_time_ns as f64 / submit_count as f64 / 1_000_000.0
                        },
                        encoded_fps,
                        rtp_frames_sent_fps = rtp_sent_fps,
                        encoder_queue_ms_avg = queue_ms_avg,
                        scale_ms_avg,
                        conversion_ms_avg,
                        h264_encode_ms_avg = encode_ms_avg,
                        encoder_pipeline_ms_avg = pipeline_ms_avg,
                        target_bitrate_bps = (current_bitrate_bps > 0)
                            .then_some(current_bitrate_bps),
                        bitrate_control = encoder.as_ref().map(|value| value.bitrate_control()),
                        encoder = encoder_factory,
                        profile = profile.name(),
                        process_cpu_percent = process_metrics.map(|(cpu, _)| cpu),
                        process_memory_bytes = process_metrics.map(|(_, memory)| memory),
                        gpu_usage_percent,
                        "Métricas de captura, codificación y envío RTP."
                    );
                    announce_video_mode(
                        &channel,
                        json!({
                            "type": "video-stats",
                            "mode": video_mode,
                            "captureFps": capture_fps,
                            "targetFps": current_capture_fps,
                            "encodedFps": encoded_fps,
                            "rtpSentFps": rtp_sent_fps,
                            "encoderQueueMsAvg": queue_ms_avg,
                            "scaleMsAvg": scale_ms_avg,
                            "conversionMsAvg": conversion_ms_avg,
                            "encodeMsAvg": encode_ms_avg,
                            "encoderPipelineMsAvg": pipeline_ms_avg,
                            "rtpWriteMsAvg": rtp_write_ms_avg,
                            "frameWaitMsAvg": if capture_count == 0 { 0.0 } else {
                                frame_wait_time_ns as f64 / capture_count as f64 / 1_000_000.0
                            },
                            "encoderSubmitMsAvg": if submit_count == 0 { 0.0 } else {
                                submit_time_ns as f64 / submit_count as f64 / 1_000_000.0
                            },
                            "targetBitrateBps": (current_bitrate_bps > 0)
                                .then_some(current_bitrate_bps),
                            "encoder": encoder_factory,
                            "bitrateControl": encoder.as_ref().map(|value| value.bitrate_control()),
                            "processCpuPercent": process_metrics.map(|(cpu, _)| cpu),
                            "processMemoryBytes": process_metrics.map(|(_, memory)| memory),
                            "gpuUsagePercent": gpu_usage_percent,
                            "captureDiagnostics": capture_diagnostics_payload(
                                &capture,
                                portal_access.as_ref(),
                                portal_persistence_status
                            )
                        }),
                    )
                    .await?;
                    capture_count = 0;
                    frame_wait_time_ns = 0;
                    submit_count = 0;
                    submit_time_ns = 0;
                    metrics_started = Instant::now();
                }
            }
        }
    };

    stop_video_output(&mut encoder, &mut encoder_stop, &mut encoder_task).await;
    drop(input_tx);
    if tokio::time::timeout(Duration::from_secs(2), &mut input_task)
        .await
        .is_err()
    {
        input_task.abort();
        warn!(
            session_id,
            "Se canceló la tarea de control remoto al cerrar la sesión."
        );
    }
    capture.shutdown().await;
    result
}

#[cfg(target_os = "linux")]
fn capture_diagnostics_payload(
    capture: &CaptureManager,
    portal_access: Option<&std::sync::Arc<crate::portal_access::PortalAccess>>,
    portal_persistence_status: Option<&str>,
) -> Value {
    let capture_diagnostics = capture.diagnostics();
    let session_state = crate::session_state::snapshot();
    json!({
        "streamState": capture_diagnostics.stream_state,
        "nodeId": capture_diagnostics.node_id,
        "framesReceived": capture_diagnostics.frames_received,
        "framesPerSecond": capture_diagnostics.frames_per_second,
        "lastFrameAgeMs": capture_diagnostics.last_frame_age_ms,
        "bufferErrors": capture_diagnostics.buffer_errors,
        "emptyDequeues": capture_diagnostics.empty_dequeues,
        "lastError": capture_diagnostics.last_error,
        "successfulRecoveries": capture_diagnostics.successful_recoveries,
        "lastRecoveryMs": capture_diagnostics.last_recovery_ms,
        "portalSessionClosed": portal_access.map(|access| access.session_closed()),
        "portalPersistenceStatus": portal_persistence_status,
        "screenLocked": session_state.locked,
        "displayPowerSaveMode": session_state.display_power_save_mode,
        "systemSuspended": session_state.suspended,
        "loginSessionActive": session_state.login_session_active
    })
}

#[cfg(target_os = "linux")]
#[derive(Default)]
struct VideoMetrics {
    encoded_frames: std::sync::atomic::AtomicU64,
    sent_frames: std::sync::atomic::AtomicU64,
    queue_latency_count: std::sync::atomic::AtomicU64,
    queue_latency_ns: std::sync::atomic::AtomicU64,
    scale_count: std::sync::atomic::AtomicU64,
    scale_ns: std::sync::atomic::AtomicU64,
    conversion_count: std::sync::atomic::AtomicU64,
    conversion_ns: std::sync::atomic::AtomicU64,
    encode_count: std::sync::atomic::AtomicU64,
    encode_ns: std::sync::atomic::AtomicU64,
    pipeline_count: std::sync::atomic::AtomicU64,
    pipeline_ns: std::sync::atomic::AtomicU64,
    rtp_write_count: std::sync::atomic::AtomicU64,
    rtp_write_ns: std::sync::atomic::AtomicU64,
}

#[cfg(target_os = "linux")]
impl VideoMetrics {
    fn record_duration(
        &self,
        count: &std::sync::atomic::AtomicU64,
        total_ns: &std::sync::atomic::AtomicU64,
        duration: Option<Duration>,
    ) {
        if let Some(duration) = duration {
            count.fetch_add(1, Ordering::Relaxed);
            total_ns.fetch_add(
                duration.as_nanos().min(u64::MAX as u128) as u64,
                Ordering::Relaxed,
            );
        }
    }

    fn average_ms(
        &self,
        count: &std::sync::atomic::AtomicU64,
        total_ns: &std::sync::atomic::AtomicU64,
    ) -> f64 {
        let count = count.swap(0, Ordering::Relaxed);
        let total_ns = total_ns.swap(0, Ordering::Relaxed);
        if count == 0 {
            0.0
        } else {
            total_ns as f64 / count as f64 / 1_000_000.0
        }
    }
}

#[cfg(target_os = "linux")]
async fn initialize_video_output(
    input_width: u32,
    input_height: u32,
    profile: crate::video::VideoSettings,
    video: VideoSession,
    session_id: &str,
    metrics: Arc<VideoMetrics>,
    errors: mpsc::UnboundedSender<String>,
) -> std::result::Result<
    (
        Arc<crate::video::H264Encoder>,
        oneshot::Sender<()>,
        tokio::task::JoinHandle<()>,
    ),
    String,
> {
    use crate::video::H264Encoder;

    let encoder = tokio::task::spawn_blocking(move || {
        H264Encoder::initialize(input_width, input_height, profile)
    })
    .await
    .map_err(|error| format!("Falló el worker de inicialización del encoder: {error}"))??;
    let payload_type = video
        .sender
        .get_parameters()
        .await
        .map_err(|error| format!("No se pudieron consultar los parámetros RTP: {error}"))?
        .rtp_parameters
        .codecs
        .iter()
        .find(|codec| {
            codec
                .rtp_codec
                .mime_type
                .eq_ignore_ascii_case(MIME_TYPE_H264)
        })
        .map(|codec| codec.payload_type)
        .ok_or_else(|| "No se negoció un payload RTP para H.264.".to_owned())?;
    info!(
        session_id,
        codec = "H264",
        payload_type,
        "Payload RTP H.264 negociado para la pista de pantalla."
    );

    let encoder = Arc::new(encoder);
    let output_encoder = Arc::clone(&encoder);
    let output_metrics = Arc::clone(&metrics);
    let output_track = Arc::clone(&video.track);
    let output_errors = errors;
    let output_session_id = session_id.to_owned();
    let (stop_tx, mut stop_rx) = oneshot::channel();
    let task = tokio::spawn(async move {
        loop {
            let encoder_for_pull = Arc::clone(&output_encoder);
            let pull = tokio::task::spawn_blocking(move || {
                encoder_for_pull.try_pull_frame(Duration::from_millis(100))
            });
            let pulled = tokio::select! {
                _ = &mut stop_rx => break,
                result = pull => result,
            };
            let frame = match pulled {
                Ok(Ok(Some(frame))) => frame,
                Ok(Ok(None)) => continue,
                Ok(Err(error)) => {
                    let _ = output_errors.send(error);
                    break;
                }
                Err(error) => {
                    let _ =
                        output_errors.send(format!("Falló el worker de lectura H.264: {error}"));
                    break;
                }
            };
            let (data, duration, timings) = frame;
            output_metrics
                .encoded_frames
                .fetch_add(1, Ordering::Relaxed);
            if let Some(timings) = timings {
                output_metrics.record_duration(
                    &output_metrics.queue_latency_count,
                    &output_metrics.queue_latency_ns,
                    timings.queue,
                );
                output_metrics.record_duration(
                    &output_metrics.scale_count,
                    &output_metrics.scale_ns,
                    timings.scale,
                );
                output_metrics.record_duration(
                    &output_metrics.conversion_count,
                    &output_metrics.conversion_ns,
                    timings.convert,
                );
                output_metrics.record_duration(
                    &output_metrics.encode_count,
                    &output_metrics.encode_ns,
                    timings.encode,
                );
                output_metrics.record_duration(
                    &output_metrics.pipeline_count,
                    &output_metrics.pipeline_ns,
                    timings.pipeline,
                );
            }
            let now = Instant::now();
            let sample = Sample {
                data,
                timestamp: now,
                duration,
                ..Sample::new(now)
            };
            let rtp_write_started = Instant::now();
            if let Err(error) = output_track
                .write_sample(video.ssrc, payload_type, &sample, &[])
                .await
            {
                let _ = output_errors.send(format!(
                    "No se pudo enviar la muestra H.264 por RTP: {error}"
                ));
                break;
            }
            output_metrics
                .rtp_write_count
                .fetch_add(1, Ordering::Relaxed);
            output_metrics.rtp_write_ns.fetch_add(
                rtp_write_started.elapsed().as_nanos().min(u64::MAX as u128) as u64,
                Ordering::Relaxed,
            );
            output_metrics.sent_frames.fetch_add(1, Ordering::Relaxed);
        }
        debug!(
            session_id = output_session_id,
            "Tarea de envío H.264 finalizada."
        );
    });
    Ok((encoder, stop_tx, task))
}

#[cfg(target_os = "linux")]
fn target_capture_fps(profile: crate::video::VideoSettings, estimated_bitrate_bps: u32) -> u32 {
    if !profile.adapts_fps() {
        return profile.fps();
    }
    let frames_per_second = u64::from(profile.fps())
        .saturating_mul(u64::from(estimated_bitrate_bps))
        / u64::from(profile.bitrate_bps());
    (frames_per_second as u32).clamp(15, profile.fps())
}

#[cfg(target_os = "linux")]
fn current_target_bitrate(video: &VideoSession, profile: crate::video::VideoSettings) -> u32 {
    let target = f64::from_bits(video.target_bitrate.load(Ordering::Relaxed));
    if target.is_finite() && target > 0.0 {
        (target as u32).clamp(300_000, profile.bitrate_bps())
    } else {
        profile.bitrate_bps()
    }
}

#[cfg(target_os = "linux")]
fn gpu_usage_percent() -> Option<f64> {
    (0..8).find_map(|card| {
        let value =
            std::fs::read_to_string(format!("/sys/class/drm/card{card}/device/gpu_busy_percent"))
                .ok()?
                .trim()
                .parse::<f64>()
                .ok()?;
        (value.is_finite() && (0.0..=100.0).contains(&value)).then_some(value)
    })
}

#[cfg(target_os = "linux")]
async fn stop_video_output(
    encoder: &mut Option<Arc<crate::video::H264Encoder>>,
    stop: &mut Option<oneshot::Sender<()>>,
    task: &mut Option<tokio::task::JoinHandle<()>>,
) {
    if let Some(stop) = stop.take() {
        let _ = stop.send(());
    }
    if let Some(task) = task.take()
        && let Err(error) = task.await
    {
        warn!(reason = %error, "La tarea de envío H.264 terminó con un error.");
    }
    if let Some(encoder) = encoder.take() {
        encoder.shutdown();
    }
}

#[cfg(target_os = "linux")]
async fn announce_video_mode(
    channel: &Arc<dyn DataChannel>,
    message: Value,
) -> std::result::Result<(), String> {
    let serialized = message.to_string();
    channel
        .send(BytesMut::from(serialized.as_bytes()))
        .await
        .map_err(|error| format!("No se pudo informar el modo de vídeo al visor: {error}"))
}

#[cfg(target_os = "linux")]
fn capture_recovery_delay(attempt: u32) -> Duration {
    let exponent = attempt.saturating_sub(1).min(5);
    Duration::from_secs(1_u64.checked_shl(exponent).unwrap_or(30).min(30))
}

async fn send_frame(
    channel: &Arc<dyn DataChannel>,
    frame_id: u32,
    jpeg: &[u8],
) -> std::result::Result<(), String> {
    const HEADER_SIZE: usize = 8;
    const CHUNK_SIZE: usize = 16 * 1024;
    let chunks = jpeg.chunks(CHUNK_SIZE).collect::<Vec<_>>();
    if chunks.is_empty() || chunks.len() > u16::MAX as usize {
        return Err("La captura de pantalla no se puede fragmentar.".to_owned());
    }

    for (index, chunk) in chunks.iter().enumerate() {
        let mut message = BytesMut::with_capacity(HEADER_SIZE + chunk.len());
        message.put_u32(frame_id);
        message.put_u16(index as u16);
        message.put_u16(chunks.len() as u16);
        message.extend_from_slice(chunk);
        channel
            .send(message)
            .await
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

type OutboundSender = mpsc::UnboundedSender<OutboundMessage>;

struct OutboundMessage {
    payload: String,
    completion: Option<oneshot::Sender<std::result::Result<(), String>>>,
}

fn message_type(payload: &str) -> String {
    serde_json::from_str::<Value>(payload)
        .ok()
        .and_then(|message| {
            message
                .get("type")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "unknown".to_owned())
}

fn queue_signal(outbound: &OutboundSender, payload: String) -> std::result::Result<(), String> {
    outbound
        .send(OutboundMessage {
            payload,
            completion: None,
        })
        .map_err(|error| error.to_string())
}

async fn send_signal_and_wait(
    outbound: &OutboundSender,
    payload: String,
) -> std::result::Result<(), String> {
    let (completion, sent) = oneshot::channel();
    outbound
        .send(OutboundMessage {
            payload,
            completion: Some(completion),
        })
        .map_err(|error| error.to_string())?;
    sent.await.map_err(|error| error.to_string())?
}

fn bounded_detail(detail: String) -> String {
    detail.chars().take(500).collect()
}

#[cfg(test)]
mod tests {
    #[cfg(not(target_os = "linux"))]
    use super::JpegVideoSettings;
    use super::{
        AgentProgress, MAX_AGENT_PROGRESS_EVENTS, access_capabilities_payload, sdp_video_codecs,
        send_frame, shutdown_is_allowed,
    };
    #[cfg(target_os = "linux")]
    use super::{capture_recovery_delay, target_capture_fps};
    use std::sync::Arc;
    use webrtc::data_channel::DataChannel;

    #[test]
    fn frame_protocol_header_has_fixed_eight_byte_fields() {
        assert_eq!(
            std::mem::size_of::<u32>() + 2 * std::mem::size_of::<u16>(),
            8
        );
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn jpeg_transport_applies_supported_resolution_and_fps_settings() {
        let settings = JpegVideoSettings::from_command(&serde_json::json!({
            "type": "video-settings",
            "height": 720,
            "fps": 45
        }))
        .expect("supported video settings should be accepted");

        assert_eq!(settings.width, 1280);
        assert_eq!(settings.height, 720);
        assert_eq!(settings.fps, 45);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn jpeg_transport_rejects_unsupported_video_settings() {
        assert!(
            JpegVideoSettings::from_command(&serde_json::json!({
                "type": "video-settings",
                "height": 1440,
                "fps": 30
            }))
            .is_none()
        );
        assert!(
            JpegVideoSettings::from_command(&serde_json::json!({
                "type": "video-settings",
                "height": 1080,
                "fps": 120
            }))
            .is_none()
        );
    }

    #[test]
    fn shutdown_requires_confirmation_when_sessions_are_active() {
        assert!(shutdown_is_allowed(0, false));
        assert!(!shutdown_is_allowed(2, false));
        assert!(shutdown_is_allowed(2, true));
    }

    #[test]
    fn agent_progress_events_are_versioned_sequenced_and_bounded() {
        let progress = AgentProgress::new();
        for index in 0..(MAX_AGENT_PROGRESS_EVENTS + 2) {
            progress.record(
                "test-stage",
                "active",
                "Test progress event.",
                serde_json::json!({ "index": index }),
            );
        }

        let events = progress.events_after(0);
        assert_eq!(events.len(), MAX_AGENT_PROGRESS_EVENTS);
        assert_eq!(events[0].0, 3);
        assert_eq!(events.last().map(|event| event.0), Some(66));
        let payload: serde_json::Value =
            serde_json::from_str(&events[0].1).expect("progress payload should be valid JSON");
        assert_eq!(payload["type"], "agent-progress");
        assert_eq!(payload["version"], 1);
        assert_eq!(payload["sequence"], 3);
        assert_eq!(payload["stage"], "test-stage");
        assert_eq!(payload["details"]["index"], 2);
    }

    #[test]
    fn access_capabilities_never_enable_unimplemented_fallback_transports() {
        let payload = access_capabilities_payload(
            "unavailable",
            Some("El portal rechazó CreateSession."),
            None,
        );

        assert_eq!(payload["type"], "access-capabilities");
        assert_eq!(payload["version"], 1);
        assert_eq!(
            payload["methods"]["xdgPortal"]["status"],
            if cfg!(target_os = "linux") {
                "unavailable"
            } else {
                "unsupported"
            }
        );
        assert_eq!(payload["methods"]["gnomeMutter"]["status"], "unsupported");
        assert_eq!(payload["methods"]["gnomeMutter"]["startable"], false);
        for mode in ["desktopSharing", "remoteLogin", "headless"] {
            assert_eq!(
                payload["methods"]["rdp"][mode]["transportImplemented"],
                false
            );
            assert_eq!(payload["methods"]["rdp"][mode]["startable"], false);
        }
        assert_eq!(
            payload["methods"]["rdp"]["configuration"],
            if cfg!(target_os = "linux") {
                if payload["methods"]["rdp"]["componentStatus"] == "detected" {
                    "unknown"
                } else {
                    "not-detected"
                }
            } else {
                "not-detected"
            }
        );
    }

    #[test]
    fn sdp_video_codec_logging_ignores_audio_and_deduplicates_codecs() {
        let sdp = concat!(
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
            "a=rtpmap:111 opus/48000/2\r\n",
            "m=video 9 UDP/TLS/RTP/SAVPF 102 126\r\n",
            "a=rtpmap:102 H264/90000\r\n",
            "a=rtpmap:126 H264/90000\r\n",
            "a=fmtp:126 profile-level-id=42e02a\r\n"
        );

        assert_eq!(sdp_video_codecs(sdp), ["H264/90000"]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn balanced_profile_scales_fps_to_estimated_bitrate() {
        use crate::video::{VideoProfile, VideoSettings};

        assert_eq!(
            target_capture_fps(VideoProfile::Balanced.settings(), 4_000_000),
            30
        );
        assert_eq!(
            target_capture_fps(VideoProfile::Balanced.settings(), 2_000_000),
            15
        );
        assert_eq!(
            target_capture_fps(VideoProfile::Balanced.settings(), 300_000),
            15
        );
        assert_eq!(
            target_capture_fps(VideoProfile::Performance.settings(), 2_000_000),
            60
        );
        assert_eq!(
            target_capture_fps(
                VideoSettings::custom(1080, 60).expect("1080p60 is supported"),
                300_000
            ),
            60
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn capture_recovery_uses_bounded_exponential_backoff() {
        assert_eq!(capture_recovery_delay(0), std::time::Duration::from_secs(1));
        assert_eq!(capture_recovery_delay(1), std::time::Duration::from_secs(1));
        assert_eq!(capture_recovery_delay(2), std::time::Duration::from_secs(2));
        assert_eq!(
            capture_recovery_delay(5),
            std::time::Duration::from_secs(16)
        );
        assert_eq!(
            capture_recovery_delay(6),
            std::time::Duration::from_secs(30)
        );
        assert_eq!(
            capture_recovery_delay(50),
            std::time::Duration::from_secs(30)
        );
    }

    #[allow(dead_code)]
    async fn frame_sender_accepts_data_channel(channel: Arc<dyn DataChannel>) {
        let _ = send_frame(&channel, 0, &[1, 2, 3]).await;
    }
}
