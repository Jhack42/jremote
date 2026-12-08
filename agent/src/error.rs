use thiserror::Error;

pub type Result<T> = std::result::Result<T, AgentError>;

#[derive(Debug, Error)]
pub enum AgentError {
    #[error("Configuración inválida: {0}")]
    Configuration(&'static str),
    #[error("No se pudo leer o guardar la configuración del agente.")]
    ConfigurationIo(#[source] std::io::Error),
    #[error("El archivo de configuración no tiene un formato válido.")]
    ConfigurationFormat,
    #[error("El almacén seguro del sistema no está disponible.")]
    CredentialStore(#[source] keyring::Error),
    #[error("No hay credencial en el almacén seguro; ejecuta `jremote-agent enroll`.")]
    CredentialMissing,
    #[error("No se pudo leer la credencial del terminal.")]
    CredentialPrompt(#[source] std::io::Error),
    #[error("La credencial no tiene el formato esperado.")]
    InvalidCredentialFormat,
    #[error(transparent)]
    Api(#[from] crate::api::ApiError),
    #[error("No se pudo registrar la señal de apagado.")]
    Signal(#[source] std::io::Error),
    #[error("No se pudo establecer la sesión remota: {0}")]
    RemoteSession(String),
    #[error("No se pudo iniciar el descubrimiento LAN: {0}")]
    LanDiscovery(String),
}

impl From<std::io::Error> for AgentError {
    fn from(error: std::io::Error) -> Self {
        Self::ConfigurationIo(error)
    }
}
