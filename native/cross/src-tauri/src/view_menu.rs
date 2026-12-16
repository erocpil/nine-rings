#[cfg(target_os = "macos")]
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItemKind, Submenu},
    Emitter, Manager,
};

pub const NEW_FILE: &str = "workbench.new-file";
pub const CLOSE_FILE: &str = "workbench.close-file";
const REOPEN_CLOSED_TAB: &str = "workbench.reopen-closed-tab";
const SELECT_ALL: &str = "workbench.select-all";
pub const TOGGLE_HIDDEN: &str = "workbench.hidden-files";
pub struct ViewMenu {
    hidden: CheckMenuItem<tauri::Wry>,
    #[cfg(target_os = "macos")]
    hidden_available: AtomicBool,
    reopen: tauri::menu::MenuItem<tauri::Wry>,
    #[cfg(target_os = "macos")]
    application: ApplicationCommands,
}

pub fn refresh_reopen(app: &tauri::AppHandle) {
    if let (Some(menu), Some(store)) = (
        app.try_state::<ViewMenu>(),
        app.try_state::<super::editor_session::EditorSessionStore>(),
    ) {
        let enabled = store.closed_tabs().is_ok_and(|history| !history.is_empty());
        if menu
            .reopen
            .is_enabled()
            .is_ok_and(|current| current != enabled)
        {
            let _ = menu.reopen.set_enabled(enabled);
        }
    }
}

#[cfg(target_os = "macos")]
const APPLICATION_PREFIX: &str = "workbench-menu:";

#[derive(Clone, serde::Deserialize)]
pub struct EditorMenuState {
    id: String,
    enabled: bool,
    checked: bool,
    #[serde(default)]
    shortcut: Option<bool>,
}

#[tauri::command]
pub fn workbench_set_editor_menu(
    window: tauri::WebviewWindow,
    menu: tauri::State<'_, ViewMenu>,
    states: Vec<EditorMenuState>,
) -> Result<(), String> {
    super::editor_window::editor(&window)?;
    update_application_menu(&window, &menu, states)
}

#[tauri::command]
pub fn workbench_set_browser_menu(
    window: tauri::WebviewWindow,
    menu: tauri::State<'_, ViewMenu>,
    states: Vec<EditorMenuState>,
) -> Result<(), String> {
    super::main_window(&window)?;
    update_application_menu(&window, &menu, states)
}

fn update_application_menu(
    window: &tauri::WebviewWindow,
    menu: &ViewMenu,
    states: Vec<EditorMenuState>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let role = role_for_window(window.label()).ok_or("Unknown menu owner")?;
        menu.application.publish(window.label(), role, states)?;
        if window.is_focused().unwrap_or(false) {
            menu.application
                .apply(window.label())
                .map_err(|error| error.to_string())?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, menu);
        for state in states {
            let _ = (state.id, state.enabled, state.checked, state.shortcut);
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum MenuRole {
    Browser,
    Editor,
}

#[cfg(target_os = "macos")]
fn role_for_window(label: &str) -> Option<MenuRole> {
    if label == "main" {
        Some(MenuRole::Browser)
    } else if label.starts_with("workbench-editor-") {
        Some(MenuRole::Editor)
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
#[derive(serde::Deserialize)]
struct Entry {
    id: Option<String>,
    text: Option<String>,
    scope: Option<MenuRole>,
    accelerator: Option<String>,
    merge: Option<String>,
    before: Option<String>,
    #[serde(default)]
    checkable: bool,
    #[serde(default)]
    separator: bool,
    #[serde(default)]
    items: Vec<Entry>,
}

#[cfg(target_os = "macos")]
fn application_catalog() -> Vec<Entry> {
    serde_json::from_str(include_str!("../../../../src/apps/cross/menu-catalog.json"))
        .expect("valid Cross menu catalog")
}

#[cfg(target_os = "macos")]
struct ApplicationCommand {
    scope: Option<MenuRole>,
    accelerator: Option<String>,
    shortcut_disabled: AtomicBool,
    item: MenuItemKind<tauri::Wry>,
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct ApplicationCommands {
    items: HashMap<String, ApplicationCommand>,
    groups: Vec<(Submenu<tauri::Wry>, Vec<String>)>,
    snapshots: Mutex<HashMap<String, HashMap<String, EditorMenuState>>>,
}

#[cfg(target_os = "macos")]
impl ApplicationCommands {
    fn publish(
        &self,
        label: &str,
        role: MenuRole,
        states: Vec<EditorMenuState>,
    ) -> Result<(), String> {
        let mut slots = self.snapshots.lock().map_err(|error| error.to_string())?;
        let state = states
            .into_iter()
            .filter(|state| {
                self.items
                    .get(&state.id)
                    .is_some_and(|command| command.scope.is_none_or(|scope| scope == role))
            })
            .map(|state| (state.id.clone(), state))
            .collect();
        slots.insert(label.to_owned(), state);
        Ok(())
    }

    fn apply(&self, label: &str) -> tauri::Result<()> {
        let states = self
            .snapshots
            .lock()
            .ok()
            .and_then(|slots| slots.get(label).cloned())
            .unwrap_or_default();
        for (id, command) in &self.items {
            let state = states.get(id);
            let enabled = state.is_some_and(|state| state.enabled);
            let checked = state.is_some_and(|state| state.checked);
            let shortcut_disabled = state.is_some_and(|state| state.shortcut == Some(false));
            let change_key = command.accelerator.is_some()
                && command.shortcut_disabled.load(Ordering::Relaxed) != shortcut_disabled;
            let key = if shortcut_disabled {
                None
            } else {
                command.accelerator.as_deref()
            };
            match &command.item {
                MenuItemKind::MenuItem(item) => {
                    if change_key {
                        item.set_accelerator(key)?;
                    }
                    if item.is_enabled()? != enabled {
                        item.set_enabled(enabled)?;
                    }
                }
                MenuItemKind::Check(item) => {
                    if change_key {
                        item.set_accelerator(key)?;
                    }
                    if item.is_checked()? != checked {
                        item.set_checked(checked)?;
                    }
                    if item.is_enabled()? != enabled {
                        item.set_enabled(enabled)?;
                    }
                }
                _ => unreachable!(),
            }
            if change_key {
                command
                    .shortcut_disabled
                    .store(shortcut_disabled, Ordering::Relaxed);
            }
        }
        for (group, ids) in &self.groups {
            let enabled = ids
                .iter()
                .any(|id| states.get(id).is_some_and(|state| state.enabled));
            if group.is_enabled()? != enabled {
                group.set_enabled(enabled)?;
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn install_application_commands(
    app: &tauri::App,
    menu: &Menu<tauri::Wry>,
    special: &HashMap<String, MenuItemKind<tauri::Wry>>,
) -> tauri::Result<ApplicationCommands> {
    use tauri::menu::{MenuItem, PredefinedMenuItem};

    fn command_ids(entries: &[Entry], ids: &mut Vec<String>) {
        for entry in entries {
            if let Some(id) = &entry.id {
                ids.push(id.clone());
            }
            command_ids(&entry.items, ids);
        }
    }

    fn build_item(
        app: &tauri::App,
        entry: Entry,
        special: &HashMap<String, MenuItemKind<tauri::Wry>>,
        commands: &mut ApplicationCommands,
    ) -> tauri::Result<MenuItemKind<tauri::Wry>> {
        if entry.separator {
            return Ok(MenuItemKind::Predefined(PredefinedMenuItem::separator(
                app,
            )?));
        }
        let title = entry.text.unwrap_or_default();
        if let Some(id) = entry.id {
            let menu_id = format!("{APPLICATION_PREFIX}{id}");
            let key = entry.accelerator.as_deref();
            let item = if let Some(item) = special.get(&id) {
                if !matches!(id.as_str(), NEW_FILE | CLOSE_FILE) {
                    return Ok(item.clone());
                }
                item.clone()
            } else if entry.checkable {
                MenuItemKind::Check(CheckMenuItem::with_id(
                    app, menu_id, title, false, false, key,
                )?)
            } else {
                MenuItemKind::MenuItem(MenuItem::with_id(app, menu_id, title, false, key)?)
            };
            commands.items.insert(
                id,
                ApplicationCommand {
                    scope: entry.scope,
                    accelerator: entry.accelerator,
                    shortcut_disabled: false.into(),
                    item: item.clone(),
                },
            );
            Ok(item)
        } else {
            let group = Submenu::new(app, title, false)?;
            let mut ids = Vec::new();
            command_ids(&entry.items, &mut ids);
            for child in entry.items {
                group.append(&build_item(app, child, special, commands)?)?;
            }
            commands.groups.push((group.clone(), ids));
            Ok(MenuItemKind::Submenu(group))
        }
    }

    let mut commands = ApplicationCommands::default();
    for entry in application_catalog() {
        let menu_items = menu.items()?;
        let lookup = |name: &str| {
            if name == "app" {
                return menu_items
                    .iter()
                    .position(|item| matches!(item, MenuItemKind::Submenu(_)));
            }
            menu_items.iter().position(|item| {
                matches!(item, MenuItemKind::Submenu(submenu) if submenu.text().is_ok_and(|text| text == name))
            })
        };
        if let Some(position) = entry.merge.as_deref().and_then(lookup) {
            if let MenuItemKind::Submenu(existing) = &menu_items[position] {
                // File/View start with the application's commands. Edit retains
                // Cocoa's standard edit items before the document actions.
                let count = existing.items()?.len();
                let start = match entry.merge.as_deref() {
                    Some("app") => {
                        let position = count.min(2);
                        existing.insert(&PredefinedMenuItem::separator(app)?, position)?;
                        position
                    }
                    Some("File" | "View") => {
                        if count > 0 {
                            existing.insert(&PredefinedMenuItem::separator(app)?, 0)?;
                        }
                        0
                    }
                    _ => {
                        if count > 0 {
                            existing.append(&PredefinedMenuItem::separator(app)?)?;
                        }
                        existing.items()?.len()
                    }
                };
                for (index, child) in entry.items.into_iter().enumerate() {
                    existing.insert(
                        &build_item(app, child, special, &mut commands)?,
                        start + index,
                    )?;
                }
                continue;
            }
        }
        let position = entry
            .before
            .as_deref()
            .and_then(lookup)
            .unwrap_or(menu_items.len());
        menu.insert(&build_item(app, entry, special, &mut commands)?, position)?;
    }
    Ok(commands)
}

#[cfg(target_os = "macos")]
pub fn forget_editor(app: &tauri::AppHandle, label: &str) {
    if let Some(menu) = app.try_state::<ViewMenu>() {
        if let Ok(mut slots) = menu.application.snapshots.lock() {
            slots.remove(label);
        }
    }
}

#[cfg(target_os = "macos")]
pub fn focus_application_menu(app: &tauri::AppHandle, label: &str) {
    if let Some(menu) = app.try_state::<ViewMenu>() {
        let _ = menu.hidden.set_enabled(
            label == "main"
                && menu
                    .hidden_available
                    .load(std::sync::atomic::Ordering::Relaxed),
        );
        let _ = menu.application.apply(label);
    }
}

impl ViewMenu {
    pub fn set_hidden(
        &self,
        window: &tauri::WebviewWindow,
        enabled: bool,
        checked: bool,
    ) -> tauri::Result<()> {
        #[cfg(target_os = "macos")]
        let enabled = {
            self.hidden_available
                .store(enabled, std::sync::atomic::Ordering::Relaxed);
            enabled && window.is_focused().unwrap_or(false)
        };
        #[cfg(not(target_os = "macos"))]
        let _ = window;
        self.hidden.set_enabled(enabled)?;
        self.hidden.set_checked(checked)
    }
}

fn about_metadata() -> tauri::menu::AboutMetadata<'static> {
    tauri::menu::AboutMetadata {
        name: Some("Cross".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        short_version: Some(env!("WORKBENCH_GIT_COMMIT").into()),
        ..Default::default()
    }
}
pub fn install(app: &mut tauri::App) -> tauri::Result<()> {
    let menu = match app.menu() {
        Some(menu) => menu,
        None => Menu::default(app.handle())?,
    };
    // Replace only the system About item; keep File/Edit/Window/Help and Quit routing.
    for item in menu.items()? {
        if let MenuItemKind::Submenu(submenu) = item {
            for (index, child) in submenu.items()?.iter().enumerate() {
                if let MenuItemKind::Predefined(previous) = child {
                    if previous.text()?.starts_with("About ") {
                        let about = tauri::menu::PredefinedMenuItem::about(
                            app,
                            Some("About Cross"),
                            Some(about_metadata()),
                        )?;
                        submenu.remove_at(index)?;
                        submenu.insert(&about, index)?;
                        break;
                    }
                }
            }
        }
    }
    // Cmd/Ctrl+W closes one file, never the entire multi-file editor window.
    let close_file = tauri::menu::MenuItemBuilder::with_id(CLOSE_FILE, "Close Current File")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let new_file = tauri::menu::MenuItemBuilder::with_id(NEW_FILE, "New File")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let reopen = tauri::menu::MenuItemBuilder::with_id(REOPEN_CLOSED_TAB, "Reopen Closed Tab")
        .accelerator("CmdOrCtrl+Shift+T")
        .enabled(false)
        .build(app)?;
    #[cfg(not(target_os = "macos"))]
    let mut installed = false;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(submenu) = item {
            if submenu.text()? == "File" {
                for (index, child) in submenu.items()?.iter().enumerate() {
                    if let MenuItemKind::Predefined(previous) = child {
                        if matches!(previous.text()?.as_str(), "Close" | "Close Window") {
                            submenu.remove_at(index)?;
                            break;
                        }
                    }
                }
                #[cfg(not(target_os = "macos"))]
                {
                    submenu.insert(&new_file, 0)?;
                    submenu.append(&close_file)?;
                    submenu.append(&reopen)?;
                    installed = true;
                }
                break;
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    if !installed {
        menu.append(&Submenu::with_items(
            app,
            "File",
            true,
            &[&new_file, &close_file, &reopen],
        )?)?;
    }
    let hidden = CheckMenuItem::with_id(
        app,
        TOGGLE_HIDDEN,
        if cfg!(target_os = "macos") {
            "Show Hidden Files in Active Panel"
        } else {
            "显示隐藏项（当前栏）"
        },
        false,
        false,
        None::<&str>,
    )?;
    let items = menu.items()?;
    let existing_submenu = |name: &str| {
        items.iter().find_map(|item| match item {
            MenuItemKind::Submenu(submenu) if submenu.text().is_ok_and(|label| label == name) => {
                Some(submenu.clone())
            }
            _ => None,
        })
    };
    if let Some(edit) = existing_submenu("Edit") {
        for (index, item) in edit.items()?.iter().enumerate() {
            if let MenuItemKind::Predefined(item) = item {
                if item.text()?.replace('&', "") == "Select All" {
                    let select_all =
                        tauri::menu::MenuItemBuilder::with_id(SELECT_ALL, "Select All")
                            .accelerator("CmdOrCtrl+A")
                            .build(app)?;
                    edit.remove_at(index)?;
                    edit.insert(&select_all, index)?;
                    break;
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(view) = existing_submenu("View") {
        view.insert(&tauri::menu::PredefinedMenuItem::separator(app)?, 0)?;
        view.insert(&hidden, 0)?;
    } else {
        let view = Submenu::with_items(app, "View", true, &[&hidden])?;
        let position = items.iter().position(|item| matches!(item, MenuItemKind::Submenu(submenu) if submenu.text().is_ok_and(|label| label == "Window" || label == "Help"))).unwrap_or(items.len());
        menu.insert(&view, position)?;
    };
    #[cfg(target_os = "macos")]
    let application = install_application_commands(
        app,
        &menu,
        &HashMap::from([
            (
                "workbench.new-file".to_owned(),
                MenuItemKind::MenuItem(new_file),
            ),
            (
                "workbench.close-file".to_owned(),
                MenuItemKind::MenuItem(close_file),
            ),
            (
                "workbench.reopen-closed-tab".to_owned(),
                MenuItemKind::MenuItem(reopen.clone()),
            ),
            (
                "browser.hidden-files".to_owned(),
                MenuItemKind::Check(hidden.clone()),
            ),
        ]),
    )?;
    #[cfg(target_os = "macos")]
    if let Some(window) = existing_submenu("Window") {
        // The focused editor owns Command+W. Keep native Minimize and Zoom.
        for item in window.items()?.into_iter().rev() {
            if matches!(&item, MenuItemKind::Predefined(predefined) if predefined.text().is_ok_and(|label| matches!(label.as_str(), "Close" | "Close Window" | "C&lose Window" | "")))
            {
                window.remove(&item)?;
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(MenuItemKind::Submenu(submenu)) = menu.items()?.first() {
        let items = submenu.items()?;
        if let Some(MenuItemKind::Predefined(quit)) = items.last() {
            let replacement =
                tauri::menu::MenuItemBuilder::with_id("workbench.confirm-quit", quit.text()?)
                    .accelerator("Command+Q")
                    .build(app)?;
            submenu.remove_at(items.len() - 1)?;
            submenu.append(&replacement)?;
        }
    }
    app.set_menu(menu)?;
    app.manage(ViewMenu {
        hidden,
        #[cfg(target_os = "macos")]
        hidden_available: false.into(),
        reopen,
        #[cfg(target_os = "macos")]
        application,
    });
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == REOPEN_CLOSED_TAB {
            // The editor owns the close and replace guards, even when the
            // command is invoked from the browser.
            let editor = super::editor_window::window(app);
            let target = editor
                .as_ref()
                .map(|window| window.label())
                .unwrap_or("main");
            let _ = app.emit_to(target, "workbench:reopen-closed-tab", ());
            return;
        }
        #[cfg(target_os = "macos")]
        if let Some(id) = event.id().as_ref().strip_prefix(APPLICATION_PREFIX) {
            let editor = super::editor_window::window(app)
                .filter(|window| window.is_focused().unwrap_or(false));
            let browser = app
                .get_webview_window("main")
                .filter(|window| window.is_focused().unwrap_or(false));
            if let Some(window) = editor.or(browser) {
                let menu = app.state::<ViewMenu>();
                if let (Some(role), Some(command)) = (
                    role_for_window(window.label()),
                    menu.application.items.get(id),
                ) {
                    if command.scope.is_none_or(|scope| scope == role) {
                        let event = match role {
                            MenuRole::Browser => "workbench:browser-menu",
                            MenuRole::Editor => "workbench:editor-menu",
                        };
                        let _ = app.emit_to(window.label(), event, id);
                    }
                }
            }
            return;
        }
        if event.id().as_ref() == SELECT_ALL {
            let target = super::editor_window::window(app)
                .filter(|window| window.is_focused().unwrap_or(false))
                .or_else(|| {
                    app.get_webview_window("main")
                        .filter(|window| window.is_focused().unwrap_or(false))
                });
            if let Some(window) = target {
                let _ = app.emit_to(window.label(), "workbench:select-all", ());
            }
        }
        if event.id().as_ref() == NEW_FILE {
            let focused = super::editor_window::window(app)
                .filter(|window| window.is_focused().unwrap_or(false));
            let target = focused
                .as_ref()
                .map(|window| window.label())
                .unwrap_or("main");
            let _ = app.emit_to(target, "workbench:new-file", ());
        }
        if event.id().as_ref() == CLOSE_FILE {
            let focused = super::editor_window::window(app)
                .filter(|window| window.is_focused().unwrap_or(false));
            let target = focused
                .as_ref()
                .map(|window| window.label())
                .unwrap_or("main");
            let _ = app.emit_to(target, "workbench:close-file", ());
        }
        if event.id().as_ref() == "workbench.confirm-quit" {
            let focused = super::editor_window::window(app)
                .filter(|window| window.is_focused().unwrap_or(false));
            let target = focused
                .as_ref()
                .map(|window| window.label())
                .unwrap_or("main");
            let _ = app.emit_to(target, "workbench:confirm-quit", ());
        }
        if event.id().as_ref() == TOGGLE_HIDDEN
            && app
                .get_webview_window("main")
                .is_some_and(|window| window.is_focused().unwrap_or(false))
        {
            let _ = app.emit_to("main", "workbench:toggle-hidden", ());
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn about_shows_version_and_short_commit_without_full_source_details() {
        let metadata = about_metadata();
        assert_eq!(metadata.name.as_deref(), Some("Cross"));
        assert_eq!(metadata.version.as_deref(), Some(env!("CARGO_PKG_VERSION")));
        assert_eq!(
            metadata.short_version.as_deref(),
            Some(env!("WORKBENCH_GIT_COMMIT"))
        );
        assert!(metadata.credits.is_none());
        assert!(metadata.comments.is_none());
    }
}
