use std::collections::HashMap;
use std::os::unix::fs::MetadataExt;
use std::sync::{OnceLock, RwLock};

use ashpd::zbus::{Connection, Proxy, zvariant::OwnedObjectPath};
use futures_util::StreamExt;
use tracing::{info, warn};

#[derive(Clone, Copy, Default)]
pub(crate) struct SessionStateSnapshot {
    pub(crate) locked: Option<bool>,
    pub(crate) display_power_save_mode: Option<i32>,
    pub(crate) suspended: Option<bool>,
    pub(crate) login_session_active: Option<bool>,
}

static SESSION_STATE: OnceLock<RwLock<SessionStateSnapshot>> = OnceLock::new();

fn update_session_state(update: impl FnOnce(&mut SessionStateSnapshot)) {
    let mut state = SESSION_STATE
        .get_or_init(|| RwLock::new(SessionStateSnapshot::default()))
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    update(&mut state);
}

pub(crate) fn snapshot() -> SessionStateSnapshot {
    *SESSION_STATE
        .get_or_init(|| RwLock::new(SessionStateSnapshot::default()))
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn start_monitors() {
    tokio::spawn(monitor_screen_lock());
    tokio::spawn(monitor_display_power());
    tokio::spawn(monitor_suspend());
    tokio::spawn(monitor_login_session());
}

pub(crate) async fn refresh_login_session_state() {
    let connection = match Connection::system().await {
        Ok(connection) => connection,
        Err(error) => {
            warn!(reason = %error, "No se pudo actualizar el estado de la sesión gráfica.");
            return;
        }
    };
    match find_graphical_session_for_current_agent(&connection).await {
        Ok(Some(_)) => update_session_state(|state| state.login_session_active = Some(true)),
        Ok(None) => update_session_state(|state| state.login_session_active = Some(false)),
        Err(error) => warn!(
            reason = %error,
            "No se pudo actualizar el estado de la sesión gráfica."
        ),
    }
}

async fn monitor_screen_lock() {
    let connection = match Connection::session().await {
        Ok(connection) => connection,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar el estado de bloqueo de GNOME.");
            return;
        }
    };
    let proxy = match Proxy::new(
        &connection,
        "org.gnome.ScreenSaver",
        "/org/gnome/ScreenSaver",
        "org.gnome.ScreenSaver",
    )
    .await
    {
        Ok(proxy) => proxy,
        Err(error) => {
            warn!(reason = %error, "No se encontró la interfaz de bloqueo de GNOME.");
            return;
        }
    };
    match proxy.call::<_, _, bool>("GetActive", &()).await {
        Ok(locked) => {
            update_session_state(|state| state.locked = Some(locked));
            info!(locked, "Estado inicial de bloqueo de GNOME.");
        }
        Err(error) => warn!(reason = %error, "No se pudo leer el estado inicial de bloqueo."),
    }

    let mut events = match proxy.receive_signal("ActiveChanged").await {
        Ok(events) => events,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar el bloqueo de pantalla de GNOME.");
            return;
        }
    };
    while let Some(message) = events.next().await {
        match message.body().deserialize::<bool>() {
            Ok(locked) => {
                update_session_state(|state| state.locked = Some(locked));
                info!(locked, "Cambió el estado de bloqueo de GNOME.");
            }
            Err(error) => {
                warn!(reason = %error, "Se ignoró un evento de bloqueo con formato inválido.")
            }
        }
    }
    warn!("Terminó el stream de eventos de bloqueo de GNOME.");
}

async fn monitor_display_power() {
    let connection = match Connection::session().await {
        Ok(connection) => connection,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar el estado de energía de la pantalla.");
            return;
        }
    };
    let display = match Proxy::new(
        &connection,
        "org.gnome.Mutter.DisplayConfig",
        "/org/gnome/Mutter/DisplayConfig",
        "org.gnome.Mutter.DisplayConfig",
    )
    .await
    {
        Ok(proxy) => proxy,
        Err(error) => {
            warn!(reason = %error, "Mutter no ofrece DisplayConfig para observar la pantalla.");
            return;
        }
    };
    match display.get_property::<i32>("PowerSaveMode").await {
        Ok(mode) => {
            update_session_state(|state| state.display_power_save_mode = Some(mode));
            info!(
                power_save_mode = mode,
                "Estado inicial de energía de la pantalla."
            );
        }
        Err(error) => warn!(reason = %error, "No se pudo leer PowerSaveMode de Mutter."),
    }

    let properties = match Proxy::new(
        &connection,
        "org.gnome.Mutter.DisplayConfig",
        "/org/gnome/Mutter/DisplayConfig",
        "org.freedesktop.DBus.Properties",
    )
    .await
    {
        Ok(proxy) => proxy,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar los cambios de energía de la pantalla.");
            return;
        }
    };
    let mut events = match properties.receive_signal("PropertiesChanged").await {
        Ok(events) => events,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar PowerSaveMode de Mutter.");
            return;
        }
    };
    while let Some(message) = events.next().await {
        let changed = message.body().deserialize::<(
            String,
            HashMap<String, ashpd::zbus::zvariant::OwnedValue>,
            Vec<String>,
        )>();
        match changed {
            Ok((interface, properties, _)) if interface == "org.gnome.Mutter.DisplayConfig" => {
                if let Some(value) = properties.get("PowerSaveMode") {
                    match i32::try_from(value.clone()) {
                        Ok(mode) => {
                            update_session_state(|state| {
                                state.display_power_save_mode = Some(mode)
                            });
                            info!(
                                power_save_mode = mode,
                                "Cambió el estado de energía de la pantalla."
                            );
                        }
                        Err(error) => warn!(
                            reason = %error,
                            "Mutter notificó PowerSaveMode con un tipo inesperado."
                        ),
                    }
                }
            }
            Ok(_) => {}
            Err(error) => warn!(
                reason = %error,
                "Se ignoró un evento de DisplayConfig con formato inválido."
            ),
        }
    }
    warn!("Terminó el stream de eventos PowerSaveMode de Mutter.");
}

async fn monitor_suspend() {
    let connection = match Connection::system().await {
        Ok(connection) => connection,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar suspensión mediante logind.");
            return;
        }
    };
    let proxy = match Proxy::new(
        &connection,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await
    {
        Ok(proxy) => proxy,
        Err(error) => {
            warn!(reason = %error, "No se encontró la interfaz de suspensión de logind.");
            return;
        }
    };
    let mut events = match proxy.receive_signal("PrepareForSleep").await {
        Ok(events) => events,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar suspensión mediante logind.");
            return;
        }
    };
    while let Some(message) = events.next().await {
        match message.body().deserialize::<bool>() {
            Ok(suspended) => {
                update_session_state(|state| state.suspended = Some(suspended));
                if suspended {
                    info!("logind notificó que el equipo va a suspenderse.");
                } else {
                    info!("logind notificó que el equipo reanudó la actividad.");
                }
            }
            Err(error) => {
                warn!(reason = %error, "Se ignoró un evento de suspensión con formato inválido.")
            }
        }
    }
    warn!("Terminó el stream de eventos de suspensión logind.");
}

async fn monitor_login_session() {
    let connection = match Connection::system().await {
        Ok(connection) => connection,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar el ciclo de vida de la sesión de usuario.");
            return;
        }
    };
    let proxy = match Proxy::new(
        &connection,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await
    {
        Ok(proxy) => proxy,
        Err(error) => {
            warn!(reason = %error, "No se encontró la interfaz de sesiones de logind.");
            return;
        }
    };
    let mut events = match proxy.receive_signal("SessionRemoved").await {
        Ok(events) => events,
        Err(error) => {
            warn!(reason = %error, "No se pudo observar el cierre de sesión mediante logind.");
            return;
        }
    };
    let mut session_path: OwnedObjectPath = match proxy
        .call("GetSessionByPID", &(std::process::id()))
        .await
    {
        Ok(path) => path,
        Err(error) => {
            warn!(
                reason = %error,
                "logind no asoció directamente el proceso a una sesión; se buscará la sesión gráfica activa del usuario."
            );
            match find_graphical_session_for_current_agent(&connection).await {
                Ok(Some(path)) => path,
                Ok(None) => {
                    update_session_state(|state| state.login_session_active = Some(false));
                    warn!(
                        "logind no anunció una sesión gráfica activa para el usuario del agente."
                    );
                    return;
                }
                Err(error) => {
                    update_session_state(|state| state.login_session_active = Some(false));
                    warn!(reason = %error, "No se pudo localizar la sesión gráfica activa del usuario.");
                    return;
                }
            }
        }
    };
    match is_active_graphical_session(&connection, session_path.clone()).await {
        Ok(true) => {}
        Ok(false) => match find_graphical_session_for_current_agent(&connection).await {
            Ok(Some(path)) => session_path = path,
            Ok(None) => {
                update_session_state(|state| state.login_session_active = Some(false));
                warn!("No se encontró una sesión gráfica activa para observar.");
                return;
            }
            Err(error) => {
                update_session_state(|state| state.login_session_active = Some(false));
                warn!(reason = %error, "No se pudo localizar una sesión gráfica activa para observar.");
                return;
            }
        },
        Err(error) => {
            warn!(
                reason = %error,
                "No se pudo comprobar si la sesión logind del agente es gráfica; se buscará otra sesión gráfica activa."
            );
            match find_graphical_session_for_current_agent(&connection).await {
                Ok(Some(path)) => session_path = path,
                Ok(None) => {
                    update_session_state(|state| state.login_session_active = Some(false));
                    warn!("No se encontró una sesión gráfica activa para observar.");
                    return;
                }
                Err(error) => {
                    update_session_state(|state| state.login_session_active = Some(false));
                    warn!(reason = %error, "No se pudo localizar una sesión gráfica activa para observar.");
                    return;
                }
            }
        }
    }
    info!(session = %session_path, "Se observará el ciclo de vida de la sesión logind del agente.");
    update_session_state(|state| state.login_session_active = Some(true));

    while let Some(message) = events.next().await {
        match message.body().deserialize::<(String, OwnedObjectPath)>() {
            Ok((session_id, removed_path)) if removed_path == session_path => {
                warn!(
                    session_id,
                    "logind cerró la sesión de usuario a la que pertenece el agente."
                );
                update_session_state(|state| state.login_session_active = Some(false));
                return;
            }
            Ok(_) => {}
            Err(error) => warn!(
                reason = %error,
                "Se ignoró un evento SessionRemoved con formato inválido."
            ),
        }
    }
    warn!("Terminó el stream SessionRemoved de logind.");
}

async fn find_graphical_session_for_current_agent(
    connection: &Connection,
) -> Result<Option<OwnedObjectPath>, String> {
    let uid = std::fs::metadata("/proc/self")
        .map_err(|error| error.to_string())?
        .uid();
    Ok(find_active_graphical_session(connection, uid)
        .await?
        .map(|(_, path)| path))
}

async fn find_active_graphical_session(
    connection: &Connection,
    uid: u32,
) -> Result<Option<(String, OwnedObjectPath)>, String> {
    let manager = Proxy::new(
        connection,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )
    .await
    .map_err(|error| error.to_string())?;
    let sessions: Vec<(String, u32, String, String, OwnedObjectPath)> = manager
        .call("ListSessions", &())
        .await
        .map_err(|error| error.to_string())?;

    for (session_id, session_uid, _user, seat, path) in sessions {
        if session_uid != uid || seat.is_empty() {
            continue;
        }
        if is_active_graphical_session(connection, path.clone()).await? {
            return Ok(Some((session_id, path)));
        }
    }

    Ok(None)
}

async fn is_active_graphical_session(
    connection: &Connection,
    path: OwnedObjectPath,
) -> Result<bool, String> {
    let session = Proxy::new(
        connection,
        "org.freedesktop.login1",
        path,
        "org.freedesktop.login1.Session",
    )
    .await
    .map_err(|error| error.to_string())?;
    let session_type = session
        .get_property::<String>("Type")
        .await
        .map_err(|error| error.to_string())?;
    let state = session
        .get_property::<String>("State")
        .await
        .map_err(|error| error.to_string())?;
    Ok(is_graphical_session_active(&session_type, &state))
}

fn is_graphical_session_active(session_type: &str, state: &str) -> bool {
    matches!(session_type, "wayland" | "x11") && state == "active"
}

#[cfg(test)]
mod tests {
    use super::is_graphical_session_active;

    #[test]
    fn recognizes_only_active_wayland_or_x11_sessions_as_graphical() {
        assert!(is_graphical_session_active("wayland", "active"));
        assert!(is_graphical_session_active("x11", "active"));
        assert!(!is_graphical_session_active("tty", "active"));
        assert!(!is_graphical_session_active("wayland", "closing"));
    }
}
