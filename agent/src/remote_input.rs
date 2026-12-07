use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use ashpd::desktop::remote_desktop::{KeyState, RemoteDesktop};
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, watch},
    time::{MissedTickBehavior, interval},
};
use tracing::{info, warn};
use webrtc::data_channel::DataChannel;

use crate::portal_access::PortalAccess;

#[derive(Debug, PartialEq)]
pub(crate) enum RemoteInputCommand {
    Enable,
    Disable,
    PointerButton { button: i32, pressed: bool },
    PointerScroll { dx: f64, dy: f64, finish: bool },
    KeyboardKey { keycode: i32, pressed: bool },
}

#[derive(Clone, Debug)]
pub(crate) struct PointerUpdate {
    pub(crate) sequence: u64,
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) client_sent_at_ms: f64,
    received_at: Instant,
}

pub(crate) struct RemoteInputHub {
    pointer_updates: watch::Sender<Option<PointerUpdate>>,
    pointer_channel: watch::Sender<Option<Arc<dyn DataChannel>>>,
}

impl RemoteInputHub {
    pub(crate) fn new() -> Self {
        let (pointer_updates, _) = watch::channel(None);
        let (pointer_channel, _) = watch::channel(None);
        Self {
            pointer_updates,
            pointer_channel,
        }
    }

    pub(crate) fn subscribe(
        &self,
    ) -> (
        watch::Receiver<Option<PointerUpdate>>,
        watch::Receiver<Option<Arc<dyn DataChannel>>>,
    ) {
        (
            self.pointer_updates.subscribe(),
            self.pointer_channel.subscribe(),
        )
    }

    pub(crate) fn publish_pointer(&self, pointer: PointerUpdate) {
        self.pointer_updates.send_replace(Some(pointer));
    }

    pub(crate) fn set_pointer_channel(&self, channel: Option<Arc<dyn DataChannel>>) {
        self.pointer_channel.send_replace(channel);
    }
}

fn keyboard_keycode(code: &str) -> Option<i32> {
    let keycode = match code {
        "Escape" => 9,
        "Digit1" => 10,
        "Digit2" => 11,
        "Digit3" => 12,
        "Digit4" => 13,
        "Digit5" => 14,
        "Digit6" => 15,
        "Digit7" => 16,
        "Digit8" => 17,
        "Digit9" => 18,
        "Digit0" => 19,
        "Minus" => 20,
        "Equal" => 21,
        "Backspace" => 22,
        "Tab" => 23,
        "KeyQ" => 24,
        "KeyW" => 25,
        "KeyE" => 26,
        "KeyR" => 27,
        "KeyT" => 28,
        "KeyY" => 29,
        "KeyU" => 30,
        "KeyI" => 31,
        "KeyO" => 32,
        "KeyP" => 33,
        "BracketLeft" => 34,
        "BracketRight" => 35,
        "Enter" => 36,
        "ControlLeft" => 37,
        "KeyA" => 38,
        "KeyS" => 39,
        "KeyD" => 40,
        "KeyF" => 41,
        "KeyG" => 42,
        "KeyH" => 43,
        "KeyJ" => 44,
        "KeyK" => 45,
        "KeyL" => 46,
        "Semicolon" => 47,
        "Quote" => 48,
        "Backquote" => 49,
        "ShiftLeft" => 50,
        "Backslash" => 51,
        "KeyZ" => 52,
        "KeyX" => 53,
        "KeyC" => 54,
        "KeyV" => 55,
        "KeyB" => 56,
        "KeyN" => 57,
        "KeyM" => 58,
        "Comma" => 59,
        "Period" => 60,
        "Slash" => 61,
        "ShiftRight" => 62,
        "NumpadMultiply" => 63,
        "AltLeft" => 64,
        "Space" => 65,
        "CapsLock" => 66,
        "NumLock" => 77,
        "ScrollLock" => 78,
        "Numpad7" => 79,
        "Numpad8" => 80,
        "Numpad9" => 81,
        "NumpadSubtract" => 82,
        "Numpad4" => 83,
        "Numpad5" => 84,
        "Numpad6" => 85,
        "NumpadAdd" => 86,
        "Numpad1" => 87,
        "Numpad2" => 88,
        "Numpad3" => 89,
        "Numpad0" => 90,
        "NumpadDecimal" => 91,
        "IntlBackslash" => 94,
        "F11" => 95,
        "F12" => 96,
        "NumpadEnter" => 104,
        "ControlRight" => 105,
        "NumpadDivide" => 106,
        "AltRight" => 108,
        "Home" => 110,
        "ArrowUp" => 111,
        "PageUp" => 112,
        "ArrowLeft" => 113,
        "ArrowRight" => 114,
        "End" => 115,
        "ArrowDown" => 116,
        "PageDown" => 117,
        "Insert" => 118,
        "Delete" => 119,
        "MetaLeft" => 133,
        "MetaRight" => 134,
        "ContextMenu" => 135,
        "F1" => 67,
        "F2" => 68,
        "F3" => 69,
        "F4" => 70,
        "F5" => 71,
        "F6" => 72,
        "F7" => 73,
        "F8" => 74,
        "F9" => 75,
        "F10" => 76,
        _ => return None,
    };
    Some(keycode)
}

fn usb_hid_keycode(usage: u64) -> Option<i32> {
    let keycode = match usage {
        0x04..=0x1d => {
            const LETTER_KEYCODES: [i32; 26] = [
                30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50, 49, 24, 25, 16, 19, 31, 20, 22,
                47, 17, 45, 21, 44,
            ];
            LETTER_KEYCODES[(usage - 0x04) as usize]
        }
        0x1e..=0x26 => (usage - 0x1e) as i32 + 2,
        0x27 => 11,
        0x3a..=0x43 => (usage - 0x3a) as i32 + 59,
        0x44 => 87,
        0x45 => 88,
        0x68..=0x73 => (usage - 0x68) as i32 + 183,
        0x59..=0x61 => (usage - 0x59) as i32 + 79,
        0x62 => 82,
        0x63 => 83,
        0xe0 => 29,
        0xe1 => 42,
        0xe2 => 56,
        0xe3 => 125,
        0xe4 => 97,
        0xe5 => 54,
        0xe6 => 100,
        0xe7 => 126,
        0x28 => 28,
        0x29 => 1,
        0x2a => 14,
        0x2b => 15,
        0x2c => 57,
        0x2d => 12,
        0x2e => 13,
        0x2f => 26,
        0x30 => 27,
        0x31 => 43,
        0x33 => 39,
        0x34 => 40,
        0x35 => 41,
        0x36 => 51,
        0x37 => 52,
        0x38 => 53,
        0x39 => 58,
        0x46 => 99,
        0x47 => 70,
        0x48 => 119,
        0x49 => 110,
        0x4a => 102,
        0x4b => 104,
        0x4c => 111,
        0x4d => 107,
        0x4e => 109,
        0x4f => 106,
        0x50 => 105,
        0x51 => 108,
        0x52 => 103,
        0x53 => 69,
        0x54 => 98,
        0x55 => 55,
        0x56 => 74,
        0x57 => 78,
        0x58 => 96,
        0x64 => 86,
        0x65 => 139,
        0x67 => 117,
        0x85 => 121,
        0x87 => 89,
        0x88 => 93,
        0x89 => 124,
        0x8a => 92,
        0x8b => 94,
        0x90 => 122,
        0x91 => 123,
        0x92 => 90,
        0x93 => 91,
        _ => return None,
    };
    Some(keycode)
}

pub(crate) fn parse_message(
    payload: &[u8],
    last_sequence: u64,
) -> std::result::Result<(u64, RemoteInputCommand), &'static str> {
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
        Some("enable") => RemoteInputCommand::Enable,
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
            let finish = match message.get("finish") {
                Some(value) => value.as_bool().ok_or("invalid-scroll-finish")?,
                None => true,
            };
            RemoteInputCommand::PointerScroll { dx, dy, finish }
        }
        Some("keyboard-key") => {
            let code = message
                .get("code")
                .and_then(Value::as_str)
                .ok_or("invalid-key")?;
            let keycode = keyboard_keycode(code).ok_or("unsupported-key")?;
            let pressed = message
                .get("pressed")
                .and_then(Value::as_bool)
                .ok_or("invalid-key-state")?;
            RemoteInputCommand::KeyboardKey { keycode, pressed }
        }
        Some("keyboard-key-hid") => {
            let usage = message
                .get("usage")
                .and_then(Value::as_u64)
                .filter(|usage| *usage <= 0xff)
                .ok_or("invalid-hid-usage")?;
            let keycode = usb_hid_keycode(usage).ok_or("unsupported-hid-usage")?;
            let pressed = message
                .get("pressed")
                .and_then(Value::as_bool)
                .ok_or("invalid-key-state")?;
            RemoteInputCommand::KeyboardKey { keycode, pressed }
        }
        _ => return Err("unsupported-action"),
    };
    Ok((sequence, command))
}

pub(crate) fn parse_pointer_message(
    payload: &[u8],
    last_sequence: u64,
) -> std::result::Result<PointerUpdate, &'static str> {
    if payload.len() > 512 {
        return Err("message-too-large");
    }
    let message: Value = serde_json::from_slice(payload).map_err(|_| "invalid-json")?;
    if message.get("type").and_then(Value::as_str) != Some("remote-pointer")
        || message.get("v").and_then(Value::as_u64) != Some(1)
    {
        return Err("unsupported-protocol");
    }
    let sequence = message
        .get("seq")
        .and_then(Value::as_u64)
        .filter(|sequence| *sequence > last_sequence)
        .ok_or("invalid-sequence")?;
    let x = message
        .get("x")
        .and_then(Value::as_f64)
        .ok_or("invalid-coordinate")?;
    let y = message
        .get("y")
        .and_then(Value::as_f64)
        .ok_or("invalid-coordinate")?;
    let client_sent_at_ms = message
        .get("sentAtMs")
        .and_then(Value::as_f64)
        .ok_or("invalid-timestamp")?;
    if !x.is_finite()
        || !y.is_finite()
        || !(0.0..=1.0).contains(&x)
        || !(0.0..=1.0).contains(&y)
        || !client_sent_at_ms.is_finite()
        || client_sent_at_ms < 0.0
    {
        return Err("invalid-pointer");
    }
    Ok(PointerUpdate {
        sequence,
        x,
        y,
        client_sent_at_ms,
        received_at: Instant::now(),
    })
}

pub(crate) async fn receive_pointer_channel(
    channel: Arc<dyn DataChannel>,
    hub: Arc<RemoteInputHub>,
    session_id: String,
) {
    let mut last_sequence = 0;
    loop {
        match channel.poll().await {
            Some(webrtc::data_channel::DataChannelEvent::OnOpen) => {
                hub.set_pointer_channel(Some(Arc::clone(&channel)));
                info!(
                    session_id,
                    "Canal de movimiento de puntero de baja latencia abierto."
                );
            }
            Some(webrtc::data_channel::DataChannelEvent::OnClose) | None => {
                hub.set_pointer_channel(None);
                info!(session_id, "Canal de movimiento de puntero cerrado.");
                break;
            }
            Some(webrtc::data_channel::DataChannelEvent::OnError) => {
                hub.set_pointer_channel(None);
                warn!(
                    session_id,
                    "El canal de movimiento de puntero informó un error."
                );
                break;
            }
            Some(webrtc::data_channel::DataChannelEvent::OnMessage(message))
                if message.is_string =>
            {
                match parse_pointer_message(&message.data, last_sequence) {
                    Ok(pointer) => {
                        last_sequence = pointer.sequence;
                        hub.publish_pointer(pointer);
                    }
                    Err(reason) => warn!(
                        session_id,
                        reason, "Se rechazó una posición de puntero obsoleta o no válida."
                    ),
                }
            }
            Some(webrtc::data_channel::DataChannelEvent::OnMessage(_)) => {}
            _ => {}
        }
    }
}

pub(crate) async fn run(
    channel: Arc<dyn DataChannel>,
    mut commands: mpsc::Receiver<RemoteInputCommand>,
    mut pointer_updates: watch::Receiver<Option<PointerUpdate>>,
    pointer_channel: watch::Receiver<Option<Arc<dyn DataChannel>>>,
    authorized: Arc<AtomicBool>,
    portal_access: Option<Arc<PortalAccess>>,
) {
    while let Some(command) = commands.recv().await {
        match command {
            RemoteInputCommand::Enable => {
                if !authorized.load(Ordering::Acquire) {
                    send_status(&channel, "denied", Some("control-not-authorized")).await;
                    continue;
                }
                send_status(&channel, "requesting", None).await;
                if let Err(error) = run_portal_session(
                    &channel,
                    &mut commands,
                    &mut pointer_updates,
                    pointer_channel.clone(),
                    Arc::clone(&authorized),
                    portal_access.clone(),
                )
                .await
                {
                    warn!(reason = %error, "No se pudo iniciar o mantener el control remoto autorizado.");
                    send_status(&channel, "error", Some(&error)).await;
                }
            }
            RemoteInputCommand::Disable => send_status(&channel, "disabled", None).await,
            RemoteInputCommand::PointerButton { .. }
            | RemoteInputCommand::PointerScroll { .. }
            | RemoteInputCommand::KeyboardKey { .. } => {}
        }
    }
}

type RemotePortal = RemoteDesktop<'static>;
type RemotePortalSession = ashpd::desktop::Session<'static, RemotePortal>;

async fn run_portal_session(
    channel: &Arc<dyn DataChannel>,
    commands: &mut mpsc::Receiver<RemoteInputCommand>,
    pointer_updates: &mut watch::Receiver<Option<PointerUpdate>>,
    pointer_channel: watch::Receiver<Option<Arc<dyn DataChannel>>>,
    authorized: Arc<AtomicBool>,
    shared_access: Option<Arc<PortalAccess>>,
) -> std::result::Result<(), String> {
    let close_session_on_exit = shared_access.is_none();
    let access = match shared_access {
        Some(access) => access,
        None => PortalAccess::start(false).await?.0,
    };
    if !authorized.load(Ordering::Acquire) {
        if close_session_on_exit && let Err(error) = access.close().await {
            warn!(reason = %error, "No se pudo cerrar el portal sin autorización de control.");
        }
        return Err("El permiso de control venció durante la autorización del portal.".to_owned());
    }

    info!(
        stream_id = access.stream_id,
        logical_width = access.width,
        logical_height = access.height,
        "El portal autorizó movimiento absoluto sobre el monitor seleccionado. El stream se usa solo para coordenadas; la captura WebRTC existente no se reinicia."
    );
    let persistence_notice = match access.persistence_status() {
        "saved" => None,
        "unsupported" => Some("portal-persistence-unsupported"),
        "not-granted" => Some("portal-persistence-not-granted"),
        _ => Some("portal-persistence-storage-unavailable"),
    };
    send_status(channel, "ready", persistence_notice).await;

    let (pointer_stop_tx, pointer_stop_rx) = watch::channel(false);
    let (pointer_error_tx, mut pointer_error_rx) = mpsc::unbounded_channel();
    let pointer_task = tokio::spawn(apply_pointer_updates(
        Arc::clone(&access.portal),
        Arc::clone(&access.session),
        access.stream_id,
        access.width,
        access.height,
        pointer_updates.clone(),
        pointer_channel,
        pointer_stop_rx,
        pointer_error_tx,
    ));

    let mut pressed_buttons = HashSet::new();
    let mut pressed_keys = HashSet::new();
    let mut authorization_check = interval(Duration::from_millis(200));
    authorization_check.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut revocation_check = interval(Duration::from_secs(1));
    revocation_check.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut revoke_session = false;
    let mut scroll_in_progress = false;

    let result = loop {
        tokio::select! {
            _ = authorization_check.tick() => {
                if !authorized.load(Ordering::Acquire) {
                    send_status(channel, "disabled", Some("control-access-expired")).await;
                    break Ok(());
                }
            }
            _ = revocation_check.tick() => {
                match access.is_revoked().await {
                    Ok(true) => {
                        revoke_session = true;
                        send_status(channel, "disabled", Some("portal-access-revoked")).await;
                        break Ok(());
                    }
                    Ok(false) => {}
                    Err(error) => {
                        revoke_session = true;
                        break Err(error);
                    }
                }
            }
            error = pointer_error_rx.recv() => {
                break Err(error.unwrap_or_else(|| "Falló el worker de movimiento absoluto.".to_owned()));
            }
            command = commands.recv() => {
                match command {
                    Some(RemoteInputCommand::Disable) | None => break Ok(()),
                    Some(RemoteInputCommand::Enable) => {}
                    Some(RemoteInputCommand::PointerButton { button, pressed }) => {
                        let button = match button {
                            0 => 0x110,
                            1 => 0x112,
                            2 => 0x111,
                            _ => break Err("Código de botón fuera de rango.".to_owned()),
                        };
                        let state = if pressed { KeyState::Pressed } else { KeyState::Released };
                        if let Err(error) = access.portal.notify_pointer_button(&access.session, button, state).await {
                            break Err(format!("Falló el botón remoto del puntero: {error}"));
                        }
                        if pressed {
                            pressed_buttons.insert(button);
                        } else {
                            pressed_buttons.remove(&button);
                        }
                    }
                    Some(RemoteInputCommand::PointerScroll { dx, dy, finish }) => {
                        if let Err(error) = access.portal.notify_pointer_axis(&access.session, dx, dy, finish).await {
                            break Err(format!("Falló el scroll remoto del puntero: {error}"));
                        }
                        scroll_in_progress = !finish;
                    }
                    Some(RemoteInputCommand::KeyboardKey { keycode, pressed }) => {
                        if pressed && pressed_keys.contains(&keycode) {
                            continue;
                        }
                        let state = if pressed { KeyState::Pressed } else { KeyState::Released };
                        if let Err(error) = access.portal.notify_keyboard_keycode(&access.session, keycode, state).await {
                            break Err(format!("Falló la tecla remota: {error}"));
                        }
                        if pressed {
                            pressed_keys.insert(keycode);
                        } else {
                            pressed_keys.remove(&keycode);
                        }
                    }
                }
            }
        }
    };

    if scroll_in_progress
        && let Err(error) = access
            .portal
            .notify_pointer_axis(&access.session, 0.0, 0.0, true)
            .await
    {
        warn!(reason = %error, "No se pudo finalizar el gesto de scroll al cerrar la sesión de control.");
    }
    let _ = pointer_stop_tx.send(true);
    if let Err(error) = pointer_task.await {
        warn!(reason = %error, "Falló la tarea de movimiento absoluto del puntero.");
    }
    release_inputs(
        &access.portal,
        &access.session,
        &mut pressed_buttons,
        &mut pressed_keys,
    )
    .await;
    if close_session_on_exit || revoke_session {
        if let Err(error) = access.close().await {
            warn!(reason = %error, "No se pudo cerrar la sesión combinada del portal.");
        }
    }
    send_status(channel, "disabled", None).await;
    result
}

#[allow(clippy::too_many_arguments)]
async fn apply_pointer_updates(
    portal: Arc<RemotePortal>,
    session: Arc<RemotePortalSession>,
    stream_id: u32,
    width: i32,
    height: i32,
    mut updates: watch::Receiver<Option<PointerUpdate>>,
    pointer_channel: watch::Receiver<Option<Arc<dyn DataChannel>>>,
    mut stop: watch::Receiver<bool>,
    errors: mpsc::UnboundedSender<String>,
) {
    let mut last_sequence = 0_u64;
    let mut interval_started = Instant::now();
    let mut applied_count = 0_u64;
    let mut coalesced_count = 0_u64;
    let mut apply_time_ns = 0_u64;

    loop {
        tokio::select! {
            changed = stop.changed() => {
                if changed.is_err() || *stop.borrow() {
                    break;
                }
            }
            changed = updates.changed() => {
                if changed.is_err() {
                    break;
                }
                let Some(pointer) = updates.borrow_and_update().clone() else {
                    continue;
                };
                if pointer.sequence <= last_sequence {
                    continue;
                }
                let skipped = pointer.sequence.saturating_sub(last_sequence.saturating_add(1));
                coalesced_count = coalesced_count.saturating_add(skipped);
                let started = Instant::now();
                let max_x = f64::from(width.saturating_sub(1).max(0));
                let max_y = f64::from(height.saturating_sub(1).max(0));
                let applied_x = (pointer.x * f64::from(width)).clamp(0.0, max_x);
                let applied_y = (pointer.y * f64::from(height)).clamp(0.0, max_y);
                if let Err(error) = portal
                    .notify_pointer_motion_absolute(&session, stream_id, applied_x, applied_y)
                    .await
                {
                    let _ = errors.send(format!("Falló el movimiento absoluto remoto: {error}"));
                    break;
                }
                let receive_to_apply_ms = pointer.received_at.elapsed().as_secs_f64() * 1000.0;
                let applied_at_unix_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs_f64()
                    * 1000.0;
                let acknowledgement_channel = pointer_channel.borrow().clone();
                if let Some(channel) = acknowledgement_channel {
                    let acknowledgement = json!({
                        "type": "remote-pointer-ack",
                        "v": 1,
                        "seq": pointer.sequence,
                        "requestedX": pointer.x,
                        "requestedY": pointer.y,
                        "appliedX": if max_x > 0.0 { applied_x / max_x } else { 0.0 },
                        "appliedY": if max_y > 0.0 { applied_y / max_y } else { 0.0 },
                        "clientSentAtMs": pointer.client_sent_at_ms,
                        "appliedAtUnixMs": applied_at_unix_ms,
                        "receiveToApplyMs": receive_to_apply_ms,
                        "coalescedSincePrevious": skipped
                    });
                    if let Err(error) = channel.send_text(&acknowledgement.to_string()).await {
                        warn!(
                            seq = pointer.sequence,
                            reason = %error,
                            "No se pudo confirmar la posición aplicada del puntero."
                        );
                    }
                }
                last_sequence = pointer.sequence;
                applied_count = applied_count.saturating_add(1);
                apply_time_ns = apply_time_ns.saturating_add(
                    started.elapsed().as_nanos().min(u64::MAX as u128) as u64,
                );
                if interval_started.elapsed() >= Duration::from_secs(5) {
                    let elapsed = interval_started.elapsed().as_secs_f64();
                    info!(
                        applied_events_per_second = applied_count as f64 / elapsed,
                        coalesced_or_lost_events = coalesced_count,
                        receive_to_apply_ms_avg = receive_to_apply_ms,
                        portal_call_ms_avg = if applied_count == 0 { 0.0 } else {
                            apply_time_ns as f64 / applied_count as f64 / 1_000_000.0
                        },
                        "Métricas de aplicación absoluta del puntero."
                    );
                    applied_count = 0;
                    coalesced_count = 0;
                    apply_time_ns = 0;
                    interval_started = Instant::now();
                }
            }
        }
    }
}

async fn release_inputs(
    portal: &RemotePortal,
    session: &RemotePortalSession,
    pressed_buttons: &mut HashSet<i32>,
    pressed_keys: &mut HashSet<i32>,
) {
    for button in pressed_buttons.drain() {
        if let Err(error) = portal
            .notify_pointer_button(session, button, KeyState::Released)
            .await
        {
            warn!(button, reason = %error, "No se pudo liberar un botón del puntero.");
        }
    }
    for keycode in pressed_keys.drain() {
        if let Err(error) = portal
            .notify_keyboard_keycode(session, keycode, KeyState::Released)
            .await
        {
            warn!(keycode, reason = %error, "No se pudo liberar una tecla remota.");
        }
    }
}

async fn send_status(channel: &Arc<dyn DataChannel>, state: &str, detail: Option<&str>) {
    let mut status = json!({
        "type": "remote-input-status",
        "state": state,
        "keyboardProtocol": "usb-hid-evdev",
    });
    if let Some(detail) = detail {
        status["detail"] = Value::String(detail.to_owned());
    }
    if let Err(error) = channel.send_text(&status.to_string()).await {
        warn!(reason = %error, "No se pudo informar el estado del control remoto al visor.");
    }
}

#[cfg(test)]
mod tests {
    use super::{RemoteInputCommand, parse_message, parse_pointer_message};

    #[test]
    fn parses_only_versioned_and_bounded_reliable_input_messages() {
        let payload =
            br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-button","button":0,"pressed":true}"#;
        assert_eq!(
            parse_message(payload, 0),
            Ok((
                1,
                RemoteInputCommand::PointerButton {
                    button: 0,
                    pressed: true
                }
            ))
        );
        assert!(parse_message(payload, 1).is_err());
        assert!(
            parse_message(
                br#"{"type":"remote-input","v":2,"seq":2,"action":"disable"}"#,
                1
            )
            .is_err()
        );
    }

    #[test]
    fn rejects_arbitrary_actions_and_invalid_reliable_inputs() {
        assert!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"shell","command":"id"}"#,
                0
            )
            .is_err()
        );
        assert!(parse_message(
            br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-button","button":9,"pressed":true}"#,
            0
        )
        .is_err());
        assert!(        parse_message(
            br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-scroll","dx":0,"dy":1201}"#,
            0
        )
        .is_err());
        assert_eq!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key","code":"KeyC","pressed":true}"#,
                0
            ),
            Ok((1, RemoteInputCommand::KeyboardKey { keycode: 54, pressed: true }))
        );
        assert!(parse_message(
            br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key","code":"Unmapped","pressed":true}"#,
            0
        )
        .is_err());
        assert!(parse_message(&vec![b' '; 4097], 0).is_err());
    }

    #[test]
    fn maps_usb_hid_physical_keys_to_linux_evdev_codes() {
        assert_eq!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key-hid","usage":6,"pressed":true}"#,
                0
            ),
            Ok((1, RemoteInputCommand::KeyboardKey { keycode: 46, pressed: true }))
        );
        assert_eq!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key-hid","usage":224,"pressed":false}"#,
                0
            ),
            Ok((1, RemoteInputCommand::KeyboardKey { keycode: 29, pressed: false }))
        );
        assert!(parse_message(
            br#"{"type":"remote-input","v":1,"seq":1,"action":"keyboard-key-hid","usage":255,"pressed":true}"#,
            0
        )
        .is_err());
    }

    #[test]
    fn scroll_finish_is_optional_for_legacy_clients() {
        assert_eq!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-scroll","dx":1.5,"dy":-2}"#,
                0
            ),
            Ok((1, RemoteInputCommand::PointerScroll { dx: 1.5, dy: -2.0, finish: true }))
        );
        assert_eq!(
            parse_message(
                br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-scroll","dx":1.5,"dy":-2,"finish":false}"#,
                0
            ),
            Ok((1, RemoteInputCommand::PointerScroll { dx: 1.5, dy: -2.0, finish: false }))
        );
        assert!(parse_message(
            br#"{"type":"remote-input","v":1,"seq":1,"action":"pointer-scroll","dx":0,"dy":0,"finish":"false"}"#,
            0
        )
        .is_err());
    }

    #[test]
    fn parses_latest_only_pointer_messages_and_rejects_stale_positions() {
        let payload = br#"{"type":"remote-pointer","v":1,"seq":12,"x":0.25,"y":1,"sentAtMs":20.5}"#;
        let pointer = parse_pointer_message(payload, 11).unwrap();
        assert_eq!(pointer.sequence, 12);
        assert_eq!((pointer.x, pointer.y), (0.25, 1.0));
        assert_eq!(pointer.client_sent_at_ms, 20.5);
        assert!(parse_pointer_message(payload, 12).is_err());
        assert!(
            parse_pointer_message(
                br#"{"type":"remote-pointer","v":1,"seq":13,"x":1.1,"y":0,"sentAtMs":20.5}"#,
                12
            )
            .is_err()
        );
        assert!(
            parse_pointer_message(
                br#"{"type":"remote-pointer","v":1,"seq":13,"x":0,"y":0,"sentAtMs":"now"}"#,
                12
            )
            .is_err()
        );
    }
}
