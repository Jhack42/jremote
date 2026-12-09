use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tracing::{info, warn};
use webrtc::data_channel::{DataChannel, DataChannelEvent};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum CursorMode {
    #[default]
    Smooth,
    Native,
}

impl CursorMode {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Smooth => "smooth",
            Self::Native => "native",
        }
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum RemoteInputCommand {
    Enable { cursor_mode: CursorMode },
    Disable,
    PointerButton { button: i32, pressed: bool },
    PointerScroll { dx: f64, dy: f64 },
    KeyboardKey { code: String, pressed: bool },
}

#[derive(Clone, Copy)]
pub(super) struct PointerPosition {
    pub x: f64,
    pub y: f64,
    pub screen_width: i32,
    pub screen_height: i32,
}

pub(super) fn parse_message(
    payload: &[u8],
    last_sequence: u64,
) -> Result<(u64, RemoteInputCommand), &'static str> {
    if payload.len() > 4096 {
        return Err("message-too-large");
    }
    let message: Value = serde_json::from_slice(payload).map_err(|_| "invalid-json")?;
    if message.get("type").and_then(Value::as_str) != Some("remote-input")
        || message.get("v").and_then(Value::as_u64) != Some(1)
    {
        return Err("unsupported-protocol");
    }
    let sequence = message
        .get("seq")
        .and_then(Value::as_u64)
        .filter(|sequence| *sequence > last_sequence)
        .ok_or("invalid-sequence")?;
    let command = match message.get("action").and_then(Value::as_str) {
        Some("enable") => {
            let cursor_mode = match message.get("cursorMode") {
                None => CursorMode::Smooth,
                Some(mode) => match mode.as_str() {
                    Some("smooth") => CursorMode::Smooth,
                    Some("native") => CursorMode::Native,
                    _ => return Err("invalid-cursor-mode"),
                },
            };
            RemoteInputCommand::Enable { cursor_mode }
        }
        Some("disable") => RemoteInputCommand::Disable,
        Some("pointer-button") => {
            let button = message
                .get("button")
                .and_then(Value::as_i64)
                .filter(|button| (0..=2).contains(button))
                .ok_or("invalid-button")? as i32;
            let pressed = message
                .get("pressed")
                .and_then(Value::as_bool)
                .ok_or("invalid-button-state")?;
            RemoteInputCommand::PointerButton { button, pressed }
        }
        Some("pointer-scroll") => {
            let dx = message
                .get("dx")
                .and_then(Value::as_f64)
                .ok_or("invalid-scroll")?;
            let dy = message
                .get("dy")
                .and_then(Value::as_f64)
                .ok_or("invalid-scroll")?;
            if !dx.is_finite() || !dy.is_finite() || dx.abs() > 1200.0 || dy.abs() > 1200.0 {
                return Err("invalid-scroll");
            }
            RemoteInputCommand::PointerScroll { dx, dy }
        }
        Some("keyboard-key") => {
            let code = message
                .get("code")
                .and_then(Value::as_str)
                .filter(|code| code.len() <= 32)
                .ok_or("invalid-key")?;
            if virtual_key(code).is_none() {
                return Err("unsupported-key");
            }
            let pressed = message
                .get("pressed")
                .and_then(Value::as_bool)
                .ok_or("invalid-key-state")?;
            RemoteInputCommand::KeyboardKey {
                code: code.to_owned(),
                pressed,
            }
        }
        _ => return Err("unsupported-action"),
    };
    Ok((sequence, command))
}

pub(super) async fn receive_pointer_channel(
    channel: Arc<dyn DataChannel>,
    control_authorized: Arc<AtomicBool>,
    control_enabled: Arc<AtomicBool>,
    session_id: String,
) {
    let mut last_sequence = 0;
    loop {
        match channel.poll().await {
            Some(DataChannelEvent::OnOpen) => {
                info!(
                    session_id,
                    "Canal de puntero remoto de baja latencia abierto."
                );
            }
            Some(DataChannelEvent::OnClose) | None => {
                info!(session_id, "Canal de puntero remoto cerrado.");
                break;
            }
            Some(DataChannelEvent::OnError) => {
                warn!(session_id, "El canal de puntero remoto informó un error.");
                break;
            }
            Some(DataChannelEvent::OnMessage(message)) if message.is_string => {
                if message.data.len() > 512 {
                    warn!(
                        session_id,
                        "Se rechazó un mensaje de puntero demasiado grande."
                    );
                    continue;
                }
                let parsed = (|| {
                    let value: Value =
                        serde_json::from_slice(&message.data).map_err(|_| "invalid-json")?;
                    if value.get("type").and_then(Value::as_str) != Some("remote-pointer")
                        || value.get("v").and_then(Value::as_u64) != Some(1)
                    {
                        return Err("unsupported-protocol");
                    }
                    let sequence = value
                        .get("seq")
                        .and_then(Value::as_u64)
                        .filter(|sequence| *sequence > last_sequence)
                        .ok_or("invalid-sequence")?;
                    let x = value
                        .get("x")
                        .and_then(Value::as_f64)
                        .ok_or("invalid-coordinate")?;
                    let y = value
                        .get("y")
                        .and_then(Value::as_f64)
                        .ok_or("invalid-coordinate")?;
                    if !x.is_finite()
                        || !y.is_finite()
                        || !(0.0..=1.0).contains(&x)
                        || !(0.0..=1.0).contains(&y)
                    {
                        return Err("invalid-pointer");
                    }
                    let sent_at_ms = value
                        .get("sentAtMs")
                        .and_then(Value::as_f64)
                        .filter(|sent_at_ms| sent_at_ms.is_finite() && *sent_at_ms >= 0.0)
                        .ok_or("invalid-timestamp")?;
                    Ok((sequence, x, y, sent_at_ms))
                })();
                match parsed {
                    Ok((sequence, x, y, sent_at_ms)) => {
                        last_sequence = sequence;
                        let received_at = Instant::now();
                        let (status, position, error) = if control_authorized
                            .load(Ordering::Acquire)
                            && control_enabled.load(Ordering::Acquire)
                        {
                            match move_pointer(x, y) {
                                Ok(position) => ("applied", Some(position), None),
                                Err(error) => {
                                    warn!(session_id, reason = %error, "No se pudo mover el puntero remoto.");
                                    ("error", None, Some(error))
                                }
                            }
                        } else if !control_authorized.load(Ordering::Acquire) {
                            ("denied", None, Some("control-not-authorized".to_owned()))
                        } else {
                            ("disabled", None, Some("control-not-enabled".to_owned()))
                        };
                        let mut acknowledgement = json!({
                            "type": "remote-pointer-ack",
                            "v": 1,
                            "seq": sequence,
                            "status": status,
                            "requestedX": x,
                            "requestedY": y,
                            "clientSentAtMs": sent_at_ms,
                            "appliedAtUnixMs": SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_secs_f64() * 1000.0,
                            "receiveToApplyMs": received_at.elapsed().as_secs_f64() * 1000.0,
                            "inputMethod": "SendInput"
                        });
                        if let Some(position) = position {
                            acknowledgement["appliedX"] = json!(position.x);
                            acknowledgement["appliedY"] = json!(position.y);
                            acknowledgement["screenWidth"] = json!(position.screen_width);
                            acknowledgement["screenHeight"] = json!(position.screen_height);
                        }
                        if let Some(error) = error {
                            acknowledgement["error"] = json!(error);
                        }
                        if let Err(error) = channel.send_text(&acknowledgement.to_string()).await {
                            warn!(
                                session_id,
                                sequence,
                                reason = %error,
                                "No se pudo confirmar la posición del puntero remoto."
                            );
                        }
                    }
                    Err(reason) => {
                        warn!(
                            session_id,
                            reason, "Se rechazó una posición de puntero no válida."
                        );
                    }
                }
            }
            Some(DataChannelEvent::OnMessage(_)) => {}
            _ => {}
        }
    }
}

pub(super) fn set_key(code: &str, pressed: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };

    let key = virtual_key(code).ok_or_else(|| format!("Tecla no compatible: {code}"))?;
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                dwFlags: if pressed { 0 } else { KEYEVENTF_KEYUP },
                ..Default::default()
            },
        },
    };
    send_input(&input)
}

pub(super) fn set_button(button: i32, pressed: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEINPUT,
    };

    let flags = match (button, pressed) {
        (0, true) => MOUSEEVENTF_LEFTDOWN,
        (0, false) => MOUSEEVENTF_LEFTUP,
        (1, true) => MOUSEEVENTF_MIDDLEDOWN,
        (1, false) => MOUSEEVENTF_MIDDLEUP,
        (2, true) => MOUSEEVENTF_RIGHTDOWN,
        (2, false) => MOUSEEVENTF_RIGHTUP,
        _ => return Err(format!("Botón del puntero fuera de rango: {button}")),
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: flags,
                ..Default::default()
            },
        },
    };
    send_input(&input)
}

pub(super) fn scroll(dx: f64, dy: f64) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };

    let mut inputs = Vec::new();
    for (delta, flag) in [(dy, MOUSEEVENTF_WHEEL), (dx, MOUSEEVENTF_HWHEEL)] {
        let wheel_delta = (delta * 1.2).round() as i32;
        if wheel_delta != 0 {
            inputs.push(INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        mouseData: wheel_delta as u32,
                        dwFlags: flag,
                        ..Default::default()
                    },
                },
            });
        }
    }
    if inputs.is_empty() {
        return Ok(());
    }
    send_inputs(&inputs)
}

pub(super) fn current_pointer_position() -> Result<PointerPosition, String> {
    use windows_sys::Win32::{
        Foundation::POINT,
        UI::WindowsAndMessaging::{
            GetPhysicalCursorPos, GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
        },
    };

    let width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    if width <= 0 || height <= 0 {
        return Err("No se pudieron consultar las dimensiones de pantalla.".to_owned());
    }
    let mut position = POINT::default();
    if unsafe { GetPhysicalCursorPos(&mut position) } == 0 {
        return Err(format!(
            "No se pudo consultar la posición física del cursor: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(PointerPosition {
        x: (f64::from(position.x) / f64::from(width.saturating_sub(1).max(1))).clamp(0.0, 1.0),
        y: (f64::from(position.y) / f64::from(height.saturating_sub(1).max(1))).clamp(0.0, 1.0),
        screen_width: width,
        screen_height: height,
    })
}

pub(super) struct CursorVisibilityGuard {
    increments: u32,
}

impl Drop for CursorVisibilityGuard {
    fn drop(&mut self) {
        restore_cursor_visibility(self.increments);
    }
}

pub(super) fn ensure_cursor_visible() -> Result<CursorVisibilityGuard, String> {
    use std::mem::size_of;
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CURSOR_SHOWING, CURSORINFO, GetCursorInfo, ShowCursor,
    };

    let mut session_id = 0;
    if unsafe { ProcessIdToSessionId(std::process::id(), &mut session_id) } == 0 {
        return Err(format!(
            "No se pudo identificar la sesión de Windows del agente: {}",
            std::io::Error::last_os_error()
        ));
    }
    if session_id == 0 {
        return Err(
            "El agente está en Session 0 y no puede mostrar el cursor del escritorio interactivo. Ejecuta el agente dentro de la sesión del usuario de Windows."
                .to_owned(),
        );
    }

    let mut cursor = CURSORINFO {
        cbSize: size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetCursorInfo(&mut cursor) } == 0 {
        return Err(format!(
            "No se pudo consultar la visibilidad del cursor: {}",
            std::io::Error::last_os_error()
        ));
    }
    if cursor.flags & CURSOR_SHOWING != 0 {
        return Ok(CursorVisibilityGuard { increments: 0 });
    }

    let mut increments = 0;
    while increments < 32 {
        let display_count = unsafe { ShowCursor(1) };
        increments += 1;
        if display_count >= 0 {
            return Ok(CursorVisibilityGuard { increments });
        }
    }
    restore_cursor_visibility(increments);
    Err("Windows no permitió hacer visible el cursor del sistema.".to_owned())
}

pub(super) fn restore_cursor_visibility(increments: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::ShowCursor;

    for _ in 0..increments {
        unsafe {
            ShowCursor(0);
        }
    }
}

fn move_pointer(x: f64, y: f64) -> Result<PointerPosition, String> {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{
            INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE, MOUSEINPUT,
        },
        WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN},
    };

    let width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    if width <= 0 || height <= 0 {
        return Err("No se pudieron consultar las dimensiones de pantalla.".to_owned());
    }
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: (x * 65_535.0).round() as i32,
                dy: (y * 65_535.0).round() as i32,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE,
                ..Default::default()
            },
        },
    };
    send_input(&input)?;
    current_pointer_position()
}

fn send_input(
    input: &windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT,
) -> Result<(), String> {
    send_inputs(std::slice::from_ref(input))
}

fn send_inputs(
    inputs: &[windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT],
) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::SendInput;

    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<windows_sys::Win32::UI::Input::KeyboardAndMouse::INPUT>() as i32,
        )
    };
    if sent == inputs.len() as u32 {
        Ok(())
    } else {
        Err(format!(
            "SendInput solo aceptó {sent} de {} eventos: {}",
            inputs.len(),
            std::io::Error::last_os_error()
        ))
    }
}

fn virtual_key(code: &str) -> Option<u16> {
    let key = match code {
        "Escape" => 0x1b,
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" | "NumpadEnter" => 0x0d,
        "ControlLeft" | "ControlRight" => 0x11,
        "ShiftLeft" | "ShiftRight" => 0x10,
        "AltLeft" | "AltRight" => 0x12,
        "MetaLeft" => 0x5b,
        "MetaRight" => 0x5c,
        "Space" => 0x20,
        "CapsLock" => 0x14,
        "NumLock" => 0x90,
        "ScrollLock" => 0x91,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "Insert" => 0x2d,
        "Delete" => 0x2e,
        "NumpadMultiply" => 0x6a,
        "NumpadAdd" => 0x6b,
        "NumpadSubtract" => 0x6d,
        "NumpadDecimal" => 0x6e,
        "NumpadDivide" => 0x6f,
        "Numpad0" => 0x60,
        "Numpad1" => 0x61,
        "Numpad2" => 0x62,
        "Numpad3" => 0x63,
        "Numpad4" => 0x64,
        "Numpad5" => 0x65,
        "Numpad6" => 0x66,
        "Numpad7" => 0x67,
        "Numpad8" => 0x68,
        "Numpad9" => 0x69,
        "Minus" => 0xbd,
        "Equal" => 0xbb,
        "BracketLeft" => 0xdb,
        "BracketRight" => 0xdd,
        "Backslash" | "IntlBackslash" => 0xdc,
        "Semicolon" => 0xba,
        "Quote" => 0xde,
        "Backquote" => 0xc0,
        "Comma" => 0xbc,
        "Period" => 0xbe,
        "Slash" => 0xbf,
        _ => {
            if let Some(letter) = code.strip_prefix("Key").filter(|value| value.len() == 1) {
                let byte = letter.as_bytes()[0];
                if byte.is_ascii_uppercase() {
                    return Some(u16::from(byte));
                }
            }
            if let Some(digit) = code.strip_prefix("Digit").filter(|value| value.len() == 1) {
                let byte = digit.as_bytes()[0];
                if byte.is_ascii_digit() {
                    return Some(u16::from(byte));
                }
            }
            if let Some(number) = code
                .strip_prefix('F')
                .and_then(|value| value.parse::<u16>().ok())
                && (1..=24).contains(&number)
            {
                return Some(0x6f + number);
            }
            return None;
        }
    };
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_versioned_and_bounded_remote_input_commands() {
        let payload = br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key","code":"KeyA","pressed":true}"#;
        assert_eq!(
            parse_message(payload, 0),
            Ok((
                1,
                RemoteInputCommand::KeyboardKey {
                    code: "KeyA".to_owned(),
                    pressed: true
                }
            ))
        );
        assert_eq!(parse_message(payload, 1), Err("invalid-sequence"));
    }

    #[test]
    fn rejects_unsupported_keys_and_out_of_range_scroll() {
        let unsupported = br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key","code":"KeyUnknown","pressed":true}"#;
        let scroll =
            br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-scroll","dx":1201,"dy":0}"#;
        assert_eq!(parse_message(unsupported, 0), Err("unsupported-key"));
        assert_eq!(parse_message(scroll, 0), Err("invalid-scroll"));
    }
}
