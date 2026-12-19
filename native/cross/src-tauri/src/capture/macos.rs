//! Request access in the responsible app before hiding either window. A
//! subprocess failure alone cannot distinguish an old signature from Escape.
use std::process::Command;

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

pub(super) async fn require_access(window: &tauri::WebviewWindow) -> Result<(), String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            // SAFETY: Both parameterless CoreGraphics APIs are available on the
            // deployment target (macOS 11+) and the prompt runs on the UI thread.
            let result = check_access(
                || unsafe { CGPreflightScreenCaptureAccess() },
                || unsafe {
                    CGRequestScreenCaptureAccess();
                },
            );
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
