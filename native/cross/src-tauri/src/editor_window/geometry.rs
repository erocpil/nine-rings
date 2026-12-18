//! Window placement is best effort. Never perform native window queries
//! with the session registry locked (they can re-enter the event loop).
use super::*;

#[derive(Clone, Copy)]
struct Screen {
    origin: (i32, i32),
    work: (i32, i32),
    size: (u32, u32),
    scale: f64,
}

fn screen(monitor: &tauri::Monitor) -> Option<Screen> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    (scale.is_finite() && scale > 0. && area.size.width > 0 && area.size.height > 0).then(|| {
        Screen {
            origin: (monitor.position().x, monitor.position().y),
            work: (area.position.x, area.position.y),
            size: (area.size.width, area.size.height),
            scale,
        }
    })
}

fn capture(window: &tauri::WebviewWindow) -> Option<WindowFrame> {
    if window.is_fullscreen().ok()? || window.is_minimized().ok()? || window.is_maximized().ok()? {
        return None;
    }
    let display = screen(&window.current_monitor().ok()??)?;
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?.to_logical::<u32>(display.scale);
    let offset =
        |p: i32, base: i32| ((f64::from(p) - f64::from(base)) / display.scale).round() as i32;
    Some(WindowFrame {
        monitor: display.origin,
        offset: (offset(pos.x, display.work.0), offset(pos.y, display.work.1)),
        size: (size.width, size.height),
    })
}

pub(super) fn capture_all(app: &tauri::AppHandle) -> Vec<(String, WindowFrame)> {
    app.webview_windows()
        .into_iter()
        .filter(|(key, _)| key.starts_with("workbench-editor-"))
        .filter_map(|(key, window)| Some((key, capture(&window)?)))
        .collect()
}

fn placement(
    frame: &WindowFrame,
    screens: &[Screen],
    primary: Screen,
    chrome: (u32, u32),
) -> ((i32, i32), (u32, u32)) {
    let display = screens
        .iter()
        .find(|item| item.origin == frame.monitor)
        .copied()
        .unwrap_or(primary);
    let axis = |base: i32, span: u32, offset: i32, size: u32, minimum: u32, trim: u32| {
        let available = ((span as f64 / display.scale).floor() as u32).saturating_sub(trim);
        let size = size.clamp(minimum, available.max(minimum));
        let origin = offset.max(0) as u32;
        let visible = origin.min(available.saturating_sub(size));
        let position = (base as f64 + (visible as f64 * display.scale).round()) as i32;
        (position, size)
    };
    let (x, w) = axis(
        display.work.0,
        display.size.0,
        frame.offset.0,
        frame.size.0,
        600,
        chrome.0,
    );
    let (y, h) = axis(
        display.work.1,
        display.size.1,
        frame.offset.1,
        frame.size.1,
        400,
        chrome.1,
    );
    ((x, y), (w, h))
}

pub(super) fn apply(window: &tauri::WebviewWindow, frame: &WindowFrame) -> Option<()> {
    let screens = window
        .available_monitors()
        .ok()?
        .iter()
        .filter_map(screen)
        .collect::<Vec<_>>();
    let fallback = window
        .primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .and_then(screen)
        .or_else(|| screens.first().copied())?;
    let scale = window.scale_factor().ok()?;
    let outer = window.outer_size().ok()?.to_logical::<u32>(scale);
    let inner = window.inner_size().ok()?.to_logical::<u32>(scale);
    let chrome = (
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    let ((x, y), (w, h)) = placement(frame, &screens, fallback, chrome);
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .ok()?;
    window.set_size(tauri::LogicalSize::new(w, h)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn placement_adapts_to_negative_origins_scale_changes_and_removed_monitors() {
        let primary = Screen {
            origin: (0, 0),
            work: (0, 50),
            size: (1920, 1030),
            scale: 1.,
        };
        let left = Screen {
            origin: (-3000, 0),
            work: (-2960, 40),
            size: (2960, 1960),
            scale: 2.,
        };
        let mut frame = WindowFrame {
            monitor: left.origin,
            offset: (30, 50),
            size: (900, 700),
        };
        assert_eq!(
            placement(&frame, &[primary, left], primary, (0, 28)),
            ((-2900, 140), (900, 700))
        );
        assert_eq!(
            placement(&frame, &[primary], primary, (0, 28)),
            ((30, 100), (900, 700))
        );
        frame.offset = (i32::MAX, i32::MIN);
        frame.size = (0, u32::MAX);
        assert_eq!(
            placement(&frame, &[left], primary, (0, 28)),
            ((-1200, 40), (600, 952))
        );
        let tiny = Screen {
            size: (400, 300),
            ..primary
        };
        assert_eq!(placement(&frame, &[], tiny, (0, 28)), ((0, 50), (600, 400)));
    }
}
