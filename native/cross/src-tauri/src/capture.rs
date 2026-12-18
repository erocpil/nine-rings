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

#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Region,
    Window,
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
        Mode::Window => cmd.args(["-i", "-w"]),
        Mode::Full => cmd.arg("-m"),
        Mode::Flameshot => unreachable!(),
    };
    cmd.arg(output);
    Ok(cmd)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system_capture(mode: Mode, output: &Path) -> Result<Command, String> {
    let spectacle = Path::new("/usr/bin/spectacle");
    let gnome = Path::new("/usr/bin/gnome-screenshot");
    let kde = std::env::var("XDG_CURRENT_DESKTOP")
        .is_ok_and(|value| value.to_lowercase().contains("kde"));
    if spectacle.is_file() && (kde || !gnome.is_file()) {
        let mut cmd = Command::new(spectacle);
        cmd.args([
            "-b",
            "-n",
            match mode {
                Mode::Region => "-r",
                Mode::Window => "-u",
                Mode::Full => "-f",
                Mode::Flameshot => unreachable!(),
            },
            "-o",
        ])
        .arg(output);
        return Ok(cmd);
    }
    if gnome.is_file() {
        let mut cmd = Command::new(gnome);
        match mode {
            Mode::Region => {
                cmd.arg("-a");
            }
            Mode::Window => {
                cmd.arg("-w");
            }
            Mode::Full => {}
            Mode::Flameshot => unreachable!(),
        }
        cmd.arg("-f").arg(output);
        return Ok(cmd);
    }
    Err("需要安装 Spectacle 或 gnome-screenshot，也可选择 Flameshot 或粘贴截图。".into())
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

fn capture(mode: Mode) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    if mode != Mode::Flameshot {
        return windows::snapshot(mode);
    }
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let temp = builder.tempdir().map_err(|e| e.to_string())?;
    let output = temp.path().join("capture.png");
    #[cfg(not(windows))]
    if mode != Mode::Flameshot {
        return execute(system_capture(mode, &output)?, output, false);
    }
    execute(flameshot()?, output, true)
}

#[tauri::command]
pub async fn workbench_capture(
    window: tauri::WebviewWindow,
    mode: Mode,
    delay: u8,
    hide: bool,
) -> Result<Response, String> {
    let allowed = || window.state::<FileWindowAccess>().allows(window.label());
    if !allowed() || !window.is_focused().unwrap_or(false) || ![0, 3, 5, 10].contains(&delay) {
        return Err("请在当前 Cross 窗口中重新发起截屏。".into());
    }
    let _guard = CaptureGuard::acquire()?;
    if hide {
        window.hide().map_err(|e| e.to_string())?;
    }
    let caller = window.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(250 + u64::from(delay) * 1000));
        if !caller.state::<FileWindowAccess>().allows(caller.label())
            || caller.get_webview_window(caller.label()).is_none()
        {
            return Err("原窗口已关闭".into());
        }
        capture(mode)
    })
    .await;
    if hide {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
    }
    if !allowed() {
        return Err("原窗口已关闭".into());
    }
    Ok(Response::new(result.map_err(|e| e.to_string())??))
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
