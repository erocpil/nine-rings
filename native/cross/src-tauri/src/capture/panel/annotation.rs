//! The capture window is borderless and non-resizable. Fit it to the current
//! desktop work area without changing Spaces or the display used for capture.
use super::{err, session, Studio};
use tauri::{LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalRect, WebviewWindow};

type Rect = PhysicalRect<i32, u32>;

#[derive(Clone, Copy)]
pub(super) struct Frame {
    offset: LogicalPosition<f64>,
    size: LogicalSize<f64>,
}

impl Frame {
    fn remember(frame: Rect, work: Rect, scale: f64) -> Self {
        let offset = |p: i32, base: i32| (f64::from(p) - f64::from(base)) / scale;
        Self {
            offset: LogicalPosition::new(
                offset(frame.position.x, work.position.x),
                offset(frame.position.y, work.position.y),
            ),
            size: frame.size.to_logical(scale),
        }
    }

    fn restore(self, work: Rect, scale: f64) -> Rect {
        let mut size = self.size.to_physical::<u32>(scale);
        size.width = size.width.min(work.size.width);
        size.height = size.height.min(work.size.height);
        let offset = self.offset.to_physical::<i32>(scale);
        let axis = |start: i32, delta: i32, available: u32| {
            start.saturating_add(delta.clamp(0, available as i32))
        };
        Rect {
            size,
            position: PhysicalPosition::new(
                axis(work.position.x, offset.x, work.size.width - size.width),
                axis(work.position.y, offset.y, work.size.height - size.height),
            ),
        }
    }
}

pub(super) fn resize(window: &WebviewWindow, maximize: bool) -> Result<(), String> {
    let saved = session(window, |s| s.edit_restore)?;
    if maximize == saved.is_some() {
        return Ok(());
    }
    // Native window queries may re-enter the event loop. Never hold Studio's
    // lock across them, and only publish the new state after both setters.
    let monitor = window
        .current_monitor()
        .map_err(err)?
        .ok_or("无法定位标注窗口所在的显示器")?;
    let work = *monitor.work_area();
    let scale = monitor.scale_factor();
    if work.size.width == 0 || work.size.height == 0 || !scale.is_finite() || scale <= 0. {
        return Err("无法获取可用桌面范围".into());
    }
    let before = Rect {
        position: window.outer_position().map_err(err)?,
        size: window.inner_size().map_err(err)?,
    };
    let target = saved.map_or(work, |frame| frame.restore(work, scale));
    window.set_size(target.size).map_err(err)?;
    if let Err(error) = window.set_position(target.position) {
        let _ = window.set_size(before.size);
        let _ = window.set_position(before.position);
        return Err(err(error));
    }
    let state = window.state::<Studio>();
    let mut lock = state.current.lock().map_err(err)?;
    let s = lock
        .as_mut()
        .filter(|s| s.label == window.label())
        .ok_or("截屏会话已结束")?;
    s.edit_restore = maximize.then(|| Frame::remember(before, work, scale));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
        Rect {
            position: PhysicalPosition::new(x, y),
            size: tauri::PhysicalSize::new(w, h),
        }
    }

    #[test]
    fn dragged_frame_round_trips_on_a_negative_origin_display() {
        let work = rect(-3456, 76, 3456, 2034);
        let old = rect(-3239, 203, 2280, 1600);
        let saved = Frame::remember(old, work, 2.);
        let restored = saved.restore(work, 2.);
        assert_eq!(restored.position, old.position);
        assert_eq!(restored.size, old.size);
    }

    #[test]
    fn restoring_after_display_changes_respects_scale_dock_and_available_size() {
        let old = rect(202, 132, 2280, 1600);
        let saved = Frame::remember(old, rect(0, 60, 3200, 1900), 2.);
        let restored = saved.restore(rect(-1600, -900, 1600, 900), 1.);
        assert_eq!(restored.position, PhysicalPosition::new(-1499, -864));
        assert_eq!(restored.size, tauri::PhysicalSize::new(1140, 800));
        let smaller = saved.restore(rect(76, 25, 1180, 735), 1.);
        assert_eq!(smaller.position, PhysicalPosition::new(116, 25));
        assert_eq!(smaller.size, tauri::PhysicalSize::new(1140, 735));
        let partial = Frame::remember(rect(-320, 0, 1100, 800), rect(0, 40, 1800, 900), 1.);
        let clamped = partial.restore(rect(0, 30, 990, 840), 1.);
        assert_eq!(clamped.position, PhysicalPosition::new(0, 30));
        assert_eq!(clamped.size, tauri::PhysicalSize::new(990, 800));
    }
}
