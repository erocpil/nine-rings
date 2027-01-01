//! Cross Capture is a separate Launch Services application. It owns the key,
//! the picker and its clipboard. Cross never sends it an image or a file path.
use super::Studio;
use crate::capture;
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Emitter, Manager};

const CAPTURE_ID: &str = "com.ninerings.cross.capture";
const CROSS_ID: &str = "com.ninerings.fileworkbench";
const KEY: &str = super::SHORTCUT_FILES[0];
const QUICK: &str = super::SHORTCUT_FILES[1];

extern "C" {
    fn cross_capture_running() -> i32;
}

pub(super) fn bundled() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    let app = executable
        .parent()?
        .parent()?
        .join("Helpers/Cross Capture.app");
    app.join("Contents/MacOS/cross-capture")
        .is_file()
        .then_some(app)
}

pub(super) fn launch(background: bool) -> Result<(), String> {
    let app = bundled().ok_or("找不到 Cross Capture")?;
    let mut command = Command::new("/usr/bin/open");
    if background {
        command.arg("-g");
    }
    command.arg(app);
    if background {
        command.args(["--args", "--background"]);
    }
    if command.status().map_err(super::err)?.success() {
        Ok(())
    } else {
        Err("无法启动 Cross Capture".into())
    }
}

// A saved empty preference intentionally disables migration of the legacy key.
fn preferred_key(data: &Path) -> Option<String> {
    let key = std::fs::read_to_string(data.join(CAPTURE_ID).join(KEY))
        .or_else(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                std::fs::read_to_string(data.join(CROSS_ID).join(KEY))
            } else {
                Err(e)
            }
        })
        .ok()?;
    (!key.is_empty() && super::validate_shortcut(&key).is_ok()).then_some(key)
}

fn quick_key(data: &Path) -> Option<String> {
    std::fs::read_to_string(data.join(CAPTURE_ID).join(QUICK))
        .ok()
        .filter(|key| !key.is_empty() && super::validate_shortcut(key).is_ok())
}

pub(super) fn restore_background(app: &AppHandle) {
    if app
        .path()
        .data_dir()
        .ok()
        .and_then(|path| preferred_key(&path).or_else(|| quick_key(&path)))
        .is_none()
    {
        return;
    }
    // Launch Services would reopen the toolbar if the agent were already alive.
    if unsafe { cross_capture_running() } == 0 {
        if let Err(e) = launch(true) {
            eprintln!("Cross Capture: {e}");
        }
    }
}

fn registered(app: &AppHandle) -> bool {
    app.state::<Studio>()
        .shortcuts
        .lock()
        .is_ok_and(|keys| keys.iter().any(|key| !key.is_empty()))
}

pub fn run(context: tauri::Context<tauri::Wry>) {
    let background = std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--background");
    tauri::Builder::default()
        .manage(Studio::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            if let Err(error) = app
                .handle()
                .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            {
                eprintln!("Cross Capture shortcut: {error}");
            } else if let Some(root) = data.parent() {
                for (quick, key) in [(false, preferred_key(root)), (true, quick_key(root))] {
                    if let Some(key) = key {
                        if let Err(error) = super::set_shortcut(
                            app.handle(),
                            &key,
                            !quick && !data.join(KEY).exists(),
                            quick,
                        ) {
                            eprintln!("Cross Capture shortcut: {error}");
                        }
                    }
                }
            }
            if !background {
                super::open_independent(app.handle(), false)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            capture::workbench_capture,
            capture::workbench_capture_settings,
            capture::panel::workbench_capture_layout,
            capture::panel::workbench_capture_info,
            capture::panel::workbench_capture_output,
            capture::panel::workbench_capture_shortcut,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Same discard gate as the annotation × control.
                api.prevent_close();
                let _ = window.emit("capture:request-close", ());
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                super::destroyed(window.app_handle(), window.label());
                if !registered(window.app_handle()) {
                    window.app_handle().exit(0);
                }
            }
        })
        .build(context)
        .expect("failed to start Cross Capture")
        .run(move |app, event| match event {
            tauri::RunEvent::Ready if background && !registered(app) => app.exit(0),
            tauri::RunEvent::Reopen { .. } => super::present_session(app, false),
            tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } if registered(app) && app.webview_windows().is_empty() => api.prevent_exit(),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quick_binding_is_independent_and_never_migrates_the_toolbar_key() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let dir = root.join(CAPTURE_ID);
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join(KEY), "Alt+Shift+S").unwrap();
        assert!(quick_key(root).is_none());
        std::fs::write(dir.join(QUICK), "Alt+Shift+F8").unwrap();
        assert_eq!(quick_key(root).as_deref(), Some("Alt+Shift+F8"));
        for key in ["", "bad"] {
            std::fs::write(dir.join(QUICK), key).unwrap();
            assert!(quick_key(root).is_none());
            assert_eq!(preferred_key(root).as_deref(), Some("Alt+Shift+S"));
        }
    }
    #[test]
    fn key_migration_preserves_explicit_disable_and_ignores_invalid_values() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for id in [CROSS_ID, CAPTURE_ID] {
            std::fs::create_dir(root.join(id)).unwrap();
        }
        assert_eq!(preferred_key(root), None);
        std::fs::write(root.join(CROSS_ID).join(KEY), "Alt+Shift+S").unwrap();
        assert_eq!(preferred_key(root).as_deref(), Some("Alt+Shift+S"));
        let current = root.join(CAPTURE_ID).join(KEY);
        std::fs::write(&current, "Control+Shift+K").unwrap();
        assert_eq!(preferred_key(root).as_deref(), Some("Control+Shift+K"));
        for key in ["", "a"] {
            std::fs::write(&current, key).unwrap();
            assert_eq!(preferred_key(root), None);
        }
    }
}
