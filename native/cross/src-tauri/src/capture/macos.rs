//! Request access in the responsible app before hiding either window. A
//! subprocess failure alone cannot distinguish an old signature from Escape.
use super::Mode;
use crate::pictures::{validate_png, MAX_PNG};
use std::{
    ffi::{c_char, c_void, CString},
    process::Command,
};

type Frame = Result<Vec<u8>, String>;
type Reply = tokio::sync::oneshot::Sender<Frame>;

extern "C" {
    fn cross_capture_chrome(window: *mut c_void, toolbar: i32, region: i32);
    fn cross_picker_available() -> i32;
    fn cross_cancel_picker(label: *const c_char);
    fn cross_pick_frame(
        label: *const c_char,
        target: i32,
        cursor: i32,
        context: *mut c_void,
        reply: extern "C" fn(*mut c_void, i32, *const u8, usize),
    );
}

pub(super) fn style_panel(panel: &tauri::WebviewWindow, toolbar: bool, region: bool) {
    if let Ok(window) = panel.ns_window() {
        // SAFETY: run_on_main_thread provides an AppKit autorelease pool.
        // The borrowed NSWindow stays on that thread for this synchronous call.
        unsafe { cross_capture_chrome(window, toolbar.into(), region.into()) };
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Access {
    Direct,
    Picker,
}

fn route(granted: bool, picker: bool, quick_region: bool) -> Result<Access, String> {
    if granted {
        return Ok(Access::Direct);
    }
    if !picker {
        return Err("CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED".into());
    }
    // A native interactive region returns a crop. A picker returns a display.
    // Never let an old caller mistake a whole display for the approved crop.
    if quick_region {
        return Err("CROSS_SCREEN_PICKER_NEEDS_CROP".into());
    }
    Ok(Access::Picker)
}

fn frame(status: i32, bytes: &[u8]) -> Frame {
    match status {
        0 if !bytes.is_empty() => Ok(bytes.to_vec()),
        1 => Err("CROSS_SCREEN_PICKER_CANCELLED".into()),
        3 => Err("所选内容超过 3200 万像素，请选择较小的窗口。".into()),
        4 => Err("等待系统选择超时，请重新截屏。".into()),
        2 => Err("CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED".into()),
        5 => Err("系统无法开始截屏，请重新选择屏幕或窗口。".into()),
        6 => Err("未能将截图转换为 PNG，请重试。".into()),
        7 => Err("等待画面超时，请确认所选窗口可见后重试。".into()),
        8 => Err("未找到可选的窗口，请让窗口在共享屏幕上可见，或改用区域截屏。".into()),
        9 => Err("选窗面板未获得焦点，已退出。请重试，或关闭「冻结选窗」使用系统单窗。".into()),
        _ => Err("系统没有返回有效截图，请重试。".into()),
    }
}

extern "C" fn finish(context: *mut c_void, status: i32, data: *const u8, len: usize) {
    // SAFETY: picker.m serializes completion on main and consumes each context
    // exactly once. NSData retains its bytes until this callback returns.
    let reply = unsafe { Box::from_raw(context.cast::<Reply>()) };
    let result = if len > MAX_PNG {
        Err("截图超过 16 MiB".into())
    } else if data.is_null() {
        frame(status, &[])
    } else {
        frame(status, unsafe { std::slice::from_raw_parts(data, len) })
    };
    let _ = reply.send(result);
}

pub(super) fn cancel_picker(app: &tauri::AppHandle, label: &str) {
    if let Ok(label) = CString::new(label) {
        let _ = app.run_on_main_thread(move || {
            // SAFETY: the string lives through this synchronous main-thread call.
            unsafe { cross_cancel_picker(label.as_ptr()) };
        });
    }
}

// Keep in sync with CrossPickerTarget in picker.m. A partial selection must
// never fall back to a display if the caller picked an unsupported mode.
fn picker_target(mode: Mode) -> Result<i32, String> {
    match mode {
        Mode::Full => Ok(0),
        Mode::Window => Ok(1),
        Mode::FrozenWindow => Ok(2),
        Mode::Region | Mode::Flameshot => Err("无效的系统截屏方式。".into()),
    }
}

pub(super) async fn pick(window: &tauri::WebviewWindow, mode: Mode, cursor: bool) -> Frame {
    let target = picker_target(mode)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Frame>();
    let label = CString::new(window.label()).map_err(|e| e.to_string())?;
    window
        .run_on_main_thread(move || {
            // SAFETY: called only on the UI thread, after the OS availability check.
            unsafe {
                cross_pick_frame(
                    label.as_ptr(),
                    target,
                    cursor.into(),
                    Box::into_raw(Box::new(tx)).cast(),
                    finish,
                )
            }
        })
        .map_err(|e| e.to_string())?;
    let bytes = rx.await.map_err(|_| "系统选择已结束".to_owned())??;
    tauri::async_runtime::spawn_blocking(move || {
        validate_png(&bytes)?;
        Ok(bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

fn check_access(preflight: impl Fn() -> bool, request: impl FnOnce()) -> Result<(), String> {
    if preflight() {
        return Ok(());
    }
    request();
    // Never capture the system prompt or the Settings window on return.
    if preflight() {
        Err("权限已生效，请返回目标画面后再次截屏。".into())
    } else {
        Err("CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED".into())
    }
}

pub(super) async fn access(
    window: &tauri::WebviewWindow,
    quick_region: bool,
) -> Result<Access, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            // SAFETY: these APIs take no arguments and run on the UI thread.
            let preflight = || unsafe { CGPreflightScreenCaptureAccess() };
            let result = if unsafe { cross_picker_available() } != 0 {
                route(preflight(), true, quick_region)
            } else {
                check_access(preflight, || unsafe {
                    CGRequestScreenCaptureAccess();
                })
                .map(|()| Access::Direct)
            };
            let _ = send.send(result);
        })
        .map_err(|e| e.to_string())?;
    receive.await.map_err(|_| "截屏权限检查中断。")?
}

pub(super) async fn open_settings() -> Result<(), String> {
    // No URL, command or bundle identifier is accepted from the webview.
    let status = tauri::async_runtime::spawn_blocking(|| {
        Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .status()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("无法打开系统设置。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn picker_never_broadens_a_region_or_uses_a_cancelled_frame() {
        assert_eq!(route(true, true, true), Ok(Access::Direct));
        assert_eq!(route(false, true, false), Ok(Access::Picker));
        assert_eq!(
            route(false, true, true).unwrap_err(),
            "CROSS_SCREEN_PICKER_NEEDS_CROP"
        );
        assert!(route(false, false, false).is_err());
        assert_eq!(
            frame(1, b"bad").unwrap_err(),
            "CROSS_SCREEN_PICKER_CANCELLED"
        );
        assert_eq!(
            frame(2, &[]).unwrap_err(),
            "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED"
        );
        for code in [0, 3, 4, 5, 6, 7, 8, 9] {
            assert_ne!(
                frame(code, &[]).unwrap_err(),
                "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED"
            );
        }
        assert_eq!(frame(0, b"ok").unwrap(), b"ok");
    }

    #[test]
    fn window_selection_requires_an_explicit_display_crop_request() {
        for (name, target) in [("full", 0), ("window", 1), ("frozenWindow", 2)] {
            let mode = serde_json::from_value::<Mode>(serde_json::json!(name)).unwrap();
            assert_eq!(picker_target(mode), Ok(target));
        }
        assert!(picker_target(Mode::Region).is_err());
        assert!(picker_target(Mode::Flameshot).is_err());
        assert!(frame(8, b"uncropped display")
            .unwrap_err()
            .contains("未找到可选的窗口"));
    }

    #[test]
    fn existing_permission_does_not_prompt() {
        assert_eq!(
            check_access(|| true, || panic!("unexpected request")),
            Ok(())
        );
    }

    #[test]
    fn missing_or_stale_access_never_starts_a_capture() {
        let requests = Cell::new(0);
        let result = check_access(|| false, || requests.set(requests.get() + 1));
        assert_eq!(requests.get(), 1);
        assert_eq!(result.unwrap_err(), "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED");
    }

    #[test]
    fn grant_takes_effect_on_the_next_user_action() {
        let allowed = Cell::new(false);
        let check = || allowed.get();
        assert!(check_access(check, || allowed.set(true))
            .unwrap_err()
            .contains("再次截屏"));
        assert!(check_access(check, || panic!("already granted")).is_ok());
    }
}
