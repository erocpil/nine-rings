//! Only named, interactive capture operations. No caller-provided application,
//! command line, output path or upload destination crosses this boundary.
use crate::pictures::{validate_png, MAX_PNG};
use nine_rings_file_host::window_access::FileWindowAccess;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{ipc::Response, Manager};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
pub mod panel;
#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Region,
    Window,
    // Only an explicit request from a client that understands the display
    // picker can opt in. The native layer must return a crop or cancellation.
    #[cfg(target_os = "macos")]
    #[serde(rename = "frozenWindow")]
    FrozenWindow,
    Full,
    Flameshot,
}

static CURRENT: AtomicBool = AtomicBool::new(false);
pub(crate) fn in_progress() -> bool {
    CURRENT.load(Ordering::Acquire)
}

struct CaptureGuard;
impl CaptureGuard {
    fn acquire() -> Result<Self, String> {
        if CURRENT.swap(true, Ordering::AcqRel) {
            return Err("已有一个截屏任务正在进行。".into());
        }
        Ok(Self)
    }
}

impl Drop for CaptureGuard {
    fn drop(&mut self) {
        CURRENT.store(false, Ordering::Release);
    }
}

fn flameshot() -> Result<Command, String> {
    #[cfg(target_os = "macos")]
    let paths = [
        "/Applications/flameshot.app/Contents/MacOS/flameshot",
        "/opt/homebrew/bin/flameshot",
        "/usr/local/bin/flameshot",
    ];
    #[cfg(windows)]
    let paths = [
        r"C:\Program Files\Flameshot\bin\flameshot-cli.exe",
        r"C:\Program Files\Flameshot\flameshot-cli.exe",
    ];
    #[cfg(not(any(target_os = "macos", windows)))]
    let paths = [
        "/usr/bin/flameshot",
        "/usr/local/bin/flameshot",
        "/snap/bin/flameshot",
    ];
    let binary = paths
        .into_iter()
        .find(|path| Path::new(path).is_file())
        .ok_or("未在标准安装位置找到 Flameshot。可使用系统截屏或从剪贴板粘贴。")?;
    let mut command = Command::new(binary);
    command.args(["gui", "--raw"]);
    Ok(command)
}

#[cfg(target_os = "macos")]
fn system_capture(mode: Mode, output: &Path) -> Result<Command, String> {
    let mut cmd = Command::new("/usr/sbin/screencapture");
    cmd.args(["-x", "-t", "png"]);
    match mode {
        Mode::Region => cmd.args(["-i", "-s"]),
        Mode::Window | Mode::FrozenWindow => cmd.args(["-i", "-w"]),
        Mode::Full => cmd.arg("-m"),
        Mode::Flameshot => unreachable!(),
    };
    cmd.arg(output);
    Ok(cmd)
}

fn execute(mut command: Command, output: PathBuf, raw: bool) -> Result<Vec<u8>, String> {
    let stdout = if raw {
        Stdio::from(fs::File::create_new(&output).map_err(|e| e.to_string())?)
    } else {
        Stdio::null()
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动截屏工具：{e}"))?;
    drop(command);
    let start = Instant::now();
    let status = loop {
        if start.elapsed() > Duration::from_secs(120)
            || output
                .metadata()
                .is_ok_and(|meta| meta.len() > MAX_PNG as u64)
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err("截屏超时或图片超过 16 MiB。".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(60)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        }
    };
    if !status.success() || !output.is_file() {
        return Err("截屏已取消或未完成。请检查截屏权限，也可直接粘贴图片。".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(output)
        .map_err(|e| e.to_string())?
        .take(MAX_PNG as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("截屏已取消。".into());
    }
    validate_png(&bytes)?;
    Ok(bytes)
}

fn capture(
    mode: Mode,
    _display: Option<(usize, tauri::Monitor)>,
    _cursor: bool,
) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    if mode != Mode::Flameshot {
        return windows::snapshot(mode, _display.map(|(_, m)| m), _cursor);
    }
    let builder = tempfile::Builder::new();
    #[cfg(unix)]
    let mut builder = builder;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let temp = builder.tempdir().map_err(|e| e.to_string())?;
    let output = temp.path().join("capture.png");
    #[cfg(target_os = "macos")]
    if mode != Mode::Flameshot {
        let mut command = system_capture(mode, &output)?;
        if let Some((index, _)) = _display {
            if mode == Mode::Full {
                command = Command::new("/usr/sbin/screencapture");
                command
                    .args(["-x", "-t", "png", "-D"])
                    .arg((index + 1).to_string());
                if _cursor {
                    command.arg("-C");
                }
                command.arg(&output);
            }
        }
        return execute(command, output, false);
    }
    if mode != Mode::Flameshot {
        return Err("此系统不支持截屏".into());
    }
    execute(flameshot()?, output, true)
}

fn capture_owner(window: &tauri::WebviewWindow) -> Result<Option<tauri::WebviewWindow>, String> {
    let owner = if window.label().starts_with("cross-capture-") {
        panel::owner(window)?
    } else {
        Some(window.clone())
    };
    if owner
        .as_ref()
        .is_some_and(|w| !w.state::<FileWindowAccess>().allows(w.label()))
        || !window.is_focused().unwrap_or(false)
    {
        return Err("请在当前 Cross 窗口中重新发起截屏。".into());
    }
    Ok(owner)
}

#[tauri::command]
pub async fn workbench_capture_settings(window: tauri::WebviewWindow) -> Result<(), String> {
    capture_owner(&window)?;
    #[cfg(target_os = "macos")]
    return macos::open_settings().await;
    #[cfg(not(target_os = "macos"))]
    Err("仅 macOS 支持打开屏幕录制设置。".into())
}

#[tauri::command]
pub async fn workbench_capture(
    window: tauri::WebviewWindow,
    mode: Mode,
    delay: u8,
    hide: bool,
    screen: Option<usize>,
    cursor: Option<bool>,
    defer_show: Option<bool>,
) -> Result<Response, String> {
    let standalone = window.label().starts_with("cross-capture-");
    let quick = standalone && panel::take_quick_start(&window)?;
    let owner = if quick {
        if mode != Mode::Full
            || delay != 0
            || hide
            || screen != Some(0)
            || window.is_visible().map_err(|e| e.to_string())?
        {
            return Err("快速框选请求已失效，请重新截屏。".into());
        }
        None
    } else {
        capture_owner(&window)?
    };
    if ![0, 3, 5, 10].contains(&delay) {
        return Err("无效的截屏延时。".into());
    }
    let display = if standalone {
        let index = screen.unwrap_or_default();
        Some((index, panel::monitor(&window, index)?))
    } else {
        None
    };
    let _guard = CaptureGuard::acquire()?;
    #[cfg(target_os = "macos")]
    let picker = mode != Mode::Flameshot
        && macos::access(&window, mode == Mode::Region).await? == macos::Access::Picker;
    let hide_owner = owner
        .as_ref()
        .filter(|w| hide && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true));
    if standalone && !quick {
        window.hide().map_err(|e| e.to_string())?;
    }
    let result = async {
        if let Some(w) = hide_owner {
            w.hide().map_err(|e| e.to_string())?;
        }
        // A fresh quick panel has never been visible. The system picker and
        // an explicit timer already give the compositor time to hide our UI.
        #[cfg(not(target_os = "macos"))]
        let picker = false;
        let wait_ms = if delay > 0 || quick || picker {
            u64::from(delay) * 1000
        } else if cfg!(target_os = "macos") {
            100
        } else {
            250
        };
        if wait_ms > 0 {
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
        }
        if window.get_webview_window(window.label()).is_none()
            || owner
                .as_ref()
                .is_some_and(|w| w.get_webview_window(w.label()).is_none())
        {
            return Err("原窗口已关闭".into());
        }
        #[cfg(target_os = "macos")]
        if picker {
            return macos::pick(&window, mode, cursor.unwrap_or(false)).await;
        }
        #[cfg(target_os = "linux")]
        if mode != Mode::Flameshot {
            return tokio::time::timeout(
                Duration::from_secs(120),
                linux::snapshot(mode, display.map(|(_, m)| m)),
            )
            .await
            .map_err(|_| "截屏超时".to_owned())?;
        }
        tauri::async_runtime::spawn_blocking(move || {
            capture(mode, display, cursor.unwrap_or(false))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    .await;
    if let Some(w) = hide_owner {
        let _ = w.show();
    }
    // The new panel presents itself after selecting its destination layout.
    // Legacy callers and long-capture extensions still need their window back.
    if (standalone && defer_show != Some(true)) || (!standalone && hide_owner.is_some()) {
        let _ = window.show();
        let _ = window.set_focus();
    }
    if owner
        .as_ref()
        .is_some_and(|w| !w.state::<FileWindowAccess>().allows(w.label()))
    {
        return Err("原窗口已关闭".into());
    }
    Ok(Response::new(result?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tray_sees_capture_until_the_owner_releases_it() {
        let capture = CaptureGuard::acquire().unwrap();
        assert!(in_progress());
        assert!(CaptureGuard::acquire().is_err());
        assert!(in_progress());
        drop(capture);
        assert!(!in_progress());
    }

    #[test]
    fn modes_are_closed() {
        assert_eq!(
            serde_json::from_str::<Mode>("\"region\"").unwrap(),
            Mode::Region
        );
        assert!(serde_json::from_str::<Mode>("\"custom-command\"").is_err());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn fixed_system_commands_never_request_clipboard_or_upload() {
        for (mode, flag) in [
            (Mode::Region, "-s"),
            (Mode::Window, "-w"),
            (Mode::FrozenWindow, "-w"),
            (Mode::Full, "-m"),
        ] {
            let cmd = system_capture(mode, Path::new("/tmp/example.png")).unwrap();
            let args: Vec<_> = cmd.get_args().collect();
            assert_eq!(cmd.get_program(), "/usr/sbin/screencapture");
            assert!(args.iter().any(|arg| *arg == flag));
            assert_eq!(args.last().unwrap().to_str(), Some("/tmp/example.png"));
        }
    }
    #[cfg(unix)]
    #[test]
    fn raw_process_requires_success_and_complete_png() {
        let dir = tempfile::tempdir().unwrap();
        let sample = dir.path().join("sample.png");
        {
            let mut writer = png::Encoder::new(fs::File::create(&sample).unwrap(), 1, 1)
                .write_header()
                .unwrap();
            writer.write_image_data(&[93]).unwrap();
        }
        let mut cmd = Command::new("/bin/cat");
        cmd.arg(&sample);
        assert_eq!(
            execute(cmd, dir.path().join("raw"), true).unwrap(),
            fs::read(sample).unwrap()
        );
        assert!(execute(
            Command::new("/usr/bin/false"),
            dir.path().join("cancel"),
            true
        )
        .is_err());
        assert!(execute(Command::new("/bin/echo"), dir.path().join("bad"), true).is_err());
    }
}
