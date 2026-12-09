use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use bytes::Bytes;
use opus::{Application, Bitrate, Channels, Encoder};
use rtc::{media::Sample, peer_connection::configuration::media_engine::MIME_TYPE_OPUS};
use tokio::sync::{mpsc, oneshot};
use tracing::{info, warn};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};
use webrtc::{
    media_stream::track_local::static_sample::TrackLocalStaticSample,
    rtp_transceiver::rtp_sender::RtpSender,
};

const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;
const SAMPLES_PER_PACKET: usize = SAMPLE_RATE / 50;
const PACKET_DURATION: Duration = Duration::from_millis(20);

pub(super) async fn send_system_audio(
    track: Arc<TrackLocalStaticSample>,
    sender: Arc<dyn RtpSender>,
    ssrc: u32,
    bitrate_bps: u32,
    session_id: String,
    mut stop: oneshot::Receiver<()>,
) {
    let payload_type = match sender.get_parameters().await {
        Ok(parameters) => parameters
            .rtp_parameters
            .codecs
            .iter()
            .find(|codec| {
                codec
                    .rtp_codec
                    .mime_type
                    .eq_ignore_ascii_case(MIME_TYPE_OPUS)
            })
            .map(|codec| codec.payload_type),
        Err(error) => {
            warn!(
                session_id,
                reason = %error,
                "No se pudieron consultar los parámetros RTP de audio."
            );
            return;
        }
    };
    let Some(payload_type) = payload_type else {
        warn!(session_id, "No se negoció un payload RTP para Opus.");
        return;
    };

    loop {
        let (events_tx, mut events_rx) = mpsc::channel(5);
        let stop_capture = Arc::new(AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop_capture);
        let worker = tokio::task::spawn_blocking(move || {
            run_audio_capture(bitrate_bps, worker_stop, events_tx)
        });
        let capture_error = loop {
            tokio::select! {
                _ = &mut stop => {
                    stop_capture.store(true, Ordering::Release);
                    drop(events_rx);
                    if let Err(error) = worker.await {
                        warn!(session_id, reason = %error, "Falló el cierre del worker WASAPI de audio.");
                    }
                    info!(session_id, "Envío de audio del sistema detenido.");
                    return;
                }
                event = events_rx.recv() => {
                    match event {
                        Some(AudioCaptureEvent::Packet(data)) => {
                            let now = Instant::now();
                            let sample = Sample {
                                data,
                                timestamp: now,
                                duration: PACKET_DURATION,
                                ..Sample::new(now)
                            };
                            if let Err(error) = track.write_sample(ssrc, payload_type, &sample, &[]).await {
                                stop_capture.store(true, Ordering::Release);
                                drop(events_rx);
                                if let Err(join_error) = worker.await {
                                    warn!(session_id, reason = %join_error, "Falló el cierre del worker WASAPI de audio.");
                                }
                                warn!(session_id, reason = %error, "No se pudo enviar audio Opus por RTP.");
                                return;
                            }
                        }
                        Some(AudioCaptureEvent::Failed(error)) => break error,
                        None => break "El worker WASAPI de captura de audio terminó.".to_owned(),
                    }
                }
            }
        };
        stop_capture.store(true, Ordering::Release);
        drop(events_rx);
        if let Err(error) = worker.await {
            warn!(session_id, reason = %error, "Falló el cierre del worker WASAPI de audio.");
        }
        warn!(
            session_id,
            reason = %capture_error,
            "Se reiniciará la captura de audio del sistema."
        );
        tokio::select! {
            _ = &mut stop => {
                info!(session_id, "Envío de audio del sistema detenido.");
                return;
            }
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
        }
    }
}

enum AudioCaptureEvent {
    Packet(Bytes),
    Failed(String),
}

fn run_audio_capture(
    bitrate_bps: u32,
    stop: Arc<AtomicBool>,
    events: mpsc::Sender<AudioCaptureEvent>,
) {
    if let Err(error) = capture_system_audio(bitrate_bps, &stop, &events) {
        if !stop.load(Ordering::Acquire) {
            let _ = events.blocking_send(AudioCaptureEvent::Failed(error));
        }
    }
}

fn capture_system_audio(
    bitrate_bps: u32,
    stop: &AtomicBool,
    events: &mpsc::Sender<AudioCaptureEvent>,
) -> Result<(), String> {
    wasapi::initialize_mta()
        .ok()
        .map_err(|error| format!("No se pudo inicializar COM para WASAPI: {error}"))?;

    let mut client = AudioClient::new_default_device_client(Direction::Render)
        .map_err(|error| format!("No se pudo abrir la salida de audio predeterminada: {error}"))?;
    let format = WaveFormat::new(32, 32, SampleType::Float, SAMPLE_RATE, CHANNELS, None);
    let (_, minimum_period) = client
        .get_device_period()
        .map_err(|error| format!("No se pudo consultar el periodo de audio WASAPI: {error}"))?;
    client
        .initialize_client(
            &format,
            Direction::Capture,
            StreamMode::PollingShared {
                autoconvert: true,
                buffer_duration_hns: minimum_period.max(200_000),
            },
            None,
        )
        .map_err(|error| format!("No se pudo iniciar captura loopback WASAPI: {error}"))?;
    let capture = client
        .get_audiocaptureclient()
        .map_err(|error| format!("No se pudo obtener el capturador WASAPI: {error}"))?;
    client
        .start_stream()
        .map_err(|error| format!("No se pudo iniciar el stream WASAPI: {error}"))?;

    let mut encoder = Encoder::new(SAMPLE_RATE as u32, Channels::Stereo, Application::Audio)
        .map_err(|error| format!("No se pudo crear el encoder Opus: {error}"))?;
    encoder
        .set_bitrate(Bitrate::Bits(bitrate_bps as i32))
        .map_err(|error| format!("No se pudo configurar el bitrate Opus: {error}"))?;

    let block_align = usize::try_from(format.get_blockalign())
        .map_err(|_| "El tamaño del frame WASAPI no es válido.".to_owned())?;
    if block_align != CHANNELS * std::mem::size_of::<f32>() {
        return Err(format!(
            "WASAPI devolvió un bloque de {block_align} bytes; se esperaban muestras float estéreo."
        ));
    }
    let mut pending = Vec::<f32>::with_capacity(SAMPLES_PER_PACKET * CHANNELS * 4);
    let mut packet = vec![0_u8; 4096];

    info!(
        sample_rate = SAMPLE_RATE,
        channels = CHANNELS,
        bitrate_bps,
        "Captura loopback WASAPI y codificación Opus iniciadas."
    );
    while !stop.load(Ordering::Acquire) {
        let packet_frames = capture
            .get_next_packet_size()
            .map_err(|error| format!("No se pudo consultar el buffer WASAPI: {error}"))?
            .unwrap_or_default();
        if packet_frames == 0 {
            std::thread::sleep(Duration::from_millis(5));
            continue;
        }
        let byte_count = usize::try_from(packet_frames)
            .ok()
            .and_then(|frames| frames.checked_mul(block_align))
            .ok_or_else(|| "El buffer WASAPI excede el tamaño permitido.".to_owned())?;
        if packet.len() < byte_count {
            packet.resize(byte_count, 0);
        }
        let (frames_read, _) = capture
            .read_from_device(&mut packet[..byte_count])
            .map_err(|error| format!("No se pudo leer el buffer loopback WASAPI: {error}"))?;
        for sample in packet[..byte_count]
            .chunks_exact(std::mem::size_of::<f32>())
            .take(frames_read as usize * CHANNELS)
        {
            pending.push(f32::from_ne_bytes([
                sample[0], sample[1], sample[2], sample[3],
            ]));
        }
        let frame_samples = SAMPLES_PER_PACKET * CHANNELS;
        while pending.len() >= frame_samples {
            let mut encoded = vec![0_u8; 4096];
            let written = encoder
                .encode_float(&pending[..frame_samples], &mut encoded)
                .map_err(|error| format!("No se pudo codificar audio Opus: {error}"))?;
            pending.drain(..frame_samples);
            encoded.truncate(written);
            if events
                .blocking_send(AudioCaptureEvent::Packet(Bytes::from(encoded)))
                .is_err()
            {
                let _ = client.stop_stream();
                return Ok(());
            }
        }
    }
    client
        .stop_stream()
        .map_err(|error| format!("No se pudo detener el stream WASAPI: {error}"))?;
    Ok(())
}
