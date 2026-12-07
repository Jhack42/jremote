use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};

use bytes::Bytes;
use gstreamer as gst;
use gstreamer::{ClockTime, prelude::*};
use gstreamer_app::AppSink;

const AUDIO_SAMPLE_RATE: u32 = 48_000;
const AUDIO_CHANNELS: u32 = 2;
const AUDIO_FRAME_DURATION: Duration = Duration::from_millis(20);
const AUDIO_SOURCE_TIMEOUT: Duration = Duration::from_secs(5);

static GSTREAMER_INIT: OnceLock<std::result::Result<(), String>> = OnceLock::new();

pub(crate) struct AudioEncoder {
    pipeline: gst::Pipeline,
    sink: AppSink,
    bus: gst::Bus,
    last_sample_at: Instant,
}

impl AudioEncoder {
    pub(crate) fn initialize(bitrate_bps: u32) -> std::result::Result<Self, String> {
        GSTREAMER_INIT
            .get_or_init(|| gst::init().map_err(|error| error.to_string()))
            .as_ref()
            .map_err(|error| format!("No se pudo inicializar GStreamer: {error}"))?;

        if !(96_000..=128_000).contains(&bitrate_bps) {
            return Err("El bitrate de audio debe estar entre 96000 y 128000 bps.".to_owned());
        }
        if gst::ElementFactory::find("pipewiresrc").is_none() {
            return Err("No está disponible el elemento GStreamer pipewiresrc.".to_owned());
        }
        if gst::ElementFactory::find("opusenc").is_none() {
            return Err("No está disponible el encoder Opus de GStreamer.".to_owned());
        }

        let description = format!(
            "pipewiresrc name=capture client-name=JRemote do-timestamp=true on-disconnect=error \
             max-buffers=3 min-buffers=1 \
             ! queue max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! audioconvert ! audioresample \
             ! audio/x-raw,format=S16LE,rate={AUDIO_SAMPLE_RATE},channels={AUDIO_CHANNELS} \
             ! opusenc name=encoder bitrate={bitrate_bps} frame-size=20 \
                 audio-type=restricted-lowdelay inband-fec=true packet-loss-percentage=5 \
             ! appsink name=sink sync=false max-buffers=3 drop=true"
        );
        let element = gst::parse::launch(&description)
            .map_err(|error| format!("No se pudo construir el pipeline Opus/PipeWire: {error}"))?;
        let pipeline = element
            .downcast::<gst::Pipeline>()
            .map_err(|_| "GStreamer no devolvió un pipeline de audio.".to_owned())?;
        let source = pipeline
            .by_name("capture")
            .ok_or_else(|| "El pipeline no contiene el origen PipeWire.".to_owned())?;
        let stream_properties = gst::Structure::builder("props")
            .field("media.class", "Stream/Input/Audio")
            .field("media.role", "Production")
            .field("stream.capture.sink", true)
            .build();
        source.set_property("stream-properties", stream_properties);

        let encoder = pipeline
            .by_name("encoder")
            .ok_or_else(|| "El pipeline no contiene el encoder Opus.".to_owned())?;
        encoder.set_property_from_str("bitrate-type", "constrained-vbr");
        let sink = pipeline
            .by_name("sink")
            .ok_or_else(|| "El pipeline no contiene appsink.".to_owned())?
            .downcast::<AppSink>()
            .map_err(|_| "El sink del pipeline no es AppSink.".to_owned())?;
        sink.set_max_buffers(5);
        sink.set_drop(true);

        let bus = pipeline
            .bus()
            .ok_or_else(|| "El pipeline de audio no tiene bus de eventos.".to_owned())?;
        pipeline
            .set_state(gst::State::Playing)
            .map_err(|error| format!("No se pudo iniciar captura de audio PipeWire: {error}"))?;

        tracing::info!(
            sample_rate = AUDIO_SAMPLE_RATE,
            channels = AUDIO_CHANNELS,
            bitrate_bps,
            frame_duration_ms = AUDIO_FRAME_DURATION.as_millis(),
            "Captura de monitor de salida PipeWire y codificación Opus iniciadas."
        );
        Ok(Self {
            pipeline,
            sink,
            bus,
            last_sample_at: Instant::now(),
        })
    }

    pub(crate) fn try_pull_packet(
        &mut self,
        timeout: Duration,
    ) -> std::result::Result<Option<(Bytes, Duration)>, String> {
        if let Some(message) = self.bus.timed_pop_filtered(
            ClockTime::ZERO,
            &[gst::MessageType::Error, gst::MessageType::Eos],
        ) {
            return match message.view() {
                gst::MessageView::Error(error) => Err(format!(
                    "Falló la captura/codificación de audio: {}{}",
                    error.error(),
                    error
                        .debug()
                        .map(|debug| format!(" ({debug})"))
                        .unwrap_or_default()
                )),
                gst::MessageView::Eos(_) => {
                    Err("PipeWire cerró el stream de captura de audio.".to_owned())
                }
                _ => Ok(None),
            };
        }

        let timeout = ClockTime::from_nseconds(timeout.as_nanos().min(u64::MAX as u128) as u64);
        let Some(sample) = self.sink.try_pull_sample(timeout) else {
            if self.last_sample_at.elapsed() >= AUDIO_SOURCE_TIMEOUT {
                return Err(format!(
                    "PipeWire no entregó audio durante {} segundos.",
                    AUDIO_SOURCE_TIMEOUT.as_secs()
                ));
            }
            return Ok(None);
        };
        let buffer = sample
            .buffer()
            .ok_or_else(|| "appsink produjo un paquete Opus sin buffer.".to_owned())?;
        let map = buffer
            .map_readable()
            .map_err(|error| format!("No se pudo leer el paquete Opus: {error}"))?;
        self.last_sample_at = Instant::now();
        let duration = buffer
            .duration()
            .map(|duration| Duration::from_nanos(duration.nseconds()))
            .unwrap_or(AUDIO_FRAME_DURATION);
        Ok(Some((Bytes::copy_from_slice(map.as_slice()), duration)))
    }
}

impl Drop for AudioEncoder {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an active PipeWire session and a default output monitor"]
    fn encodes_stereo_48khz_monitor_audio_as_opus() {
        let mut encoder = AudioEncoder::initialize(112_000)
            .expect("PipeWire monitor and GStreamer Opus encoder should initialize");
        let mut packets = Vec::new();
        let deadline = Instant::now() + AUDIO_SOURCE_TIMEOUT;
        while packets.len() < 5 && Instant::now() < deadline {
            match encoder.try_pull_packet(Duration::from_millis(100)) {
                Ok(Some(packet)) => packets.push(packet),
                Ok(None) => {}
                Err(error) => panic!("PipeWire/Opus pipeline failed: {error}"),
            }
        }
        assert_eq!(packets.len(), 5);
        assert!(packets.iter().all(|(data, duration)| {
            !data.is_empty() && *duration > Duration::ZERO && *duration <= Duration::from_millis(60)
        }));
        eprintln!(
            "Captured Opus packet durations: {:?}",
            packets
                .iter()
                .map(|(_, duration)| duration)
                .collect::<Vec<_>>()
        );
    }
}
