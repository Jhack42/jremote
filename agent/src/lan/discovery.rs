use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::Path,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use if_addrs::IfAddr;
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{self, Ed25519KeyPair, KeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use socket2::SockRef;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tokio::process::Command;
use tokio::{
    net::UdpSocket,
    sync::{mpsc, watch},
    time::{MissedTickBehavior, interval},
};
use tracing::{debug, warn};
use zeroize::Zeroizing;

use crate::{
    config,
    error::{AgentError, Result},
    system::SystemInfo,
};

const DISCOVERY_GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 42, 99);
const DISCOVERY_PORT: u16 = 48_763;
const ANNOUNCE_INTERVAL: Duration = Duration::from_secs(3);
const ONLINE_TIMEOUT: Duration = Duration::from_secs(15);
const OFFLINE_RETENTION: Duration = Duration::from_secs(300);
const MAX_CLOCK_SKEW: Duration = Duration::from_secs(300);
const MAX_DATAGRAM_SIZE: usize = 2048;
const NEIGHBOR_POLL_INTERVAL: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const RESPONSE_COOLDOWN: Duration = Duration::from_secs(1);
const REJECTION_LOG_COOLDOWN: Duration = Duration::from_secs(5);
const PROTOCOL_VERSION: u32 = 3;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryRequest {
    #[serde(rename = "type")]
    message_type: String,
    protocol_version: u32,
    request_id: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryResponse {
    #[serde(rename = "type")]
    message_type: String,
    request_id: String,
    beacon: SignedBeacon,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryPayload {
    protocol_version: u32,
    device_id: String,
    public_key: String,
    name: String,
    operating_system: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    os_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    registered_device_id: Option<String>,
    timestamp_ms: u64,
    nonce: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct SignedBeacon {
    payload: DiscoveryPayload,
    signature: String,
}

enum DiscoveryMessage {
    Request(DiscoveryRequest),
    Response(DiscoveryResponse),
    Beacon(SignedBeacon),
}

#[derive(Clone, Copy)]
struct LocalIpv4Interface {
    ip: Ipv4Addr,
    netmask: Ipv4Addr,
}

struct PendingDiscoveryRequest {
    sent_at: Instant,
    target_ips: HashSet<Ipv4Addr>,
    accepts_any_local_peer: bool,
    destinations: String,
    responders: HashSet<String>,
}

pub struct LanIdentity {
    key_pair: Ed25519KeyPair,
    device_id: String,
    public_key: String,
}

struct SeenDevice {
    payload: DiscoveryPayload,
    address: SocketAddr,
    last_seen: Instant,
    online: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanDeviceEvent {
    id: String,
    name: String,
    operating_system: String,
    os_version: Option<String>,
    ip_address: String,
    status: &'static str,
    last_seen_ms: u64,
    protocol_version: u32,
    fingerprint: String,
    public_key: String,
    registered_device_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct NeighborHost {
    id: String,
    ip_address: String,
    mac_address: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanHostEvent {
    id: String,
    ip_address: String,
    mac_address: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
}

impl LanIdentity {
    pub fn load_or_create() -> Result<Self> {
        let directory = config::user_config_dir()?;
        fs::create_dir_all(&directory).map_err(AgentError::ConfigurationIo)?;
        set_private_directory_permissions(&directory)?;
        let path = directory.join("lan-identity.pk8");

        let key_bytes = match fs::read(&path) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Self::create_key_file(&path)?
            }
            Err(error) => return Err(AgentError::ConfigurationIo(error)),
        };
        let key_pair = Ed25519KeyPair::from_pkcs8(&key_bytes).map_err(|_| {
            AgentError::LanDiscovery("La identidad guardada está dañada.".to_owned())
        })?;
        let public_key_bytes = key_pair.public_key().as_ref();
        let public_key = URL_SAFE_NO_PAD.encode(public_key_bytes);
        let device_id = fingerprint(public_key_bytes);

        Ok(Self {
            key_pair,
            device_id,
            public_key,
        })
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn public_key(&self) -> &str {
        &self.public_key
    }

    pub fn sign_message(&self, message: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(self.key_pair.sign(message).as_ref())
    }

    fn create_key_file(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
        let document = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_| {
            AgentError::LanDiscovery("No se pudo generar la identidad local.".to_owned())
        })?;
        let key_bytes = Zeroizing::new(document.as_ref().to_vec());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        set_private_file_mode(&mut options);

        match options.open(path) {
            Ok(mut file) => {
                file.write_all(&key_bytes)
                    .map_err(AgentError::ConfigurationIo)?;
                file.sync_all().map_err(AgentError::ConfigurationIo)?;
                set_private_file_permissions(path)?;
                Ok(key_bytes)
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => fs::read(path)
                .map(Zeroizing::new)
                .map_err(AgentError::ConfigurationIo),
            Err(error) => Err(AgentError::ConfigurationIo(error)),
        }
    }

    fn sign(&self, payload: &DiscoveryPayload) -> Result<Vec<u8>> {
        let bytes = serde_json::to_vec(payload)
            .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
        Ok(self.key_pair.sign(&bytes).as_ref().to_vec())
    }
}

pub async fn run(
    sender: mpsc::UnboundedSender<Value>,
    identity: Arc<LanIdentity>,
    mut registered_device_id: watch::Receiver<Option<String>>,
) -> Result<()> {
    let interfaces =
        local_ipv4_interfaces().map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    if interfaces.is_empty() {
        return Err(AgentError::LanDiscovery(
            "No se encontraron interfaces IPv4 locales para el descubrimiento LAN.".to_owned(),
        ));
    }

    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, DISCOVERY_PORT))
        .await
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    let mut joined_interfaces = Vec::new();
    for interface in interfaces.iter().copied() {
        match socket.join_multicast_v4(DISCOVERY_GROUP, interface.ip) {
            Ok(()) => joined_interfaces.push(interface),
            Err(error) => {
                let message = format!(
                    "No se pudo habilitar multicast en {}: {error}",
                    interface.ip
                );
                warn!(interface = %interface.ip, reason = %error, "No se pudo unir el grupo multicast LAN.");
                info_event(&sender, message);
            }
        }
    }
    if joined_interfaces.is_empty() {
        return Err(AgentError::LanDiscovery(
            "No se pudo habilitar multicast en ninguna interfaz IPv4 local.".to_owned(),
        ));
    }
    socket
        .set_multicast_ttl_v4(1)
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    socket
        .set_multicast_loop_v4(true)
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    let _ = sender.send(json!({
        "type": "event",
        "event": "lan-status",
        "data": { "status": "ONLINE" }
    }));

    let mut pending_requests = HashMap::<String, PendingDiscoveryRequest>::new();
    let request = create_discovery_request()?;
    let request_bytes = serde_json::to_vec(&request)
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    let mut request_sent = false;
    let mut request_errors = Vec::new();
    let mut request_interfaces = Vec::new();
    for interface in &joined_interfaces {
        if let Err(error) = SockRef::from(&socket).set_multicast_if_v4(&interface.ip) {
            request_errors.push(format!("{}: {error}", interface.ip));
            continue;
        }
        match socket
            .send_to(&request_bytes, (DISCOVERY_GROUP, DISCOVERY_PORT))
            .await
        {
            Ok(_) => {
                request_sent = true;
                request_interfaces.push(interface.ip.to_string());
            }
            Err(error) => request_errors.push(format!("{}: {error}", interface.ip)),
        }
    }
    if request_sent {
        let destinations = format!(
            "multicast {DISCOVERY_GROUP}:{DISCOVERY_PORT} desde {} interfaz(es) [{}]",
            request_interfaces.len(),
            request_interfaces.join(", ")
        );
        pending_requests.insert(
            request.request_id.clone(),
            PendingDiscoveryRequest {
                sent_at: Instant::now(),
                target_ips: HashSet::new(),
                accepts_any_local_peer: true,
                destinations: destinations.clone(),
                responders: HashSet::new(),
            },
        );
        info_event(
            &sender,
            format!(
                "Consulta LAN JSON enviada: {destinations}; esperando respuestas durante {} s.",
                REQUEST_TIMEOUT.as_secs()
            ),
        );
    } else {
        info_event(
            &sender,
            format!(
                "No se pudo enviar la consulta LAN JSON multicast a {DISCOVERY_GROUP}:{DISCOVERY_PORT} por ninguna interfaz."
            ),
        );
    }
    if !request_errors.is_empty() {
        let detail = request_errors.join("; ");
        warn!(reason = %detail, "No se pudo enviar la consulta de descubrimiento LAN por todas las interfaces.");
        info_event(
            &sender,
            format!("No se pudo enviar la consulta de descubrimiento LAN: {detail}"),
        );
    }

    let system = SystemInfo::collect();
    let name = safe_device_name(system.hostname.as_deref().unwrap_or("JRemote"));
    let operating_system = operating_system_name(system.operating_system);
    let mut peers = HashMap::<String, SeenDevice>::new();
    let mut ticker = interval(ANNOUNCE_INTERVAL);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut neighbor_ticker = interval(NEIGHBOR_POLL_INTERVAL);
    neighbor_ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut neighbors = HashMap::<String, NeighborHost>::new();
    let mut response_cooldowns = HashMap::<Ipv4Addr, Instant>::new();
    let mut last_rejection_reports = HashMap::<IpAddr, Instant>::new();
    let mut last_neighbor_error = None::<String>;
    let mut last_multicast_send_error = None::<String>;
    let mut buffer = [0_u8; MAX_DATAGRAM_SIZE];

    info_event(
        &sender,
        format!(
            "Descubrimiento LAN activo en interfaces {}; identidad {}",
            joined_interfaces
                .iter()
                .map(|interface| interface.ip.to_string())
                .collect::<Vec<_>>()
                .join(", "),
            identity.device_id,
        ),
    );

    loop {
        tokio::select! {
            _ = ticker.tick() => {
                let registered_device_id = registered_device_id.borrow().clone();
                let beacon = create_beacon(
                    &identity,
                    &name,
                    &operating_system,
                    system.os_version.as_deref(),
                    registered_device_id.as_deref(),
                )?;
                let bytes = serde_json::to_vec(&beacon)
                    .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                let mut send_errors = Vec::new();
                for interface in &joined_interfaces {
                    if let Err(error) = SockRef::from(&socket).set_multicast_if_v4(&interface.ip) {
                        send_errors.push(format!("{}: {error}", interface.ip));
                        continue;
                    }
                    if let Err(error) = socket
                        .send_to(&bytes, (DISCOVERY_GROUP, DISCOVERY_PORT))
                        .await
                    {
                        send_errors.push(format!("{}: {error}", interface.ip));
                    }
                }
                if send_errors.is_empty() {
                    last_multicast_send_error = None;
                } else {
                    let detail = send_errors.join("; ");
                    if last_multicast_send_error.as_deref() != Some(&detail) {
                        let message = format!(
                        "No se pudieron enviar anuncios multicast por todas las interfaces: {}",
                            detail
                        );
                        warn!(reason = %message, "Falló el envío de anuncios LAN.");
                        info_event(&sender, message);
                        last_multicast_send_error = Some(detail);
                    }
                }
                let now = Instant::now();
                response_cooldowns
                    .retain(|_, last_response| now.duration_since(*last_response) < RESPONSE_COOLDOWN);
                last_rejection_reports
                    .retain(|_, last_report| now.duration_since(*last_report) < REJECTION_LOG_COOLDOWN);
                let expired_requests = pending_requests
                    .iter()
                    .filter(|(_, pending)| now.duration_since(pending.sent_at) > REQUEST_TIMEOUT)
                    .map(|(request_id, _)| request_id.clone())
                    .collect::<Vec<_>>();
                for request_id in expired_requests {
                    if let Some(pending) = pending_requests.remove(&request_id) {
                        info_event(
                            &sender,
                            format!(
                                "Consulta LAN finalizada: {}; respuestas válidas: {}.",
                                pending.destinations,
                                pending.responders.len()
                            ),
                        );
                    }
                }
                update_expired_peers(&mut peers, &sender);
            }
            changed = registered_device_id.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
            }
            _ = neighbor_ticker.tick() => {
                match discover_neighbors().await {
                    Ok(found) => {
                        last_neighbor_error = None;
                        let targets = discovery_targets(&found, &joined_interfaces);
                        if !targets.is_empty() {
                            let request = create_discovery_request()?;
                            let bytes = serde_json::to_vec(&request)
                                .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                            let mut sent_targets = Vec::new();
                            let mut send_errors = Vec::new();
                            for target in &targets {
                                match socket.send_to(&bytes, (*target, DISCOVERY_PORT)).await {
                                    Ok(_) => sent_targets.push(*target),
                                    Err(error) => send_errors.push(format!("{target}: {error}")),
                                }
                            }
                            if !sent_targets.is_empty() {
                                let destinations = format!(
                                    "unicast UDP {DISCOVERY_PORT} a {}/{} IP conocida(s) por ARP [{}]",
                                    sent_targets.len(),
                                    targets.len(),
                                    sent_targets
                                        .iter()
                                        .map(ToString::to_string)
                                        .collect::<Vec<_>>()
                                        .join(", ")
                                );
                                pending_requests.insert(
                                    request.request_id,
                                    PendingDiscoveryRequest {
                                        sent_at: Instant::now(),
                                        target_ips: sent_targets.iter().copied().collect(),
                                        accepts_any_local_peer: false,
                                        destinations: destinations.clone(),
                                        responders: HashSet::new(),
                                    },
                                );
                                info_event(
                                    &sender,
                                    format!("Consulta LAN JSON enviada: {destinations}; esperando respuestas durante {} s.", REQUEST_TIMEOUT.as_secs()),
                                );
                            }
                            if !send_errors.is_empty() {
                                info_event(
                                    &sender,
                                    format!(
                                        "Falló el envío de consultas LAN unicast a: {}",
                                        send_errors.join(", ")
                                    ),
                                );
                            }
                        }
                        publish_neighbor_changes(&mut neighbors, found, &sender);
                    }
                    Err(error) => {
                        let message = error.to_string();
                        if last_neighbor_error.as_deref() != Some(&message) {
                            warn!(reason = %message, "No se pudo consultar la tabla local de vecinos.");
                            info_event(
                                &sender,
                                format!("No se pudo consultar la tabla local de vecinos: {message}"),
                            );
                            last_neighbor_error = Some(message);
                        }
                    }
                }
            }
            received = socket.recv_from(&mut buffer) => {
                let (length, address) =
                    received.map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                let message = match parse_discovery_message(&buffer[..length]) {
                    Ok(message) => message,
                    Err(error) => {
                        debug!(reason = %error, "Se ignoró un anuncio LAN con formato inválido.");
                        report_lan_rejection(
                            &sender,
                            address,
                            "el datagrama no contiene un mensaje de descubrimiento válido",
                            &mut last_rejection_reports,
                        );
                        continue;
                    }
                };
                let (beacon, response_request_id) = match message {
                    DiscoveryMessage::Request(request) => {
                        if let Some(reason) = request_rejection_reason(
                            &request,
                            address,
                            &joined_interfaces,
                            &response_cooldowns,
                        ) {
                            report_lan_rejection(
                                &sender,
                                address,
                                reason,
                                &mut last_rejection_reports,
                            );
                            continue;
                        }
                        let IpAddr::V4(source_ip) = address.ip() else {
                            continue;
                        };
                        response_cooldowns.insert(source_ip, Instant::now());
                        info_event(
                            &sender,
                            format!("Solicitud LAN válida recibida desde {address}."),
                        );
                        let registered_device_id = registered_device_id.borrow().clone();
                        let beacon = create_beacon(
                            &identity,
                            &name,
                            &operating_system,
                            system.os_version.as_deref(),
                            registered_device_id.as_deref(),
                        )?;
                        let response = DiscoveryResponse {
                            message_type: "jremote-here".to_owned(),
                            request_id: request.request_id,
                            beacon,
                        };
                        let bytes = serde_json::to_vec(&response)
                            .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                        match socket.send_to(&bytes, address).await {
                            Ok(_) => info_event(
                                &sender,
                                format!(
                                    "Respuesta LAN enviada a {} (UDP {}).",
                                    address.ip(),
                                    address.port()
                                ),
                            ),
                            Err(error) => {
                                warn!(peer = %address, reason = %error, "No se pudo responder a una consulta de descubrimiento LAN.");
                                info_event(
                                    &sender,
                                    format!("No se pudo responder a la consulta LAN de {address}: {error}"),
                                );
                            }
                        }
                        continue;
                    }
                    DiscoveryMessage::Response(response) => {
                        if let Some(reason) = response_rejection_reason(
                            &response,
                            address,
                            &pending_requests,
                            &joined_interfaces,
                            Instant::now(),
                        ) {
                            report_lan_rejection(
                                &sender,
                                address,
                                reason,
                                &mut last_rejection_reports,
                            );
                            continue;
                        }
                        (response.beacon, Some(response.request_id))
                    }
                    DiscoveryMessage::Beacon(beacon) => (beacon, None),
                };
                let now_ms = unix_time_ms();
                if let Some(reason) = beacon_rejection_reason(&beacon, now_ms) {
                    if response_request_id.is_some() {
                        report_lan_rejection(
                            &sender,
                            address,
                            reason,
                            &mut last_rejection_reports,
                        );
                    }
                    continue;
                }
                if beacon.payload.device_id == identity.device_id {
                    continue;
                }

                let peer_id = beacon.payload.device_id.clone();
                if let Some(request_id) = response_request_id {
                    if let Some(pending) = pending_requests.get_mut(&request_id) {
                        if pending.responders.insert(peer_id.clone()) {
                            info_event(
                                &sender,
                                format!(
                                    "Respuesta LAN verificada desde {} (huella {}); {} respuesta(s) única(s) para {}.",
                                    address.ip(),
                                    peer_id,
                                    pending.responders.len(),
                                    pending.destinations
                                ),
                            );
                        }
                    }
                }
                if peers.get(&peer_id).is_some_and(|peer| {
                    beacon.payload.timestamp_ms <= peer.payload.timestamp_ms
                }) {
                    continue;
                }
                let device = SeenDevice {
                    payload: beacon.payload,
                    address,
                    last_seen: Instant::now(),
                    online: true,
                };
                peers.insert(peer_id.clone(), device);
                publish_peer(&peers, &sender, &peer_id);
            }
        }
    }
}

fn local_ipv4_interfaces() -> std::io::Result<Vec<LocalIpv4Interface>> {
    let mut addresses = if_addrs::get_if_addrs()?
        .into_iter()
        .filter_map(|interface| {
            if interface.is_loopback() {
                return None;
            }
            match interface.addr {
                IfAddr::V4(address) => {
                    let ip = address.ip;
                    (!ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast()).then_some(
                        LocalIpv4Interface {
                            ip,
                            netmask: address.netmask,
                        },
                    )
                }
                IfAddr::V6(_) => None,
            }
        })
        .collect::<Vec<_>>();
    addresses.sort_unstable_by_key(|interface| (interface.ip, interface.netmask));
    addresses.dedup_by_key(|interface| (interface.ip, interface.netmask));
    Ok(addresses)
}

fn create_discovery_request() -> Result<DiscoveryRequest> {
    let mut request_id = [0_u8; 16];
    SystemRandom::new().fill(&mut request_id).map_err(|_| {
        AgentError::LanDiscovery("No se pudo generar el identificador de consulta LAN.".to_owned())
    })?;
    Ok(DiscoveryRequest {
        message_type: "jremote-discover".to_owned(),
        protocol_version: PROTOCOL_VERSION,
        request_id: URL_SAFE_NO_PAD.encode(request_id),
    })
}

fn parse_discovery_message(
    bytes: &[u8],
) -> std::result::Result<DiscoveryMessage, serde_json::Error> {
    let value = serde_json::from_slice::<Value>(bytes)?;
    match value.get("type").and_then(Value::as_str) {
        Some("jremote-discover") => serde_json::from_value(value).map(DiscoveryMessage::Request),
        Some("jremote-here") => serde_json::from_value(value).map(DiscoveryMessage::Response),
        _ => serde_json::from_value(value).map(DiscoveryMessage::Beacon),
    }
}

fn is_valid_discovery_request(request: &DiscoveryRequest) -> bool {
    request.message_type == "jremote-discover"
        && (1..=PROTOCOL_VERSION).contains(&request.protocol_version)
        && valid_request_id(&request.request_id)
}

fn is_valid_discovery_response(response: &DiscoveryResponse) -> bool {
    response.message_type == "jremote-here" && valid_request_id(&response.request_id)
}

fn valid_request_id(request_id: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(request_id)
        .is_ok_and(|bytes| bytes.len() == 16)
}

fn is_local_subnet(address: Ipv4Addr, interfaces: &[LocalIpv4Interface]) -> bool {
    interfaces.iter().any(|interface| {
        u32::from(address) & u32::from(interface.netmask)
            == u32::from(interface.ip) & u32::from(interface.netmask)
    })
}

fn discovery_targets(
    neighbors: &[NeighborHost],
    interfaces: &[LocalIpv4Interface],
) -> Vec<Ipv4Addr> {
    let mut targets = neighbors
        .iter()
        .filter_map(|neighbor| neighbor.ip_address.parse::<Ipv4Addr>().ok())
        .filter(|address| {
            is_local_subnet(*address, interfaces)
                && !interfaces.iter().any(|interface| interface.ip == *address)
        })
        .collect::<Vec<_>>();
    targets.sort_unstable();
    targets.dedup();
    targets
}

fn request_rejection_reason(
    request: &DiscoveryRequest,
    address: SocketAddr,
    interfaces: &[LocalIpv4Interface],
    response_cooldowns: &HashMap<Ipv4Addr, Instant>,
) -> Option<&'static str> {
    if !is_valid_discovery_request(request) {
        return Some("tipo, versión o identificador de solicitud no válido");
    }
    let IpAddr::V4(source_ip) = address.ip() else {
        return Some("la dirección de origen no es IPv4");
    };
    if !is_local_subnet(source_ip, interfaces) {
        return Some("la dirección de origen no pertenece a una subred local");
    }
    if interfaces.iter().any(|interface| interface.ip == source_ip) {
        return Some("la solicitud proviene de una interfaz de este mismo equipo");
    }
    if response_cooldowns.contains_key(&source_ip) {
        return Some("límite temporal de respuestas para esta IP");
    }
    None
}

fn response_rejection_reason(
    response: &DiscoveryResponse,
    address: SocketAddr,
    pending_requests: &HashMap<String, PendingDiscoveryRequest>,
    interfaces: &[LocalIpv4Interface],
    now: Instant,
) -> Option<&'static str> {
    if !is_valid_discovery_response(response) {
        return Some("tipo de respuesta o identificador de solicitud no válido");
    }
    let Some(pending) = pending_requests.get(&response.request_id) else {
        return Some("no coincide con una solicitud pendiente");
    };
    if now.duration_since(pending.sent_at) > REQUEST_TIMEOUT {
        return Some("la respuesta llegó después del tiempo de espera");
    }
    if address.port() != DISCOVERY_PORT {
        return Some("el puerto de origen no coincide con el puerto de descubrimiento");
    }
    let IpAddr::V4(source_ip) = address.ip() else {
        return Some("la dirección de origen no es IPv4");
    };
    if !is_local_subnet(source_ip, interfaces) {
        return Some("la dirección de origen no pertenece a una subred local");
    }
    if !pending.accepts_any_local_peer && !pending.target_ips.contains(&source_ip) {
        return Some("la IP de origen no estaba entre los destinos consultados");
    }
    None
}

fn report_lan_rejection(
    sender: &mpsc::UnboundedSender<Value>,
    address: SocketAddr,
    reason: &str,
    last_reports: &mut HashMap<IpAddr, Instant>,
) {
    let now = Instant::now();
    let source_ip = address.ip();
    if last_reports
        .get(&source_ip)
        .is_some_and(|last_report| now.duration_since(*last_report) < REJECTION_LOG_COOLDOWN)
    {
        return;
    }
    last_reports.insert(source_ip, now);
    info_event(
        sender,
        format!("Paquete LAN descartado desde {address}: {reason}."),
    );
}

fn create_beacon(
    identity: &LanIdentity,
    name: &str,
    operating_system: &str,
    os_version: Option<&str>,
    registered_device_id: Option<&str>,
) -> Result<SignedBeacon> {
    let mut nonce = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| AgentError::LanDiscovery("No se pudo generar el nonce LAN.".to_owned()))?;
    let payload = DiscoveryPayload {
        protocol_version: PROTOCOL_VERSION,
        device_id: identity.device_id.clone(),
        public_key: identity.public_key.clone(),
        name: name.to_owned(),
        operating_system: operating_system.to_owned(),
        os_version: os_version.map(str::to_owned),
        registered_device_id: registered_device_id.map(str::to_owned),
        timestamp_ms: unix_time_ms(),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
    };
    Ok(SignedBeacon {
        signature: URL_SAFE_NO_PAD.encode(identity.sign(&payload)?),
        payload,
    })
}

fn beacon_rejection_reason(beacon: &SignedBeacon, now_ms: u64) -> Option<&'static str> {
    let payload = &beacon.payload;
    if !matches!(payload.protocol_version, 1..=PROTOCOL_VERSION) {
        return Some("versión del anuncio no admitida");
    }
    if (payload.protocol_version == 1 && payload.os_version.is_some())
        || (payload.protocol_version < 3 && payload.registered_device_id.is_some())
        || payload
            .registered_device_id
            .as_deref()
            .is_some_and(|id| !is_uuid(id))
        || payload.name.is_empty()
        || payload.name.len() > 128
        || payload.device_id.len() != 64
        || payload.nonce.len() > 32
    {
        return Some("campos de identidad del anuncio no válidos");
    }
    if payload.timestamp_ms > now_ms.saturating_add(MAX_CLOCK_SKEW.as_millis() as u64) {
        return Some(
            "timestamp futuro fuera de la tolerancia de 5 minutos; revisa la hora del sistema",
        );
    }
    if now_ms.saturating_sub(payload.timestamp_ms) > MAX_CLOCK_SKEW.as_millis() as u64 {
        return Some(
            "timestamp del anuncio supera la tolerancia de 5 minutos; revisa la hora del sistema",
        );
    }

    let Ok(public_key) = URL_SAFE_NO_PAD.decode(&payload.public_key) else {
        return Some("clave pública con codificación inválida");
    };
    let Ok(signature_bytes) = URL_SAFE_NO_PAD.decode(&beacon.signature) else {
        return Some("firma con codificación inválida");
    };
    if public_key.len() != 32 || signature_bytes.len() != 64 {
        return Some("longitud de clave pública o firma inválida");
    }
    if fingerprint(&public_key) != payload.device_id {
        return Some("la huella no coincide con la clave pública");
    }
    let Ok(encoded_payload) = serde_json::to_vec(payload) else {
        return Some("no se pudo serializar el anuncio para verificarlo");
    };

    signature::UnparsedPublicKey::new(&signature::ED25519, public_key)
        .verify(&encoded_payload, &signature_bytes)
        .err()
        .map(|_| "la firma Ed25519 del anuncio no coincide")
}

fn verify_beacon(beacon: &SignedBeacon, now_ms: u64) -> bool {
    beacon_rejection_reason(beacon, now_ms).is_none()
}

fn publish_peer(
    peers: &HashMap<String, SeenDevice>,
    sender: &mpsc::UnboundedSender<Value>,
    peer_id: &str,
) {
    let Some(peer) = peers.get(peer_id) else {
        return;
    };
    let data = LanDeviceEvent {
        id: peer.payload.device_id.clone(),
        name: peer.payload.name.clone(),
        operating_system: peer.payload.operating_system.clone(),
        os_version: peer.payload.os_version.clone(),
        ip_address: peer.address.ip().to_string(),
        status: if peer.online { "online" } else { "offline" },
        last_seen_ms: peer.payload.timestamp_ms,
        protocol_version: peer.payload.protocol_version,
        fingerprint: peer.payload.device_id.clone(),
        public_key: peer.payload.public_key.clone(),
        registered_device_id: peer.payload.registered_device_id.clone(),
    };
    let _ = sender.send(json!({
        "type": "event",
        "event": "lan-device",
        "timestamp": unix_time_ms().to_string(),
        "data": data
    }));
}

fn update_expired_peers(
    peers: &mut HashMap<String, SeenDevice>,
    sender: &mpsc::UnboundedSender<Value>,
) {
    let now = Instant::now();
    let mut expired = Vec::new();
    for (id, peer) in peers.iter_mut() {
        if peer.online && now.duration_since(peer.last_seen) > ONLINE_TIMEOUT {
            peer.online = false;
            let data = LanDeviceEvent {
                id: id.clone(),
                name: peer.payload.name.clone(),
                operating_system: peer.payload.operating_system.clone(),
                os_version: peer.payload.os_version.clone(),
                ip_address: peer.address.ip().to_string(),
                status: "offline",
                last_seen_ms: peer.payload.timestamp_ms,
                protocol_version: peer.payload.protocol_version,
                fingerprint: id.clone(),
                public_key: peer.payload.public_key.clone(),
                registered_device_id: peer.payload.registered_device_id.clone(),
            };
            let _ = sender.send(json!({
                "type": "event",
                "event": "lan-device",
                "timestamp": unix_time_ms().to_string(),
                "data": data
            }));
        }
        if !peer.online && now.duration_since(peer.last_seen) > OFFLINE_RETENTION {
            expired.push(id.clone());
        }
    }
    for id in expired {
        peers.remove(&id);
        let _ = sender.send(json!({
            "type": "event",
            "event": "lan-device",
            "timestamp": unix_time_ms().to_string(),
            "data": {
                "id": id,
                "status": "removed"
            }
        }));
    }
}

async fn discover_neighbors() -> std::io::Result<Vec<NeighborHost>> {
    #[cfg(target_os = "linux")]
    {
        let arp_table = fs::read_to_string("/proc/net/arp")?;
        Ok(parse_linux_arp_table(&arp_table))
    }

    #[cfg(target_os = "windows")]
    {
        let output = Command::new("arp").arg("-a").output().await?;
        if !output.status.success() {
            return Err(std::io::Error::other("El comando arp terminó con error."));
        }
        Ok(parse_windows_arp_table(&String::from_utf8_lossy(
            &output.stdout,
        )))
    }

    #[cfg(target_os = "macos")]
    {
        let output = Command::new("arp").arg("-an").output().await?;
        if !output.status.success() {
            return Err(std::io::Error::other("El comando arp terminó con error."));
        }
        Ok(parse_macos_arp_table(&String::from_utf8_lossy(
            &output.stdout,
        )))
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        Ok(Vec::new())
    }
}

#[cfg(target_os = "linux")]
fn parse_linux_arp_table(table: &str) -> Vec<NeighborHost> {
    table
        .lines()
        .skip(1)
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let ip = columns.next()?;
            let _hardware_type = columns.next()?;
            let flags = u32::from_str_radix(columns.next()?.trim_start_matches("0x"), 16).ok()?;
            let mac = columns.next()?;
            if flags & 0x2 == 0 {
                return None;
            }
            make_neighbor(ip, mac)
        })
        .collect()
}

#[cfg(any(target_os = "windows", test))]
fn parse_windows_arp_table(table: &str) -> Vec<NeighborHost> {
    table
        .lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let ip = columns.next()?;
            let mac = columns.next()?;
            make_neighbor(ip, mac)
        })
        .collect()
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_arp_table(table: &str) -> Vec<NeighborHost> {
    table
        .lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let ip = columns.find_map(|column| column.strip_prefix('(')?.strip_suffix(')'))?;
            columns.find(|column| *column == "at")?;
            let mac = columns.next()?;
            make_neighbor(ip, mac)
        })
        .collect()
}

fn make_neighbor(ip: &str, mac: &str) -> Option<NeighborHost> {
    let ip_address = ip.parse::<Ipv4Addr>().ok()?;
    if ip_address.is_unspecified() || ip_address.is_loopback() || ip_address.is_multicast() {
        return None;
    }
    let mac_address = normalize_mac(mac)?;
    Some(NeighborHost {
        id: mac_address.clone(),
        ip_address: ip_address.to_string(),
        mac_address,
    })
}

fn normalize_mac(mac: &str) -> Option<String> {
    let normalized = mac.replace('-', ":").to_ascii_lowercase();
    let bytes = normalized
        .split(':')
        .map(|part| u8::from_str_radix(part, 16))
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    if bytes.len() != 6 || bytes.iter().all(|byte| *byte == 0) || bytes[0] & 1 != 0 {
        return None;
    }
    Some(normalized)
}

fn publish_neighbor_changes(
    current: &mut HashMap<String, NeighborHost>,
    found: Vec<NeighborHost>,
    sender: &mpsc::UnboundedSender<Value>,
) {
    let found = found
        .into_iter()
        .map(|host| (host.id.clone(), host))
        .collect::<HashMap<_, _>>();
    for host in found.values() {
        let _ = sender.send(json!({
            "type": "event",
            "event": "lan-host",
            "timestamp": unix_time_ms().to_string(),
            "data": LanHostEvent {
                id: host.id.clone(),
                ip_address: host.ip_address.clone(),
                mac_address: host.mac_address.clone(),
                status: None,
            }
        }));
    }
    for (id, host) in current.iter() {
        if !found.contains_key(id) {
            let _ = sender.send(json!({
                "type": "event",
                "event": "lan-host",
                "timestamp": unix_time_ms().to_string(),
                "data": LanHostEvent {
                    id: host.id.clone(),
                    ip_address: host.ip_address.clone(),
                    mac_address: host.mac_address.clone(),
                    status: Some("removed"),
                }
            }));
        }
    }
    *current = found;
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

fn info_event(sender: &mpsc::UnboundedSender<Value>, message: String) {
    let _ = sender.send(json!({
        "type": "event",
        "event": "diagnostic",
        "message": message,
        "timestamp": unix_time_ms().to_string()
    }));
}

fn unix_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

fn fingerprint(public_key: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = ring::digest::digest(&ring::digest::SHA256, public_key);
    let mut output = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

pub fn fingerprint_for_public_key(public_key: &str) -> Option<String> {
    let public_key = URL_SAFE_NO_PAD.decode(public_key).ok()?;
    (public_key.len() == 32).then(|| fingerprint(&public_key))
}

pub fn verify_message_signature(public_key: &str, message: &[u8], signature: &str) -> bool {
    let Ok(public_key) = URL_SAFE_NO_PAD.decode(public_key) else {
        return false;
    };
    let Ok(signature) = URL_SAFE_NO_PAD.decode(signature) else {
        return false;
    };
    if public_key.len() != 32 || signature.len() != 64 {
        return false;
    }
    signature::UnparsedPublicKey::new(&signature::ED25519, public_key)
        .verify(message, &signature)
        .is_ok()
}

fn safe_device_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let mut result = String::new();
    for character in cleaned.chars() {
        if result.len() + character.len_utf8() > 80 {
            break;
        }
        result.push(character);
    }
    if result.is_empty() {
        "JRemote".to_owned()
    } else {
        result
    }
}

fn operating_system_name(value: crate::system::OperatingSystem) -> &'static str {
    match value {
        crate::system::OperatingSystem::Windows => "Windows",
        crate::system::OperatingSystem::Linux => "Linux",
        crate::system::OperatingSystem::Macos => "macOS",
        crate::system::OperatingSystem::Other => "Unknown",
    }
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
    use super::{
        DiscoveryMessage, DiscoveryPayload, DiscoveryRequest, DiscoveryResponse,
        LocalIpv4Interface, NeighborHost, PROTOCOL_VERSION, PendingDiscoveryRequest, SignedBeacon,
        beacon_rejection_reason, discovery_targets, fingerprint, is_local_subnet,
        is_valid_discovery_request, is_valid_discovery_response, parse_discovery_message,
        response_rejection_reason, unix_time_ms, verify_beacon,
    };
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    use std::{
        collections::{HashMap, HashSet},
        net::{Ipv4Addr, SocketAddr},
        time::Instant,
    };

    fn signed_beacon_with_registered_id(registered_device_id: &str) -> SignedBeacon {
        signed_beacon_with_timestamp(registered_device_id, unix_time_ms())
    }

    fn signed_beacon_with_timestamp(registered_device_id: &str, timestamp_ms: u64) -> SignedBeacon {
        let key = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).expect("key generation");
        let key_pair = Ed25519KeyPair::from_pkcs8(key.as_ref()).expect("key parsing");
        let public_key = key_pair.public_key().as_ref();
        let payload = DiscoveryPayload {
            protocol_version: PROTOCOL_VERSION,
            device_id: fingerprint(public_key),
            public_key: URL_SAFE_NO_PAD.encode(public_key),
            name: "test-device".to_owned(),
            operating_system: "Linux".to_owned(),
            os_version: Some("Linux (Ubuntu 24.04)".to_owned()),
            registered_device_id: Some(registered_device_id.to_owned()),
            timestamp_ms,
            nonce: URL_SAFE_NO_PAD.encode([7_u8; 16]),
        };
        let bytes = serde_json::to_vec(&payload).expect("payload serialization");
        SignedBeacon {
            signature: URL_SAFE_NO_PAD.encode(key_pair.sign(&bytes).as_ref()),
            payload,
        }
    }

    fn signed_beacon() -> SignedBeacon {
        signed_beacon_with_registered_id("550e8400-e29b-41d4-a716-446655440000")
    }

    #[test]
    fn parses_discovery_requests_and_signed_responses() {
        let request_id = URL_SAFE_NO_PAD.encode([9_u8; 16]);
        let request = DiscoveryRequest {
            message_type: "jremote-discover".to_owned(),
            protocol_version: PROTOCOL_VERSION,
            request_id: request_id.clone(),
        };
        assert!(is_valid_discovery_request(&request));
        let parsed =
            parse_discovery_message(&serde_json::to_vec(&request).expect("request serialization"))
                .expect("request parsing");
        assert!(matches!(parsed, DiscoveryMessage::Request(_)));

        let response = DiscoveryResponse {
            message_type: "jremote-here".to_owned(),
            request_id,
            beacon: signed_beacon(),
        };
        assert!(is_valid_discovery_response(&response));
        let parsed = parse_discovery_message(
            &serde_json::to_vec(&response).expect("response serialization"),
        )
        .expect("response parsing");
        let DiscoveryMessage::Response(parsed) = parsed else {
            panic!("expected discovery response");
        };
        assert!(verify_beacon(&parsed.beacon, unix_time_ms()));
    }

    #[test]
    fn rejects_invalid_discovery_request_ids_and_nonlocal_sources() {
        let invalid_request = DiscoveryRequest {
            message_type: "jremote-discover".to_owned(),
            protocol_version: PROTOCOL_VERSION,
            request_id: "invalid".to_owned(),
        };
        assert!(!is_valid_discovery_request(&invalid_request));

        let interface = LocalIpv4Interface {
            ip: Ipv4Addr::new(192, 168, 1, 10),
            netmask: Ipv4Addr::new(255, 255, 255, 0),
        };
        assert!(is_local_subnet(
            Ipv4Addr::new(192, 168, 1, 50),
            &[interface]
        ));
        assert!(!is_local_subnet(
            Ipv4Addr::new(192, 168, 2, 50),
            &[interface]
        ));
    }

    #[test]
    fn explains_when_response_source_was_not_a_query_target() {
        let request_id = URL_SAFE_NO_PAD.encode([4_u8; 16]);
        let response = DiscoveryResponse {
            message_type: "jremote-here".to_owned(),
            request_id: request_id.clone(),
            beacon: signed_beacon(),
        };
        let interfaces = [LocalIpv4Interface {
            ip: Ipv4Addr::new(192, 168, 1, 10),
            netmask: Ipv4Addr::new(255, 255, 255, 0),
        }];
        let mut pending = HashMap::new();
        pending.insert(
            request_id,
            PendingDiscoveryRequest {
                sent_at: Instant::now(),
                target_ips: HashSet::from([Ipv4Addr::new(192, 168, 1, 46)]),
                accepts_any_local_peer: false,
                destinations: "unicast test".to_owned(),
                responders: HashSet::new(),
            },
        );

        assert_eq!(
            response_rejection_reason(
                &response,
                SocketAddr::from(([192, 168, 1, 47], super::DISCOVERY_PORT)),
                &pending,
                &interfaces,
                Instant::now()
            ),
            Some("la IP de origen no estaba entre los destinos consultados")
        );
        assert_eq!(
            response_rejection_reason(
                &response,
                SocketAddr::from(([192, 168, 1, 46], super::DISCOVERY_PORT)),
                &pending,
                &interfaces,
                Instant::now()
            ),
            None
        );
    }

    #[test]
    fn queries_only_known_neighbors_on_local_subnets() {
        let interfaces = [LocalIpv4Interface {
            ip: Ipv4Addr::new(192, 168, 1, 10),
            netmask: Ipv4Addr::new(255, 255, 255, 0),
        }];
        let neighbors = [
            NeighborHost {
                id: "00:11:22:33:44:55".to_owned(),
                ip_address: "192.168.1.20".to_owned(),
                mac_address: "00:11:22:33:44:55".to_owned(),
            },
            NeighborHost {
                id: "00:11:22:33:44:66".to_owned(),
                ip_address: "192.168.1.10".to_owned(),
                mac_address: "00:11:22:33:44:66".to_owned(),
            },
            NeighborHost {
                id: "00:11:22:33:44:77".to_owned(),
                ip_address: "192.168.2.20".to_owned(),
                mac_address: "00:11:22:33:44:77".to_owned(),
            },
        ];

        assert_eq!(
            discovery_targets(&neighbors, &interfaces),
            vec![Ipv4Addr::new(192, 168, 1, 20)]
        );
    }

    #[tokio::test]
    async fn republishes_known_neighbors_for_late_desktop_subscribers() {
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let host = NeighborHost {
            id: "00:11:22:33:44:55".to_owned(),
            ip_address: "192.168.1.20".to_owned(),
            mac_address: "00:11:22:33:44:55".to_owned(),
        };
        let mut current = HashMap::new();

        super::publish_neighbor_changes(&mut current, vec![host.clone()], &sender);
        let _ = events.try_recv().expect("initial neighbor event");
        super::publish_neighbor_changes(&mut current, vec![host], &sender);

        let event = events.try_recv().expect("neighbor snapshot refresh");
        assert_eq!(event["event"], "lan-host");
        assert_eq!(event["data"]["ipAddress"], "192.168.1.20");
    }

    #[test]
    fn accepts_recent_beacons_with_valid_device_signature() {
        let beacon = signed_beacon();
        assert!(verify_beacon(&beacon, unix_time_ms()));
    }

    #[test]
    fn accepts_signed_beacons_with_clock_skew_within_five_minutes() {
        let now_ms = unix_time_ms();
        let future =
            signed_beacon_with_timestamp("550e8400-e29b-41d4-a716-446655440000", now_ms + 60_000);
        let past = signed_beacon_with_timestamp(
            "550e8400-e29b-41d4-a716-446655440000",
            now_ms.saturating_sub(60_000),
        );

        assert!(verify_beacon(&future, now_ms));
        assert!(verify_beacon(&past, now_ms));
    }

    #[test]
    fn rejects_tampered_and_expired_beacons() {
        let mut tampered = signed_beacon();
        tampered.payload.name.push_str("-changed");
        assert!(!verify_beacon(&tampered, unix_time_ms()));
        assert_eq!(
            beacon_rejection_reason(&tampered, unix_time_ms()),
            Some("la firma Ed25519 del anuncio no coincide")
        );

        let now_ms = unix_time_ms();
        let expired = signed_beacon_with_timestamp(
            "550e8400-e29b-41d4-a716-446655440000",
            now_ms.saturating_sub(super::MAX_CLOCK_SKEW.as_millis() as u64 + 1),
        );
        assert!(!verify_beacon(&expired, now_ms));
        assert_eq!(
            beacon_rejection_reason(&expired, now_ms),
            Some(
                "timestamp del anuncio supera la tolerancia de 5 minutos; revisa la hora del sistema"
            )
        );

        let too_far_in_future = signed_beacon_with_timestamp(
            "550e8400-e29b-41d4-a716-446655440000",
            now_ms.saturating_add(super::MAX_CLOCK_SKEW.as_millis() as u64 + 1),
        );
        assert_eq!(
            beacon_rejection_reason(&too_far_in_future, now_ms),
            Some(
                "timestamp futuro fuera de la tolerancia de 5 minutos; revisa la hora del sistema"
            )
        );
    }

    #[test]
    fn rejects_invalid_registered_device_ids() {
        let beacon = signed_beacon_with_registered_id("not-a-uuid");
        assert!(!verify_beacon(&beacon, unix_time_ms()));
    }

    #[test]
    fn validates_public_uuid_format() {
        assert!(super::is_uuid("550e8400-e29b-41d4-a716-446655440000"));
        assert!(!super::is_uuid("550e8400e29b41d4a716446655440000"));
    }

    #[test]
    fn rejects_invalid_and_multicast_neighbor_addresses() {
        assert!(super::make_neighbor("192.168.1.20", "00-11-22-33-44-55").is_some());
        assert!(super::make_neighbor("192.168.1.20", "01:11:22:33:44:55").is_none());
        assert!(super::make_neighbor("224.0.0.1", "00:11:22:33:44:55").is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn parses_only_complete_linux_arp_neighbors() {
        let table = "IP address HW type Flags HW address Mask Device\n\
                     192.168.1.20 0x1 0x2 00:11:22:33:44:55 * wlan0\n\
                     192.168.1.21 0x1 0x0 00:11:22:33:44:66 * wlan0\n";
        let hosts = super::parse_linux_arp_table(table);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].ip_address, "192.168.1.20");
    }

    #[test]
    fn parses_windows_arp_rows_and_skips_broadcast_entries() {
        let table = "Interface: 192.168.1.10 --- 0x7\n\
                     Internet Address      Physical Address      Type\n\
                     192.168.1.20           00-11-22-33-44-55     dynamic\n\
                     255.255.255.255        ff-ff-ff-ff-ff-ff     static\n";
        let hosts = super::parse_windows_arp_table(table);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].mac_address, "00:11:22:33:44:55");
    }

    #[test]
    fn parses_macos_arp_rows_with_leading_hostnames() {
        let table = "? (192.168.1.20) at 00:11:22:33:44:55 on en0\n\
                     ? (192.168.1.21) at (incomplete) on en0\n";
        let hosts = super::parse_macos_arp_table(table);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].ip_address, "192.168.1.20");
    }
}
