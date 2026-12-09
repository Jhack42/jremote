use std::{
    future::Future,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

#[cfg(target_os = "linux")]
use std::sync::Arc;

use async_trait::async_trait;
use image::{DynamicImage, RgbaImage};
use tokio::sync::Notify;
use tracing::{info, warn};

#[cfg(target_os = "linux")]
use crate::portal_access::PORTAL_CANCELLED;

const MAX_WIDTH: u32 = 1600;
const MAX_HEIGHT: u32 = 900;
const MAX_JPEG_SIZE: usize = 4 * 1024 * 1024;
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
}

struct LatestFrameQueue<T> {
    frame: Mutex<Option<CaptureResult<T>>>,
    changed: Notify,
    closed: AtomicBool,
}

impl<T> Default for LatestFrameQueue<T> {
    fn default() -> Self {
        Self {
            frame: Mutex::new(None),
            changed: Notify::new(),
            closed: AtomicBool::new(false),
        }
    }
}

impl<T> LatestFrameQueue<T> {
    fn replace(&self, frame: CaptureResult<T>) {
        let mut latest = self
            .frame
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *latest = Some(frame);
        drop(latest);
        self.changed.notify_one();
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.changed.notify_one();
    }

    async fn next(&self) -> Option<CaptureResult<T>> {
        loop {
            let notified = self.changed.notified();
            if let Some(frame) = self
                .frame
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take()
            {
                return Some(frame);
            }
            if self.closed.load(Ordering::Acquire) {
                return None;
            }
            notified.await;
        }
    }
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

async fn select_capture_provider<P, F>(
    xcap: CaptureResult<(Box<dyn ScreenCapture>, Option<RgbaImage>)>,
    portal: F,
) -> CaptureResult<CaptureManager>
where
    P: Future<Output = CaptureResult<(Box<dyn ScreenCapture>, Option<RgbaImage>)>>,
    F: FnOnce() -> P,
{
    match xcap {
        Ok((provider, first_frame)) => {
            info!("XCap inicializado y validado con una captura de prueba.");
            Ok(CaptureManager {
                provider,
                first_frame,
            })
        }
        Err(xcap_error) => {
            warn!(
                reason = %xcap_error,
                "XCap no pudo capturar un frame; se intentará XDG Desktop Portal + PipeWire."
            );
            #[cfg(target_os = "linux")]
            if PORTAL_CANCELLED.load(std::sync::atomic::Ordering::Acquire) {
                return Err(format!(
                    "Captura no disponible. XCap: {xcap_error}. \
                     El usuario canceló previamente el permiso del Portal; \
                     no se volverá a abrir el diálogo durante este proceso."
                ));
            }

            match portal().await {
                Ok((provider, first_frame)) => {
                    info!(
                        has_initial_frame = first_frame.is_some(),
                        "XDG Desktop Portal + PipeWire inicializado."
                    );
                    Ok(CaptureManager {
                        provider,
                        first_frame,
                    })
                }
                Err(portal_error) => Err(format!(
                    "No se pudo iniciar captura de pantalla. \
                     XCap: {xcap_error}. Portal + PipeWire: {portal_error}"
                )),
            }
        }
    }
}

pub struct CaptureManager {
    provider: Box<dyn ScreenCapture>,
    first_frame: Option<RgbaImage>,
}

impl CaptureManager {
    pub async fn initialize() -> CaptureResult<Self> {
        #[cfg(target_os = "linux")]
        if is_wayland_session() {
            return initialize_portal_capture().await;
        }

        let xcap = match tokio::task::spawn_blocking(XCapCapture::initialize).await {
            Ok(result) => result,
            Err(error) => Err(format!(
                "Falló el worker de inicialización de XCap: {error}"
            )),
        };
        let xcap = xcap
            .map(|(provider, frame)| (Box::new(provider) as Box<dyn ScreenCapture>, Some(frame)));
        select_capture_provider(xcap, || async {
            #[cfg(target_os = "linux")]
            {
                PortalPipeWireCapture::initialize()
                    .await
                    .map(|(provider, frame)| (Box::new(provider) as Box<dyn ScreenCapture>, frame))
            }
            #[cfg(not(target_os = "linux"))]
            {
                Err("Portal + PipeWire solo está disponible en Linux.".to_owned())
            }
        })
        .await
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
        let frame = self.next_frame().await?;
        Self::encode_jpeg_frame(frame).await
    }

    pub async fn encode_jpeg_frame(frame: RgbaImage) -> CaptureResult<Vec<u8>> {
        tokio::task::spawn_blocking(move || encode_jpeg(frame))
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

#[cfg(target_os = "linux")]
fn is_wayland_session() -> bool {
    let session_type = std::env::var("XDG_SESSION_TYPE").ok();
    let wayland_display = std::env::var_os("WAYLAND_DISPLAY");
    is_wayland_session_values(session_type.as_deref(), wayland_display.as_deref())
}

#[cfg(target_os = "linux")]
fn is_wayland_session_values(
    session_type: Option<&str>,
    wayland_display: Option<&std::ffi::OsStr>,
) -> bool {
    session_type.is_some_and(|value| value.eq_ignore_ascii_case("wayland"))
        || wayland_display.is_some()
}

#[cfg(target_os = "linux")]
async fn initialize_portal_capture() -> CaptureResult<CaptureManager> {
    if PORTAL_CANCELLED.load(std::sync::atomic::Ordering::Acquire) {
        return Err(
            "Captura no disponible: el usuario canceló previamente el permiso del Portal."
                .to_owned(),
        );
    }
    let (provider, first_frame) = PortalPipeWireCapture::initialize().await?;
    Ok(CaptureManager {
        provider: Box::new(provider),
        first_frame,
    })
}

struct XCapCapture {
    requests: std::sync::mpsc::Sender<tokio::sync::oneshot::Sender<CaptureResult<RgbaImage>>>,
}

impl XCapCapture {
    fn initialize() -> CaptureResult<(Self, RgbaImage)> {
        let (request_sender, request_receiver) =
            std::sync::mpsc::channel::<tokio::sync::oneshot::Sender<CaptureResult<RgbaImage>>>();
        let (initialized_sender, initialized_receiver) =
            std::sync::mpsc::sync_channel::<CaptureResult<RgbaImage>>(1);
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
                    let first_frame = capture_xcap_frame(&monitor, monitor_x, monitor_y)?;
                    Ok::<_, String>((monitor, monitor_x, monitor_y, first_frame))
                })();

                match result {
                    Ok((monitor, monitor_x, monitor_y, first_frame)) => {
                        if initialized_sender.send(Ok(first_frame)).is_err() {
                            return;
                        }
                        while let Ok(response) = request_receiver.recv() {
                            let _ =
                                response.send(capture_xcap_frame(&monitor, monitor_x, monitor_y));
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

fn capture_xcap_frame(monitor: &xcap::Monitor, x: i32, y: i32) -> CaptureResult<RgbaImage> {
    let mut frame = monitor.capture_image().map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    if let Err(error) = draw_windows_cursor(&mut frame, x, y) {
        static CURSOR_CAPTURE_WARNING: std::sync::OnceLock<()> = std::sync::OnceLock::new();
        if CURSOR_CAPTURE_WARNING.set(()).is_ok() {
            warn!(reason = %error, "No se pudo incluir el cursor del sistema en la captura.");
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (x, y);
    Ok(frame)
}

#[cfg(target_os = "windows")]
fn draw_windows_cursor(frame: &mut RgbaImage, monitor_x: i32, monitor_y: i32) -> CaptureResult<()> {
    use std::{mem::size_of, ptr::null_mut, slice};
    use windows_sys::Win32::{
        Foundation::POINT,
        Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection,
            DIB_RGB_COLORS, DeleteDC, DeleteObject, HGDIOBJ, SelectObject,
        },
        UI::WindowsAndMessaging::{
            CURSOR_SHOWING, CURSORINFO, DI_NORMAL, DrawIconEx, GetCursorInfo, GetIconInfo,
            GetPhysicalCursorPos, ICONINFO,
        },
    };

    fn win32_error(api: &str) -> String {
        format!("{api} failed: {}", std::io::Error::last_os_error())
    }

    let mut cursor = CURSORINFO {
        cbSize: size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetCursorInfo(&mut cursor) } == 0 {
        return Err(win32_error("GetCursorInfo"));
    }
    if cursor.flags & CURSOR_SHOWING == 0 {
        return Ok(());
    }
    let mut cursor_position = POINT::default();
    if unsafe { GetPhysicalCursorPos(&mut cursor_position) } == 0 {
        return Err(win32_error("GetPhysicalCursorPos"));
    }

    let mut icon_info = ICONINFO::default();
    if unsafe { GetIconInfo(cursor.hCursor, &mut icon_info) } == 0 {
        return Err(win32_error("GetIconInfo"));
    }
    let hotspot_x = icon_info.xHotspot as i32;
    let hotspot_y = icon_info.yHotspot as i32;
    unsafe {
        if !icon_info.hbmMask.is_null() {
            DeleteObject(icon_info.hbmMask as HGDIOBJ);
        }
        if !icon_info.hbmColor.is_null() {
            DeleteObject(icon_info.hbmColor as HGDIOBJ);
        }
    }

    let width = i32::try_from(frame.width())
        .map_err(|_| "La captura supera el ancho compatible con GDI.".to_owned())?;
    let height = i32::try_from(frame.height())
        .map_err(|_| "La captura supera el alto compatible con GDI.".to_owned())?;
    let mut bitmap_info = BITMAPINFO::default();
    bitmap_info.bmiHeader = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        biHeight: -height,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB,
        ..Default::default()
    };

    let dc = unsafe { CreateCompatibleDC(null_mut()) };
    if dc.is_null() {
        return Err(win32_error("CreateCompatibleDC"));
    }
    let mut dib_bits = null_mut();
    let bitmap = unsafe {
        CreateDIBSection(
            dc,
            &bitmap_info,
            DIB_RGB_COLORS,
            &mut dib_bits,
            null_mut(),
            0,
        )
    };
    if bitmap.is_null() || dib_bits.is_null() {
        unsafe {
            DeleteDC(dc);
        }
        return Err(win32_error("CreateDIBSection"));
    }

    let source = frame.as_raw();
    let target = unsafe { slice::from_raw_parts_mut(dib_bits.cast::<u8>(), source.len()) };
    for (rgba, bgra) in source.chunks_exact(4).zip(target.chunks_exact_mut(4)) {
        bgra[0] = rgba[2];
        bgra[1] = rgba[1];
        bgra[2] = rgba[0];
        bgra[3] = rgba[3];
    }

    let previous_bitmap = unsafe { SelectObject(dc, bitmap as HGDIOBJ) };
    if previous_bitmap.is_null() || previous_bitmap == -1_isize as HGDIOBJ {
        unsafe {
            DeleteObject(bitmap as HGDIOBJ);
            DeleteDC(dc);
        }
        return Err(win32_error("SelectObject"));
    }
    let cursor_drawn = unsafe {
        DrawIconEx(
            dc,
            cursor_position.x - monitor_x - hotspot_x,
            cursor_position.y - monitor_y - hotspot_y,
            cursor.hCursor,
            0,
            0,
            0,
            null_mut(),
            DI_NORMAL,
        )
    } != 0;
    for (bgra, rgba) in target
        .chunks_exact(4)
        .zip(frame.as_mut().chunks_exact_mut(4))
    {
        rgba[0] = bgra[2];
        rgba[1] = bgra[1];
        rgba[2] = bgra[0];
        rgba[3] = bgra[3];
    }
    unsafe {
        SelectObject(dc, previous_bitmap);
        DeleteObject(bitmap as HGDIOBJ);
        DeleteDC(dc);
    }
    if !cursor_drawn {
        return Err(win32_error("DrawIconEx"));
    }
    Ok(())
}

fn encode_jpeg(frame: RgbaImage) -> CaptureResult<Vec<u8>> {
    let scaled = DynamicImage::ImageRgba8(frame).thumbnail(MAX_WIDTH, MAX_HEIGHT);
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 65)
        .encode_image(&scaled)
        .map_err(|error| error.to_string())?;
    if jpeg.len() > MAX_JPEG_SIZE {
        return Err("La captura supera el tamaño máximo permitido.".to_owned());
    }
    Ok(jpeg)
}

#[cfg(target_os = "linux")]
mod portal {
    use std::{
        os::fd::OwnedFd,
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    use ashpd::desktop::screencast::Screencast;
    use image::RgbaImage;
    use pipewire as pw;
    use pw::{properties::properties, spa};
    use tokio::sync::oneshot;
    use tracing::{info, warn};

    use super::{CaptureResult, LatestFrameQueue, PORTAL_FIRST_FRAME_TIMEOUT};
    use crate::portal_access::PortalAccess;

    const PIPEWIRE_MAX_WIDTH: u32 = 4096;
    const PIPEWIRE_MAX_HEIGHT: u32 = 4096;
    const PIPEWIRE_FRAME_TIMEOUT: Duration = Duration::from_secs(3);

    struct PipeWireFrame {
        bytes: Vec<u8>,
        stride: i32,
        format: spa::param::video::VideoInfoRaw,
        buffer_type: String,
        sequence: u64,
        queue_copy_ms: f64,
        delivered_at: Instant,
    }

    pub(super) struct PortalPipeWireCapture {
        session: Option<Arc<PortalAccess>>,
        worker: PipeWireWorker,
        successful_recoveries: u64,
        last_recovery_ms: Option<u64>,
        recovery_started_at: Option<Instant>,
        frames_received_before_recovery: u64,
        buffer_errors_before_recovery: u64,
        empty_dequeues_before_recovery: u64,
        last_error_before_recovery: Option<String>,
    }

    struct PipeWireWorker {
        frames: Arc<LatestFrameQueue<PipeWireFrame>>,
        stop: Arc<AtomicBool>,
        worker: Option<JoinHandle<()>>,
        diagnostics: Arc<Mutex<PipeWireDiagnosticsState>>,
        node_id: u32,
    }

    #[derive(Clone)]
    struct PipeWireDiagnosticsState {
        stream_state: String,
        frames_received: u64,
        frames_per_second: f64,
        fps_window_started: Instant,
        fps_window_frames: u64,
        last_frame_at: Option<Instant>,
        buffer_errors: u64,
        empty_dequeues: u64,
        last_error: Option<String>,
    }

    impl PipeWireWorker {
        async fn start(remote: OwnedFd, node_id: u32) -> CaptureResult<Self> {
            let frames = Arc::new(LatestFrameQueue::<PipeWireFrame>::default());
            let worker_frames = Arc::clone(&frames);
            let diagnostics = Arc::new(Mutex::new(PipeWireDiagnosticsState {
                stream_state: "Unconnected".to_owned(),
                frames_received: 0,
                frames_per_second: 0.0,
                fps_window_started: Instant::now(),
                fps_window_frames: 0,
                last_frame_at: None,
                buffer_errors: 0,
                empty_dequeues: 0,
                last_error: None,
            }));
            let worker_diagnostics = Arc::clone(&diagnostics);
            let (started_tx, started_rx) = oneshot::channel();
            let stop = Arc::new(AtomicBool::new(false));
            let worker_stop = Arc::clone(&stop);
            let worker = thread::Builder::new()
                .name("jremote-pipewire-capture".to_owned())
                .spawn(move || {
                    run_pipewire(
                        remote,
                        node_id,
                        worker_frames,
                        worker_diagnostics,
                        worker_stop,
                        started_tx,
                    );
                })
                .map_err(|error| format!("No se pudo iniciar PipeWire: {error}"))?;

            match tokio::time::timeout(PORTAL_FIRST_FRAME_TIMEOUT, started_rx).await {
                Ok(Ok(Ok(()))) => Ok(Self {
                    frames,
                    stop,
                    worker: Some(worker),
                    diagnostics,
                    node_id,
                }),
                Ok(Ok(Err(error))) => {
                    stop_worker(stop, worker).await;
                    Err(error)
                }
                Ok(Err(error)) => {
                    stop_worker(stop, worker).await;
                    Err(format!(
                        "El worker PipeWire terminó al inicializarse: {error}"
                    ))
                }
                Err(_) => {
                    stop_worker(stop, worker).await;
                    Err("PipeWire agotó el tiempo al inicializar el stream.".to_owned())
                }
            }
        }

        async fn shutdown(&mut self) {
            if let Some(worker) = self.worker.take() {
                stop_worker(self.stop.clone(), worker).await;
            }
            self.frames.close();
        }

        fn diagnostics(&self) -> super::CaptureDiagnostics {
            let diagnostics = self
                .diagnostics
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone();
            super::CaptureDiagnostics {
                stream_state: Some(diagnostics.stream_state),
                node_id: Some(self.node_id),
                frames_received: diagnostics.frames_received,
                frames_per_second: diagnostics.frames_per_second,
                last_frame_age_ms: diagnostics
                    .last_frame_at
                    .map(|last| last.elapsed().as_millis().min(u128::from(u64::MAX)) as u64),
                buffer_errors: diagnostics.buffer_errors,
                empty_dequeues: diagnostics.empty_dequeues,
                last_error: diagnostics.last_error,
                ..Default::default()
            }
        }
    }

    async fn convert_pipewire_frame(frame: PipeWireFrame) -> CaptureResult<RgbaImage> {
        let PipeWireFrame {
            bytes,
            stride,
            format,
            buffer_type,
            sequence,
            queue_copy_ms,
            delivered_at,
        } = frame;
        let started = Instant::now();
        let converted =
            tokio::task::spawn_blocking(move || copy_video_frame(&bytes, stride, format))
                .await
                .map_err(|error| format!("Falló el worker de conversión de PipeWire: {error}"))?;
        let conversion_ms = started.elapsed().as_secs_f64() * 1000.0;
        let pipewire_to_rgba_ms = delivered_at.elapsed().as_secs_f64() * 1000.0;
        if sequence == 1 || sequence % 300 == 0 {
            info!(
                frame = sequence,
                buffer_type,
                queue_copy_ms,
                conversion_ms,
                pipewire_to_rgba_ms,
                "Métrica desde la entrega de PipeWire hasta la conversión RGBA."
            );
        }
        converted
    }

    impl PortalPipeWireCapture {
        pub(super) async fn initialize() -> CaptureResult<(Self, Option<RgbaImage>)> {
            let (portal_access, remote) = PortalAccess::start(true).await?;
            let remote = remote.ok_or_else(|| {
                "La sesión combinada no abrió el remote de PipeWire solicitado.".to_owned()
            })?;
            let worker = match PipeWireWorker::start(remote, portal_access.stream_id).await {
                Ok(worker) => worker,
                Err(error) => {
                    if let Err(close_error) = portal_access.close().await {
                        warn!(reason = %close_error, "No se pudo cerrar la sesión fallida del portal.");
                    }
                    return Err(error);
                }
            };
            let first_frame = match tokio::time::timeout(
                PORTAL_FIRST_FRAME_TIMEOUT,
                worker.frames.next(),
            )
            .await
            {
                Ok(Some(Ok(frame))) => match convert_pipewire_frame(frame).await {
                    Ok(frame) => Some(frame),
                    Err(error) => {
                        warn!(reason = %error, "PipeWire se conectó, pero el primer frame no pudo convertirse.");
                        None
                    }
                },
                Ok(Some(Err(error))) => {
                    warn!(reason = %error, "PipeWire se conectó, pero el stream ya informa un error.");
                    None
                }
                Ok(None) => {
                    warn!("PipeWire se conectó, pero el stream terminó antes del primer frame.");
                    None
                }
                Err(_) => {
                    warn!(
                        timeout_seconds = PORTAL_FIRST_FRAME_TIMEOUT.as_secs(),
                        "PipeWire se conectó, pero todavía no entrega frames; se mantendrá WebRTC y se reintentará."
                    );
                    None
                }
            };

            Ok((
                Self {
                    session: Some(Arc::clone(&portal_access)),
                    worker,
                    successful_recoveries: 0,
                    last_recovery_ms: None,
                    recovery_started_at: None,
                    frames_received_before_recovery: 0,
                    buffer_errors_before_recovery: 0,
                    empty_dequeues_before_recovery: 0,
                    last_error_before_recovery: None,
                },
                first_frame,
            ))
        }

        async fn recover_stream(&mut self) -> CaptureResult<bool> {
            let recovery_started_at = Instant::now();
            let session = self
                .session
                .as_ref()
                .ok_or_else(|| "La sesión de captura ya se cerró.".to_owned())?;
            if session.session_closed() {
                return Err("El portal cerró la sesión RemoteDesktop.".to_owned());
            }

            self.worker.shutdown().await;
            let screencast = Screencast::new()
                .await
                .map_err(|error| format!("No se pudo reconectar con ScreenCast: {error}"))?;
            let remote = screencast
                .open_pipe_wire_remote(&session.session)
                .await
                .map_err(|error| format!("No se pudo reabrir el remote PipeWire: {error}"))?;
            let worker = PipeWireWorker::start(remote, session.stream_id).await?;
            let previous_diagnostics = self.worker.diagnostics();
            self.frames_received_before_recovery = self
                .frames_received_before_recovery
                .saturating_add(previous_diagnostics.frames_received);
            self.buffer_errors_before_recovery = self
                .buffer_errors_before_recovery
                .saturating_add(previous_diagnostics.buffer_errors);
            self.empty_dequeues_before_recovery = self
                .empty_dequeues_before_recovery
                .saturating_add(previous_diagnostics.empty_dequeues);
            if previous_diagnostics.last_error.is_some() {
                self.last_error_before_recovery = previous_diagnostics.last_error;
            }
            self.worker = worker;
            self.successful_recoveries = self.successful_recoveries.saturating_add(1);
            self.recovery_started_at = Some(recovery_started_at);
            info!(
                stream_id = session.stream_id,
                successful_recoveries = self.successful_recoveries,
                "Se reabrió el stream PipeWire usando la sesión portal autorizada existente."
            );
            Ok(true)
        }
    }

    #[async_trait::async_trait]
    impl super::ScreenCapture for PortalPipeWireCapture {
        fn provider_name(&self) -> &'static str {
            "xdg-desktop-portal/pipewire"
        }

        fn portal_access(&self) -> Option<Arc<PortalAccess>> {
            self.session.as_ref().map(Arc::clone)
        }

        fn diagnostics(&self) -> super::CaptureDiagnostics {
            let mut diagnostics = self.worker.diagnostics();
            diagnostics.frames_received = diagnostics
                .frames_received
                .saturating_add(self.frames_received_before_recovery);
            diagnostics.successful_recoveries = self.successful_recoveries;
            diagnostics.last_recovery_ms = self.last_recovery_ms;
            diagnostics.buffer_errors = diagnostics
                .buffer_errors
                .saturating_add(self.buffer_errors_before_recovery);
            diagnostics.empty_dequeues = diagnostics
                .empty_dequeues
                .saturating_add(self.empty_dequeues_before_recovery);
            diagnostics.last_error = diagnostics
                .last_error
                .or_else(|| self.last_error_before_recovery.clone());
            diagnostics
        }

        async fn next_frame(&mut self) -> CaptureResult<RgbaImage> {
            match tokio::time::timeout(PIPEWIRE_FRAME_TIMEOUT, self.worker.frames.next()).await {
                Ok(Some(Ok(frame))) => {
                    if let Some(recovery_started_at) = self.recovery_started_at.take() {
                        self.last_recovery_ms = Some(
                            recovery_started_at
                                .elapsed()
                                .as_millis()
                                .min(u128::from(u64::MAX)) as u64,
                        );
                        info!(
                            successful_recoveries = self.successful_recoveries,
                            recovery_ms = self.last_recovery_ms,
                            "PipeWire volvió a entregar un frame después de la recuperación."
                        );
                    }
                    convert_pipewire_frame(frame).await
                }
                Ok(Some(Err(error))) => Err(error),
                Ok(None) => Err("El stream de captura PipeWire se desconectó.".to_owned()),
                Err(_) => {
                    let diagnostics = self.worker.diagnostics();
                    let portal_session_closed = self
                        .session
                        .as_ref()
                        .is_some_and(|session| session.session_closed());
                    Err(format!(
                        "PipeWire no entregó buffers durante {} segundos (estado_stream={}, nodo={}, frames={}, ultimo_frame_ms={:?}, errores_buffer={}, dequeue_vacio={}, ultimo_error={:?}, sesion_portal_cerrada={portal_session_closed}).",
                        PIPEWIRE_FRAME_TIMEOUT.as_secs(),
                        diagnostics.stream_state.as_deref().unwrap_or("unknown"),
                        self.worker.node_id,
                        diagnostics.frames_received,
                        diagnostics.last_frame_age_ms,
                        diagnostics.buffer_errors,
                        diagnostics.empty_dequeues,
                        diagnostics.last_error
                    ))
                }
            }
        }

        async fn recover(&mut self) -> CaptureResult<bool> {
            self.recover_stream().await
        }

        async fn shutdown(&mut self) {
            self.worker.shutdown().await;
            if let Some(session) = self.session.take()
                && let Err(error) = session.close().await
            {
                warn!(reason = %error, "No se pudo cerrar la sesión combinada del portal.");
            }
        }
    }

    async fn stop_worker(stop: Arc<AtomicBool>, worker: JoinHandle<()>) {
        stop.store(true, Ordering::Release);
        match tokio::task::spawn_blocking(move || worker.join()).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => warn!("El worker de captura PipeWire terminó en pánico."),
            Err(error) => warn!(reason = %error, "Falló el worker de cierre PipeWire."),
        }
    }

    fn run_pipewire(
        remote: OwnedFd,
        node_id: u32,
        frames: Arc<LatestFrameQueue<PipeWireFrame>>,
        diagnostics: Arc<Mutex<PipeWireDiagnosticsState>>,
        stop: Arc<AtomicBool>,
        started: oneshot::Sender<CaptureResult<()>>,
    ) {
        let mut started = Some(started);
        if let Err(error) = setup_pipewire(
            remote,
            node_id,
            Arc::clone(&frames),
            diagnostics,
            stop,
            &mut started,
        ) {
            if let Some(started) = started {
                let _ = started.send(Err(error.clone()));
            }
            frames.replace(Err(error));
        }
        frames.close();
    }

    fn setup_pipewire(
        remote: OwnedFd,
        node_id: u32,
        frames: Arc<LatestFrameQueue<PipeWireFrame>>,
        diagnostics: Arc<Mutex<PipeWireDiagnosticsState>>,
        stop: Arc<AtomicBool>,
        started: &mut Option<oneshot::Sender<CaptureResult<()>>>,
    ) -> CaptureResult<()> {
        pw::init();
        let mainloop = pw::main_loop::MainLoopRc::new(None)
            .map_err(|error| format!("No se pudo crear el loop PipeWire: {error}"))?;
        let context = pw::context::ContextRc::new(&mainloop, None)
            .map_err(|error| format!("No se pudo crear el contexto PipeWire: {error}"))?;
        let core = context.connect_fd_rc(remote, None).map_err(|error| {
            format!("No se pudo conectar al remote PipeWire del portal: {error}")
        })?;
        let stream = pw::stream::StreamRc::new(
            core,
            "jremote-screen-capture",
            properties! {
                *pw::keys::MEDIA_TYPE => "Video",
                *pw::keys::MEDIA_CATEGORY => "Capture",
                *pw::keys::MEDIA_ROLE => "Screen",
            },
        )
        .map_err(|error| format!("No se pudo crear el stream PipeWire: {error}"))?;

        let listener = stream
            .add_local_listener_with_user_data(PipeWireUserData {
                format: None,
                frames,
                diagnostics,
                stop: Arc::clone(&stop),
                frames_seen: 0,
                capture_started_at: Instant::now(),
                last_frame_at: None,
                queue_copy_ns_total: 0,
            })
            .state_changed(|_, user_data, old, new| {
                let state = format!("{new:?}");
                let mut diagnostics = user_data
                    .diagnostics
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                diagnostics.stream_state = state.clone();
                let frames_seen = diagnostics.frames_received;
                let last_frame_age_ms = diagnostics.last_frame_at.map(|last| {
                    last.elapsed().as_millis().min(u128::from(u64::MAX)) as u64
                });
                drop(diagnostics);
                info!(
                    previous_state = ?old,
                    stream_state = state,
                    frames_seen,
                    last_frame_age_ms,
                    "Cambió el estado del stream PipeWire."
                );
                if let pw::stream::StreamState::Error(error) = new {
                    user_data.stop.store(true, Ordering::Release);
                    warn!(
                        reason = %error,
                        frames_seen,
                        last_frame_age_ms,
                        "PipeWire reportó un estado de error."
                    );
                    record_buffer_error(
                        user_data,
                        format!("El stream PipeWire entró en error: {error}"),
                    );
                }
            })
            .param_changed(|_, user_data, id, param| {
                if id != spa::param::ParamType::Format.as_raw() {
                    return;
                }
                let Some(param) = param else {
                    return;
                };
                let mut format = spa::param::video::VideoInfoRaw::default();
                if let Err(error) = format.parse(param) {
                    record_buffer_error(
                        user_data,
                        format!("No se pudo interpretar el formato de vídeo PipeWire: {error}"),
                    );
                    return;
                }
                user_data.format = Some(format);
            })
            .process(|stream, user_data| {
                let Some(mut buffer) = stream.dequeue_buffer() else {
                    user_data
                        .diagnostics
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .empty_dequeues += 1;
                    return;
                };
                let Some(data) = buffer.datas_mut().first_mut() else {
                    record_buffer_error(user_data, "PipeWire entregó un buffer sin datos.".to_owned());
                    return;
                };
                let buffer_type = data.type_();
                let Some(format) = user_data.format else {
                    record_buffer_error(
                        user_data,
                        "PipeWire entregó un buffer antes de anunciar su formato.".to_owned(),
                    );
                    return;
                };
                let (offset, size, stride) = {
                    let chunk = data.chunk();
                    (
                        chunk.offset() as usize,
                        chunk.size() as usize,
                        chunk.stride(),
                    )
                };
                let Some(raw) = data.data() else {
                    record_buffer_error(
                        user_data,
                        format!(
                            "PipeWire no expuso memoria CPU-mapeable para el buffer {buffer_type:?}."
                        ),
                    );
                    return;
                };
                let Some(end) = offset.checked_add(size) else {
                    record_buffer_error(user_data, "El tamaño del buffer PipeWire desbordó.".to_owned());
                    return;
                };
                let Some(bytes) = raw.get(offset..end) else {
                    record_buffer_error(
                        user_data,
                        "El rango anunciado del buffer PipeWire no es válido.".to_owned(),
                    );
                    return;
                };
                let copy_started = Instant::now();
                let frame_bytes = bytes.to_vec();
                let queue_copy_ns = copy_started.elapsed().as_nanos().min(u64::MAX as u128) as u64;
                let delivered_at = Instant::now();
                let now = Instant::now();
                let frame_interval_ms = user_data
                    .last_frame_at
                    .replace(now)
                    .map(|previous| now.duration_since(previous).as_secs_f64() * 1000.0);
                user_data.frames_seen += 1;
                let sequence = user_data.frames_seen;
                {
                    let mut diagnostics = user_data
                        .diagnostics
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    diagnostics.frames_received = diagnostics.frames_received.saturating_add(1);
                    diagnostics.last_frame_at = Some(now);
                    diagnostics.fps_window_frames =
                        diagnostics.fps_window_frames.saturating_add(1);
                    let fps_window_elapsed = diagnostics.fps_window_started.elapsed();
                    if fps_window_elapsed >= Duration::from_secs(1) {
                        diagnostics.frames_per_second = diagnostics.fps_window_frames as f64
                            / fps_window_elapsed.as_secs_f64();
                        diagnostics.fps_window_frames = 0;
                        diagnostics.fps_window_started = now;
                    }
                }
                user_data.queue_copy_ns_total =
                    user_data.queue_copy_ns_total.saturating_add(queue_copy_ns);
                user_data.frames.replace(Ok(PipeWireFrame {
                    bytes: frame_bytes,
                    stride,
                    format,
                    buffer_type: format!("{buffer_type:?}"),
                    sequence,
                    queue_copy_ms: queue_copy_ns as f64 / 1_000_000.0,
                    delivered_at,
                }));
                if user_data.frames_seen == 1 || user_data.frames_seen % 300 == 0 {
                    info!(
                        frame = user_data.frames_seen,
                        capture_fps = (user_data.frames_seen > 1).then(|| {
                            (user_data.frames_seen - 1) as f64
                                / user_data.capture_started_at.elapsed().as_secs_f64()
                        }),
                        buffer_type = ?buffer_type,
                        format = ?format.format(),
                        width = format.size().width,
                        height = format.size().height,
                        stride,
                        frame_interval_ms,
                        queue_copy_ms = queue_copy_ns as f64 / 1_000_000.0,
                        queue_copy_ms_avg = user_data.queue_copy_ns_total as f64
                            / user_data.frames_seen as f64
                            / 1_000_000.0,
                        "Métrica de lectura y cola de buffers PipeWire."
                    );
                }
            })
            .register()
            .map_err(|error| format!("No se pudo registrar el stream PipeWire: {error}"))?;

        let format = spa::pod::object!(
            spa::utils::SpaTypes::ObjectParamFormat,
            spa::param::ParamType::EnumFormat,
            spa::pod::property!(
                spa::param::format::FormatProperties::MediaType,
                Id,
                spa::param::format::MediaType::Video
            ),
            spa::pod::property!(
                spa::param::format::FormatProperties::MediaSubtype,
                Id,
                spa::param::format::MediaSubtype::Raw
            ),
            spa::pod::property!(
                spa::param::format::FormatProperties::VideoFormat,
                Choice,
                Enum,
                Id,
                spa::param::video::VideoFormat::RGB,
                spa::param::video::VideoFormat::RGBA,
                spa::param::video::VideoFormat::RGBx,
                spa::param::video::VideoFormat::BGRx
            ),
            spa::pod::property!(
                spa::param::format::FormatProperties::VideoSize,
                Choice,
                Range,
                Rectangle,
                spa::utils::Rectangle {
                    width: 128,
                    height: 128,
                },
                spa::utils::Rectangle {
                    width: 1,
                    height: 1,
                },
                spa::utils::Rectangle {
                    width: PIPEWIRE_MAX_WIDTH,
                    height: PIPEWIRE_MAX_HEIGHT,
                }
            ),
            spa::pod::property!(
                spa::param::format::FormatProperties::VideoFramerate,
                Choice,
                Range,
                Fraction,
                spa::utils::Fraction { num: 24, denom: 1 },
                spa::utils::Fraction { num: 0, denom: 1 },
                spa::utils::Fraction {
                    num: 1000,
                    denom: 1
                }
            ),
        );
        let serialized = spa::pod::serialize::PodSerializer::serialize(
            std::io::Cursor::new(Vec::new()),
            &spa::pod::Value::Object(format),
        )
        .map_err(|error| format!("No se pudo serializar el formato PipeWire: {error}"))?
        .0
        .into_inner();
        let mut params = [spa::pod::Pod::from_bytes(&serialized)
            .ok_or_else(|| "El formato PipeWire serializado no es válido.".to_owned())?];
        stream
            .connect(
                spa::utils::Direction::Input,
                Some(node_id),
                pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS,
                &mut params,
            )
            .map_err(|error| format!("No se pudo conectar el stream de captura: {error}"))?;
        if let Some(started) = started.take() {
            let _ = started.send(Ok(()));
        }

        while !stop.load(Ordering::Acquire) {
            mainloop
                .loop_()
                .iterate(pw::loop_::Timeout::Finite(Duration::from_millis(100)));
        }
        drop(listener);
        Ok(())
    }

    struct PipeWireUserData {
        format: Option<spa::param::video::VideoInfoRaw>,
        frames: Arc<LatestFrameQueue<PipeWireFrame>>,
        diagnostics: Arc<Mutex<PipeWireDiagnosticsState>>,
        stop: Arc<AtomicBool>,
        frames_seen: u64,
        capture_started_at: Instant,
        last_frame_at: Option<Instant>,
        queue_copy_ns_total: u64,
    }

    fn record_buffer_error(user_data: &PipeWireUserData, error: String) {
        let mut diagnostics = user_data
            .diagnostics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        diagnostics.buffer_errors = diagnostics.buffer_errors.saturating_add(1);
        diagnostics.last_error = Some(error.clone());
        drop(diagnostics);
        user_data.frames.replace(Err(error));
    }

    fn copy_video_frame(
        bytes: &[u8],
        stride: i32,
        format: spa::param::video::VideoInfoRaw,
    ) -> CaptureResult<RgbaImage> {
        let size = format.size();
        let width = size.width;
        let height = size.height;
        if width > PIPEWIRE_MAX_WIDTH || height > PIPEWIRE_MAX_HEIGHT {
            return Err(
                "Las dimensiones del frame PipeWire superan el límite permitido.".to_owned(),
            );
        }
        let (pixel_size, red, green, blue, alpha) = match format.format() {
            spa::param::video::VideoFormat::RGB => (3, 0, 1, 2, None),
            spa::param::video::VideoFormat::RGBA => (4, 0, 1, 2, Some(3)),
            spa::param::video::VideoFormat::RGBx => (4, 0, 1, 2, None),
            spa::param::video::VideoFormat::BGRx => (4, 2, 1, 0, None),
            other => return Err(format!("Formato de vídeo PipeWire no soportado: {other:?}")),
        };
        let row_bytes = (width as usize)
            .checked_mul(pixel_size)
            .ok_or_else(|| "El ancho del frame PipeWire es inválido.".to_owned())?;
        let stride = usize::try_from(stride)
            .map_err(|_| "El stride del frame PipeWire es inválido.".to_owned())?;
        if width == 0 || height == 0 || stride < row_bytes {
            return Err(
                "Las dimensiones o el stride del frame PipeWire no son válidos.".to_owned(),
            );
        }
        let required = stride
            .checked_mul(height as usize - 1)
            .and_then(|last_row| last_row.checked_add(row_bytes))
            .ok_or_else(|| "El tamaño del frame PipeWire es inválido.".to_owned())?;
        if bytes.len() < required {
            return Err("El buffer PipeWire es más corto que el frame anunciado.".to_owned());
        }
        if format.format() == spa::param::video::VideoFormat::RGBA && stride == row_bytes {
            return RgbaImage::from_raw(width, height, bytes.to_vec())
                .ok_or_else(|| "No se pudo construir la imagen RGBA desde PipeWire.".to_owned());
        }

        let rgba_row_bytes = (width as usize)
            .checked_mul(4)
            .ok_or_else(|| "El ancho RGBA del frame PipeWire es inválido.".to_owned())?;
        let rgba_len = rgba_row_bytes
            .checked_mul(height as usize)
            .ok_or_else(|| "El tamaño del frame PipeWire es inválido.".to_owned())?;
        let mut rgba = Vec::new();
        rgba.try_reserve_exact(rgba_len)
            .map_err(|error| format!("No se pudo reservar el frame PipeWire: {error}"))?;
        rgba.resize(rgba_len, 0);
        for y in 0..height as usize {
            let source_row = &bytes[y * stride..y * stride + row_bytes];
            let target_row = &mut rgba[y * rgba_row_bytes..(y + 1) * rgba_row_bytes];
            for (source, target) in source_row
                .chunks_exact(pixel_size)
                .zip(target_row.chunks_exact_mut(4))
            {
                target[0] = source[red];
                target[1] = source[green];
                target[2] = source[blue];
                target[3] = alpha.map_or(255, |alpha| source[alpha]);
            }
        }
        RgbaImage::from_raw(width, height, rgba)
            .ok_or_else(|| "No se pudo construir la imagen RGBA desde PipeWire.".to_owned())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn converts_bgrx_pipewire_frames_and_honors_row_stride() {
            let mut format = spa::param::video::VideoInfoRaw::default();
            format.set_format(spa::param::video::VideoFormat::BGRx);
            format.set_size(spa::utils::Rectangle {
                width: 1,
                height: 2,
            });
            let bytes = [10, 20, 30, 0, 0, 0, 0, 0, 40, 50, 60, 0];

            let frame = copy_video_frame(&bytes, 8, format).expect("frame should convert");

            assert_eq!(frame.get_pixel(0, 0).0, [30, 20, 10, 255]);
            assert_eq!(frame.get_pixel(0, 1).0, [60, 50, 40, 255]);
        }

        #[test]
        fn converts_rgb_pipewire_frames_to_rgba() {
            let mut format = spa::param::video::VideoInfoRaw::default();
            format.set_format(spa::param::video::VideoFormat::RGB);
            format.set_size(spa::utils::Rectangle {
                width: 1,
                height: 1,
            });

            let frame =
                copy_video_frame(&[10, 20, 30], 3, format).expect("RGB frame should convert");

            assert_eq!(frame.get_pixel(0, 0).0, [10, 20, 30, 255]);
        }

        #[test]
        fn rejects_pipewire_frames_with_truncated_buffers() {
            let mut format = spa::param::video::VideoInfoRaw::default();
            format.set_format(spa::param::video::VideoFormat::RGBA);
            format.set_size(spa::utils::Rectangle {
                width: 2,
                height: 1,
            });

            let error = copy_video_frame(&[0; 7], 8, format)
                .expect_err("a short PipeWire buffer must fail");

            assert!(error.contains("más corto"));
        }
    }
}

#[cfg(target_os = "linux")]
use portal::PortalPipeWireCapture;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn latest_frame_queue_replaces_stale_frames() {
        let queue = LatestFrameQueue::default();
        queue.replace(Ok(RgbaImage::from_pixel(1, 1, image::Rgba([1, 0, 0, 255]))));
        queue.replace(Ok(RgbaImage::from_pixel(1, 1, image::Rgba([2, 0, 0, 255]))));

        let latest = queue
            .next()
            .await
            .expect("latest frame should be present")
            .expect("latest frame should be valid");

        assert_eq!(latest.get_pixel(0, 0).0, [2, 0, 0, 255]);
    }

    #[tokio::test]
    async fn closing_the_latest_frame_queue_wakes_waiting_consumers() {
        let queue = Arc::new(LatestFrameQueue::<RgbaImage>::default());
        let consumer = {
            let queue = Arc::clone(&queue);
            tokio::spawn(async move { queue.next().await })
        };
        tokio::task::yield_now().await;
        queue.close();

        assert!(
            tokio::time::timeout(Duration::from_secs(1), consumer)
                .await
                .expect("closing should wake the waiting consumer")
                .expect("consumer task should complete")
                .is_none()
        );
    }

    struct MockCapture(&'static str);

    #[async_trait]
    impl ScreenCapture for MockCapture {
        fn provider_name(&self) -> &'static str {
            self.0
        }

        async fn next_frame(&mut self) -> CaptureResult<RgbaImage> {
            Ok(RgbaImage::new(1, 1))
        }
    }

    struct RecoverableMockCapture {
        recoveries: Arc<AtomicUsize>,
    }

    #[async_trait]
    impl ScreenCapture for RecoverableMockCapture {
        fn provider_name(&self) -> &'static str {
            "xdg-desktop-portal/pipewire"
        }

        async fn next_frame(&mut self) -> CaptureResult<RgbaImage> {
            Ok(RgbaImage::new(1, 1))
        }

        async fn recover(&mut self) -> CaptureResult<bool> {
            self.recoveries.fetch_add(1, Ordering::SeqCst);
            Ok(true)
        }
    }

    #[test]
    fn jpeg_encoding_respects_the_frame_dimension_limit() {
        let frame = RgbaImage::from_pixel(2000, 1200, image::Rgba([32, 64, 96, 255]));
        let jpeg = encode_jpeg(frame).expect("frame should encode");
        let decoded = image::load_from_memory(&jpeg).expect("jpeg should decode");
        assert_eq!((decoded.width(), decoded.height()), (1500, 900));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn detects_wayland_from_session_type_or_display_socket() {
        assert!(is_wayland_session_values(Some("wayland"), None));
        assert!(is_wayland_session_values(
            None,
            Some(std::ffi::OsStr::new("wayland-0"))
        ));
        assert!(!is_wayland_session_values(Some("x11"), None));
    }

    #[tokio::test]
    async fn uses_xcap_without_attempting_the_portal_when_the_probe_succeeds() {
        let portal_attempts = AtomicUsize::new(0);
        let provider = select_capture_provider::<_, _>(
            Ok((
                Box::new(MockCapture("xcap")) as Box<dyn ScreenCapture>,
                Some(RgbaImage::new(1, 1)),
            )),
            || async {
                portal_attempts.fetch_add(1, Ordering::SeqCst);
                Err("portal should not run".to_owned())
            },
        )
        .await
        .expect("xcap probe should be selected");

        assert_eq!(provider.provider_name(), "xcap");
        assert_eq!(portal_attempts.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn falls_back_to_portal_after_the_xcap_probe_fails() {
        let provider = select_capture_provider(
            Err("missing Wayland screencopy protocol".to_owned()),
            || async {
                Ok((
                    Box::new(MockCapture("portal")) as Box<dyn ScreenCapture>,
                    Some(RgbaImage::new(1, 1)),
                ))
            },
        )
        .await
        .expect("portal should be selected after xcap fails");

        assert_eq!(provider.provider_name(), "portal");
    }

    #[tokio::test]
    async fn keeps_portal_capture_available_when_the_first_frame_is_delayed() {
        let mut provider = select_capture_provider(Err("XCap unavailable".to_owned()), || async {
            Ok((
                Box::new(MockCapture("portal")) as Box<dyn ScreenCapture>,
                None,
            ))
        })
        .await
        .expect("a running portal stream should not require an immediate frame");

        let frame = provider
            .next_frame()
            .await
            .expect("the stream should continue polling for a frame");
        assert_eq!((frame.width(), frame.height()), (1, 1));
    }

    #[tokio::test]
    async fn delegates_recovery_to_the_capture_provider() {
        let recoveries = Arc::new(AtomicUsize::new(0));
        let recovery_count = Arc::clone(&recoveries);
        let mut provider =
            select_capture_provider(Err("XCap unavailable".to_owned()), || async move {
                Ok((
                    Box::new(RecoverableMockCapture {
                        recoveries: recovery_count,
                    }) as Box<dyn ScreenCapture>,
                    None,
                ))
            })
            .await
            .expect("the portal provider should be selected");

        assert!(provider.recover().await.expect("recovery should succeed"));
        assert_eq!(recoveries.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn reports_both_provider_failures() {
        let error =
            match select_capture_provider(Err("xcap initialization failed".to_owned()), || async {
                Err("portal permission denied".to_owned())
            })
            .await
            {
                Ok(_) => panic!("both provider failures should return an error"),
                Err(error) => error,
            };

        assert!(error.contains("xcap initialization failed"));
        assert!(error.contains("portal permission denied"));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires approving Ubuntu's interactive screen-capture dialog"]
    async fn captures_a_frame_through_portal_and_pipewire() {
        let _ = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::INFO)
            .try_init();
        let mut capture = CaptureManager::initialize()
            .await
            .expect("capture provider should initialize");
        assert_eq!(capture.provider_name(), "xdg-desktop-portal/pipewire");

        let jpeg = capture
            .next_jpeg()
            .await
            .expect("a frame should be captured");
        assert!(image::load_from_memory(&jpeg).is_ok());

        capture.shutdown().await;
    }
}
