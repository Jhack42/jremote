use image::RgbaImage;

use super::{CaptureManager, CaptureResult, initialize_xcap_capture};

pub(super) async fn initialize() -> CaptureResult<CaptureManager> {
    let (provider, first_frame) = initialize_xcap_capture().await?;
    Ok(CaptureManager {
        provider,
        first_frame,
    })
}

#[cfg(target_os = "windows")]
pub(super) fn draw_windows_cursor(
    frame: &mut RgbaImage,
    monitor_x: i32,
    monitor_y: i32,
) -> CaptureResult<bool> {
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
        return Ok(false);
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
    Ok(true)
}
