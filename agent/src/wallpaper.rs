use std::{
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

use image::{ImageReader, Limits, codecs::jpeg::JpegEncoder};

const MAX_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_WALLPAPER_BYTES: usize = 192 * 1024;
const MAX_WIDTH: u32 = 480;
const MAX_HEIGHT: u32 = 270;
const MAX_DECODE_BYTES: u64 = 64 * 1024 * 1024;

pub fn local_wallpaper() -> Option<Vec<u8>> {
    let path = local_wallpaper_path()?;
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_SOURCE_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    make_thumbnail(&bytes).ok()
}

pub fn store_for_device(device_id: &str, jpeg: &[u8]) -> Result<(), String> {
    if !is_device_id(device_id) {
        return Err("El identificador del equipo no es válido.".to_owned());
    }
    let thumbnail = make_thumbnail(jpeg)?;
    let directory = crate::config::user_config_dir()
        .map_err(|error| error.to_string())?
        .join("wallpapers");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("No se pudo crear el directorio de fondos: {error}"))?;
    set_private_directory_permissions(&directory)?;

    let target = directory.join(format!("{device_id}.jpg"));
    let temporary = directory.join(format!(".{device_id}-{}.tmp", std::process::id()));
    fs::write(&temporary, &thumbnail)
        .map_err(|error| format!("No se pudo escribir el fondo temporal: {error}"))?;
    set_private_file_permissions(&temporary)?;
    #[cfg(windows)]
    if target.exists() {
        fs::remove_file(&target)
            .map_err(|error| format!("No se pudo reemplazar el fondo guardado: {error}"))?;
    }
    if let Err(error) = fs::rename(&temporary, &target) {
        let _ = fs::remove_file(&temporary);
        return Err(format!("No se pudo guardar el fondo del equipo: {error}"));
    }
    set_private_file_permissions(&target)?;
    Ok(())
}

pub fn load_for_device(device_id: &str) -> Result<Option<Vec<u8>>, String> {
    if !is_device_id(device_id) {
        return Err("El identificador del equipo no es válido.".to_owned());
    }
    let path = crate::config::user_config_dir()
        .map_err(|error| error.to_string())?
        .join("wallpapers")
        .join(format!("{device_id}.jpg"));
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("No se pudo leer el fondo guardado: {error}")),
    };
    let metadata = file
        .metadata()
        .map_err(|error| format!("No se pudo consultar el fondo guardado: {error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_WALLPAPER_BYTES as u64 {
        return Err("El fondo guardado supera el tamaño permitido.".to_owned());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.read_to_end(&mut bytes)
        .map_err(|error| format!("No se pudo leer el fondo guardado: {error}"))?;
    if !is_jpeg(&bytes) {
        return Err("El fondo guardado no es una imagen JPEG válida.".to_owned());
    }
    Ok(Some(bytes))
}

pub fn is_device_id(value: &str) -> bool {
    (value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        }))
        || (value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn make_thumbnail(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.is_empty() || bytes.len() > MAX_SOURCE_BYTES as usize {
        return Err("La imagen de fondo supera el tamaño permitido.".to_owned());
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|error| format!("No se pudo identificar la imagen de fondo: {error}"))?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(12_000);
    limits.max_image_height = Some(12_000);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|error| format!("No se pudo decodificar la imagen de fondo: {error}"))?;
    let thumbnail = image.thumbnail(MAX_WIDTH, MAX_HEIGHT);
    let mut output = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut output, 78)
        .encode_image(&thumbnail)
        .map_err(|error| format!("No se pudo convertir la imagen de fondo: {error}"))?;
    let jpeg = output.into_inner();
    if jpeg.len() > MAX_WALLPAPER_BYTES {
        return Err("La miniatura de fondo supera el tamaño permitido.".to_owned());
    }
    Ok(jpeg)
}

fn is_jpeg(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[..3] == [0xff, 0xd8, 0xff]
}

#[cfg(target_os = "linux")]
fn local_wallpaper_path() -> Option<PathBuf> {
    for (schema, key) in [
        ("org.gnome.desktop.background", "picture-uri"),
        ("org.gnome.desktop.background", "picture-uri-dark"),
        ("org.cinnamon.desktop.background", "picture-uri"),
        ("org.mate.background", "picture-filename"),
    ] {
        let Ok(output) = std::process::Command::new("gsettings")
            .args(["get", schema, key])
            .output()
        else {
            continue;
        };
        if output.status.success()
            && let Some(path) =
                wallpaper_path_from_reference(&String::from_utf8_lossy(&output.stdout))
            && path.is_file()
        {
            return Some(path);
        }
    }

    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let kde_config = home.join(".config/plasma-org.kde.plasma-appletsrc");
    if let Ok(contents) = fs::read_to_string(kde_config)
        && let Some(path) = contents.lines().find_map(|line| {
            line.trim()
                .strip_prefix("Image=")
                .and_then(wallpaper_path_from_reference)
        })
        && path.is_file()
    {
        return Some(path);
    }

    if let Ok(output) = std::process::Command::new("xfconf-query")
        .args(["-c", "xfce4-desktop", "-l", "-v"])
        .output()
        && output.status.success()
        && let Some(path) = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter(|line| line.contains("last-image"))
            .find_map(|line| {
                line.split_once(':')
                    .and_then(|(_, value)| wallpaper_path_from_reference(value))
            })
        && path.is_file()
    {
        return Some(path);
    }

    for config in [
        home.join(".config/pcmanfm-qt/lxqt/settings.conf"),
        home.join(".config/pcmanfm/lxqt/settings.conf"),
    ] {
        if let Ok(contents) = fs::read_to_string(config)
            && let Some(path) = contents.lines().find_map(|line| {
                line.trim()
                    .strip_prefix("Wallpaper=")
                    .and_then(wallpaper_path_from_reference)
            })
            && path.is_file()
        {
            return Some(path);
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn local_wallpaper_path() -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SPI_GETDESKWALLPAPER, SystemParametersInfoW,
    };

    let mut buffer = [0_u16; 32_768];
    let success = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buffer.len() as u32,
            buffer.as_mut_ptr().cast(),
            0,
        )
    };
    if success == 0 {
        return None;
    }
    let length = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    (length > 0).then(|| PathBuf::from(OsString::from_wide(&buffer[..length])))
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn local_wallpaper_path() -> Option<PathBuf> {
    None
}

#[cfg(target_os = "linux")]
fn wallpaper_path_from_reference(value: &str) -> Option<PathBuf> {
    let value = value.trim().trim_matches(['\'', '"']);
    if value.starts_with("file://") {
        return url::Url::parse(value).ok()?.to_file_path().ok();
    }
    Path::new(value).is_absolute().then(|| PathBuf::from(value))
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .map_err(|error| format!("No se pudieron limitar permisos del directorio: {error}"))
}

#[cfg(not(unix))]
fn set_private_directory_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|error| format!("No se pudieron limitar permisos del archivo: {error}"))
}

#[cfg(not(unix))]
fn set_private_file_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{is_device_id, wallpaper_path_from_reference};

    #[test]
    fn accepts_backend_ids_and_rejects_path_traversal() {
        assert!(is_device_id("12345678-1234-1234-1234-123456789abc"));
        assert!(is_device_id(&"a".repeat(64)));
        assert!(!is_device_id("../wallpaper"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn parses_local_paths_and_file_uris() {
        assert_eq!(
            wallpaper_path_from_reference("'/tmp/desktop wallpaper.png'").as_deref(),
            Some(Path::new("/tmp/desktop wallpaper.png"))
        );
        assert_eq!(
            wallpaper_path_from_reference("'file:///tmp/wallpaper%20image.png'").as_deref(),
            Some(Path::new("/tmp/wallpaper image.png"))
        );
    }
}
