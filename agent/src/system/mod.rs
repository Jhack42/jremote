use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OperatingSystem {
    Windows,
    Linux,
    Macos,
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub hostname: Option<String>,
    pub operating_system: OperatingSystem,
    pub os_version: Option<String>,
}

impl SystemInfo {
    pub fn collect() -> Self {
        let hostname = sysinfo::System::host_name().filter(|value| !value.trim().is_empty());
        let os_version =
            sysinfo::System::long_os_version().filter(|value| !value.trim().is_empty());
        let operating_system = match std::env::consts::OS {
            "windows" => OperatingSystem::Windows,
            "linux" => OperatingSystem::Linux,
            "macos" => OperatingSystem::Macos,
            _ => OperatingSystem::Other,
        };
        Self {
            hostname,
            operating_system,
            os_version,
        }
    }
}
