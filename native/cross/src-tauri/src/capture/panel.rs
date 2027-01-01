//! One short-lived webview, no file-host grant. Only the requestor can receive
//! the confirmed PNG. Dropping either window cancels the pending reply.
mod annotation;
#[cfg(target_os = "macos")]
pub mod helper;
use crate::pictures::decode;
use nine_rings_file_host::window_access::FileWindowAccess;
use std::{
    io::Write,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{ipc::Response, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

static SERIAL: AtomicU64 = AtomicU64::new(1);
struct Session {
    label: String,
    owner: Option<String>,
    toolbar_screen: Option<usize>,
    edit_restore: Option<annotation::Frame>,
    quick_start: Option<std::time::Instant>,
    destination: Option<String>,
    appearance: Option<std::collections::BTreeMap<String, String>>,
    drag: Option<(String, Vec<u8>)>,
    reply: Option<tokio::sync::oneshot::Sender<Vec<u8>>>,
}
impl Session {
    fn independent(label: String) -> Self {
        Self {
            label,
            owner: None,
            toolbar_screen: None,
            edit_restore: None,
            quick_start: None,
            destination: None,
            appearance: None,
            drag: None,
            reply: None,
        }
    }
}
#[derive(Default)]
pub struct Studio {
    current: Mutex<Option<Session>>,
    shortcuts: Mutex<[String; 2]>,
    clipboard: Mutex<Option<arboard::Clipboard>>,
}
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn session<R>(w: &WebviewWindow, f: impl FnOnce(&Session) -> R) -> Result<R, String> {
    let state = w.state::<Studio>();
    let lock = state.current.lock().map_err(err)?;
    lock.as_ref()
        .filter(|s| s.label == w.label())
        .map(f)
        .ok_or("截屏会话已结束".into())
}
// Only a native hotkey may start a hidden panel. Never reuse the grant on
// reload, for a linked session, or for subsequent requests from the page.
fn consume_launch(s: &mut Session, label: &str) -> bool {
    s.label == label
        && s.owner.is_none()
        && s.quick_start
            .take()
            .is_some_and(|start| start.elapsed() < std::time::Duration::from_secs(5))
}

pub(super) fn take_quick_start(w: &WebviewWindow) -> Result<bool, String> {
    let studio = w.state::<Studio>();
    let mut current = studio.current.lock().map_err(err)?;
    Ok(current
        .as_mut()
        .is_some_and(|s| consume_launch(s, w.label())))
}

pub(super) fn owner(w: &WebviewWindow) -> Result<Option<WebviewWindow>, String> {
    session(w, |s| s.owner.clone())?
        .map(|label| w.get_webview_window(&label).ok_or("来源窗口已关闭".into()))
        .transpose()
}
pub fn destroyed(app: &AppHandle, label: &str) {
    #[cfg(target_os = "macos")]
    if super::in_progress() {
        super::macos::cancel_picker(app, label);
    }
    let state = app.state::<Studio>();
    let removed = state.current.lock().ok().and_then(|mut lock| {
        if lock
            .as_ref()
            .is_some_and(|s| s.label == label || s.owner.as_deref() == Some(label))
        {
            lock.take()
        } else {
            None
        }
    });
    if let Some(s) = removed {
        if s.label != label {
            if let Some(panel) = app.get_webview_window(&s.label) {
                let _ = panel.destroy();
            }
        }
    }
}
fn panel_needs_focus(visible: bool) -> bool {
    !visible
}

fn show_panel(window: &WebviewWindow) -> tauri::Result<()> {
    let visible = window.is_visible()?;
    window.show()?;
    if panel_needs_focus(visible) {
        window.set_focus()?;
    }
    Ok(())
}

pub fn request(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if helper::bundled().is_some() {
        if let Err(error) = helper::launch(false) {
            eprintln!("Cross Capture: {error}");
        }
        return;
    }
    present_session(app, false);
}

fn present_session(app: &AppHandle, quick: bool) {
    if super::in_progress() {
        return;
    }
    let label = app
        .state::<Studio>()
        .current
        .lock()
        .ok()
        .and_then(|lock| lock.as_ref().map(|s| s.label.clone()));
    if let Some(label) = label {
        if let Some(w) = app.get_webview_window(&label) {
            let panel = w.clone();
            let _ = w.run_on_main_thread(move || {
                let _ = show_panel(&panel);
            });
        }
    } else {
        // WebView2 requires construction outside the event thread.
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = open_independent(&app, quick) {
                eprintln!("Independent capture: {error}");
            }
        });
    }
}

fn open_independent(app: &AppHandle, quick: bool) -> Result<(), String> {
    let origin = if let Some(host) = app.get_webview_window("main") {
        host.url().map_err(err)?
    } else if tauri::is_dev() {
        app.config()
            .build
            .dev_url
            .clone()
            .ok_or("缺少开发服务器地址")?
    } else {
        tauri::Url::parse("tauri://localhost/").map_err(err)?
    };
    let label = format!("cross-capture-{}", SERIAL.fetch_add(1, Ordering::Relaxed));
    {
        let state = app.state::<Studio>();
        let mut current = state.current.lock().map_err(err)?;
        if current.is_some() {
            return Ok(());
        }
        let mut session = Session::independent(label.clone());
        session.quick_start = quick.then(std::time::Instant::now);
        *current = Some(session);
    }
    if let Err(error) = build_panel(app, &label, origin, true) {
        destroyed(app, &label);
        return Err(err(error));
    }
    Ok(())
}

#[tauri::command]
pub async fn workbench_open_capture(
    window: WebviewWindow,
    destination: Option<String>,
    appearance: Option<std::collections::BTreeMap<String, String>>,
) -> Result<Response, String> {
    if !window.state::<FileWindowAccess>().allows(window.label()) {
        return Err("无权打开截屏".into());
    }
    let app = window.app_handle().clone();
    let origin = window.url().map_err(err)?;
    let label = format!("cross-capture-{}", SERIAL.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let state = window.state::<Studio>();
        let mut current = state.current.lock().map_err(err)?;
        if current.is_some() {
            drop(current);
            present_session(&app, false);
            return Ok(Response::new(Vec::new()));
        }
        *current = Some(Session {
            label: label.clone(),
            owner: Some(window.label().into()),
            toolbar_screen: None,
            edit_restore: None,
            quick_start: None,
            destination,
            appearance,
            drag: None,
            reply: Some(tx),
        });
    }
    let build = build_panel(&app, &label, origin, false);
    let panel = match build {
        Ok(panel) => panel,
        Err(e) => {
            destroyed(&app, &label);
            return Err(err(e));
        }
    };
    if session(&panel, |_| ()).is_err() {
        let _ = panel.destroy();
    }
    Ok(Response::new(rx.await.unwrap_or_default()))
}

fn build_panel(
    app: &AppHandle,
    label: &str,
    origin: tauri::Url,
    independent: bool,
) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("capture.html".into()));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(independent);
    builder
        .title(if independent {
            "Cross Capture"
        } else {
            "Cross · 截屏"
        })
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .inner_size(594., 84.)
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            url.scheme() == origin.scheme()
                && url.host() == origin.host()
                && url.port() == origin.port()
                && url.path() == "/capture.html"
        })
        .build()
}

fn monitors(w: &WebviewWindow) -> Result<Vec<tauri::Monitor>, String> {
    let mut screens = w.available_monitors().map_err(err)?;
    if let Ok(Some(primary)) = w.primary_monitor() {
        screens.sort_by_key(|m| m.position() != primary.position());
    }
    Ok(screens)
}
pub(super) fn monitor(w: &WebviewWindow, index: usize) -> Result<tauri::Monitor, String> {
    monitors(w)?
        .into_iter()
        .nth(index)
        .ok_or("显示器已断开，请重新选择".into())
}

#[tauri::command]
pub async fn workbench_capture_info(window: WebviewWindow) -> Result<serde_json::Value, String> {
    let (dest, appearance, independent, quick) = session(&window, |s| {
        (
            s.destination.clone(),
            s.appearance.clone(),
            s.owner.is_none(),
            s.quick_start.is_some(),
        )
    })?;
    let screens = monitors(&window)?;
    let [shortcut, quick_shortcut] = window
        .state::<Studio>()
        .shortcuts
        .lock()
        .map_err(err)?
        .clone();
    Ok(serde_json::json!({
        "quick": quick, "quickShortcut": quick_shortcut,
        "shortcutApp": uses_capture_tool(),
        "captureApp": window.config().identifier == "com.ninerings.cross.capture",
        "destination":dest, "appearance":appearance, "independent":independent,
        "screens":screens, "shortcut":shortcut,"platform":std::env::consts::OS
    }))
}

fn options_panel_height(height: Option<u32>) -> i32 {
    height.filter(|value| *value >= 84).unwrap_or(326).min(4096) as i32
}

/// Default annotation window in logical pixels: 90% of the monitor work area.
/// Maximize still fills the full work area; this leaves a visible margin.
fn edit_panel_size(work_width: u32, work_height: u32, scale: f64) -> (i32, i32) {
    let scale = scale.max(0.1);
    let logical_w = (work_width as f64 / scale).max(1.);
    let logical_h = (work_height as f64 / scale).max(1.);
    (
        (logical_w * 0.9).round().clamp(1., logical_w) as i32,
        (logical_h * 0.9).round().clamp(1., logical_h) as i32,
    )
}

// Preserve the lower edge of a dragged toolbar while the options open upward.
fn anchored_edge(start: i32, old: u32, new: u32, origin: i32, limit: u32) -> i32 {
    let target = i64::from(start) + i64::from(old) - i64::from(new);
    let min = i64::from(origin);
    target.clamp(min, min + i64::from(limit.saturating_sub(new))) as i32
}

struct PanelLayout {
    width: u32,
    height: u32,
    fallback: tauri::PhysicalPosition<i32>,
    retain: bool,
    origin_x: i32,
    origin_y: i32,
    area_width: u32,
    area_height: u32,
    toolbar: bool,
    region: bool,
    independent: bool,
}

fn toolbar_destination(
    window: &WebviewWindow,
    layout: &PanelLayout,
) -> tauri::PhysicalPosition<i32> {
    if !layout.retain {
        return layout.fallback;
    }
    match (window.outer_position(), window.outer_size()) {
        (Ok(at), Ok(size)) => tauri::PhysicalPosition::new(
            anchored_edge(
                at.x,
                layout.width,
                layout.width,
                layout.origin_x,
                layout.area_width,
            ),
            anchored_edge(
                at.y,
                size.height,
                layout.height,
                layout.origin_y,
                layout.area_height,
            ),
        ),
        _ => layout.fallback,
    }
}

// Convert Tauri's top-left physical rectangle into a Cocoa frame. Matches tao's
// main-display flip so the landed window agrees with outer_position().
#[cfg(any(test, target_os = "macos"))]
fn cocoa_frame_from_top_left(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    main_display_height: f64,
) -> (f64, f64, f64, f64) {
    let scale = if scale.is_finite() && scale > 0. {
        scale
    } else {
        1.
    };
    let logical_x = f64::from(x) / scale;
    let logical_y = f64::from(y) / scale;
    let logical_w = f64::from(width) / scale;
    let logical_h = f64::from(height) / scale;
    let cocoa_top = main_display_height - logical_y;
    (logical_x, cocoa_top - logical_h, logical_w, logical_h)
}

fn apply_panel_frame(
    window: &WebviewWindow,
    width: u32,
    height: u32,
    destination: tauri::PhysicalPosition<i32>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        apply_macos_panel_frame(window, width, height, destination)
    }
    #[cfg(target_os = "windows")]
    {
        apply_windows_panel_frame(window, width, height, destination)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        window
            .set_size(tauri::PhysicalSize::new(width, height))
            .map_err(err)?;
        window.set_position(destination).map_err(err)
    }
}

#[cfg(target_os = "macos")]
fn macos_main_display_height() -> f64 {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayPixelsHigh(display: u32) -> usize;
    }
    unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) as f64 }
}

#[cfg(target_os = "macos")]
fn apply_macos_panel_frame(
    window: &WebviewWindow,
    width: u32,
    height: u32,
    destination: tauri::PhysicalPosition<i32>,
) -> Result<(), String> {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let scale = window.scale_factor().map_err(err)?;
    let (x, y, w, h) = cocoa_frame_from_top_left(
        destination.x,
        destination.y,
        width,
        height,
        scale,
        macos_main_display_height(),
    );
    let native = unsafe { &*window.ns_window().map_err(err)?.cast::<NSWindow>() };
    native.setFrame_display(
        NSRect {
            origin: NSPoint { x, y },
            size: NSSize {
                width: w,
                height: h,
            },
        },
        true,
    );
    Ok(())
}

#[cfg(target_os = "windows")]
fn apply_windows_panel_frame(
    window: &WebviewWindow,
    width: u32,
    height: u32,
    destination: tauri::PhysicalPosition<i32>,
) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};
    let hwnd = window.hwnd().map_err(err)?;
    let ok = unsafe {
        SetWindowPos(
            hwnd.0 as _,
            std::ptr::null_mut(),
            destination.x,
            destination.y,
            width as i32,
            height as i32,
            SWP_NOZORDER | SWP_NOACTIVATE,
        )
    };
    if ok == 0 {
        Err("无法更新截屏窗口位置".into())
    } else {
        Ok(())
    }
}

async fn commit_panel_layout(window: &WebviewWindow, layout: PanelLayout) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let panel = window.clone();
    window
        .run_on_main_thread(move || {
            let destination = if layout.toolbar {
                toolbar_destination(&panel, &layout)
            } else {
                layout.fallback
            };
            let applied = apply_panel_frame(&panel, layout.width, layout.height, destination);
            #[cfg(target_os = "macos")]
            if layout.independent {
                super::macos::style_panel(&panel, layout.toolbar, layout.region);
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (layout.independent, layout.toolbar, layout.region);
            }
            let shown = applied.and_then(|()| show_panel(&panel).map_err(err));
            let _ = tx.send(shown);
        })
        .map_err(err)?;
    rx.await.map_err(err)?
}

#[tauri::command]
pub async fn workbench_capture_layout(
    window: WebviewWindow,
    view: String,
    screen: usize,
    height: Option<u32>,
) -> Result<(), String> {
    session(&window, |_| ())?;
    match view.as_str() {
        "close" => return window.destroy().map_err(err),
        "drag" => return window.start_dragging().map_err(err),
        "edit-maximize" | "edit-restore" => {
            return annotation::resize(&window, view == "edit-maximize");
        }
        _ => {}
    }
    let m = monitor(&window, screen)?;
    let a = m.work_area();
    let factor = m.scale_factor();
    let region = view == "region";
    let area = if region { m.size() } else { &a.size };
    let pos = if region { m.position() } else { &a.position };
    let (w, h) = match view.as_str() {
        "bar" => (594, 84),
        "options" => (594, options_panel_height(height)),
        "thumb" => (382, 208),
        "edit" => edit_panel_size(area.width, area.height, factor),
        "region" => (i32::MAX, i32::MAX),
        _ => return Err("无效截屏布局".into()),
    };
    let width = ((w as f64 * factor) as u32).min(area.width);
    let height = ((h as f64 * factor) as u32).min(area.height);
    let gap = (18. * factor) as u32;
    let dx = if view == "thumb" {
        (area.width - width).saturating_sub(gap)
    } else {
        (area.width - width) / 2
    };
    let dy = if view == "edit" {
        (area.height - height) / 2
    } else {
        (area.height - height).saturating_sub(gap)
    };
    let toolbar = matches!(view.as_str(), "bar" | "options");
    let (retain, independent) = {
        let state = window.state::<Studio>();
        let mut current = state.current.lock().map_err(err)?;
        let session = current
            .as_mut()
            .filter(|s| s.label == window.label())
            .ok_or("截屏会话已结束")?;
        let retain = toolbar && session.toolbar_screen == Some(screen);
        session.toolbar_screen = toolbar.then_some(screen);
        session.edit_restore = None;
        (retain, session.owner.is_none())
    };
    let destination = tauri::PhysicalPosition::new(pos.x + dx as i32, pos.y + dy as i32);
    commit_panel_layout(
        &window,
        PanelLayout {
            width,
            height,
            fallback: destination,
            retain,
            origin_x: pos.x,
            origin_y: pos.y,
            area_width: area.width,
            area_height: area.height,
            toolbar,
            region,
            independent,
        },
    )
    .await
}

// A drag carries a random one-use ticket, never a local path or data URL.
#[tauri::command]
pub async fn workbench_capture_stage(
    window: WebviewWindow,
    ticket: String,
    data: String,
) -> Result<(), String> {
    session(&window, |_| ())?;
    if ticket.len() != 36 {
        return Err("无效截图拖放".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || decode(&data))
        .await
        .map_err(err)??;
    let state = window.state::<Studio>();
    let mut lock = state.current.lock().map_err(err)?;
    let s = lock
        .as_mut()
        .filter(|s| s.label == window.label())
        .ok_or("截屏已取消")?;
    s.drag = Some((ticket, bytes));
    Ok(())
}

#[tauri::command]
pub async fn workbench_capture_receive(
    window: WebviewWindow,
    ticket: String,
) -> Result<Response, String> {
    if !window.state::<FileWindowAccess>().allows(window.label()) {
        return Err("此窗口无法接收截图".into());
    }
    // Copy bytes only. Destroying the panel waits until the receiver confirms
    // the directory write or editor insert, so a failed drop can be retried.
    let state = window.state::<Studio>();
    let bytes = {
        let lock = state.current.lock().map_err(err)?;
        let s = lock.as_ref().ok_or("截屏会话已结束")?;
        let (id, bytes) = s.drag.as_ref().ok_or("截图已失效")?;
        if id != &ticket {
            return Err("截图已失效".into());
        }
        bytes.clone()
    };
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn workbench_capture_accept(
    window: WebviewWindow,
    ticket: String,
) -> Result<(), String> {
    if !window.state::<FileWindowAccess>().allows(window.label()) {
        return Err("此窗口无法接收截图".into());
    }
    let state = window.state::<Studio>();
    let label = {
        let mut lock = state.current.lock().map_err(err)?;
        let s = lock.as_mut().ok_or("截屏会话已结束")?;
        s.drag
            .take_if(|(id, _)| *id == ticket)
            .ok_or("截图已失效")?;
        s.label.clone()
    };
    if let Some(panel) = window.get_webview_window(&label) {
        let _ = panel.destroy();
    }
    Ok(())
}

#[tauri::command]
pub async fn workbench_capture_output(
    window: WebviewWindow,
    target: String,
    data: String,
) -> Result<(), String> {
    let allowed = session(&window, |s| s.destination.is_some())?;
    let bytes = tauri::async_runtime::spawn_blocking(move || decode(&data))
        .await
        .map_err(err)??;
    session(&window, |_| ())?;
    match target.as_str() {
        "origin" if allowed => {
            let state = window.state::<Studio>();
            let pending = state
                .current
                .lock()
                .map_err(err)?
                .take_if(|s| s.label == window.label())
                .ok_or("截屏会话已结束")?;
            let _ = window.destroy();
            pending
                .reply
                .ok_or("无来源窗口")?
                .send(bytes)
                .map_err(|_| "来源已关闭".to_owned())?;
        }
        "clipboard" => {
            let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
                .map_err(err)?
                .to_rgba8();
            let state = window.state::<Studio>();
            let mut slot = state.clipboard.lock().map_err(err)?;
            if slot.is_none() {
                *slot = Some(arboard::Clipboard::new().map_err(err)?);
            }
            slot.as_mut()
                .ok_or("剪贴板不可用")?
                .set_image(arboard::ImageData {
                    width: image.width() as usize,
                    height: image.height() as usize,
                    bytes: image.into_raw().into(),
                })
                .map_err(err)?;
        }
        "desktop" | "save" => {
            let name = format!(
                "Screenshot-{}.png",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(err)?
                    .as_millis()
            );
            let path = if target == "desktop" {
                window.path().desktop_dir().map_err(err)?.join(name)
            } else {
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    app.dialog()
                        .file()
                        .add_filter("PNG", &["png"])
                        .set_file_name(name)
                        .blocking_save_file()
                })
                .await
                .map_err(err)?
                .ok_or("已取消保存")?
                .into_path()
                .map_err(err)?
            };
            if !path
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("png"))
            {
                return Err("请选择 .png 文件名".into());
            }
            session(&window, |_| ())?;
            let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("目标目录不可用")?)
                .map_err(err)?;
            file.write_all(&bytes).map_err(err)?;
            file.as_file().sync_all().map_err(err)?;
            file.persist_noclobber(&path)
                .map_err(|e| format!("无法创建新文件，请选择未使用的名称：{e}"))?;
        }
        _ => return Err("无效截屏目标".into()),
    }
    Ok(())
}

// Match the recorder's canonical modifier order. Never register ordinary
// typing, modifiers alone, or a custom shortcut with only one modifier.
fn validate_shortcut(key: &str) -> Result<(), String> {
    if key.is_empty() {
        return Ok(());
    }
    let mut rest = key;
    let mut modifiers = 0;
    for prefix in ["Control+", "Alt+", "Shift+", "Super+"] {
        if let Some(tail) = rest.strip_prefix(prefix) {
            rest = tail;
            modifiers += 1;
        }
    }
    if modifiers >= 2
        && ((rest.len() == 1
            && (rest.as_bytes()[0].is_ascii_uppercase() || rest.as_bytes()[0].is_ascii_digit()))
            || matches!(
                rest,
                "F1" | "F2"
                    | "F3"
                    | "F4"
                    | "F5"
                    | "F6"
                    | "F7"
                    | "F8"
                    | "F9"
                    | "F10"
                    | "F11"
                    | "F12"
            ))
    {
        Ok(())
    } else {
        Err("请选择至少两个修饰键和一个字母、数字或 F1–F12。".into())
    }
}

const SHORTCUT_FILES: [&str; 2] = ["capture-shortcut", "capture-quick-shortcut"];

fn register_shortcut(app: &AppHandle, key: &str, quick: bool) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(key, move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                present_session(app, quick)
            }
        })
        .map_err(err)
}

fn set_shortcut(app: &AppHandle, key: &str, persist: bool, quick: bool) -> Result<(), String> {
    validate_shortcut(key)?;
    if app
        .try_state::<tauri_plugin_global_shortcut::GlobalShortcut<tauri::Wry>>()
        .is_none()
    {
        return Err("此桌面不支持注册全局快捷键".into());
    }
    let state = app.state::<Studio>();
    let mut keys = state.shortcuts.lock().map_err(err)?;
    if !key.is_empty() && keys[usize::from(!quick)] == key {
        return Err("两个截屏快捷键不能相同".into());
    }
    let old = &mut keys[usize::from(quick)];
    if old.as_str() == key && !persist {
        return Ok(());
    }
    let pending = if persist {
        let path = app
            .path()
            .app_data_dir()
            .map_err(err)?
            .join(SHORTCUT_FILES[usize::from(quick)]);
        let mut staged =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("设置目录不可用")?).map_err(err)?;
        staged.write_all(key.as_bytes()).map_err(err)?;
        Some((staged, path))
    } else {
        None
    };
    let changed = old.as_str() != key;
    if changed && !key.is_empty() {
        register_shortcut(app, key, quick)?;
    }
    if changed && !old.is_empty() {
        if let Err(error) = app.global_shortcut().unregister(old.as_str()) {
            if !key.is_empty() {
                let _ = app.global_shortcut().unregister(key);
            }
            return Err(err(error));
        }
    }
    if let Some((staged, path)) = pending {
        if let Err(error) = staged.persist(path) {
            if changed {
                if !key.is_empty() {
                    let _ = app.global_shortcut().unregister(key);
                }
                if !old.is_empty() && register_shortcut(app, old, quick).is_err() {
                    old.clear();
                }
            }
            return Err(err(error));
        }
    }
    *old = key.to_owned();
    Ok(())
}
fn uses_capture_tool() -> bool {
    #[cfg(target_os = "macos")]
    {
        helper::bundled().is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[tauri::command]
pub async fn workbench_launch_capture_tool(window: WebviewWindow) -> Result<(), String> {
    session(&window, |_| ())?;
    #[cfg(target_os = "macos")]
    return helper::launch(false);
    #[cfg(not(target_os = "macos"))]
    Err("此平台使用内置截屏窗口".into())
}

pub fn restore(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if uses_capture_tool() {
        helper::restore_background(app);
        return;
    }
    if let Ok(path) = app.path().app_data_dir() {
        for (index, file) in SHORTCUT_FILES.iter().enumerate() {
            if let Ok(key) = std::fs::read_to_string(path.join(file)) {
                if let Err(error) = set_shortcut(app, &key, false, index == 1) {
                    eprintln!("Cross capture shortcut: {error}");
                }
            }
        }
    }
}
#[tauri::command]
pub async fn workbench_capture_shortcut(
    window: WebviewWindow,
    key: String,
    quick: Option<bool>,
) -> Result<(), String> {
    session(&window, |_| ())?;
    if uses_capture_tool() {
        return Err("请在 Cross Capture 中设置全局快捷键。".into());
    }
    set_shortcut(window.app_handle(), &key, true, quick.unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_fresh_hotkey_panel_can_capture_once_before_focus() {
        let mut session = Session::independent("panel".into());
        assert!(!consume_launch(&mut session, "panel"));
        session.quick_start = Some(std::time::Instant::now());
        assert!(!consume_launch(&mut session, "another"));
        assert!(consume_launch(&mut session, "panel"));
        assert!(!consume_launch(&mut session, "panel"));
        session.quick_start = Some(std::time::Instant::now() - std::time::Duration::from_secs(6));
        assert!(!consume_launch(&mut session, "panel"));
        session.quick_start = Some(std::time::Instant::now());
        session.owner = Some("main".into());
        assert!(!consume_launch(&mut session, "panel"));
    }
    #[test]
    fn independent_capture_has_no_file_receiver_or_origin() {
        let session = Session::independent("cross-capture-independent".into());
        assert!(
            session.owner.is_none() && session.reply.is_none() && session.destination.is_none()
        );
    }
    #[test]
    fn options_panel_follows_measured_height_within_toolbar_bounds() {
        assert_eq!(options_panel_height(None), 326);
        assert_eq!(options_panel_height(Some(279)), 279);
        assert_eq!(options_panel_height(Some(40)), 326);
        assert_eq!(options_panel_height(Some(9000)), 4096);
    }
    #[test]
    fn edit_panel_defaults_to_ninety_percent_of_work_area() {
        assert_eq!(edit_panel_size(1920, 1080, 1.), (1728, 972));
        assert_eq!(edit_panel_size(2880, 1800, 2.), (1296, 810));
        assert_eq!(edit_panel_size(800, 600, 1.), (720, 540));
        let (w, h) = edit_panel_size(100, 100, 0.);
        assert!(w >= 1 && h >= 1);
    }
    #[test]
    fn toolbar_stays_at_its_dragged_edge_and_clamps_to_work_area() {
        assert_eq!(anchored_edge(500, 84, 326, 20, 900), 258);
        assert_eq!(anchored_edge(258, 326, 84, 20, 900), 500);
        assert_eq!(anchored_edge(50, 84, 326, 20, 900), 20);
        assert_eq!(anchored_edge(-1100, 168, 652, -1200, 1200), -1200);
        assert_eq!(anchored_edge(980, 326, 84, 0, 960), 876);
    }
    #[test]
    fn cocoa_frame_keeps_the_toolbar_bottom_when_options_open_upward() {
        let (x, y, w, h) = cocoa_frame_from_top_left(100, 500, 594, 84, 1., 900.);
        assert_eq!((x, y, w, h), (100., 316., 594., 84.));
        let opened = cocoa_frame_from_top_left(100, 258, 594, 326, 1., 900.);
        assert_eq!(opened, (100., 316., 594., 326.));
        assert_eq!(y, opened.1);
        let closed = cocoa_frame_from_top_left(100, 500, 594, 84, 1., 900.);
        assert_eq!(closed, (100., 316., 594., 84.));
        assert_eq!(closed.1, opened.1);
        let retina = cocoa_frame_from_top_left(200, 1000, 1188, 168, 2., 900.);
        assert_eq!(retina, (100., 316., 594., 84.));
    }
    #[test]
    fn panel_focus_follows_hidden_to_shown_only() {
        assert!(panel_needs_focus(false));
        assert!(!panel_needs_focus(true));
    }
    #[test]
    fn shortcut_format_keeps_presets_and_rejects_malformed_input() {
        for key in [
            "",
            "Alt+Shift+S",
            "Control+Alt+Shift+S",
            "Alt+Shift+F8",
            "Shift+Super+7",
            "Control+Alt+F12",
        ] {
            assert!(validate_shortcut(key).is_ok());
            if !key.is_empty() {
                key.parse::<tauri_plugin_global_shortcut::Shortcut>()
                    .unwrap();
            }
        }
        for key in [
            "A",
            "Control+A",
            "Alt+Alt+S",
            "Control+Shift+",
            "Alt+Shift+F13",
            "Control+Shift+X\n",
            "Alt+Shift+Escape",
            "Alt+Shift+B+C",
        ] {
            assert!(validate_shortcut(key).is_err());
        }
    }
}
