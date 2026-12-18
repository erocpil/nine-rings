//! Read the visible desktop pixels, including negative monitor coordinates.
//! Region mode crops a transient preview in the requesting window.
use super::{Mode, MAX_PNG};
use std::ptr::null_mut;
use windows_sys::Win32::{Foundation::RECT, Graphics::Gdi::*, UI::WindowsAndMessaging::*};

pub(super) fn snapshot(
    mode: Mode,
    monitor: Option<tauri::Monitor>,
    cursor: bool,
) -> Result<Vec<u8>, String> {
    let mut rect = RECT::default();
    // SAFETY: all functions here return scalar metrics or initialize the supplied RECT.
    unsafe {
        if mode == Mode::Window {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() || GetWindowRect(hwnd, &mut rect) == 0 {
                return Err("无法取得前台窗口。".into());
            }
        } else if let Some(m) = monitor {
            rect.left = m.position().x;
            rect.top = m.position().y;
            rect.right = rect.left + m.size().width as i32;
            rect.bottom = rect.top + m.size().height as i32;
        } else {
            rect.left = GetSystemMetrics(SM_XVIRTUALSCREEN);
            rect.top = GetSystemMetrics(SM_YVIRTUALSCREEN);
            rect.right = rect.left + GetSystemMetrics(SM_CXVIRTUALSCREEN);
            rect.bottom = rect.top + GetSystemMetrics(SM_CYVIRTUALSCREEN);
        }
    }
    let w = rect.right.saturating_sub(rect.left);
    let h = rect.bottom.saturating_sub(rect.top);
    if w <= 0 || h <= 0 || i64::from(w) * i64::from(h) > 32 * 1024 * 1024 {
        return Err("屏幕尺寸无效或超过 3200 万像素。".into());
    }
    let mut pixels = vec![0u8; w as usize * h as usize * 4];
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = w;
    info.bmiHeader.biHeight = -h;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    // SAFETY: the bitmap is deselected before GetDIBits. Negative height produces
    // top-down rows of exactly w * 4 bytes. No native handles escape this block.
    let complete = unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("无法访问显示器。".into());
        }
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let mut lines = 0;
        if !memory.is_null() && !bitmap.is_null() {
            let old = SelectObject(memory, bitmap);
            if !old.is_null() {
                let copied = BitBlt(
                    memory,
                    0,
                    0,
                    w,
                    h,
                    screen,
                    rect.left,
                    rect.top,
                    SRCCOPY | CAPTUREBLT,
                );
                if cursor {
                    let mut info = CURSORINFO {
                        cbSize: size_of::<CURSORINFO>() as u32,
                        ..Default::default()
                    };
                    if GetCursorInfo(&mut info) != 0 && info.flags == CURSOR_SHOWING {
                        let mut icon = ICONINFO::default();
                        if GetIconInfo(info.hCursor, &mut icon) != 0 {
                            DrawIconEx(
                                memory,
                                info.ptScreenPos.x - rect.left - icon.xHotspot as i32,
                                info.ptScreenPos.y - rect.top - icon.yHotspot as i32,
                                info.hCursor,
                                0,
                                0,
                                0,
                                null_mut(),
                                DI_NORMAL,
                            );
                            for bitmap in [icon.hbmMask, icon.hbmColor] {
                                if !bitmap.is_null() {
                                    DeleteObject(bitmap);
                                }
                            }
                        }
                    }
                }
                SelectObject(memory, old);
                if copied != 0 {
                    lines = GetDIBits(
                        screen,
                        bitmap,
                        0,
                        h as u32,
                        pixels.as_mut_ptr().cast(),
                        &mut info,
                        DIB_RGB_COLORS,
                    );
                }
            }
        }
        if !memory.is_null() {
            DeleteDC(memory);
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        ReleaseDC(null_mut(), screen);
        lines == h
    };
    if !complete {
        return Err("无法读取屏幕像素。".into());
    }
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, w as u32, h as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer
            .write_image_data(&pixels)
            .map_err(|e| e.to_string())?;
        writer.finish().map_err(|e| e.to_string())?;
    }
    if bytes.len() > MAX_PNG {
        return Err("截屏超过 16 MiB，请选择较小的显示器或窗口。".into());
    }
    Ok(bytes)
}
