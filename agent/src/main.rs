use std::process::ExitCode;

use clap::{Parser, Subcommand};
use tracing::{error, info};
use zeroize::Zeroizing;

use jremote_agent::error::{AgentError, Result};

#[derive(Debug, Parser)]
#[command(name = "jremote-agent", version, about = "Agente nativo de JRemote")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Vincula este agente a un dispositivo ya registrado en JRemote.
    Enroll {
        /// URL base HTTPS del backend (HTTP solo se admite para loopback local).
        #[arg(long)]
        server_url: String,
    },
    /// Inicia los heartbeats usando la configuración y credencial almacenadas.
    Run,
    /// Inicia el agente con protocolo JSON Lines para el proceso principal de Electron.
    #[command(hide = true)]
    Desktop,
    #[cfg(target_os = "linux")]
    /// Revoca el token persistente del portal de pantalla y control.
    Portal {
        #[command(subcommand)]
        command: PortalCommand,
    },
}

#[cfg(target_os = "linux")]
#[derive(Debug, Subcommand)]
enum PortalCommand {
    /// Elimina el token y detiene las sesiones activas del portal.
    Revoke,
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_target(false)
        .with_max_level(tracing::Level::INFO)
        .with_writer(std::io::stderr)
        .init();

    match execute(Cli::parse()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            error!(reason = %error, "El agente terminó con un error.");
            ExitCode::FAILURE
        }
    }
}

async fn execute(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Enroll { server_url } => {
            let token = rpassword::prompt_password("Credencial inicial del agente: ")
                .map_err(AgentError::CredentialPrompt)?;
            let token = Zeroizing::new(token);
            jremote_agent::enroll(&server_url, token).await?;
            info!(
                "Vinculación completada. Ejecuta `jremote-agent run` para mantener el dispositivo online."
            );
        }
        Command::Run => jremote_agent::run().await?,
        Command::Desktop => jremote_agent::desktop_protocol::run().await?,
        #[cfg(target_os = "linux")]
        Command::Portal {
            command: PortalCommand::Revoke,
        } => {
            jremote_agent::auth::revoke_portal_access()?;
            info!("Permiso persistente del portal revocado; las sesiones activas se cerrarán.");
        }
    }
    Ok(())
}
