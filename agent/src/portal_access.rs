use std::{
    os::fd::OwnedFd,
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};

use crate::auth;
use ashpd::{
    Error as PortalError, PortalError as PortalServiceError,
    desktop::{
        PersistMode, Session,
        remote_desktop::{DeviceType, RemoteDesktop},
        screencast::{CursorMode, Screencast, SourceType},
    },
    enumflags2::BitFlags,
};
use futures_util::StreamExt;
use tracing::{info, warn};

const PORTAL_DIALOG_TIMEOUT: Duration = Duration::from_secs(120);

pub(crate) static PORTAL_CANCELLED: AtomicBool = AtomicBool::new(false);

type RemotePortal = RemoteDesktop<'static>;
type RemotePortalSession = Session<'static, RemotePortal>;

pub(crate) struct PortalAccess {
    pub(crate) portal: Arc<RemotePortal>,
    pub(crate) session: Arc<RemotePortalSession>,
    closed: Arc<AtomicBool>,
    session_closed: Arc<AtomicBool>,
    pub(crate) stream_id: u32,
    pub(crate) width: i32,
    pub(crate) height: i32,
    persistence_status: &'static str,
}

impl PortalAccess {
    pub(crate) async fn start(
        open_pipewire_remote: bool,
    ) -> Result<(Arc<Self>, Option<OwnedFd>), String> {
        let portal = Arc::new(RemoteDesktop::new().await.map_err(|error| {
            format!(
                "No se pudo conectar con XDG RemoteDesktop: {}",
                Self::portal_error(error)
            )
        })?);
        let screencast = Screencast::new().await.map_err(|error| {
            format!(
                "No se pudo conectar con XDG ScreenCast: {}",
                Self::portal_error(error)
            )
        })?;
        let session = Arc::new(portal.create_session().await.map_err(|error| {
            format!(
                "No se pudo crear la sesión RemoteDesktop: {}",
                Self::portal_error(error)
            )
        })?);

        match Self::start_session(
            Arc::clone(&portal),
            &screencast,
            Arc::clone(&session),
            open_pipewire_remote,
        )
        .await
        {
            Ok(access) => Ok((Arc::new(access.0), access.1)),
            Err(error) => {
                if let Err(close_error) = session.close().await {
                    warn!(reason = %close_error, "No se pudo cerrar la sesión fallida del portal.");
                }
                Err(error)
            }
        }
    }

    async fn start_session(
        portal: Arc<RemotePortal>,
        screencast: &Screencast<'static>,
        session: Arc<RemotePortalSession>,
        open_pipewire_remote: bool,
    ) -> Result<(Self, Option<OwnedFd>), String> {
        let closed_by_agent = Arc::new(AtomicBool::new(false));
        let session_closed = Arc::new(AtomicBool::new(false));
        let session_for_monitor = Arc::clone(&session);
        let closed_by_agent_monitor = Arc::clone(&closed_by_agent);
        let closed_for_monitor = Arc::clone(&session_closed);
        tokio::spawn(async move {
            match session_for_monitor.receive_closed().await {
                Ok(mut events) => {
                    if events.next().await.is_some() {
                        closed_for_monitor.store(true, std::sync::atomic::Ordering::Release);
                        if closed_by_agent_monitor.load(std::sync::atomic::Ordering::Acquire) {
                            info!("Se cerró la sesión RemoteDesktop localmente.");
                        } else {
                            warn!("El portal cerró la sesión RemoteDesktop.");
                        }
                    }
                }
                Err(error) => {
                    warn!(reason = %error, "No se pudo observar el cierre de la sesión RemoteDesktop.");
                }
            }
        });

        let portal_version = portal
            .get_property::<u32>("version")
            .await
            .map_err(|error| {
                format!("No se pudo consultar la versión de RemoteDesktop: {error}")
            })?;
        let persistence_supported = portal_version >= 2;
        let restore_token = if persistence_supported {
            match auth::portal_access_revoked() {
                Ok(true) => None,
                Ok(false) => match auth::load_portal_restore_token() {
                    Ok(token) => token,
                    Err(error) => {
                        warn!(reason = %error, "No se pudo leer el token del portal desde Secret Service.");
                        None
                    }
                },
                Err(error) => {
                    warn!(reason = %error, "No se pudo comprobar el estado de revocación del portal.");
                    None
                }
            }
        } else {
            None
        };
        let persist_mode = if persistence_supported {
            PersistMode::ExplicitlyRevoked
        } else {
            PersistMode::DoNot
        };

        let available_devices = portal.available_device_types().await.map_err(|error| {
            format!("No se pudieron consultar los dispositivos del portal: {error}")
        })?;
        let required_devices = BitFlags::from(DeviceType::Pointer | DeviceType::Keyboard);
        if !available_devices.contains(DeviceType::Pointer)
            || !available_devices.contains(DeviceType::Keyboard)
        {
            return Err(
                "El portal no ofrece simultáneamente dispositivos de puntero y teclado.".to_owned(),
            );
        }
        tokio::time::timeout(
            PORTAL_DIALOG_TIMEOUT,
            portal.select_devices(
                &session,
                required_devices,
                restore_token.as_deref().map(String::as_str),
                persist_mode,
            ),
        )
        .await
        .map_err(|_| "La selección de dispositivos del portal agotó el tiempo.".to_owned())?
        .map_err(|error| {
            format!(
                "No se pudieron solicitar permisos RemoteDesktop: {}",
                Self::portal_error(error)
            )
        })?
        .response()
        .map_err(|error| {
            format!(
                "Se rechazaron los dispositivos RemoteDesktop: {}",
                Self::portal_error(error)
            )
        })?;

        let available_sources = screencast.available_source_types().await.map_err(|error| {
            format!("No se pudieron consultar las fuentes de pantalla: {error}")
        })?;
        if !available_sources.contains(SourceType::Monitor) {
            return Err("El portal no permite compartir monitores.".to_owned());
        }
        let screencast_version = screencast
            .get_property::<u32>("version")
            .await
            .map_err(|error| format!("No se pudo consultar la versión de ScreenCast: {error}"))?;
        let cursor_mode = if screencast_version >= 2 {
            let available_cursors = screencast.available_cursor_modes().await.map_err(|error| {
                format!("No se pudieron consultar los modos del cursor: {error}")
            })?;
            if available_cursors.contains(CursorMode::Embedded) {
                CursorMode::Embedded
            } else {
                CursorMode::Hidden
            }
        } else {
            CursorMode::Hidden
        };
        screencast
            .select_sources(
                &session,
                cursor_mode,
                SourceType::Monitor.into(),
                false,
                None,
                PersistMode::DoNot,
            )
            .await
            .map_err(|error| {
                format!(
                    "No se pudo seleccionar la pantalla: {}",
                    Self::portal_error(error)
                )
            })?
            .response()
            .map_err(|error| {
                format!(
                    "Se rechazó la selección de pantalla: {}",
                    Self::portal_error(error)
                )
            })?;

        let selected = tokio::time::timeout(PORTAL_DIALOG_TIMEOUT, portal.start(&session, None))
            .await
            .map_err(|_| "La autorización del portal agotó el tiempo.".to_owned())?
            .map_err(|error| {
                format!(
                    "No se pudo iniciar RemoteDesktop: {}",
                    Self::portal_error(error)
                )
            })?
            .response()
            .map_err(|error| {
                format!(
                    "No se autorizó la sesión RemoteDesktop: {}",
                    Self::portal_error(error)
                )
            })?;
        if !selected.devices().contains(DeviceType::Pointer)
            || !selected.devices().contains(DeviceType::Keyboard)
        {
            return Err("El portal no concedió acceso al teclado y al ratón.".to_owned());
        }

        let stream = selected
            .streams()
            .and_then(|streams| streams.first())
            .ok_or_else(|| "El portal no devolvió el stream del monitor.".to_owned())?;
        let (width, height) = stream
            .size()
            .filter(|(width, height)| *width > 0 && *height > 0)
            .ok_or_else(|| "El portal no informó el tamaño lógico del monitor.".to_owned())?;
        let stream_id = stream.pipe_wire_node_id();

        let persistence_status = if !persistence_supported {
            "unsupported"
        } else if let Some(token) = selected.restore_token() {
            match auth::store_portal_restore_token(token) {
                Ok(()) => match auth::set_portal_access_active() {
                    Ok(()) => "saved",
                    Err(error) => {
                        warn!(reason = %error, "No se pudo registrar el estado del permiso persistente.");
                        "storage-unavailable"
                    }
                },
                Err(error) => {
                    warn!(reason = %error, "No se pudo guardar el token del portal en Secret Service.");
                    "storage-unavailable"
                }
            }
        } else {
            if restore_token.is_some()
                && let Err(error) = auth::delete_portal_restore_token()
            {
                warn!(reason = %error, "No se pudo retirar el token de restauración anterior.");
            }
            match auth::set_portal_access_active() {
                Ok(()) => "not-granted",
                Err(error) => {
                    warn!(reason = %error, "No se pudo registrar el estado del permiso del portal.");
                    "storage-unavailable"
                }
            }
        };

        let pipewire_remote = if open_pipewire_remote {
            Some(
                screencast
                    .open_pipe_wire_remote(&session)
                    .await
                    .map_err(|error| {
                        format!(
                            "No se pudo abrir PipeWire desde el portal: {}",
                            Self::portal_error(error)
                        )
                    })?,
            )
        } else {
            None
        };

        info!(
            portal_version,
            stream_id,
            persistence_status,
            "Sesión combinada XDG RemoteDesktop + ScreenCast iniciada."
        );
        Ok((
            Self {
                portal,
                session,
                closed: closed_by_agent,
                session_closed,
                stream_id,
                width,
                height,
                persistence_status,
            },
            pipewire_remote,
        ))
    }

    fn portal_error(error: PortalError) -> String {
        let cancelled = match &error {
            PortalError::Response(response) => response.to_string() == "Cancelled",
            PortalError::Portal(PortalServiceError::Cancelled(_)) => true,
            _ => false,
        };
        if cancelled {
            PORTAL_CANCELLED.store(true, std::sync::atomic::Ordering::Release);
        }
        error.to_string()
    }

    pub(crate) fn persistence_status(&self) -> &'static str {
        self.persistence_status
    }

    pub(crate) async fn close(&self) -> Result<(), String> {
        if self.closed.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return Ok(());
        }
        self.session
            .close()
            .await
            .map_err(|error| format!("No se pudo cerrar la sesión del portal: {error}"))?;
        self.session_closed
            .store(true, std::sync::atomic::Ordering::Release);
        Ok(())
    }

    pub(crate) fn session_closed(&self) -> bool {
        self.session_closed
            .load(std::sync::atomic::Ordering::Acquire)
    }

    pub(crate) async fn is_revoked(&self) -> Result<bool, String> {
        tokio::task::spawn_blocking(auth::portal_access_revoked)
            .await
            .map_err(|error| format!("Falló el worker de revocación del portal: {error}"))?
            .map_err(|error| {
                format!("No se pudo comprobar el estado de revocación del portal: {error}")
            })
    }
}
