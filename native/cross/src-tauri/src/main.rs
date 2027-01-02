#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod buffers;
use cross_files::{capture, pictures};
mod close_policy;
mod document_library;
mod editor_session;
mod editor_window;
mod external_open;
mod file_clipboard;
mod git_review;
#[cfg(target_os = "macos")]
mod macos_zoom;
mod remote;
mod tools;
mod transfer;
mod tray;
mod view_menu;
mod window_activation;
#[cfg(any(target_os = "macos", test))]
mod window_zoom;
use close_policy::ClosePolicy;
use nine_rings_file_host::local_files;
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

struct StartupNotices(std::sync::Mutex<Vec<String>>);

fn main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main workbench window may control its lifetime".into());
    }
    Ok(())
}
/// Canonical like granted roots, so `~` input can be matched against them.
/// Knowing this path grants no access.
#[tauri::command]
fn workbench_home_directory(window: tauri::WebviewWindow) -> Result<String, String> {
    if main_window(&window).is_err() {
        editor_window::editor(&window)?;
    }
    let home = window
        .path()
        .home_dir()
        .map_err(|error| error.to_string())?;
    let home = std::fs::canonicalize(home).map_err(|error| error.to_string())?;
    Ok(home.to_string_lossy().into_owned())
}
#[tauri::command]
async fn workbench_show_manual(window: tauri::WebviewWindow) -> Result<(), String> {
    if main_window(&window).is_err() {
        editor_window::editor(&window)?;
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        static CREATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _creation = CREATION.lock().map_err(|_| "手册窗口状态不可用")?;
        let manual = match app.get_webview_window("workbench-manual") {
            Some(window) => window,
            None => tauri::WebviewWindowBuilder::new(
                &app,
                "workbench-manual",
                tauri::WebviewUrl::App("cross-manual.html".into()),
            )
            .title("Cross 用户手册")
            .inner_size(740., 800.)
            .min_inner_size(360., 420.)
            .build()
            .map_err(|error| error.to_string())?,
        };
        manual.unminimize().map_err(|error| error.to_string())?;
        manual.show().map_err(|error| error.to_string())?;
        manual.set_focus().map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
fn workbench_ready(
    window: tauri::WebviewWindow,
    policy: tauri::State<'_, ClosePolicy>,
) -> Result<(), String> {
    main_window(&window)?;
    policy.ready();
    if let Ok(mut notices) = window.state::<StartupNotices>().0.lock() {
        if !notices.is_empty() {
            let omitted = notices.len().saturating_sub(8);
            let mut message = notices
                .iter()
                .take(8)
                .cloned()
                .collect::<Vec<_>>()
                .join("\n\n");
            if omitted > 0 {
                message.push_str(&format!("\n另有 {omitted} 项，请检查应用数据目录。"));
            }
            notices.clear();
            window
                .dialog()
                .message(message)
                .title("Cross · 恢复记录")
                .kind(MessageDialogKind::Warning)
                .show(|_| {});
        }
    }
    Ok(())
}
#[tauri::command]
async fn workbench_hide_browser(window: tauri::WebviewWindow) -> Result<(), String> {
    main_window(&window)?;
    hide_workbench(window.app_handle());
    Ok(())
}
#[tauri::command]
fn workbench_confirm_close(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    policy: tauri::State<'_, ClosePolicy>,
) -> Result<(), String> {
    main_window(&window)?;
    if window.state::<tools::ToolJobs>().active() {
        return Err("命令行工具仍在运行，请等待执行完成后退出。".into());
    }
    if let Some(target) = editor_window::window(&app) {
        return editor_window::request_close(&app, target.label(), true);
    }
    if policy.confirm() {
        app.exit(0);
    }
    Ok(())
}
#[tauri::command]
fn workbench_set_view_menu(
    window: tauri::WebviewWindow,
    menu: tauri::State<'_, view_menu::ViewMenu>,
    enabled: bool,
    show_hidden: bool,
) -> Result<(), String> {
    main_window(&window)?;
    menu.set_hidden(&window, enabled, show_hidden)
        .map_err(|e| e.to_string())
}
#[tauri::command]
async fn workbench_toggle_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    main_window(&window)?;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            #[cfg(target_os = "macos")]
            let result = macos_zoom::toggle(&target);
            #[cfg(not(target_os = "macos"))]
            let result = target.is_fullscreen().and_then(|fullscreen| {
                if fullscreen {
                    return Ok(());
                }
                target.is_maximized().and_then(|maximized| {
                    if maximized {
                        target.unmaximize()
                    } else {
                        target.maximize()
                    }
                })
            });
            let _ = sender.try_send(result.map_err(|error| error.to_string()));
        })
        .map_err(|error| error.to_string())?;
    receiver.recv().await.ok_or("Window zoom cancelled")?
}
fn show_workbench(app: &tauri::AppHandle) {
    app.state::<ClosePolicy>().take_deferred_hide();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
fn show_last_window(app: &tauri::AppHandle) {
    let label = app.state::<window_activation::WindowActivation>().current();
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        show_workbench(app);
    }
}
fn hide_workbench(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Closing and tray toggling share the same fullscreen-to-hidden transition.
    if window.is_fullscreen().unwrap_or(false) {
        window.state::<ClosePolicy>().defer_hide();
        if window.set_fullscreen(false).is_err() {
            window.state::<ClosePolicy>().take_deferred_hide();
            let _ = window.hide();
        }
    } else {
        let _ = window.hide();
    }
}
fn main() {
    #[cfg(target_os = "linux")]
    // SAFETY: this runs before the Tauri runtime and WebKitGTK initialization.
    unsafe {
        nine_rings_file_host::webkit_renderer::configure_at_startup();
    }
    let context = tauri::generate_context!();
    let (open_requests, requests) = tauri::async_runtime::channel(32);
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = external_open::argument_paths(
                argv.into_iter().skip(1).map(std::ffi::OsString::from),
                std::path::Path::new(&cwd),
            );
            if !external_open::submit(app, paths) {
                show_last_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(capture::panel::Studio::default())
        .manage(ClosePolicy::default())
        .manage(window_activation::WindowActivation::default())
        .manage(editor_window::EditorWindows::default())
        .manage(external_open::Requests(open_requests))
        .manage(file_clipboard::FileClipboard::default())
        .manage(git_review::GitReview::default())
        .manage(nine_rings_file_host::window_access::FileWindowAccess::default())
        .manage(tools::ToolJobs::default())
        .manage(transfer::Transfers::default())
        .setup(move |app| {
            view_menu::install(app)?;
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                macos_zoom::install(&window)?;
            }
            tray::install(app)?;
            match app
                .handle()
                .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            {
                Ok(()) => capture::panel::restore(app.handle()),
                Err(error) => eprintln!("Global shortcuts unavailable: {error}"),
            }
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let library = local_files::LocalFiles::load(&directory);
            let mut notices = Vec::new();
            app.manage(remote::RemoteRoots::load(
                &directory.join("remote-roots.json"),
            ));
            app.manage(buffers::batch::Destinations::default());
            app.manage(buffers::BufferDocuments::load(
                &directory.join("editor-documents"),
                &mut notices,
            ));
            let mut sessions = editor_session::EditorSessionStore::load(
                &directory.join("editor-session.json"),
                &mut notices,
            );
            if let Err(error) = sessions.recover_relocation(&library, &mut notices) {
                notices.push(format!("移动记录暂不可用（{error}）。"));
            }
            app.manage(document_library::DocumentLibrary::new(&directory));
            app.manage(library);
            app.manage(sessions);
            view_menu::refresh_reopen(app.handle());
            app.manage(StartupNotices(std::sync::Mutex::new(notices)));
            app.state::<editor_session::EditorSessionStore>()
                .restoring
                .store(true, std::sync::atomic::Ordering::SeqCst);
            let cwd = std::env::current_dir().unwrap_or_default();
            external_open::submit(
                app.handle(),
                external_open::argument_paths(std::env::args_os().skip(1), &cwd),
            );
            tauri::async_runtime::spawn(external_open::process(app.handle().clone(), requests));
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                if window.label().starts_with("workbench-editor-") {
                    editor_window::focused(window.app_handle(), window.label());
                }
                window
                    .state::<window_activation::WindowActivation>()
                    .record(window.label());
                #[cfg(target_os = "macos")]
                view_menu::focus_application_menu(window.app_handle(), window.label());
            }
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::Resized(_))
                && !window.is_fullscreen().unwrap_or(true)
                && window.state::<ClosePolicy>().take_deferred_hide()
            {
                let _ = window.hide();
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                capture::panel::destroyed(window.app_handle(), window.label());
                window
                    .state::<file_clipboard::FileClipboard>()
                    .release_window(window.app_handle(), window.label());
                if window.label().starts_with("workbench-editor-") {
                    editor_window::destroyed(window.app_handle(), window.label());
                    #[cfg(target_os = "macos")]
                    view_menu::forget_editor(window.app_handle(), window.label());
                }
                if let Some(files) = window.try_state::<local_files::LocalFiles>() {
                    files.release_window_watches(window.label());
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label().starts_with("workbench-editor-") {
                    api.prevent_close();
                    let _ =
                        editor_window::request_close(window.app_handle(), window.label(), false);
                }
                if window.label().starts_with("cross-capture-") {
                    // Match the in-window close control: Annotator decides whether to
                    // confirm discarding unsaved marks before layout("close").
                    api.prevent_close();
                    let _ = window.emit("capture:request-close", ());
                }
                if window.label() == "main" {
                    api.prevent_close();
                    // Hiding retains editors, drafts and running jobs. Only confirmed quit destroys them.
                    hide_workbench(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            remote::workbench_remote_connect,
            remote::workbench_remote_roots,
            remote::workbench_remote_remove,
            remote::workbench_remote_request,
            remote::workbench_encoded_text_digest,
            transfer::workbench_transfer_review,
            transfer::workbench_transfer_scan,
            transfer::workbench_transfer_mkdir,
            transfer::workbench_transfer_retire,
            transfer::workbench_transfer_copy,
            transfer::workbench_transfer_cancel,
            file_clipboard::workbench_file_clipboard,
            document_library::workbench_library_list,
            document_library::workbench_library_search,
            document_library::workbench_library_create,
            document_library::workbench_library_import,
            document_library::workbench_library_open,
            document_library::workbench_library_read,
            document_library::workbench_library_write,
            buffers::workbench_new_document,
            buffers::workbench_buffer_read,
            buffers::workbench_buffer_checkpoint,
            buffers::workbench_buffer_snapshot,
            buffers::workbench_buffer_save,
            buffers::batch::workbench_buffer_choose_destination,
            buffers::batch::workbench_buffer_check_destinations,
            buffers::batch::workbench_buffer_release_destination,
            buffers::workbench_buffer_discard,
            buffers::workbench_reopen_drafts,
            editor_window::workbench_window_role,
            editor_window::workbench_editor_presence,
            editor_window::occupants::workbench_editor_occupants,
            editor_window::occupants::workbench_editor_release_tabs,
            editor_window::workbench_open_editor,
            editor_window::workbench_open_in_new_editor,
            editor_window::open_pdf_print_preview,
            editor_window::print_pdf_document,
            editor_window::save_rendered_html,
            editor_window::relocation::workbench_move_open_file,
            editor_window::relocation::workbench_editor_relocation_reply,
            editor_window::relocation::workbench_editor_relocation_preferences_done,
            editor_window::workbench_follow_editor_link,
            editor_window::workbench_editor_open_tree_file,
            editor_window::workbench_editor_link_origin,
            editor_window::workbench_editor_state,
            editor_window::workbench_buffer_watch,
            editor_window::workbench_editor_select,
            editor_window::workbench_editor_reorder,
            editor_window::workbench_editor_remove,
            editor_window::workbench_editor_reopen_closed_tab,
            editor_window::workbench_editor_saved,
            editor_window::workbench_editor_finish_close,
            editor_window::workbench_editor_confirm_file,
            editor_window::workbench_editor_request_quit,
            editor_window::workbench_show_browser,
            editor_window::workbench_show_editor,
            git_review::workbench_git_repository,
            git_review::initialize::workbench_git_init_options,
            git_review::initialize::workbench_git_initialize,
            git_review::workbench_git_read,
            git_review::workbench_git_prepare,
            git_review::workbench_git_stashes,
            git_review::workbench_git_branches,
            git_review::workbench_git_reveal_worktree,
            git_review::workbench_git_park_tabs,
            git_review::workbench_git_write,
            git_review::workbench_git_watch,
            git_review::workbench_git_open,
            git_review::workbench_git_request,
            workbench_show_manual,
            workbench_home_directory,
            workbench_ready,
            workbench_toggle_maximize,
            tools::workbench_run_tool,
            tools::workbench_run_shell,
            tools::workbench_tool_status,
            tools::workbench_stop_tool,
            workbench_set_view_menu,
            view_menu::workbench_set_browser_menu,
            view_menu::workbench_set_editor_menu,
            workbench_hide_browser,
            workbench_confirm_close,
            local_files::local_files_choose,
            local_files::local_files_roots,
            local_files::local_files_display_path,
            local_files::local_files_remove,
            local_files::local_files_rename,
            local_files::local_files_create,
            pictures::workbench_create_png,
            capture::workbench_capture,
            capture::workbench_capture_settings,
            capture::panel::workbench_open_capture,
            capture::panel::workbench_capture_layout,
            capture::panel::workbench_capture_info,
            capture::panel::workbench_capture_stage,
            capture::panel::workbench_capture_receive,
            capture::panel::workbench_capture_accept,
            capture::panel::workbench_capture_output,
            capture::panel::workbench_capture_shortcut,
            capture::panel::workbench_launch_capture_tool,
            local_files::local_files_move,
            local_files::local_files_transfer,
            local_files::local_files_cancel_transfer,
            local_files::replacement::workbench_preview_replacement,
            local_files::replacement::workbench_replace_file,
            local_files::local_files_trash,
            local_files::local_files_list,
            local_files::local_files_watch,
            local_files::local_files_unwatch,
            local_files::local_files_resolve_link,
            local_files::local_files_read,
            local_files::local_files_write,
            local_files::local_files_read_asset,
            local_files::local_files_stat,
            local_files::local_files_digest,
            local_files::local_files_save_as,
            local_files::local_files_save_extracted,
            local_files::local_files_open_external,
            local_files::local_files_properties,
        ])
        .build(context)
        .expect("failed to build Cross")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                external_open::submit(app, urls.iter().filter_map(|url| url.to_file_path().ok()));
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Exit) {
                macos_zoom::remove();
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                show_last_window(app);
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if app.state::<ClosePolicy>().intercept() {
                    api.prevent_exit();
                    let _ = app.emit_to("main", "workbench:confirm-quit", ());
                }
            }
        });
}
