use serde::Serialize;

use crate::system::OperatingSystem;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device_name: Option<String>,
    pub hostname: Option<String>,
    pub operating_system: OperatingSystem,
    pub os_version: Option<String>,
    pub architecture: String,
    pub agent_version: String,
}

impl DeviceInfo {
    pub fn collect() -> Self {
        let system = crate::system::SystemInfo::collect();
        Self {
            device_name: system.hostname.clone(),
            hostname: system.hostname,
            operating_system: system.operating_system,
            os_version: system.os_version,
            architecture: std::env::consts::ARCH.to_owned(),
            agent_version: env!("CARGO_PKG_VERSION").to_owned(),
        }
    }
}
