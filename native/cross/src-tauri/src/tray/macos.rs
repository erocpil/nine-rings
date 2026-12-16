use objc2::{rc::Retained, runtime::NSObjectProtocol, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSMenu, NSWindow};
use std::cell::RefCell;
use tauri::{tray::TrayIcon, WebviewWindow};

thread_local! {
    static MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
}

// tray-icon 0.24 attaches the menu at creation. Keeping it attached lets
// AppKit consume the click before tray-icon can route it by mouse button.
// Use the attach/present/detach sequence from tauri-apps/tray-icon#365.
pub fn detach_menu(tray: &TrayIcon) -> tauri::Result<()> {
    tray.with_inner_tray_icon(|inner| {
        if let (Some(item), Some(main_thread)) = (inner.ns_status_item(), MainThreadMarker::new()) {
            MENU.with(|menu| menu.replace(item.menu(main_thread)));
            item.setMenu(None);
            inner.set_show_menu_on_right_click(false);
        }
    })
}

pub fn show_menu(tray: &TrayIcon) -> tauri::Result<()> {
    tray.with_inner_tray_icon(|inner| {
        let menu = MENU.with(|menu| menu.borrow().clone());
        let (Some(item), Some(menu), Some(main_thread)) =
            (inner.ns_status_item(), menu, MainThreadMarker::new())
        else {
            return;
        };
        // performClick can enter an AppKit menu loop. Keep the menu retained,
        // and leave the RefCell unborrowed while handling the user's selection.
        if item.menu(main_thread).is_some() {
            return;
        }
        if let Some(button) = item.button(main_thread) {
            item.setMenu(Some(&menu));
            // SAFETY: AppKit owns the live button, and the menu is retained for
            // the complete synchronous tracking session on the main thread.
            unsafe { button.performClick(None) };
            item.setMenu(None);
            button.highlight(false);
        }
    })
}

pub fn application_hidden() -> bool {
    MainThreadMarker::new().is_some_and(|mtm| NSApplication::sharedApplication(mtm).isHidden())
}

pub fn activate(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(main_thread) = MainThreadMarker::new() else {
        return window.set_focus();
    };
    // SAFETY: The tray callback runs on the main thread and the webview owns
    // the live NSWindow for the duration of this call.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    native.makeKeyAndOrderFront(None);
    let application = NSApplication::sharedApplication(main_thread);
    if application.respondsToSelector(sel!(activate)) {
        application.activate();
    } else {
        // The deployment target predates NSApplication.activate (macOS 14).
        #[allow(deprecated)]
        application.activateIgnoringOtherApps(true);
    }
    Ok(())
}
