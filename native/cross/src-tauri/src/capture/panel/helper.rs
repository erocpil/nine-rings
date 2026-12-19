//! A tray/hotkey capture must not activate or unhide the file browser's
//! NSApplication. Reuse the installed, signed executable with a capture-only
//! entry point. Only the resident process owns the global key registration.
use super::{Session, Studio};
use crate::capture;
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{AppHandle, Manager};

const FLAG: &str = "--cross-capture";
const SHORTCUT: &str = "CROSS_CAPTURE_SHORTCUT";
const PREFIX: &str = "cross-shortcut:";
static RUNNING: AtomicBool = AtomicBool::new(false);
static CHANNEL: Mutex<()> = Mutex::new(());

pub(crate) fn requested() -> bool {
    std::env::args_os().nth(1).is_some_and(|arg| arg == FLAG)
}

pub(super) fn launch(app: &AppHandle) {
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = supervise(&app) {
            eprintln!("Cross capture: {e}");
        }
        RUNNING.store(false, Ordering::Release);
    });
}

fn supervise(app: &AppHandle) -> Result<(), String> {
    let key = app
        .state::<Studio>()
        .shortcut
        .lock()
        .map_err(super::err)?
        .clone();
    let mut child = Command::new(std::env::current_exe().map_err(super::err)?)
        .arg(FLAG)
        .env(SHORTCUT, key)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(super::err)?;
    if let (Some(out), Some(mut input)) = (child.stdout.take(), child.stdin.take()) {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Some(key) = line.strip_prefix(PREFIX) {
                let result = super::save_shortcut(app, key);
                if writeln!(input, "{}", serde_json::json!(result)).is_err() {
                    break;
                }
            }
        }
    }
    let status = child.wait().map_err(super::err)?;
    if !status.success() {
        return Err(status.to_string());
    }
    Ok(())
}

pub(super) fn update_shortcut(key: &str) -> Result<(), String> {
    if std::env::var_os(SHORTCUT).is_none() {
        return Err("请在 Cross 运行时从托盘启动截屏并设置快捷键。".into());
    }
    let _lock = CHANNEL.lock().map_err(super::err)?;
    writeln!(std::io::stdout(), "{PREFIX}{key}").map_err(super::err)?;
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).map_err(super::err)?;
    serde_json::from_str(&line).map_err(|_| "Cross 已退出，无法更改全局快捷键。".to_string())?
}

pub(crate) fn run(mut context: tauri::Context<tauri::Wry>) {
    context.config_mut().app.windows.clear();
    const LABEL: &str = "cross-capture-independent";
    let session = Session::independent(LABEL.into());
    let studio = Studio {
        current: Mutex::new(Some(session)),
        shortcut: Mutex::new(std::env::var(SHORTCUT).unwrap_or_default()),
        ..Default::default()
    };
    tauri::Builder::default()
        .manage(studio)
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let origin = if tauri::is_dev() {
                app.config()
                    .build
                    .dev_url
                    .clone()
                    .ok_or("missing dev URL")?
            } else {
                tauri::Url::parse("tauri://localhost/")?
            };
            super::build_panel(app.handle(), LABEL, origin)?;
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
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .run(context)
        .expect("failed to start Cross capture");
}
