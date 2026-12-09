#[cfg(target_os = "linux")]
use std::time::Duration;

#[cfg(target_os = "linux")]
use std::sync::Arc;
#[cfg(target_os = "windows")]
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use image::{DynamicImage, RgbaImage, imageops::FilterType};
#[cfg(target_os = "windows")]
use tracing::warn;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "windows")]
mod windows;

const MAX_WIDTH: u32 = 1920;
const MAX_HEIGHT: u32 = 1080;
const MAX_JPEG_SIZE: usize = 4 * 1024 * 1024;
#[cfg(target_os = "linux")]
const PORTAL_FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(10);

type CaptureResult<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Default)]
pub(crate) struct CaptureDiagnostics {
    pub(crate) stream_state: Option<String>,
    pub(crate) node_id: Option<u32>,
    pub(crate) frames_received: u64,
    pub(crate) frames_per_second: f64,
    pub(crate) last_frame_age_ms: Option<u64>,
    pub(crate) buffer_errors: u64,
    pub(crate) empty_dequeues: u64,
    pub(crate) last_error: Option<String>,
    pub(crate) successful_recoveries: u64,
    pub(crate) last_recovery_ms: Option<u64>,
    #[cfg(target_os = "windows")]
    pub(crate) cursor_visible: Option<bool>,
    #[cfg(target_os = "windows")]
    pub(crate) cursor_error: Option<String>,
}

#[async_trait]
trait ScreenCapture: Send {
    fn provider_name(&self) -> &'static str;
    fn diagnostics(&self) -> CaptureDiagnostics {
        CaptureDiagnostics::default()
    }
    #[cfg(target_os = "linux")]
    fn portal_access(&self) -> Option<Arc<crate::portal_access::PortalAccess>> {
        None
    }
    async fn next_frame(&mut self) -> CaptureResult<RgbaImage>;
    async fn recover(&mut self) -> CaptureResult<bool> {
        Ok(false)
    }
    async fn shutdown(&mut self) {}
}

pub struct CaptureManager {
    provider: Box<dyn ScreenCapture>,
    first_frame: Option<RgbaImage>,
}

impl CaptureManager {
    pub async fn initialize() -> CaptureResult<Self> {
        #[cfg(target_os = "linux")]
        {
            return linux::initialize().await;
        }
        #[cfg(target_os = "windows")]
        {
            return windows::initialize().await;
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        {
            let (provider, first_frame) = initialize_xcap_capture().await?;
            Ok(Self {
                provider,
                first_frame,
            })
        }
    }

    pub fn provider_name(&self) -> &'static str {
        self.provider.provider_name()
    }

    pub(crate) fn diagnostics(&self) -> CaptureDiagnostics {
        self.provider.diagnostics()
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn portal_access(&self) -> Option<Arc<crate::portal_access::PortalAccess>> {
        self.provider.portal_access()
    }

    pub async fn next_frame(&mut self) -> CaptureResult<RgbaImage> {
        let frame = match self.first_frame.take() {
            Some(frame) => frame,
            None => self.provider.next_frame().await?,
        };
        Ok(frame)
    }

    pub async fn next_jpeg(&mut self) -> CaptureResult<Vec<u8>> {
        self.next_jpeg_with_settings(MAX_WIDTH, MAX_HEIGHT, 65)
            .await
    }

    pub async fn next_jpeg_with_settings(
        &mut self,
        max_width: u32,
        max_height: u32,
        quality: u8,
    ) -> CaptureResult<Vec<u8>> {
        let frame = self.next_frame().await?;
        Self::encode_jpeg_frame(frame, max_width, max_height, quality).await
    }

    pub async fn encode_jpeg_frame(
        frame: RgbaImage,
        max_width: u32,
        max_height: u32,
        quality: u8,
    ) -> CaptureResult<Vec<u8>> {
        tokio::task::spawn_blocking(move || encode_jpeg(frame, max_width, max_height, quality))
            .await
            .map_err(|error| format!("Falló el worker de codificación JPEG: {error}"))?
    }

    pub async fn shutdown(&mut self) {
        self.provider.shutdown().await;
    }

    pub(crate) async fn recover(&mut self) -> CaptureResult<bool> {
        self.provider.recover().await
    }
}

struct XCapCapture {
    requests: std::sync::mpsc::Sender<tokio::sync::oneshot::Sender<CaptureResult<RgbaImage>>>,
    #[cfg(target_os = "windows")]
    cursor_diagnostics: Arc<Mutex<WindowsCursorDiagnostics>>,
}

#[cfg(target_os = "windows")]
#[derive(Default)]
struct WindowsCursorDiagnostics {
    visible: Option<bool>,
    error: Option<String>,
}

impl XCapCapture {
    fn initialize() -> CaptureResult<(Self, RgbaImage)> {
        let (request_sender, request_receiver) =
            std::sync::mpsc::channel::<tokio::sync::oneshot::Sender<CaptureResult<RgbaImage>>>();
        let (initialized_sender, initialized_receiver) =
            std::sync::mpsc::sync_channel::<CaptureResult<RgbaImage>>(1);
        #[cfg(target_os = "windows")]
        let cursor_diagnostics = Arc::new(Mutex::new(WindowsCursorDiagnostics::default()));
        #[cfg(target_os = "windows")]
        let worker_cursor_diagnostics = Arc::clone(&cursor_diagnostics);
        std::thread::Builder::new()
            .name("jremote-xcap".to_owned())
            .spawn(move || {
                let result = (|| {
                    let monitors = xcap::Monitor::all().map_err(|error| error.to_string())?;
                    let mut selected = None;
                    for monitor in monitors {
                        if selected.is_none() {
                            selected = Some(monitor.clone());
                        }
                        if monitor.is_primary().map_err(|error| error.to_string())? {
                            selected = Some(monitor);
                            break;
                        }
                    }
                    let monitor = selected
                        .ok_or_else(|| "No se encontró una pantalla para capturar.".to_owned())?;
                    let monitor_x = monitor.x().map_err(|error| error.to_string())?;
                    let monitor_y = monitor.y().map_err(|error| error.to_string())?;
                    let first_frame = capture_xcap_frame(
                        &monitor,
                        monitor_x,
                        monitor_y,
                        #[cfg(target_os = "windows")]
                        &worker_cursor_diagnostics,
                    )?;
                    Ok::<_, String>((monitor, monitor_x, monitor_y, first_frame))
                })();

                match result {
                    Ok((monitor, monitor_x, monitor_y, first_frame)) => {
                        if initialized_sender.send(Ok(first_frame)).is_err() {
                            return;
                        }
                        while let Ok(response) = request_receiver.recv() {
                            let _ = response.send(capture_xcap_frame(
                                &monitor,
                                monitor_x,
                                monitor_y,
                                #[cfg(target_os = "windows")]
                                &worker_cursor_diagnostics,
                            ));
                        }
                    }
                    Err(error) => {
                        let _ = initialized_sender.send(Err(error));
                    }
                }
            })
            .map_err(|error| format!("No se pudo iniciar el worker de captura XCap: {error}"))?;

        let first_frame = initialized_receiver.recv().map_err(|error| {
            format!("El worker de captura XCap terminó al inicializar: {error}")
        })??;
        Ok((
            Self {
                requests: request_sender,
                #[cfg(target_os = "windows")]
                cursor_diagnostics,
            },
            first_frame,
        ))
    }
}

#[async_trait]
impl ScreenCapture for XCapCapture {
    fn provider_name(&self) -> &'static str {
        "xcap"
    }

    #[cfg(target_os = "windows")]
    fn diagnostics(&self) -> CaptureDiagnostics {
        let diagnostics = self
            .cursor_diagnostics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        CaptureDiagnostics {
            cursor_visible: diagnostics.visible,
            cursor_error: diagnostics.error.clone(),
            ..Default::default()
        }
    }

    async fn next_frame(&mut self) -> CaptureResult<RgbaImage> {
        let (response_sender, response_receiver) = tokio::sync::oneshot::channel();
        self.requests
            .send(response_sender)
            .map_err(|_| "El worker de captura XCap terminó.".to_owned())?;
        response_receiver
            .await
            .map_err(|error| format!("El worker de captura XCap no respondió: {error}"))?
    }
}

async fn initialize_xcap_capture() -> CaptureResult<(Box<dyn ScreenCapture>, Option<RgbaImage>)> {
    let result = tokio::task::spawn_blocking(XCapCapture::initialize)
        .await
        .map_err(|error| format!("Falló el worker de inicialización de XCap: {error}"))?;
    result.map(|(provider, frame)| (Box::new(provider) as Box<dyn ScreenCapture>, Some(frame)))
}

fn capture_xcap_frame(
    monitor: &xcap::Monitor,
    x: i32,
    y: i32,
    #[cfg(target_os = "windows")] cursor_diagnostics: &Mutex<WindowsCursorDiagnostics>,
) -> CaptureResult<RgbaImage> {
    let frame = monitor.capture_image().map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    let mut frame = frame;
    #[cfg(target_os = "windows")]
    {
        let (visible, error) = match windows::draw_windows_cursor(&mut frame, x, y) {
            Ok(visible) => (Some(visible), None),
            Err(error) => (None, Some(error)),
        };
        let mut diagnostics = cursor_diagnostics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        diagnostics.visible = visible;
        diagnostics.error = error.clone();
        if let Some(error) = error {
            static CURSOR_CAPTURE_WARNING: std::sync::OnceLock<()> = std::sync::OnceLock::new();
            if CURSOR_CAPTURE_WARNING.set(()).is_ok() {
                warn!(reason = %error, "No se pudo incluir el cursor del sistema en la captura.");
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (x, y);
    Ok(frame)
}

fn encode_jpeg(
    frame: RgbaImage,
    max_width: u32,
    max_height: u32,
    quality: u8,
) -> CaptureResult<Vec<u8>> {
    let max_width = max_width.clamp(1, MAX_WIDTH);
    let max_height = max_height.clamp(1, MAX_HEIGHT);
    let (width, height) = frame.dimensions();
    let scale = (max_width as f64 / f64::from(width))
        .min(max_height as f64 / f64::from(height))
        .min(1.0);
    let scaled = if scale < 1.0 {
        let scaled_width = (f64::from(width) * scale).round().max(1.0) as u32;
        let scaled_height = (f64::from(height) * scale).round().max(1.0) as u32;
        DynamicImage::ImageRgba8(frame).resize_exact(
            scaled_width,
            scaled_height,
            FilterType::Triangle,
        )
    } else {
        DynamicImage::ImageRgba8(frame)
    };
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality.clamp(1, 100))
        .encode_image(&scaled)
        .map_err(|error| error.to_string())?;
    if jpeg.len() > MAX_JPEG_SIZE {
        return Err("La captura supera el tamaño máximo permitido.".to_owned());
    }
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::encode_jpeg;
    use image::{GenericImageView, ImageBuffer, Rgba};

    #[test]
    fn jpeg_encoding_respects_requested_output_dimensions() {
        let frame = ImageBuffer::from_pixel(640, 360, Rgba([0, 0, 0, 255]));
        let jpeg = encode_jpeg(frame, 128, 72, 65).expect("frame should encode");
        let decoded = image::load_from_memory(&jpeg).expect("JPEG should decode");

        assert_eq!(decoded.dimensions(), (128, 72));
    }

    #[test]
    fn jpeg_encoding_does_not_upscale_small_screens() {
        let frame = ImageBuffer::from_pixel(640, 360, Rgba([0, 0, 0, 255]));
        let jpeg = encode_jpeg(frame, 1920, 1080, 65).expect("frame should encode");
        let decoded = image::load_from_memory(&jpeg).expect("JPEG should decode");

        assert_eq!(decoded.dimensions(), (640, 360));
    }
}
