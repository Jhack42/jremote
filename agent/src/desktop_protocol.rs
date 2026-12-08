use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, BufWriter},
    sync::mpsc,
};

use crate::{error::AgentError, system::SystemInfo};

const PROTOCOL_VERSION: u32 = 1;

pub async fn run() -> crate::error::Result<()> {
    let (sender, mut messages) = mpsc::unbounded_channel::<Value>();
    let initialized = Arc::new(AtomicBool::new(false));
    let (lan_identity, device_id) = match crate::lan::discovery::LanIdentity::load_or_create() {
        Ok(identity) => {
            let device_id = identity.device_id().to_owned();
            (Some(identity), Some(device_id))
        }
        Err(error) => {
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

    let backend_sender = sender.clone();
    tokio::spawn(async move {
        let result = crate::run_with_ready(|| {}).await;
        if let Err(error) = result {
            emit(
                &backend_sender,
                json!({
                    "type": "event",
                    "event": "diagnostic",
                    "message": format!("Conexión al backend no disponible: {error}"),
                    "timestamp": timestamp()
                }),
            );
        }
    });

    if let Some(identity) = lan_identity {
        let lan_sender = sender.clone();
        tokio::spawn(async move {
            if let Err(error) = crate::lan::discovery::run(lan_sender.clone(), identity).await {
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
                        let response = handle_request(&line, &initialized, device_id.as_deref());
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

    Ok(())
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

fn handle_request(line: &str, initialized: &AtomicBool, device_id: Option<&str>) -> Value {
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
    let response = if request.get("type").and_then(Value::as_str) != Some("request") {
        Err("El tipo de solicitud no es válido.")
    } else {
        match request.get("command").and_then(Value::as_str) {
            Some("status") => Ok(json!({
                "status": if initialized.load(Ordering::Acquire) { "running" } else { "starting" },
                "activeSessionCount": crate::signaling::active_session_count()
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
                        Err("Hay sesiones remotas activas. Confirma su cierre antes de continuar.")
                    }
                }
            }
            _ => Err("El comando solicitado no está permitido."),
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

    use super::handle_request;

    #[test]
    fn protocol_responds_to_version_and_status_requests() {
        let initialized = AtomicBool::new(true);
        let version = handle_request(
            r#"{"type":"request","id":"v1","command":"version"}"#,
            &initialized,
            None,
        );
        assert_eq!(version["type"], "response");
        assert_eq!(version["id"], "v1");
        assert_eq!(version["result"]["protocolVersion"], 1);
        assert_eq!(version["result"]["version"], env!("CARGO_PKG_VERSION"));

        let status = handle_request(
            r#"{"type":"request","id":"s1","command":"status"}"#,
            &initialized,
            None,
        );
        assert_eq!(status["result"]["status"], "running");

        let device = handle_request(
            r#"{"type":"request","id":"d1","command":"device-info"}"#,
            &initialized,
            Some("stable-lan-identity"),
        );
        assert_eq!(device["result"]["deviceId"], "stable-lan-identity");
    }

    #[test]
    fn protocol_rejects_unknown_commands_and_malformed_json() {
        let initialized = AtomicBool::new(false);
        let unknown = handle_request(
            r#"{"type":"request","id":"x1","command":"enroll"}"#,
            &initialized,
            None,
        );
        assert_eq!(unknown["ok"], false);
        assert!(unknown["error"]["message"].is_string());

        let malformed = handle_request("{", &initialized, None);
        assert_eq!(malformed["event"], "error");
        assert_eq!(
            malformed["message"],
            json!("El agente recibió una línea JSON no válida.")
        );
    }

    #[test]
    fn protocol_stops_cleanly_when_no_remote_sessions_are_active() {
        let initialized = AtomicBool::new(true);
        let response = handle_request(
            r#"{"type":"request","id":"stop1","command":"shutdown","allowActiveSessions":false}"#,
            &initialized,
            None,
        );
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["status"], "stopping");
        assert_eq!(response["result"]["activeSessionCount"], 0);
    }
}
