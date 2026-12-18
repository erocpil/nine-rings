#[cfg(target_os = "macos")]
mod macos;

use crate::{close_policy::ClosePolicy, editor_window, window_activation::WindowActivation};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, WebviewWindow,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const SHOW_EDITOR: &str = "workbench.show-editor";
const SCREENSHOT: &str = "workbench.tray-screenshot";

pub fn install(app: &App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "workbench.show", "显示 Cross", true, None::<&str>)?;
    let editor = MenuItem::with_id(app, SHOW_EDITOR, "显示 Cross Editor", true, None::<&str>)?;
    let screenshot = MenuItem::with_id(app, SCREENSHOT, "截屏…", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "workbench.quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &editor, &screenshot, &separator, &quit])?;
    let tooltip = if cfg!(target_os = "macos") {
        "Cross · 左键切换窗口 · 右键菜单"
    } else {
        "Cross · 左键显隐 · 右键菜单"
    };
    let mut builder = TrayIconBuilder::with_id("workbench")
        .tooltip(tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "workbench.show" => {
                if let Some(browser) = app.get_webview_window("main") {
                    report(present(&browser));
                }
            }
            SHOW_EDITOR => show_editor(app),
            // A second click must not reveal a window hidden for a timed capture.
            SCREENSHOT if !crate::capture::in_progress() => {
                // The browser owns the destination and asks for a capture mode.
                // Never broadcast a capture request to open Markdown editors.
                if let Some(browser) = app.get_webview_window("main") {
                    report(present(&browser).and_then(|_| {
                        app.emit_to(browser.label(), "workbench:request-screenshot", ())
                    }));
                }
            }
            "workbench.quit" => {
                if let Some(browser) = app.get_webview_window("main") {
                    report(present(&browser));
                    let _ = browser.emit("workbench:request-close", ());
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Down,
                ..
            } => {
                report(switch_window(tray.app_handle()));
            }
            #[cfg(target_os = "macos")]
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Down,
                ..
            } => {
                report(macos::show_menu(tray));
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _tray = builder.build(app)?;
    #[cfg(target_os = "macos")]
    macos::detach_menu(&_tray)?;
    Ok(())
}

fn report(result: tauri::Result<()>) {
    if let Err(error) = result {
        eprintln!("Cross tray action failed: {error}");
    }
}

fn show_editor(app: &AppHandle) {
    if let Some(editor) = editor_window::window(app) {
        report(present(&editor));
        return;
    }
    // Session restore and WebView creation must not block the menu callback.
    // The toolbar's resolver also rechecks for concurrent window creation.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || match editor_window::tool_window(&app) {
        Ok(editor) => report(app.run_on_main_thread(move || report(present(&editor)))),
        Err(error) => app
            .dialog()
            .message(error)
            .title("Cross · 打开编辑器")
            .kind(MessageDialogKind::Warning)
            .show(|_| {}),
    });
}

#[derive(Debug, PartialEq, Eq)]
enum TrayAction {
    ShowBrowser,
    ShowEditor,
    HideBrowser,
}

enum BrowserState {
    ApplicationHidden,
    Unavailable,
    Foreground,
    Background,
}

fn choose_window(state: BrowserState, editor_open: bool, browser_was_last: bool) -> TrayAction {
    match state {
        // Restore the previous key window before resuming normal switching.
        BrowserState::ApplicationHidden if editor_open && !browser_was_last => {
            TrayAction::ShowEditor
        }
        BrowserState::ApplicationHidden | BrowserState::Unavailable => TrayAction::ShowBrowser,
        _ if editor_open && browser_was_last => TrayAction::ShowEditor,
        BrowserState::Foreground if !editor_open => TrayAction::HideBrowser,
        _ => TrayAction::ShowBrowser,
    }
}

fn switch_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(browser) = app.get_webview_window("main") else {
        return Ok(());
    };
    let editor = if cfg!(target_os = "macos") {
        editor_window::window(app)
    } else {
        None
    };
    let activation = app.state::<WindowActivation>();
    #[cfg(target_os = "macos")]
    let hidden = macos::application_hidden();
    #[cfg(not(target_os = "macos"))]
    let hidden = false;
    let state = if hidden {
        BrowserState::ApplicationHidden
    } else if !browser.is_visible()? || browser.is_minimized()? {
        BrowserState::Unavailable
    } else if browser.is_focused()? {
        BrowserState::Foreground
    } else {
        BrowserState::Background
    };
    match choose_window(state, editor.is_some(), activation.current() == "main") {
        TrayAction::ShowBrowser => present(&browser),
        TrayAction::ShowEditor => present(editor.as_ref().unwrap_or(&browser)),
        TrayAction::HideBrowser => {
            crate::hide_workbench(app);
            Ok(())
        }
    }
}

fn present(window: &WebviewWindow) -> tauri::Result<()> {
    if window.label() == "main" {
        window.state::<ClosePolicy>().take_deferred_hide();
    }
    // Command-H hides NSApplication. AppHandle::show invokes unhide: before
    // we bring the chosen NSWindow forward, also for the tray menu's Show.
    #[cfg(target_os = "macos")]
    if macos::application_hidden() {
        window.app_handle().show()?;
    }
    window.unminimize()?;
    window.show()?;
    #[cfg(target_os = "macos")]
    macos::activate(window)?;
    #[cfg(not(target_os = "macos"))]
    window.set_focus()?;
    window.state::<WindowActivation>().record(window.label());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::BrowserState::*;
    use super::*;

    #[test]
    fn application_hide_restores_the_last_window_before_switching() {
        assert_eq!(
            choose_window(ApplicationHidden, true, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(ApplicationHidden, true, false),
            TrayAction::ShowEditor
        );
        assert_eq!(
            choose_window(ApplicationHidden, false, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(ApplicationHidden, false, false),
            TrayAction::ShowBrowser
        );
    }

    #[test]
    fn switches_between_open_windows_even_when_the_tray_takes_key_focus() {
        assert_eq!(
            choose_window(Background, true, true),
            TrayAction::ShowEditor
        );
        assert_eq!(
            choose_window(Background, true, false),
            TrayAction::ShowBrowser
        );
    }

    #[test]
    fn recalls_a_hidden_or_minimized_browser_and_can_hide_it_without_an_editor() {
        assert_eq!(
            choose_window(Unavailable, true, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(Unavailable, false, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(Background, false, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(Foreground, false, true),
            TrayAction::HideBrowser
        );
    }
}
