use base64::{engine::general_purpose::STANDARD, Engine};
use nine_rings_file_host::{local_files::LocalFiles, window_access::FileWindowAccess};
use tauri::Manager;

pub const MAX_PNG: usize = 16 * 1024 * 1024;

pub(crate) fn decode(data: &str) -> Result<Vec<u8>, String> {
    if data.len() > MAX_PNG.div_ceil(3) * 4 {
        return Err("截图超过 16 MiB".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "PNG 数据无效")?;
    validate_png(&bytes)?;
    Ok(bytes)
}

pub fn validate_png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_PNG {
        return Err("截图超过 16 MiB".into());
    }
    const LIMIT: usize = 128 * 1024 * 1024;
    let decoder =
        png::Decoder::new_with_limits(std::io::Cursor::new(bytes), png::Limits { bytes: LIMIT });
    let mut reader = decoder.read_info().map_err(|_| "无法读取 PNG 图片")?;
    let info = reader.info();
    if info.animation_control.is_some()
        || info.width as u64 * info.height as u64 > 32 * 1024 * 1024
        || reader.output_buffer_size().is_none_or(|len| len > LIMIT)
    {
        return Err("仅支持 3200 万像素以内的静态截图".into());
    }
    while reader.next_row().map_err(|_| "PNG 图片损坏")?.is_some() {}
    reader.finish().map_err(|_| "PNG 图片不完整".to_string())
}

#[tauri::command]
pub async fn workbench_create_png(
    window: tauri::WebviewWindow,
    root_id: String,
    parent: String,
    folder: Option<String>,
    name: String,
    data: String,
) -> Result<String, String> {
    if !window.state::<FileWindowAccess>().allows(window.label()) {
        return Err("此窗口无图片保存权限".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = decode(&data)?;
        window.state::<LocalFiles>().create_png(
            &window,
            &root_id,
            &parent,
            folder.as_deref(),
            &name,
            &bytes,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_complete_static_png() {
        let mut png = Vec::new();
        {
            let mut writer = png::Encoder::new(&mut png, 1, 1).write_header().unwrap();
            writer.write_image_data(&[42]).unwrap();
        }
        assert_eq!(decode(&STANDARD.encode(&png)).unwrap(), png);
        assert!(decode("not an image").is_err());
        assert!(validate_png(&png[..png.len() - 12]).is_err());
        assert!(validate_png(&[1, 2, 3]).is_err());
    }
}
