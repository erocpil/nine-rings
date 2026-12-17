pub mod commands;
pub mod db;
mod desktop_lifecycle;
pub mod export;
mod fullscreen;
mod tray_window;
// Only restore auxiliary windows that were visible when the app was hidden.
static HIDDEN_AUXILIARY_WINDOWS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static JOB_OBJECT_ENABLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
mod macos_window;
pub mod service;
#[cfg(any(target_os = "windows", test))]
mod webview_profile;
mod window_geometry;
#[cfg(any(target_os = "macos", test))]
mod window_placement;

use std::sync::Mutex;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

/// ── Windows Job Object: 主进程退出时内核自动杀死所有子进程 ──
/// ...
/// 注意：此函数定义在 `startup_log!` 宏之前，因此只用 `log::*` 宏输出；
/// 调用处会额外用 `startup_log!` 写入文件日志。
#[cfg(target_os = "windows")]
fn setup_job_object_kill_on_close() -> Result<(), String> {
    use std::mem::size_of;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;

    /// 包装 `HANDLE` 使其可安全存于 `static OnceLock`。
    /// `HANDLE` 本质是 `*mut c_void`，不实现 `Send`/`Sync`。
    /// 但 Job Object handle 仅在主线程的 `run()` 入口处创建和存储，
    /// 此时没有其他线程存在，且此后仅被 leak 持有（永不读取），因此安全。
    struct JobHandle {
        // 句柄必须在进程生命周期内保持打开；字段名以下划线开头明确表示
        // 它只承担所有权/保活职责，不需要被业务代码读取。
        _handle: HANDLE,
    }
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    static JOB_HANDLE: OnceLock<JobHandle> = OnceLock::new();

    let (result, handle) = unsafe {
        let job = CreateJobObjectW(None, None).map_err(|e| format!("CreateJobObjectW: {:?}", e))?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Err(e) = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) {
            let _ = CloseHandle(job);
            return Err(format!("SetInformationJobObject: {:?}", e));
        }
        let r = AssignProcessToJobObject(job, GetCurrentProcess());
        (r, job)
    };
    match result {
        Ok(()) => {
            let _ = JOB_HANDLE.set(JobHandle { _handle: handle });
            JOB_OBJECT_ENABLED.store(true, std::sync::atomic::Ordering::Relaxed);
            log::info!("[JobObject] KILL_ON_CLOSE enabled — child processes auto-killed on exit");
            Ok(())
        }
        Err(e) => {
            log::warn!(
                "[JobObject] AssignProcessToJobObject: {:?} — child processes NOT auto-killed",
                e
            );
            unsafe {
                let _ = CloseHandle(handle);
            }
            Err(format!("{:?}", e))
        }
    }
}

/// 启动日志：写入 %TEMP%/nine-rings-startup.log（Windows 上 stderr 不可见）。
/// 格式包含完整日期、时区、PID 和平台，使用本地时间。
macro_rules! startup_log {
    ($($arg:tt)*) => {{
        let msg = format!($($arg)*);
        log::info!("{}", msg);
        let path = std::env::temp_dir().join("nine-rings-startup.log");
        let line = format!("[{} pid={} os={}] {}\n", chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.3f%:z"), std::process::id(), std::env::consts::OS, msg);
        let _ = std::fs::OpenOptions::new().create(true).append(true).open(&path)
            .map(|mut f| { let _ = std::io::Write::write_all(&mut f, line.as_bytes()); });
    }};
}

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
}

/// 应用数据目录 — 在 setup() 中计算一次，避免 IPC 命令中重复调用 app_data_dir()
pub struct DataDir(pub std::path::PathBuf);

const APP_IDENTIFIER: &str = "com.ninerings.desktop";
const LEGACY_APP_IDENTIFIER: &str = "com.ninerings.app";

/// Copy user data from the previous bundle identifier without replacing any
/// files already present under the current identifier. Keep the old directory
/// intact so the migration is reversible and interrupted copies can resume.
fn migrate_legacy_app_data(app_dir: &std::path::Path) -> std::io::Result<bool> {
    if app_dir.join("nine-rings.db").exists() {
        return Ok(false);
    }
    let Some(parent) = app_dir.parent() else {
        return Ok(false);
    };
    let legacy_dir = parent.join(LEGACY_APP_IDENTIFIER);
    if !legacy_dir.is_dir() {
        return Ok(false);
    }
    copy_missing_files(&legacy_dir, app_dir)?;
    Ok(true)
}

fn copy_missing_files(
    source: &std::path::Path,
    destination: &std::path::Path,
) -> std::io::Result<()> {
    match std::fs::symlink_metadata(destination) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                format!(
                    "migration destination is not a directory: {:?}",
                    destination
                ),
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(destination)?;
        }
        Err(error) => return Err(error),
    }
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let file_type = entry.file_type()?;
        let existing_destination = match std::fs::symlink_metadata(&destination_path) {
            Ok(metadata) => Some(metadata),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        if file_type.is_dir() {
            if existing_destination
                .as_ref()
                .is_none_or(|metadata| metadata.is_dir())
            {
                copy_missing_files(&source_path, &destination_path)?;
            }
        } else if file_type.is_file() && existing_destination.is_none() {
            // Stage the full copy beside its destination before publishing it.
            // If the app is interrupted, the next launch can safely retry
            // instead of mistaking a truncated database for a complete copy.
            let temporary_path = destination.join(format!(
                ".nine-rings-migration-{}.tmp",
                uuid::Uuid::new_v4()
            ));
            std::fs::copy(source_path, &temporary_path)?;
            match std::fs::rename(&temporary_path, &destination_path) {
                Ok(()) => {}
                Err(error) if destination_path.exists() => {
                    let _ = std::fs::remove_file(&temporary_path);
                    log::debug!(
                        "migration kept existing file {:?}: {}",
                        destination_path,
                        error
                    );
                }
                Err(error) => {
                    let _ = std::fs::remove_file(&temporary_path);
                    return Err(error);
                }
            }
        }
    }
    Ok(())
}

/// 统一切换主窗口全屏。macOS 的 frameless 窗口不能依赖 Cocoa 原生
/// `toggleFullScreen:` 菜单动作；Tauri 的 set_fullscreen 路径会临时补齐
/// 所需 window style mask，进入和退出均可靠。
fn toggle_main_window_fullscreen(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let target = window.clone();
        if let Err(error) = window.run_on_main_thread(move || toggle_window_fullscreen(&target)) {
            log::warn!("failed to schedule main window fullscreen: {}", error);
        }
    }
}

fn toggle_window_fullscreen(window: &tauri::WebviewWindow) {
    let is_fullscreen = window.is_fullscreen().unwrap_or(false);
    if let Err(error) = fullscreen::set_fullscreen(window, !is_fullscreen) {
        log::warn!("failed to toggle main window fullscreen: {}", error);
        #[cfg(target_os = "linux")]
        return;
    }

    // Linux frameless WebKitGTK 退出全屏后不会自动 reflow。
    #[cfg(target_os = "linux")]
    {
        std::thread::sleep(std::time::Duration::from_millis(50));
        if let Ok(size) = window.inner_size() {
            let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                size.width + 1,
                size.height,
            )));
            std::thread::sleep(std::time::Duration::from_millis(16));
            let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                size.width,
                size.height,
            )));
        }
    }
}

/// Shared shutdown path for tray and confirmed keyboard exit.
fn graceful_quit(app: &tauri::AppHandle, source: &str) {
    let started = std::time::Instant::now();
    startup_log!(
        "quit requested source={} jobObject={}",
        source,
        JOB_OBJECT_ENABLED.load(std::sync::atomic::Ordering::Relaxed)
    );
    if let (Some(data_dir), Some(window)) =
        (app.try_state::<DataDir>(), app.get_webview_window("main"))
    {
        let saved = window_geometry::save_if_normal(&window, &data_dir.0);
        startup_log!(
            "window geometry exit save source={} saved={} size={:?} maximized={} minimized={} fullscreen={}",
            source,
            saved,
            window.inner_size().ok(),
            window.is_maximized().unwrap_or(false),
            window.is_minimized().unwrap_or(false),
            window.is_fullscreen().unwrap_or(false)
        );
    } else {
        startup_log!(
            "window geometry exit save skipped: main window or data directory unavailable"
        );
    }
    let lifecycle = app.try_state::<desktop_lifecycle::DesktopLifecycle>();
    if let Some(ref status) = lifecycle {
        status.phase("checkpoint", None);
    }
    for (_, window) in app.webview_windows() {
        let _ = window.hide();
    }
    if let Some(state) = app.try_state::<AppState>() {
        match state.db.lock() {
            Ok(conn) => {
                let result = desktop_lifecycle::checkpoint(&conn, "TRUNCATE");
                startup_log!(
                    "quit checkpoint: {} total={}ms",
                    result,
                    started.elapsed().as_millis()
                );
                if !result.starts_with("busy=0,") {
                    if let Some(ref status) = lifecycle {
                        status.phase("checkpoint", Some(result));
                    }
                }
            }
            Err(e) => {
                startup_log!("quit database lock failed: {}", e);
                if let Some(ref status) = lifecycle {
                    status.phase("checkpoint", Some(e.to_string()));
                }
            }
        }
    }
    if let Some(ref status) = lifecycle {
        status.phase("cleanup", None);
    }
    let cleanup = std::time::Instant::now();
    app.cleanup_before_exit();
    startup_log!(
        "quit cleanup={}ms total={}ms; requesting native exit",
        cleanup.elapsed().as_millis(),
        started.elapsed().as_millis()
    );
    if let Some(ref status) = lifecycle {
        status.phase("exit-requested", None);
    }
    app.exit(0);
}

/// Replace the default Cocoa Quit action, which terminates before the WebView
/// can show a confirmation or flush pending edits. Keep the other native items.
#[cfg(target_os = "macos")]
fn install_macos_quit_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::MenuItemKind;
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    // Tauri's default menu starts with the application submenu; Quit is last.
    if let Some(MenuItemKind::Submenu(submenu)) = menu.items()?.first() {
        let items = submenu.items()?;
        if let Some(MenuItemKind::Predefined(quit)) = items.last() {
            let replacement = MenuItemBuilder::with_id("nine-rings-confirm-quit", quit.text()?)
                .accelerator("Command+Q")
                .build(app)?;
            submenu.remove_at(items.len() - 1)?;
            submenu.append(&replacement)?;
        }
    }
    Ok(())
}

/// Tauri/muda 的预定义 macOS 全屏菜单直接调用 Cocoa `toggleFullScreen:`，
/// 对 `decorations: false` 的窗口只能退出、不能可靠进入。保留默认菜单
/// 结构，但把 View 中的预定义项替换成普通菜单项，由事件处理器显式调用
/// `set_fullscreen`。
#[cfg(target_os = "macos")]
fn install_macos_fullscreen_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::MenuItemKind;

    let Some(menu) = app.menu() else {
        return Ok(());
    };
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        if submenu.text()? != "View" {
            continue;
        }

        let replacement =
            MenuItemBuilder::with_id("nine-rings-toggle-fullscreen", "Toggle Full Screen")
                .accelerator("Control+Command+F")
                .build(app)?;
        if let Some(index) = submenu
            .items()?
            .iter()
            .position(|entry| matches!(entry, MenuItemKind::Predefined(_)))
        {
            submenu.remove_at(index)?;
            submenu.insert(&replacement, index)?;
        } else {
            submenu.append(&replacement)?;
        }
        break;
    }
    Ok(())
}

/// 切换主窗口显示/隐藏（Alt+Y 等 toggle 型快捷键）
fn toggle_main_window(app: &tauri::AppHandle) {
    startup_log!("toggle_main_window called");
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(true);
        let focused = window.is_focused().unwrap_or(false);
        let hide = tray_window::should_hide(visible, minimized, focused);
        startup_log!(
            "toggle_main_window: visible={} minimized={} focused={} action={}",
            visible,
            minimized,
            focused,
            if hide { "hide" } else { "recall" }
        );
        if hide {
            startup_log!("toggle_main_window: hiding");
            hide_main_window_to_tray(&window);
        } else {
            show_main_window(app);
        }
    }
}

pub(crate) fn hide_main_window_to_tray(window: &tauri::WebviewWindow) {
    if let Ok(mut hidden) = HIDDEN_AUXILIARY_WINDOWS.lock() {
        for (label, auxiliary) in window.app_handle().webview_windows() {
            if label != "main" && auxiliary.is_visible().unwrap_or(false) {
                match auxiliary.hide() {
                    Ok(()) => {
                        if !hidden.contains(&label) {
                            hidden.push(label);
                        }
                    }
                    Err(error) => {
                        startup_log!("hide auxiliary window failed: {}: {}", label, error)
                    }
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    let result = macos_window::hide_to_tray(window);
    #[cfg(not(target_os = "macos"))]
    let result = window.hide();
    if let Err(error) = result {
        startup_log!("hide to tray failed: {}", error);
    }
}

/// 显示主窗口（托盘点击、二次启动等需确保显示的场景）
fn show_main_window(app: &tauri::AppHandle) {
    startup_log!("show_main_window called");
    if let Some(window) = app.get_webview_window("main") {
        startup_log!(
            "show_main_window: window found, calling show (visible={})",
            window.is_visible().unwrap_or(false)
        );
        let _ = window.show();
        let _ = window.unminimize();
        if let Ok(mut hidden) = HIDDEN_AUXILIARY_WINDOWS.lock() {
            for label in hidden.drain(..) {
                if let Some(auxiliary) = app.get_webview_window(&label) {
                    if let Err(error) = auxiliary.show() {
                        startup_log!("restore auxiliary window failed: {}: {}", label, error);
                    }
                }
            }
        }
        let _ = window.set_focus();
        #[cfg(target_os = "windows")]
        bump_webview2(&window);
    } else {
        startup_log!("show_main_window: NO main window found!");
    }
}

/// Windows WebView2 hide/show 后合成器偶尔不会立即重绘。
///
/// 旧策略通过取消/恢复最大化或 ±1px resize 强制刷新，会让窗口和整个
/// Web 前端连续经历两次 viewport 变化；最大化窗口恢复时尤其明显。这里
/// 直接让 Win32 重绘主窗口及其 WebView2 子窗口，不再改变任何窗口几何。
#[cfg(target_os = "windows")]
fn bump_webview2(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    const RDW_INVALIDATE: u32 = 0x0001;
    const RDW_ALLCHILDREN: u32 = 0x0080;
    const RDW_UPDATENOW: u32 = 0x0100;

    #[link(name = "user32")]
    extern "system" {
        fn RedrawWindow(
            hwnd: *mut c_void,
            update_rect: *const c_void,
            update_region: *mut c_void,
            flags: u32,
        ) -> i32;
    }

    startup_log!("bump_webview2 called (geometry-preserving redraw)");
    match window.hwnd() {
        Ok(hwnd) => {
            // SAFETY: hwnd 由当前仍存活的 Tauri WebviewWindow 提供；空的 rect
            // 与 region 表示重绘整个窗口，RDW_ALLCHILDREN 同时覆盖 WebView2。
            let result = unsafe {
                RedrawWindow(
                    hwnd.0,
                    std::ptr::null(),
                    std::ptr::null_mut(),
                    RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW,
                )
            };
            startup_log!("bump_webview2 done (RedrawWindow result={})", result);
        }
        Err(error) => {
            startup_log!("bump_webview2: hwnd() failed: {}", error);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 根据环境变量计算应用本地数据目录（Windows only）。
/// 在 Tauri 初始化前即可调用，用于在 WebView2 启动前尝试清理旧 profile。
#[cfg(target_os = "windows")]
fn app_local_data_dir() -> Option<std::path::PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|p| std::path::PathBuf::from(p).join(APP_IDENTIFIER))
}

pub fn run() {
    // ── 根治：主进程退出时内核自动杀死所有 WebView2 子进程 ──
    #[cfg(target_os = "windows")]
    match setup_job_object_kill_on_close() {
        Ok(()) => {
            startup_log!("JobObject: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE enabled");
        }
        Err(e) => {
            startup_log!("JobObject: FAILED to enable KILL_ON_CLOSE — {} — child processes will NOT be auto-killed on exit", e);
        }
    }

    // ── 清理 WebView2 可再生缓存（白屏修复 — 必须在 WebView2 启动前）──
    // 不删除整个 profile：Local Storage 中保存着窗口布局、最后文档和阅读位置。
    #[cfg(target_os = "windows")]
    if let Some(local_dir) = app_local_data_dir() {
        let ebwebview = local_dir.join("EBWebView");
        let report = webview_profile::clean_webview2_caches(&ebwebview);
        for path in report.removed {
            startup_log!("pre-tauri: removed WebView2 cache {:?}", path);
        }
        for (path, error) in report.failed {
            startup_log!(
                "pre-tauri: cannot remove WebView2 cache {:?}: {}",
                path,
                error
            );
        }
    }

    // WebView2 诊断与修复环境变量：
    //   --disable-gpu: 避免 GPU 驱动/shaders 导致的白屏（兜底）
    //   --enable-logging --v=1: 输出详细日志到 %TEMP%/webview2_debug.log，方便定位问题
    #[cfg(target_os = "windows")]
    {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-gpu --enable-logging --v=1",
        );
        startup_log!("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS set");
    }

    startup_log!(
        "=== nine-rings v{} ({}) startup begin ===",
        env!("CARGO_PKG_VERSION"),
        env!("GIT_HASH")
    );
    env_logger::init();
    startup_log!("env_logger initialized");

    startup_log!("building tauri app...");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            startup_log!("single_instance: second launch detected, showing main window");
            show_main_window(app);
        }))
        .on_page_load(|webview, payload| {
            startup_log!(
                "page_load: label={} event={:?} url={}",
                webview.label(),
                payload.event(),
                payload.url()
            );
        })
        .setup(|app| {
            startup_log!("setup() begin");
            let app_dir = app
                .path()
                .app_data_dir()
                .expect("failed to get app data dir");
            startup_log!("application identifier={}", APP_IDENTIFIER);
            startup_log!("app_data_dir={:?}", app_dir);
            if migrate_legacy_app_data(&app_dir)? {
                startup_log!("legacy application data copied to the current identifier directory");
            }
            std::fs::create_dir_all(&app_dir)?;
            if let Some(window) = app.get_webview_window("main") {
                window_geometry::restore(&window, &app_dir);
                startup_log!(
                    "window geometry startup restore path={:?} size={:?}",
                    app_dir.join("window-geometry.json"),
                    window.inner_size().ok()
                );
            }
            let job = if cfg!(target_os = "windows") {
                Some(JOB_OBJECT_ENABLED.load(std::sync::atomic::Ordering::Relaxed))
            } else {
                None
            };
            app.manage(desktop_lifecycle::DesktopLifecycle::begin(&app_dir, job));
            let lifecycle = app.state::<desktop_lifecycle::DesktopLifecycle>();
            startup_log!(
                "session={} previousAbnormal={}",
                lifecycle.snapshot().current.id,
                lifecycle.snapshot().recovery.abnormal
            );
            let db_path = app_dir.join("nine-rings.db");
            log::info!("database path: {:?}", db_path);

            startup_log!("opening database...");
            let db_size_before = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
            startup_log!("db file: {:?} ({} bytes)", db_path, db_size_before);
            let conn = rusqlite::Connection::open(&db_path).map_err(|e| {
                lifecycle.phase("startup-failed", Some(e.to_string()));
                startup_log!("database open failed: {}", e);
                e
            })?;
            let healthy = lifecycle.check_database(&conn);
            let report = lifecycle.snapshot();
            startup_log!(
                "startup recovery: {} checkpoint={:?}",
                report.recovery.message,
                report.recovery.checkpoint
            );
            // WAL 模式：写入先到 WAL 文件，定期合并回主 DB。
            // 即使进程被暴力终止，WAL 中的完整事务也不会丢
            // （SQLite 下次打开时自动恢复）。
            if healthy {
                conn.execute_batch("PRAGMA journal_mode=WAL;")?;
            }
            startup_log!("running migrations...");
            if healthy {
                db::migrations::run(&conn).inspect_err(|e| {
                    lifecycle.phase("startup-failed", Some(e.to_string()));
                })?;
            }
            startup_log!("migrations done");

            // 加载配置
            startup_log!("loading config...");
            let config_path = app_dir.join("config.json");
            startup_log!(
                "config file exists: {}, path: {:?}",
                config_path.exists(),
                config_path
            );
            let user_config = commands::config::read_config(&app_dir);
            startup_log!("config loaded (theme: {})", user_config.theme);
            app.manage(Mutex::new(user_config));
            app.manage(DataDir(app_dir.clone()));
            app.manage(commands::image_library::ImageLibrary::load(&app_dir));
            app.manage(commands::local_files::LocalFiles::load(&app_dir));
            startup_log!("state managed (config)");

            app.manage(AppState {
                db: Mutex::new(conn),
            });
            startup_log!("state managed");

            #[cfg(target_os = "macos")]
            install_macos_fullscreen_menu(app)?;
            #[cfg(target_os = "macos")]
            install_macos_quit_menu(app)?;
            #[cfg(target_os = "macos")]
            commands::native_menu::install(app)?;

            // ── 系统托盘 ──
            startup_log!("setting up tray...");
            match (|| -> Result<_, Box<dyn std::error::Error>> {
                let show = MenuItemBuilder::with_id("show", "显示九环").build(app)?;
                let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
                let menu = MenuBuilder::new(app).item(&show);
                let menu = menu.separator().item(&quit).build()?;

                TrayIconBuilder::new()
                    .icon(app.default_window_icon().unwrap().clone())
                    .menu(&menu)
                    .tooltip("九环 · 左键显隐 · 右键菜单")
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button,
                            button_state,
                            ..
                        } = event
                        {
                            if button != MouseButton::Left || button_state != MouseButtonState::Down
                            {
                                return;
                            }
                            let app = tray.app_handle();
                            if let Some(window) = app.get_webview_window("main") {
                                let visible = window.is_visible().unwrap_or(false);
                                let minimized = window.is_minimized().unwrap_or(true);
                                let focused = window.is_focused().unwrap_or(false);
                                let hide = tray_window::should_hide(visible, minimized, focused);
                                startup_log!(
                                    "tray click: visible={} minimized={} focused={} action={}",
                                    visible,
                                    minimized,
                                    focused,
                                    if hide { "hide" } else { "recall" }
                                );
                                if hide {
                                    hide_main_window_to_tray(&window);
                                } else {
                                    show_main_window(app);
                                }
                            }
                        }
                    })
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "show" => {
                            show_main_window(app);
                        }
                        "quit" => {
                            graceful_quit(app, "tray");
                        }
                        _ => {}
                    })
                    .build(app)?;

                Ok(())
            })() {
                Ok(()) => {
                    startup_log!("tray icon created");
                    log::info!("tray icon created");
                }
                Err(e) => {
                    startup_log!("tray FAILED: {}", e);
                    log::error!(
                        "failed to create tray icon: {} (app will run without tray)",
                        e
                    );
                }
            }

            // ── Alt+Y 系统级全局热键 ──
            {
                startup_log!("registering Alt+Y shortcut...");
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                use tauri_plugin_global_shortcut::ShortcutState;

                let app_h = app.handle().clone();
                if let Err(e) =
                    app.global_shortcut()
                        .on_shortcut("Alt+Y", move |_app, _s, event| {
                            if event.state == ShortcutState::Pressed {
                                toggle_main_window(&app_h);
                            }
                        })
                {
                    startup_log!("Alt+Y shortcut FAILED: {}", e);
                    log::warn!("failed to register Alt+Y global shortcut: {}", e);
                } else {
                    startup_log!("Alt+Y shortcut registered");
                }
            }

            // ── F11 全屏切换（macOS 使用系统标准 ⌃⌘F）──
            #[cfg(not(target_os = "macos"))]
            {
                startup_log!("registering F11 shortcut...");
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                use tauri_plugin_global_shortcut::ShortcutState;

                let app_h = app.handle().clone();
                if let Err(e) = app
                    .global_shortcut()
                    .on_shortcut("F11", move |_app, _s, event| {
                        if event.state == ShortcutState::Pressed {
                            toggle_main_window_fullscreen(&app_h);
                        }
                    })
                {
                    startup_log!("F11 shortcut FAILED: {}", e);
                    log::warn!("failed to register F11 global shortcut: {}", e);
                } else {
                    startup_log!("F11 shortcut registered");
                }
            }

            startup_log!("setup() complete, returning Ok(())");
            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            if let Some(command) = event.id().as_ref().strip_prefix("nr-menu:") {
                use tauri::Emitter;
                // App-wide menus remain visible in print-preview windows. They
                // must not mutate the retained main document behind that view.
                if !app
                    .get_webview_window("main")
                    .is_some_and(|window| window.is_focused().unwrap_or(false))
                {
                    return;
                }
                let _ = app.emit_to("main", "nine-rings:native-menu", command);
            }
            #[cfg(target_os = "macos")]
            if event.id().as_ref() == "nine-rings-confirm-quit" {
                use tauri::Emitter;
                show_main_window(app);
                let _ = app.emit_to("main", "nine-rings:confirm-quit", ());
            }
            if event.id().as_ref() == "nine-rings-toggle-fullscreen" {
                toggle_main_window_fullscreen(app);
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(files) = window.try_state::<commands::local_files::LocalFiles>() {
                    files.release_window_watches(window.label());
                }
            }
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::CloseRequested { .. }
                )
            {
                if let Some(data_dir) = window.app_handle().try_state::<DataDir>() {
                    if let Some(webview) = window.app_handle().get_webview_window("main") {
                        window_geometry::save_if_normal(&webview, &data_dir.0);
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                startup_log!("window_event CloseRequested label={}", window.label());
                api.prevent_close();
                if let Some(main) = window.app_handle().get_webview_window("main") {
                    hide_main_window_to_tray(&main);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::local_files::local_files_choose,
            commands::local_files::local_files_roots,
            commands::local_files::local_files_display_path,
            commands::local_files::local_files_remove,
            commands::local_files::local_files_rename,
            commands::local_files::local_files_create,
            commands::local_files::local_files_move,
            commands::local_files::local_files_transfer,
            commands::local_files::local_files_cancel_transfer,
            commands::local_files::local_files_trash,
            commands::local_files::local_files_list,
            commands::local_files::local_files_watch,
            commands::local_files::local_files_unwatch,
            commands::local_files::local_files_resolve_link,
            commands::local_files::local_files_read,
            commands::local_files::local_files_write,
            commands::local_files::local_files_read_asset,
            commands::local_files::local_files_stat,
            commands::local_files::local_files_digest,
            commands::local_files::local_files_save_as,
            commands::local_files::local_files_open_external,
            commands::local_files::local_files_properties,
            commands::image_library::image_library_choose,
            commands::image_library::image_library_roots,
            commands::image_library::image_library_remove,
            commands::image_library::image_library_list,
            commands::image_library::image_library_read,
            commands::image_library::image_library_stat,
            commands::image_library::image_library_watch,
            commands::image_library::image_library_unwatch,
            commands::native_menu::update_native_menu,
            commands::window::quit_application,
            commands::window::get_desktop_recovery_status,
            commands::system_info::get_system_info,
            commands::window::set_window_fullscreen,
            commands::window::hide_window_to_tray,
            commands::window::toggle_window_maximize,
            commands::window::toggle_window_vertical_extent,
            commands::external_link::open_external_link,
            commands::doc_tree::get_document_source_formats,
            commands::doc_tree::get_document_summaries,
            commands::search_projection::get_search_text_rebuild,
            commands::search_projection::apply_search_text_rebuild,
            commands::protection::protection_snapshot,
            commands::protection::protected_paths_list,
            commands::protection::protection_commit,
            commands::note::get_note,
            commands::note::update_note_order,
            commands::note::search_notes,
            commands::note::get_notes_by_tag,
            commands::note::get_all_tags,
            commands::note::upsert_note,
            commands::config::get_config,
            commands::config::set_config,
            commands::export::export_data,
            commands::window::open_pdf_print_preview,
            commands::window::print_pdf_document,
            commands::window::save_rendered_html,
            commands::export::import_data,
            commands::export::export_to_file,
            commands::export::export_binary_to_file,
            commands::export::import_from_file,
            commands::export::read_import_file,
            commands::export::get_deleted_notes,
            commands::export::restore_note,
            commands::export::permanently_delete_note,
            commands::export::clean_old_deleted,
            commands::doc_tree::search_docs,
            commands::doc_tree::get_notes_by_path,
            commands::doc_tree::get_all_concepts,
            commands::template::delete_template,
            commands::query::db_query,
            commands::query::db_exec,
            commands::query::db_transaction,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { code, .. } => {
                startup_log!("native ExitRequested code={:?}", code)
            }
            tauri::RunEvent::Exit => {
                startup_log!("native Exit observed; OS child teardown is not yet verified");
                if let Some(state) = app.try_state::<desktop_lifecycle::DesktopLifecycle>() {
                    state.phase("exited", None);
                }
            }
            _ => {}
        });
    startup_log!("=== nine-rings exiting ===");
}

#[cfg(test)]
mod app_data_migration_tests {
    use super::{
        copy_missing_files, migrate_legacy_app_data, APP_IDENTIFIER, LEGACY_APP_IDENTIFIER,
    };
    use std::path::PathBuf;

    fn test_root() -> PathBuf {
        std::env::temp_dir().join(format!("nine-rings-migration-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn bundle_identifier_avoids_the_macos_app_extension_and_migration_tracks_it() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let identifier = config["identifier"].as_str().unwrap();
        assert_eq!(identifier, APP_IDENTIFIER);
        assert!(!identifier.ends_with(".app"));
        assert_ne!(APP_IDENTIFIER, LEGACY_APP_IDENTIFIER);
    }

    #[test]
    fn copies_legacy_data_without_overwriting_and_keeps_legacy_copy() {
        let root = test_root();
        let legacy = root.join("com.ninerings.app");
        let current = root.join("com.ninerings.desktop");
        std::fs::create_dir_all(legacy.join("reader")).unwrap();
        std::fs::write(legacy.join("nine-rings.db"), b"legacy-db").unwrap();
        std::fs::write(legacy.join("config.json"), b"legacy-config").unwrap();
        std::fs::write(legacy.join("reader/progress.json"), b"reader-progress").unwrap();
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(current.join("config.json"), b"current-config").unwrap();

        assert!(migrate_legacy_app_data(&current).unwrap());
        assert_eq!(
            std::fs::read(current.join("nine-rings.db")).unwrap(),
            b"legacy-db"
        );
        assert_eq!(
            std::fs::read(current.join("config.json")).unwrap(),
            b"current-config"
        );
        assert_eq!(
            std::fs::read(current.join("reader/progress.json")).unwrap(),
            b"reader-progress"
        );
        assert_eq!(
            std::fs::read(legacy.join("nine-rings.db")).unwrap(),
            b"legacy-db"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn does_not_copy_legacy_data_over_an_existing_current_database() {
        let root = test_root();
        let legacy = root.join("com.ninerings.app");
        let current = root.join("com.ninerings.desktop");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(legacy.join("nine-rings.db"), b"legacy-db").unwrap();
        std::fs::write(current.join("nine-rings.db"), b"current-db").unwrap();

        assert!(!migrate_legacy_app_data(&current).unwrap());
        assert_eq!(
            std::fs::read(current.join("nine-rings.db")).unwrap(),
            b"current-db"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copies_nested_files_and_creates_missing_directories() {
        let root = test_root();
        let source = root.join("source");
        let destination = root.join("destination");
        std::fs::create_dir_all(source.join("nested")).unwrap();
        std::fs::write(source.join("nested/value"), b"value").unwrap();
        copy_missing_files(&source, &destination).unwrap();
        assert_eq!(
            std::fs::read(destination.join("nested/value")).unwrap(),
            b"value"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
