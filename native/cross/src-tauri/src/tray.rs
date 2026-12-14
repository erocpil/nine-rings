#[cfg(target_os = "macos")]
mod macos;

use crate::{close_policy::ClosePolicy, editor_window, window_activation::WindowActivation};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, WebviewWindow,
};

pub fn install(app: &App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "workbench.show", "显示 Cross", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "workbench.quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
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

#[derive(Debug, PartialEq, Eq)]
enum TrayAction {
    ShowBrowser,
    ShowEditor,
    HideBrowser,
}

fn choose_window(
    browser_available: bool,
    editor_open: bool,
    browser_was_last: bool,
    browser_foreground: bool,
) -> TrayAction {
    if !browser_available {
        TrayAction::ShowBrowser
    } else if editor_open && browser_was_last {
        TrayAction::ShowEditor
    } else if !editor_open && browser_foreground {
        TrayAction::HideBrowser
    } else {
        TrayAction::ShowBrowser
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
    let browser_available = browser.is_visible()? && !browser.is_minimized()?;
    let browser_foreground = browser.is_focused()?;
    match choose_window(
        browser_available,
        editor.is_some(),
        activation.current() == "main",
        browser_foreground,
    ) {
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
    use super::*;

    #[test]
    fn switches_between_open_windows_even_when_the_tray_takes_key_focus() {
        assert_eq!(
            choose_window(true, true, true, false),
            TrayAction::ShowEditor
        );
        assert_eq!(
            choose_window(true, true, false, false),
            TrayAction::ShowBrowser
        );
    }

    #[test]
    fn recalls_a_hidden_or_minimized_browser_and_can_hide_it_without_an_editor() {
        assert_eq!(
            choose_window(false, true, true, false),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(false, false, true, true),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(true, false, true, false),
            TrayAction::ShowBrowser
        );
        assert_eq!(
            choose_window(true, false, true, true),
            TrayAction::HideBrowser
        );
    }
}
