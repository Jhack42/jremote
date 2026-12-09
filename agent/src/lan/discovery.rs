use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    net::{Ipv4Addr, SocketAddr},
    path::Path,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{self, Ed25519KeyPair, KeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    net::UdpSocket,
    sync::mpsc,
    time::{MissedTickBehavior, interval},
};
use tracing::debug;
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
const BEACON_MAX_AGE: Duration = Duration::from_secs(20);
const MAX_FUTURE_SKEW: Duration = Duration::from_secs(5);
const MAX_DATAGRAM_SIZE: usize = 2048;
const PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryPayload {
    protocol_version: u32,
    device_id: String,
    public_key: String,
    name: String,
    operating_system: String,
    #[serde(default)]
    os_version: Option<String>,
    timestamp_ms: u64,
    nonce: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct SignedBeacon {
    payload: DiscoveryPayload,
    signature: String,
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

pub async fn run(sender: mpsc::UnboundedSender<Value>, identity: LanIdentity) -> Result<()> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, DISCOVERY_PORT))
        .await
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
    socket
        .join_multicast_v4(DISCOVERY_GROUP, Ipv4Addr::UNSPECIFIED)
        .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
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

    let system = SystemInfo::collect();
    let name = safe_device_name(system.hostname.as_deref().unwrap_or("JRemote"));
    let operating_system = operating_system_name(system.operating_system);
    let mut peers = HashMap::<String, SeenDevice>::new();
    let mut ticker = interval(ANNOUNCE_INTERVAL);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut buffer = [0_u8; MAX_DATAGRAM_SIZE];

    info_event(
        &sender,
        format!(
            "Descubrimiento LAN activo; identidad {}",
            identity.device_id
        ),
    );

    loop {
        tokio::select! {
            _ = ticker.tick() => {
                let beacon = create_beacon(
                    &identity,
                    &name,
                    &operating_system,
                    system.os_version.as_deref(),
                )?;
                let bytes = serde_json::to_vec(&beacon)
                    .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                socket
                    .send_to(&bytes, (DISCOVERY_GROUP, DISCOVERY_PORT))
                    .await
                    .map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                update_expired_peers(&mut peers, &sender);
            }
            received = socket.recv_from(&mut buffer) => {
                let (length, address) =
                    received.map_err(|error| AgentError::LanDiscovery(error.to_string()))?;
                let beacon = match serde_json::from_slice::<SignedBeacon>(&buffer[..length]) {
                    Ok(beacon) => beacon,
                    Err(error) => {
                        debug!(reason = %error, "Se ignoró un anuncio LAN con formato inválido.");
                        continue;
                    }
                };
                let now_ms = unix_time_ms();
                if !verify_beacon(&beacon, now_ms) || beacon.payload.device_id == identity.device_id {
                    continue;
                }

                let peer_id = beacon.payload.device_id.clone();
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

fn create_beacon(
    identity: &LanIdentity,
    name: &str,
    operating_system: &str,
    os_version: Option<&str>,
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
        timestamp_ms: unix_time_ms(),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
    };
    Ok(SignedBeacon {
        signature: URL_SAFE_NO_PAD.encode(identity.sign(&payload)?),
        payload,
    })
}

fn verify_beacon(beacon: &SignedBeacon, now_ms: u64) -> bool {
    let payload = &beacon.payload;
    if payload.protocol_version != PROTOCOL_VERSION
        || payload.name.is_empty()
        || payload.name.len() > 128
        || payload.device_id.len() != 64
        || payload.nonce.len() > 32
        || payload.timestamp_ms > now_ms.saturating_add(MAX_FUTURE_SKEW.as_millis() as u64)
        || now_ms.saturating_sub(payload.timestamp_ms) > BEACON_MAX_AGE.as_millis() as u64
    {
        return false;
    }

    let Ok(public_key) = URL_SAFE_NO_PAD.decode(&payload.public_key) else {
        return false;
    };
    let Ok(signature_bytes) = URL_SAFE_NO_PAD.decode(&beacon.signature) else {
        return false;
    };
    if public_key.len() != 32
        || signature_bytes.len() != 64
        || fingerprint(&public_key) != payload.device_id
    {
        return false;
    }
    let Ok(encoded_payload) = serde_json::to_vec(payload) else {
        return false;
    };

    signature::UnparsedPublicKey::new(&signature::ED25519, public_key)
        .verify(&encoded_payload, &signature_bytes)
        .is_ok()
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
    use super::{DiscoveryPayload, SignedBeacon, fingerprint, unix_time_ms, verify_beacon};
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };

    fn signed_beacon() -> SignedBeacon {
        let key = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).expect("key generation");
        let key_pair = Ed25519KeyPair::from_pkcs8(key.as_ref()).expect("key parsing");
        let public_key = key_pair.public_key().as_ref();
        let payload = DiscoveryPayload {
            protocol_version: 1,
            device_id: fingerprint(public_key),
            public_key: URL_SAFE_NO_PAD.encode(public_key),
            name: "test-device".to_owned(),
            operating_system: "Linux".to_owned(),
            os_version: Some("Linux (Ubuntu 24.04)".to_owned()),
            timestamp_ms: unix_time_ms(),
            nonce: URL_SAFE_NO_PAD.encode([7_u8; 16]),
        };
        let bytes = serde_json::to_vec(&payload).expect("payload serialization");
        SignedBeacon {
            signature: URL_SAFE_NO_PAD.encode(key_pair.sign(&bytes).as_ref()),
            payload,
        }
    }

    #[test]
    fn accepts_recent_beacons_with_valid_device_signature() {
        let beacon = signed_beacon();
        assert!(verify_beacon(&beacon, unix_time_ms()));
    }

    #[test]
    fn rejects_tampered_and_expired_beacons() {
        let mut tampered = signed_beacon();
        tampered.payload.name.push_str("-changed");
        assert!(!verify_beacon(&tampered, unix_time_ms()));

        let mut expired = signed_beacon();
        expired.payload.timestamp_ms = unix_time_ms().saturating_sub(30_000);
        assert!(!verify_beacon(&expired, unix_time_ms()));
    }
}
