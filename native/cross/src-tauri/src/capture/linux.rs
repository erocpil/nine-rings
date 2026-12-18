use super::{Mode, MAX_PNG};
use ashpd::desktop::screenshot::{AvailableTargets as Targets, Screenshot, ScreenshotProxy};
use std::io::Read;
use x11rb::{
    connection::Connection,
    protocol::xproto::{ConnectionExt, ImageFormat, ImageOrder},
};

pub async fn snapshot(mode: Mode, screen: Option<tauri::Monitor>) -> Result<Vec<u8>, String> {
    if std::env::var_os("WAYLAND_DISPLAY").is_none() && std::env::var_os("DISPLAY").is_some() {
        return tauri::async_runtime::spawn_blocking(move || {
            x11(mode, screen).map_err(|e| format!("X11 截屏失败：{e}"))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let mut request = Screenshot::request().modal(true);
    let proxy = ScreenshotProxy::new()
        .await
        .map_err(|e| format!("桌面截屏服务不可用：{e}"))?;
    let want = if mode == Mode::Window {
        Targets::WINDOW
    } else {
        Targets::SCREEN
    };
    if proxy
        .available_targets()
        .await
        .is_ok_and(|caps| caps.contains(want))
    {
        request = request.target(want);
    } else {
        request = request.interactive(true);
    }
    let response = request
        .send()
        .await
        .and_then(|r| r.response())
        .map_err(|e| format!("桌面截屏已取消或未授权：{e}"))?;
    let uri = tauri::Url::parse(response.uri().as_str()).map_err(|e| e.to_string())?;
    let path = uri.to_file_path().map_err(|_| "桌面未返回本地图片")?;
    let mut bytes = vec![];
    std::fs::File::open(path)
        .and_then(|f| f.take(MAX_PNG as u64 + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    crate::pictures::validate_png(&bytes)?;
    Ok(bytes)
}

// X11 root pixels are server-native ZPixmap. Reject unsupported visuals
// instead of treating a packed or paletted display as BGRA.
fn x11(mode: Mode, screen: Option<tauri::Monitor>) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let (conn, n) = x11rb::connect(None)?;
    let setup = conn.setup();
    let root = &setup.roots[n];
    let (x, y, w, h) = if mode == Mode::Window {
        let child = conn.query_pointer(root.root)?.reply()?.child;
        if child == 0 {
            return Err("请将指针移入目标窗口".into());
        }
        let rect = conn.get_geometry(child)?.reply()?;
        (rect.x, rect.y, rect.width, rect.height)
    } else if let Some(m) = screen {
        (
            m.position().x.try_into()?,
            m.position().y.try_into()?,
            m.size().width.try_into()?,
            m.size().height.try_into()?,
        )
    } else {
        (0, 0, root.width_in_pixels, root.height_in_pixels)
    };
    if w == 0 || h == 0 || w as usize * h as usize > 32 * 1024 * 1024 {
        return Err("屏幕尺寸超限".into());
    }
    let format = setup
        .pixmap_formats
        .iter()
        .find(|f| f.depth == root.root_depth)
        .ok_or("未知屏幕格式")?;
    let visual = root
        .allowed_depths
        .iter()
        .flat_map(|d| &d.visuals)
        .find(|v| v.visual_id == root.root_visual)
        .ok_or("未知屏幕颜色")?;
    if format.bits_per_pixel != 32
        || setup.image_byte_order != ImageOrder::LSB_FIRST
        || (visual.red_mask, visual.green_mask, visual.blue_mask) != (0xff0000, 0xff00, 0xff)
    {
        return Err("不支持此屏幕颜色格式".into());
    }
    let mut data = conn
        .get_image(ImageFormat::Z_PIXMAP, root.root, x, y, w, h, u32::MAX)?
        .reply()?
        .data;
    for p in data.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
        p[3] = 255;
    }
    let mut out = vec![];
    image::ImageEncoder::write_image(
        image::codecs::png::PngEncoder::new(&mut out),
        &data,
        w.into(),
        h.into(),
        image::ExtendedColorType::Rgba8,
    )?;
    crate::pictures::validate_png(&out)?;
    Ok(out)
}
