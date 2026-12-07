use std::{
    collections::VecDeque,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use bytes::Bytes;
use gstreamer as gst;
use gstreamer::{ClockTime, prelude::*};
use gstreamer_app::{AppLeakyType, AppSink, AppSrc};
use image::RgbaImage;

static GSTREAMER_INIT: OnceLock<std::result::Result<(), String>> = OnceLock::new();
const ENCODER_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_PENDING_FRAME_TIMESTAMPS: usize = 120;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum VideoProfile {
    Balanced,
    Quality,
    Performance,
    Economy,
}

impl VideoProfile {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "balanced" => Some(Self::Balanced),
            "quality" => Some(Self::Quality),
            "performance" | "smooth" => Some(Self::Performance),
            "economy" => Some(Self::Economy),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Balanced => "balanced",
            Self::Quality => "quality",
            Self::Performance => "performance",
            Self::Economy => "economy",
        }
    }

    pub(crate) fn width(self) -> u32 {
        match self {
            Self::Balanced | Self::Quality | Self::Performance => 1920,
            Self::Economy => 1280,
        }
    }

    pub(crate) fn height(self) -> u32 {
        match self {
            Self::Balanced | Self::Quality | Self::Performance => 1080,
            Self::Economy => 720,
        }
    }

    pub(crate) fn fps(self) -> u32 {
        match self {
            Self::Performance => 60,
            Self::Balanced | Self::Economy => 30,
            Self::Quality => 30,
        }
    }

    pub(crate) fn bitrate_bps(self) -> u32 {
        match self {
            Self::Balanced => 4_000_000,
            Self::Quality | Self::Performance => 8_000_000,
            Self::Economy => 2_000_000,
        }
    }

    pub(crate) fn settings(self) -> VideoSettings {
        VideoSettings {
            width: self.width(),
            height: self.height(),
            fps: self.fps(),
            bitrate_bps: self.bitrate_bps(),
            preset: Some(self),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct VideoSettings {
    width: u32,
    height: u32,
    fps: u32,
    bitrate_bps: u32,
    preset: Option<VideoProfile>,
}

impl VideoSettings {
    pub(crate) fn custom(height: u32, fps: u32) -> Option<Self> {
        let width = match height {
            360 => 640,
            480 => 854,
            720 => 1280,
            900 => 1600,
            1080 => 1920,
            _ => return None,
        };
        if !matches!(fps, 15 | 24 | 30 | 45 | 60) {
            return None;
        }

        let pixel_rate = u64::from(width) * u64::from(height) * u64::from(fps);
        let reference_pixel_rate = 1920_u64 * 1080 * 30;
        let bitrate_bps =
            (4_000_000_u64 * pixel_rate / reference_pixel_rate).clamp(300_000, 12_000_000) as u32;
        Some(Self {
            width,
            height,
            fps,
            bitrate_bps,
            preset: None,
        })
    }

    pub(crate) fn name(self) -> &'static str {
        self.preset.map_or("custom", VideoProfile::name)
    }

    pub(crate) fn width(self) -> u32 {
        self.width
    }

    pub(crate) fn height(self) -> u32 {
        self.height
    }

    pub(crate) fn fps(self) -> u32 {
        self.fps
    }

    pub(crate) fn bitrate_bps(self) -> u32 {
        self.bitrate_bps
    }

    pub(crate) fn adapts_fps(self) -> bool {
        self.preset == Some(VideoProfile::Balanced)
    }

    fn quality_level(self) -> u32 {
        match self.preset {
            Some(VideoProfile::Quality) => 4,
            Some(VideoProfile::Balanced) | None => 5,
            Some(VideoProfile::Performance | VideoProfile::Economy) => 7,
        }
    }
}

impl Default for VideoSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30,
            bitrate_bps: 4_000_000,
            preset: None,
        }
    }
}

#[derive(Clone, Copy)]
enum EncoderStage {
    Queue,
    Scale,
    Convert,
    Encode,
}

struct PendingFrameTiming {
    pts_ns: u64,
    submitted_at: Instant,
    queue_at: Option<Instant>,
    scale_at: Option<Instant>,
    convert_at: Option<Instant>,
    encoded_at: Option<Instant>,
}

#[derive(Default)]
struct PendingFrameTimings {
    frames: VecDeque<PendingFrameTiming>,
    encoded: VecDeque<PendingFrameTiming>,
}

pub(crate) struct FrameStageTimings {
    pub(crate) queue: Option<Duration>,
    pub(crate) scale: Option<Duration>,
    pub(crate) convert: Option<Duration>,
    pub(crate) encode: Option<Duration>,
    pub(crate) pipeline: Option<Duration>,
}

impl PendingFrameTimings {
    fn insert(&mut self, pts_ns: u64, submitted_at: Instant) {
        while self.frames.len() >= MAX_PENDING_FRAME_TIMESTAMPS {
            self.frames.pop_front();
        }
        self.frames.push_back(PendingFrameTiming {
            pts_ns,
            submitted_at,
            queue_at: None,
            scale_at: None,
            convert_at: None,
            encoded_at: None,
        });
    }

    fn mark_stage(&mut self, pts_ns: u64, stage: EncoderStage, at: Instant) {
        if matches!(stage, EncoderStage::Encode) {
            self.mark_encoded(Some(pts_ns), at);
            return;
        }
        self.discard_before(pts_ns);
        let Some(frame) = self
            .frames
            .front_mut()
            .filter(|frame| frame.pts_ns == pts_ns)
        else {
            return;
        };
        match stage {
            EncoderStage::Queue => frame.queue_at = Some(at),
            EncoderStage::Scale => frame.scale_at = Some(at),
            EncoderStage::Convert => frame.convert_at = Some(at),
            EncoderStage::Encode => {}
        }
    }

    fn mark_encoded(&mut self, pts_ns: Option<u64>, at: Instant) {
        let position = pts_ns
            .and_then(|pts_ns| self.frames.iter().position(|frame| frame.pts_ns == pts_ns))
            .or_else(|| {
                self.frames
                    .iter()
                    .position(|frame| frame.convert_at.is_some() && frame.encoded_at.is_none())
            });
        let Some(position) = position else {
            return;
        };
        let Some(mut frame) = self.frames.remove(position) else {
            return;
        };
        frame.encoded_at = Some(at);
        while self.encoded.len() >= MAX_PENDING_FRAME_TIMESTAMPS {
            self.encoded.pop_front();
        }
        self.encoded.push_back(frame);
    }

    fn take(&mut self, pts_ns: Option<u64>, pulled_at: Instant) -> Option<FrameStageTimings> {
        let position = pts_ns
            .and_then(|pts_ns| self.encoded.iter().position(|frame| frame.pts_ns == pts_ns))
            .or_else(|| self.encoded.len().checked_sub(1))?;
        for _ in 0..position {
            self.encoded.pop_front();
        }
        let frame = self.encoded.pop_front()?;
        self.discard_before(frame.pts_ns);
        Some(FrameStageTimings {
            queue: frame
                .queue_at
                .map(|at| at.saturating_duration_since(frame.submitted_at)),
            scale: frame
                .queue_at
                .zip(frame.scale_at)
                .map(|(start, end)| end.saturating_duration_since(start)),
            convert: frame
                .scale_at
                .zip(frame.convert_at)
                .map(|(start, end)| end.saturating_duration_since(start)),
            encode: frame
                .convert_at
                .zip(frame.encoded_at)
                .map(|(start, end)| end.saturating_duration_since(start)),
            pipeline: Some(pulled_at.saturating_duration_since(frame.submitted_at)),
        })
    }

    fn remove(&mut self, pts_ns: u64) {
        self.frames.retain(|frame| frame.pts_ns != pts_ns);
    }

    fn discard_before(&mut self, pts_ns: u64) {
        while self
            .frames
            .front()
            .is_some_and(|frame| frame.pts_ns < pts_ns)
        {
            self.frames.pop_front();
        }
    }
}

pub(crate) struct H264Encoder {
    pipeline: gst::Pipeline,
    source: AppSrc,
    sink: AppSink,
    encoder: gst::Element,
    factory: &'static str,
    input_width: u32,
    input_height: u32,
    profile: VideoSettings,
    bitrate_control: &'static str,
    next_pts: AtomicU64,
    pending_frames: std::sync::Arc<Mutex<PendingFrameTimings>>,
}

impl H264Encoder {
    pub(crate) fn initialize(
        input_width: u32,
        input_height: u32,
        profile: VideoSettings,
    ) -> std::result::Result<Self, String> {
        let init_result =
            GSTREAMER_INIT.get_or_init(|| gst::init().map_err(|error| error.to_string()));
        init_result
            .as_ref()
            .map_err(|error| format!("No se pudo inicializar GStreamer: {error}"))?;

        if input_width == 0 || input_height == 0 {
            return Err("La captura anunció dimensiones de vídeo vacías.".to_owned());
        }

        let mut failures = Vec::new();
        for (factory, format, rate_control) in [
            ("vah264enc", "NV12", None),
            ("vaapih264enc", "NV12", Some("cbr")),
            ("vaapih264enc", "NV12", None),
            ("nvh264enc", "NV12", None),
            ("openh264enc", "I420", None),
            ("x264enc", "I420", None),
        ] {
            if gst::ElementFactory::find(factory).is_none() {
                continue;
            }
            match Self::try_encoder(
                factory,
                format,
                rate_control,
                input_width,
                input_height,
                profile,
            ) {
                Ok(encoder) => {
                    tracing::info!(
                        encoder = encoder.factory(),
                        bitrate_control = encoder.bitrate_control(),
                        profile = profile.name(),
                        width = profile.width(),
                        height = profile.height(),
                        fps = profile.fps(),
                        "Encoder H.264 inicializado y validado con un frame de prueba."
                    );
                    return Ok(encoder);
                }
                Err(error) => {
                    tracing::warn!(
                        encoder = factory,
                        rate_control = rate_control.unwrap_or("default"),
                        reason = %error,
                        "No se pudo inicializar esta configuración H.264; se probará la siguiente."
                    );
                    failures.push(format!(
                        "{factory} ({}): {error}",
                        rate_control.unwrap_or("default")
                    ));
                }
            }
        }

        if failures.is_empty() {
            return Err(
                "No hay un encoder H.264 disponible en GStreamer (VA-API, NVENC, OpenH264 o x264)."
                    .to_owned(),
            );
        }
        Err(format!(
            "Ningún encoder H.264 pudo superar la prueba de codificación: {}",
            failures.join("; ")
        ))
    }

    fn try_encoder(
        factory: &'static str,
        format: &str,
        rate_control: Option<&'static str>,
        input_width: u32,
        input_height: u32,
        profile: VideoSettings,
    ) -> std::result::Result<Self, String> {
        let keyframe_period = profile.fps() * 2;
        let pipeline_description = format!(
            "appsrc name=source is-live=true format=time block=false max-buffers=1 \
             leaky-type=downstream caps=video/x-raw,format=RGBA,width={input_width},height={input_height},framerate={}/1 \
             ! queue name=frame-queue max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! videoscale name=scale ! videoconvert name=convert \
             ! video/x-raw,format={format},width={},height={},framerate={}/1 \
             ! {factory} name=encoder \
             ! h264parse config-interval=-1 \
             ! video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au \
             ! appsink name=sink sync=false max-buffers=1 drop=true",
            profile.fps(),
            profile.width(),
            profile.height(),
            profile.fps()
        );
        let element = gst::parse::launch(&pipeline_description)
            .map_err(|error| format!("No se pudo construir el pipeline: {error}"))?;
        let pipeline = element
            .downcast::<gst::Pipeline>()
            .map_err(|_| "GStreamer no devolvió un pipeline.".to_owned())?;
        let source = pipeline
            .by_name("source")
            .ok_or_else(|| "El pipeline no contiene appsrc.".to_owned())?
            .downcast::<AppSrc>()
            .map_err(|_| "El elemento source no es AppSrc.".to_owned())?;
        let sink = pipeline
            .by_name("sink")
            .ok_or_else(|| "El pipeline no contiene appsink.".to_owned())?
            .downcast::<AppSink>()
            .map_err(|_| "El elemento sink no es AppSink.".to_owned())?;
        let encoder = pipeline
            .by_name("encoder")
            .ok_or_else(|| "El pipeline no contiene el encoder solicitado.".to_owned())?;

        source.set_max_buffers(1);
        source.set_leaky_type(AppLeakyType::Downstream);
        sink.set_max_buffers(1);
        sink.set_drop(true);
        let bitrate_control =
            Self::configure_encoder(&encoder, factory, profile, keyframe_period, rate_control);
        let pending_frames = std::sync::Arc::new(Mutex::new(PendingFrameTimings::default()));
        for (element_name, stage) in [
            ("frame-queue", EncoderStage::Queue),
            ("scale", EncoderStage::Scale),
            ("convert", EncoderStage::Convert),
            ("encoder", EncoderStage::Encode),
        ] {
            let element = pipeline
                .by_name(element_name)
                .ok_or_else(|| format!("El pipeline no contiene el elemento {element_name}."))?;
            let pad_name = "src";
            let pad = element
                .static_pad(pad_name)
                .ok_or_else(|| format!("El elemento {element_name} no tiene pad {pad_name}."))?;
            let timings = std::sync::Arc::clone(&pending_frames);
            pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                if matches!(stage, EncoderStage::Encode) {
                    let pts_ns = info
                        .buffer()
                        .and_then(|buffer| buffer.pts())
                        .map(|pts| pts.nseconds());
                    timings
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .mark_encoded(pts_ns, Instant::now());
                } else if let Some(pts_ns) = info.buffer().and_then(|buffer| buffer.pts()) {
                    timings
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .mark_stage(pts_ns.nseconds(), stage, Instant::now());
                }
                gst::PadProbeReturn::Ok
            })
            .ok_or_else(|| format!("No se pudo medir el pad {element_name}:{pad_name}."))?;
        }

        pipeline
            .set_state(gst::State::Playing)
            .map_err(|error| format!("No se pudo iniciar el pipeline: {error}"))?;

        let candidate = Self {
            pipeline,
            source,
            sink,
            encoder,
            factory,
            input_width,
            input_height,
            profile,
            bitrate_control,
            next_pts: AtomicU64::new(0),
            pending_frames,
        };
        let probe_frame = RgbaImage::new(input_width, input_height);
        candidate.push_frame(probe_frame)?;
        let bus = candidate
            .pipeline
            .bus()
            .ok_or_else(|| "El pipeline del encoder no tiene bus de eventos.".to_owned())?;
        let deadline = Instant::now() + ENCODER_PROBE_TIMEOUT;
        let probe = loop {
            if let Some(sample) = candidate
                .sink
                .try_pull_sample(ClockTime::from_mseconds(100))
            {
                break sample;
            }
            if let Some(message) =
                bus.timed_pop_filtered(ClockTime::ZERO, &[gst::MessageType::Error])
                && let gst::MessageView::Error(error) = message.view()
            {
                return Err(format!(
                    "GStreamer reportó un error de codificación: {}{}",
                    error.error(),
                    error
                        .debug()
                        .map(|debug| format!(" ({debug})"))
                        .unwrap_or_default()
                ));
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "El encoder no produjo un frame de prueba en {} segundos.",
                    ENCODER_PROBE_TIMEOUT.as_secs()
                ));
            }
        };
        if probe.buffer().is_none() {
            return Err("El encoder produjo una muestra sin buffer.".to_owned());
        }
        let profile = probe.caps().and_then(|caps| {
            caps.structure(0)
                .and_then(|structure| structure.get::<String>("profile").ok())
        });
        if profile.as_deref() != Some("constrained-baseline") {
            return Err(format!(
                "El encoder produjo un perfil H.264 no compatible: {}.",
                profile.as_deref().unwrap_or("desconocido")
            ));
        }
        candidate.next_pts.store(0, Ordering::Relaxed);
        candidate
            .pending_frames
            .lock()
            .map_err(|_| "La cola de medición del encoder quedó bloqueada.".to_owned())?
            .frames
            .clear();
        candidate
            .pending_frames
            .lock()
            .map_err(|_| "La cola de medición del encoder quedó bloqueada.".to_owned())?
            .encoded
            .clear();
        Ok(candidate)
    }

    fn configure_encoder(
        encoder: &gst::Element,
        factory: &str,
        profile: VideoSettings,
        keyframe_period: u32,
        rate_control: Option<&str>,
    ) -> &'static str {
        match factory {
            "vah264enc" => {
                set_if_supported(encoder, "bitrate", profile.bitrate_bps());
                set_if_supported(encoder, "key-int-max", keyframe_period);
                set_if_supported(encoder, "b-frames", 0_u32);
                set_if_supported(encoder, "bframes", 0_u32);
                "variable-bitrate"
            }
            "vaapih264enc" => {
                set_if_supported(encoder, "bitrate", profile.bitrate_bps() / 1000);
                set_if_supported(encoder, "keyframe-period", keyframe_period);
                set_if_supported(encoder, "max-bframes", 0_u32);
                set_if_supported(encoder, "num-slices", 1_u32);
                set_if_supported(encoder, "cpb-length", 100_u32);
                if let Some(rate_control) = rate_control {
                    set_enum_if_supported(encoder, "rate-control", rate_control);
                } else {
                    set_if_supported(encoder, "quality-level", profile.quality_level());
                }
                set_if_supported(encoder, "aud", true);
                if rate_control.is_some() {
                    "cbr"
                } else {
                    "constant-qp"
                }
            }
            "nvh264enc" => {
                set_if_supported(encoder, "bitrate", profile.bitrate_bps() / 1000);
                set_if_supported(encoder, "gop-size", keyframe_period);
                set_if_supported(encoder, "bframes", 0_u32);
                set_if_supported(encoder, "zerolatency", true);
                set_enum_if_supported(encoder, "rc-mode", "cbr");
                "cbr"
            }
            "openh264enc" => {
                set_if_supported(encoder, "bitrate", profile.bitrate_bps());
                set_if_supported(encoder, "max-bitrate", profile.bitrate_bps());
                set_if_supported(encoder, "gop-size", keyframe_period);
                set_enum_if_supported(encoder, "complexity", "low");
                set_enum_if_supported(encoder, "rate-control", "bitrate");
                set_enum_if_supported(encoder, "usage-type", "screen");
                set_if_supported(encoder, "enable-frame-skip", false);
                set_if_supported(encoder, "scene-change-detection", false);
                set_enum_if_supported(encoder, "slice-mode", "n-slices");
                set_if_supported(encoder, "num-slices", 1_u32);
                "variable-bitrate"
            }
            "x264enc" => {
                set_if_supported(encoder, "bitrate", profile.bitrate_bps() / 1000);
                set_if_supported(encoder, "key-int-max", keyframe_period);
                set_if_supported(encoder, "bframes", 0_u32);
                set_if_supported(encoder, "sliced-threads", false);
                set_if_supported(encoder, "byte-stream", true);
                set_enum_if_supported(encoder, "tune", "zerolatency");
                set_enum_if_supported(encoder, "speed-preset", "ultrafast");
                set_if_supported(encoder, "option-string", "slices=1:scenecut=0");
                "variable-bitrate"
            }
            _ => "unknown",
        }
    }

    pub(crate) fn factory(&self) -> &'static str {
        self.factory
    }

    pub(crate) fn bitrate_control(&self) -> &'static str {
        self.bitrate_control
    }

    pub(crate) fn push_frame(&self, frame: RgbaImage) -> std::result::Result<(), String> {
        if frame.dimensions() != (self.input_width, self.input_height) {
            return Err(format!(
                "La resolución de captura cambió de {}x{} a {}x{}.",
                self.input_width,
                self.input_height,
                frame.width(),
                frame.height()
            ));
        }
        let duration_ns = 1_000_000_000_u64 / u64::from(self.profile.fps());
        let pts = self.next_pts.fetch_add(duration_ns, Ordering::Relaxed);
        let mut buffer = gst::Buffer::from_mut_slice(frame.into_raw());
        {
            let buffer = buffer.get_mut().ok_or_else(|| {
                "No se pudo obtener el buffer GStreamer para marcarlo.".to_owned()
            })?;
            buffer.set_pts(ClockTime::from_nseconds(pts));
            buffer.set_dts(ClockTime::from_nseconds(pts));
            buffer.set_duration(ClockTime::from_nseconds(duration_ns));
        }
        let submitted_at = Instant::now();
        self.pending_frames
            .lock()
            .map_err(|_| "La cola de medición del encoder quedó bloqueada.".to_owned())?
            .insert(pts, submitted_at);
        if let Err(error) = self.source.push_buffer(buffer) {
            self.pending_frames
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(pts);
            return Err(format!("appsrc rechazó el frame: {error}"));
        }
        Ok(())
    }

    pub(crate) fn try_pull_frame(
        &self,
        timeout: Duration,
    ) -> std::result::Result<Option<(Bytes, Duration, Option<FrameStageTimings>)>, String> {
        let timeout = ClockTime::from_nseconds(timeout.as_nanos().min(u64::MAX as u128) as u64);
        let Some(sample) = self.sink.try_pull_sample(timeout) else {
            return Ok(None);
        };
        let pulled_at = Instant::now();
        let buffer = sample
            .buffer()
            .ok_or_else(|| "appsink produjo una muestra sin buffer.".to_owned())?;
        let map = buffer
            .map_readable()
            .map_err(|error| format!("No se pudo leer el frame H.264: {error}"))?;
        let duration = buffer
            .duration()
            .map(|duration| Duration::from_nanos(duration.nseconds()))
            .unwrap_or_else(|| Duration::from_secs_f64(1.0 / f64::from(self.profile.fps())));
        let timings = self.pending_frames.lock().ok().and_then(|mut pending| {
            pending.take(buffer.pts().map(|pts| pts.nseconds()), pulled_at)
        });
        Ok(Some((
            Bytes::copy_from_slice(map.as_slice()),
            duration,
            timings,
        )))
    }

    pub(crate) fn set_bitrate(&self, bitrate_bps: u32) -> bool {
        if self.bitrate_control == "constant-qp" {
            return false;
        }
        let bitrate = match self.factory {
            "vah264enc" | "openh264enc" => bitrate_bps,
            _ => bitrate_bps / 1000,
        };
        let updated = set_if_supported(&self.encoder, "bitrate", bitrate);
        if self.factory == "openh264enc" {
            set_if_supported(&self.encoder, "max-bitrate", bitrate_bps);
        }
        updated
    }

    pub(crate) fn shutdown(&self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

impl Drop for H264Encoder {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

fn set_if_supported<T: gst::glib::value::ToValue>(
    element: &gst::Element,
    name: &str,
    value: T,
) -> bool {
    if element.find_property(name).is_some() {
        element.set_property(name, value.to_value());
        true
    } else {
        false
    }
}

fn set_enum_if_supported(element: &gst::Element, name: &str, value: &str) -> bool {
    if element.find_property(name).is_some() {
        element.set_property_from_str(name, value);
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_have_expected_resolution_rate_and_bitrate() {
        assert_eq!(
            (
                VideoProfile::Balanced.width(),
                VideoProfile::Balanced.height(),
                VideoProfile::Balanced.fps(),
                VideoProfile::Balanced.bitrate_bps()
            ),
            (1920, 1080, 30, 4_000_000)
        );
        assert_eq!(
            (
                VideoProfile::Quality.width(),
                VideoProfile::Quality.height(),
                VideoProfile::Quality.fps(),
                VideoProfile::Quality.bitrate_bps()
            ),
            (1920, 1080, 30, 8_000_000)
        );
        assert_eq!(
            (
                VideoProfile::Performance.width(),
                VideoProfile::Performance.height(),
                VideoProfile::Performance.fps(),
                VideoProfile::Performance.bitrate_bps()
            ),
            (1920, 1080, 60, 8_000_000)
        );
        assert_eq!(
            (
                VideoProfile::Economy.width(),
                VideoProfile::Economy.height(),
                VideoProfile::Economy.fps(),
                VideoProfile::Economy.bitrate_bps()
            ),
            (1280, 720, 30, 2_000_000)
        );
    }

    #[test]
    fn parses_only_supported_profiles() {
        assert_eq!(
            VideoProfile::parse("balanced"),
            Some(VideoProfile::Balanced)
        );
        assert_eq!(VideoProfile::parse("quality"), Some(VideoProfile::Quality));
        assert_eq!(
            VideoProfile::parse("performance"),
            Some(VideoProfile::Performance)
        );
        assert_eq!(
            VideoProfile::parse("smooth"),
            Some(VideoProfile::Performance)
        );
        assert_eq!(VideoProfile::parse("economy"), Some(VideoProfile::Economy));
        assert_eq!(VideoProfile::parse("unknown"), None);
    }

    #[test]
    fn custom_settings_accept_only_supported_resolution_and_fps_values() {
        let settings = VideoSettings::custom(1080, 60).expect("1080p60 is supported");
        assert_eq!(
            (
                settings.width(),
                settings.height(),
                settings.fps(),
                settings.bitrate_bps(),
                settings.name()
            ),
            (1920, 1080, 60, 8_000_000, "custom")
        );
        assert_eq!(
            VideoSettings::custom(480, 24)
                .expect("480p24 is supported")
                .width(),
            854
        );
        assert!(VideoSettings::custom(1440, 30).is_none());
        assert!(VideoSettings::custom(1080, 120).is_none());
        assert_eq!(
            VideoSettings::default(),
            VideoSettings::custom(1080, 30).expect("1080p30 is supported")
        );
    }

    #[test]
    fn pending_frame_timings_discard_dropped_frames_and_remain_bounded() {
        let start = Instant::now();
        let mut pending = PendingFrameTimings::default();
        pending.insert(10, start);
        pending.insert(20, start + Duration::from_millis(10));
        pending.mark_stage(20, EncoderStage::Queue, start + Duration::from_millis(12));
        pending.mark_stage(20, EncoderStage::Scale, start + Duration::from_millis(14));
        pending.mark_stage(20, EncoderStage::Convert, start + Duration::from_millis(17));
        pending.mark_stage(20, EncoderStage::Encode, start + Duration::from_millis(22));

        let timings = pending
            .take(None, start + Duration::from_millis(25))
            .expect("the newest encoded frame should have timing data");
        assert_eq!(timings.queue, Some(Duration::from_millis(2)));
        assert_eq!(timings.scale, Some(Duration::from_millis(2)));
        assert_eq!(timings.convert, Some(Duration::from_millis(3)));
        assert_eq!(timings.encode, Some(Duration::from_millis(5)));
        assert_eq!(timings.pipeline, Some(Duration::from_millis(15)));
        assert!(pending.frames.is_empty());
        assert!(pending.encoded.is_empty());

        for pts in 0..(MAX_PENDING_FRAME_TIMESTAMPS as u64 + 2) {
            pending.insert(pts, start);
        }
        assert_eq!(pending.frames.len(), MAX_PENDING_FRAME_TIMESTAMPS);
        pending.mark_encoded(Some(MAX_PENDING_FRAME_TIMESTAMPS as u64 + 1), start);
        assert!(
            pending
                .take(Some(MAX_PENDING_FRAME_TIMESTAMPS as u64 + 1), start)
                .is_some()
        );
        assert!(pending.frames.is_empty());
    }

    #[test]
    fn selected_encoder_produces_a_real_h264_access_unit() {
        let _ = gst::init();
        if gst::ElementFactory::find("vaapih264enc").is_none()
            && gst::ElementFactory::find("vah264enc").is_none()
            && gst::ElementFactory::find("nvh264enc").is_none()
            && gst::ElementFactory::find("openh264enc").is_none()
            && gst::ElementFactory::find("x264enc").is_none()
        {
            return;
        }
        let encoder = H264Encoder::initialize(640, 480, VideoProfile::Economy.settings())
            .expect("an installed H.264 encoder should pass the startup smoke test");
        assert!(!encoder.factory().is_empty());
        encoder
            .push_frame(RgbaImage::new(640, 480))
            .expect("the initialized encoder should accept a frame");
        let (_, _, timings) = encoder
            .try_pull_frame(Duration::from_secs(2))
            .expect("the encoder should return an H.264 frame")
            .expect("the encoder should produce an H.264 frame");
        let timings = timings.expect("the encoded frame should have timing data");
        assert!(timings.queue.is_some());
        assert!(timings.scale.is_some());
        assert!(timings.convert.is_some());
        assert!(timings.encode.is_some());
        assert!(timings.pipeline.is_some());
        encoder.shutdown();
    }
}
