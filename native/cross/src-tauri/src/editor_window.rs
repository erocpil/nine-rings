mod geometry;
pub mod occupants;
mod registry;
mod restore;
mod shutdown;
use registry::Registry;
use shutdown::{notify_windows, QuitPhase};
pub mod relocation;
use super::editor_session::{
    ClosedDocument, ClosedTab, EditorSessionStore, Manifest, WindowFrame, WindowGroup,
    CLOSED_TAB_LIMIT,
};
use nine_rings_file_host::{local_files, window_access::FileWindowAccess};
use relocation::{PendingRelocation, RelocationRequest};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::UNIX_EPOCH,
};
use tauri::{Emitter, Manager};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    from: usize,
    to: usize,
    revision: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorFile {
    pub id: String,
    pub file: Value,
    pub open_revision: u64,
}
impl EditorFile {
    fn library_id(&self) -> Option<&str> {
        self.file["libraryDocumentId"].as_str()
    }
    fn directory_entry(&self) -> Option<(&Path, &str)> {
        let path = Path::new(if self.file["bufferId"].is_string() {
            self.file["bufferPath"].as_str()?
        } else {
            &self.id
        });
        if !path.is_absolute() {
            return None;
        }
        Some((path.parent()?, path.file_name()?.to_str()?))
    }
}
#[derive(Clone, Serialize)]
pub struct Close {
    token: u64,
    quit: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase: Option<QuitPhase>,
    #[serde(skip)]
    confirmed: Vec<String>,
}
#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    files: Vec<EditorFile>,
    restored_files: Vec<String>,
    current: Option<String>,
    revision: u64,
    closing: Option<Close>,
    relocation: Option<RelocationRequest>,
    #[serde(skip)]
    activation_order: Vec<String>,
    #[serde(skip)]
    frame: Option<WindowFrame>,
    #[serde(skip)]
    ready: bool,
    #[serde(skip)]
    unsynced_move: Option<(std::path::PathBuf, std::path::PathBuf)>,
}
#[derive(Default)]
pub struct EditorWindows {
    sessions: Mutex<Registry>,
    creating: Mutex<()>,
    sequence: AtomicU64,
    presence: AtomicU64,
    restoring: Mutex<()>,
    pending: Mutex<Option<PendingRelocation>>,
}
impl EditorWindows {
    fn registry(&self) -> Result<std::sync::MutexGuard<'_, Registry>, String> {
        self.sessions.lock().map_err(|_| "编辑器状态不可用".into())
    }
}
impl Session {
    fn clear(&mut self) {
        let revision = self.revision + 1;
        *self = Self {
            revision,
            ..Self::default()
        };
    }
    fn open(&mut self, file: EditorFile) -> Result<(), String> {
        self.open_at(file, self.files.len())
    }
    fn tree_tab_position(&self, file: &EditorFile) -> usize {
        let Some((directory, name)) = file.directory_entry() else {
            return self.files.len();
        };
        let mut position = self.files.len();
        // Insert beside a sibling without reordering tabs the user may have moved.
        for (index, sibling) in self.files.iter().enumerate() {
            let Some((_, sibling_name)) = sibling
                .directory_entry()
                .filter(|(parent, _)| *parent == directory)
            else {
                continue;
            };
            if local_files::compare_file_names(name, sibling_name).is_lt() {
                return index;
            }
            position = index + 1;
        }
        position
    }
    fn open_at(&mut self, mut file: EditorFile, position: usize) -> Result<(), String> {
        if self.closing.is_some() {
            return Err("编辑器正在确认关闭，请先完成或取消".into());
        }
        if let Some(existing) = self.files.iter_mut().find(|item| item.id == file.id) {
            existing.file["location"] = file.file["location"].clone();
            existing.file["headingFragment"] = file.file["headingFragment"].clone();
            existing.open_revision += 1;
        } else {
            if self.files.len() >= 32 {
                return Err("编辑器最多同时保留32个文件，请先关闭部分标签".into());
            }
            if self
                .files
                .iter()
                .any(|existing| existing.file["sessionKey"] == file.id)
            {
                file.file["sessionKey"] = json!(format!("{}\0{}", file.id, self.revision));
            }
            self.files.insert(position, file.clone());
        }
        self.activate(file.id);
        self.revision += 1;
        Ok(())
    }
    fn activate(&mut self, id: String) {
        self.activation_order.retain(|entry| entry != &id);
        self.activation_order.push(id.clone());
        self.current = Some(id);
    }
    fn replace_current(&mut self, id: &str, file: EditorFile) -> Result<bool, String> {
        if self.closing.is_some()
            || self.relocation.is_some()
            || self.current.as_deref() != Some(id)
        {
            return Err("当前标签已变化，请重新替换".into());
        }
        if file.id == id {
            return Ok(false);
        }
        let index = self
            .files
            .iter()
            .position(|old| old.id == id)
            .ok_or("当前标签已关闭")?;
        let target = file.id.clone();
        let target_precedes_old = self.files[..index].iter().any(|item| item.id == target);
        self.close(id)?;
        self.open(file)?;
        if let Some(opened) = self.files.iter().position(|item| item.id == target) {
            let item = self.files.remove(opened);
            self.files
                .insert(index - usize::from(target_precedes_old), item);
        }
        Ok(true)
    }
    fn finish(&mut self, token: u64, cancelled: bool) -> Result<Option<bool>, String> {
        let close = self
            .closing
            .clone()
            .filter(|close| close.token == token)
            .ok_or("关闭请求已过期")?;
        if cancelled {
            self.closing = None;
            self.revision += 1;
            return Ok(None);
        }
        if self
            .files
            .iter()
            .any(|file| !close.confirmed.contains(&file.id))
        {
            return Err("仍有未确认的编辑文件".into());
        }
        Ok(Some(close.quit))
    }
    fn confirm_file(&mut self, token: u64, id: &str) -> Result<(), String> {
        if !matches!(self.phase(), None | Some(QuitPhase::Review)) {
            return Err("请先完成当前窗口的关闭确认".into());
        }
        if !self.files.iter().any(|file| file.id == id) {
            return Err("文件会话已关闭".into());
        }
        let close = self
            .closing
            .as_mut()
            .filter(|close| close.token == token)
            .ok_or("关闭请求已过期")?;
        if !close.confirmed.iter().any(|value| value == id) {
            close.confirmed.push(id.to_owned());
        }
        Ok(())
    }
    fn reorder(&mut self, id: &str, anchor: &str, after: bool) -> Result<bool, String> {
        if self.closing.is_some() || self.relocation.is_some() {
            return Err("编辑器正在确认关闭或移动文件，请等待完成".into());
        }
        let source = self.files.iter().position(|file| file.id == id);
        let target = self.files.iter().position(|file| file.id == anchor);
        let (Some(source), Some(target)) = (source, target) else {
            return Err("文件标签已变化，请重试".into());
        };
        if source == target {
            return Ok(false);
        }
        let insert = target + usize::from(after) - usize::from(source < target);
        if source == insert {
            return Ok(false);
        }
        let file = self.files.remove(source);
        self.files.insert(insert, file);
        self.revision += 1;
        Ok(true)
    }
    fn close(&mut self, id: &str) -> Result<(), String> {
        let index = self
            .files
            .iter()
            .position(|file| file.id == id)
            .ok_or("文件会话已关闭")?;
        self.files.remove(index);
        self.restored_files.retain(|entry| entry != id);
        self.activation_order.retain(|entry| entry != id);
        if self.current.as_deref() == Some(id) {
            self.current = self.activation_order.last().cloned().or_else(|| {
                self.files
                    .get(index.saturating_sub(1))
                    .map(|file| file.id.clone())
            });
        }
        self.revision += 1;
        Ok(())
    }
}
pub fn editor(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" && window.state::<FileWindowAccess>().allows(window.label()) {
        Ok(())
    } else {
        Err("仅可信编辑器窗口可调用".into())
    }
}
pub fn window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    let state = app.state::<EditorWindows>();
    let label = state.registry().ok()?.recent()?.to_owned();
    app.get_webview_window(&label)
}

pub fn focused(app: &tauri::AppHandle, label: &str) {
    if let Ok(mut sessions) = app.state::<EditorWindows>().registry() {
        sessions.focus(label);
    }
}

pub(super) fn present(target: &tauri::WebviewWindow) -> Result<(), String> {
    target.unminimize().map_err(|e| e.to_string())?;
    target.show().map_err(|e| e.to_string())?;
    target.set_focus().map_err(|e| e.to_string())?;
    // A second open can arrive before the OS delivers a focus event. Route
    // that request to the editor we just presented, even in the background.
    focused(target.app_handle(), target.label());
    Ok(())
}

fn build_editor_window(app: &tauri::AppHandle, label: &str) -> tauri::Result<tauri::WebviewWindow> {
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("cross.html".into()))
        .title(format!(
            "Cross — Editor {}",
            label.trim_start_matches("workbench-editor-")
        ))
        .visible(false)
        .inner_size(1100., 800.)
        .min_inner_size(600., 400.)
        .disable_drag_drop_handler()
        .build()
}

pub(super) fn review_window(
    app: &tauri::AppHandle,
    file_id: Option<&str>,
) -> Result<tauri::WebviewWindow, String> {
    let fallback = tool_window(app)?;
    if let Some(id) = file_id {
        let label = {
            let owner = app.state::<EditorWindows>();
            let sessions = owner.registry()?;
            sessions
                .matching(id, Path::new(id).is_absolute().then_some(Path::new(id)))
                .map(|(key, _)| key.to_owned())
        };
        if let Some(target) = label.and_then(|label| app.get_webview_window(&label)) {
            return Ok(target);
        }
    }
    Ok(fallback)
}

/// Open an editor-hosted tool without creating or persisting a document.
pub(crate) fn tool_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    if window(app).is_none() {
        restore(app)?;
    }
    let owner = app.state::<EditorWindows>();
    let _creation = owner.creating.lock().map_err(|_| "编辑器创建状态不可用")?;
    if let Some(existing) = window(app) {
        return Ok(existing);
    }
    create_window(app, &owner)
}

// Called only with the creation mutex held. Register an empty hidden window
// before WebView startup, without ever publishing tabs for a failed build.
fn create_window(
    app: &tauri::AppHandle,
    owner: &EditorWindows,
) -> Result<tauri::WebviewWindow, String> {
    let label = format!(
        "workbench-editor-{}",
        owner.sequence.fetch_add(1, Ordering::SeqCst) + 1
    );
    let access = app.state::<FileWindowAccess>();
    access.grant_editor(&label)?;
    if let Err(error) = owner
        .registry()
        .and_then(|mut registry| registry.register(&label))
    {
        access.revoke_editor(&label);
        return Err(error);
    }
    match build_editor_window(app, &label) {
        Ok(window) => {
            publish_presence(app);
            Ok(window)
        }
        Err(error) => {
            destroyed(app, &label);
            Err(error.to_string())
        }
    }
}

fn presence(owner: &EditorWindows) -> Result<Value, String> {
    let sessions = owner.registry()?;
    Ok(
        json!({"present": sessions.recent().is_some(), "revision": owner.presence.load(Ordering::SeqCst)}),
    )
}
fn publish_presence(app: &tauri::AppHandle) {
    let owner = app.state::<EditorWindows>();
    owner.presence.fetch_add(1, Ordering::SeqCst);
    if let Ok(status) = presence(&owner) {
        let _ = app.emit_to("main", "workbench:editor-presence", status);
    }
}
#[tauri::command]
pub fn workbench_editor_presence(window: tauri::WebviewWindow) -> Result<Value, String> {
    super::main_window(&window)?;
    presence(&window.state::<EditorWindows>())
}
fn changed(app: &tauri::AppHandle, label: &str) {
    super::view_menu::refresh_reopen(app);
    let _ = app.emit_to(label, "workbench:editor-changed", ());
}
#[tauri::command]
pub fn workbench_window_role(window: tauri::WebviewWindow) -> Result<&'static str, String> {
    if window.label() == "main" {
        Ok("browser")
    } else {
        editor(&window)?;
        Ok("editor")
    }
}
#[tauri::command]
pub async fn open_pdf_print_preview(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    title: String,
    html: String,
) -> Result<(), String> {
    editor(&window)?;
    nine_rings_file_host::pdf_print::open_pdf_print_preview(app, title, html)
}

#[tauri::command]
pub async fn print_pdf_document(
    window: tauri::WebviewWindow,
    title: Option<String>,
) -> Result<(), String> {
    nine_rings_file_host::pdf_print::print_pdf_document(window, title).await
}

#[tauri::command]
pub async fn save_rendered_html(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    html: String,
) -> Result<bool, String> {
    editor(&window)?;
    nine_rings_file_host::pdf_print::save_rendered_html(app, window, name, html).await
}

#[tauri::command]
pub async fn workbench_open_editor(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    root_id: String,
    node: String,
    location: Option<Location>,
    heading_fragment: Option<String>,
) -> Result<(), String> {
    // Tauri documents WebView2 deadlocks for synchronous window creation.
    tauri::async_runtime::spawn_blocking(move || {
        open_editor(window, app, root_id, node, location, heading_fragment)
    })
    .await
    .map_err(|error| error.to_string())?
}
fn open_editor(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    root_id: String,
    node: String,
    location: Option<Location>,
    heading_fragment: Option<String>,
) -> Result<(), String> {
    super::main_window(&window)?;
    if let Some(location) = &location {
        if location.from > location.to || location.revision.len() > 256 {
            return Err("无效的文件定位".into());
        }
    }
    if heading_fragment
        .as_ref()
        .is_some_and(|fragment| fragment.is_empty() || fragment.encode_utf16().count() > 4096)
    {
        return Err("无效的标题或锚点".into());
    }
    let mut file = disk_editor_file(window, &app, root_id, node, location)?;
    file.file["headingFragment"] = json!(heading_fragment);
    publish_file(&app, file, true)
}

#[tauri::command]
pub async fn workbench_open_in_new_editor(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if window.label() != "main" {
            editor(&window)?;
        }
        let app = window.app_handle().clone();
        let caller = window.label().to_owned();
        let file = disk_editor_file(window, &app, root_id, node, None)?;
        publish_request(&app, file, true, EditorOpenOrigin::NewWindow(&caller))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_follow_editor_link(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    source_id: String,
    root_id: String,
    node: String,
    fragment: Option<String>,
) -> Result<Option<String>, String> {
    if fragment
        .as_ref()
        .is_some_and(|text| text.encode_utf16().count() > 4096)
    {
        return Err("标题或锚点过长".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        editor(&window)?;
        let extension = std::path::Path::new(&node)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        // Media stays in the browser preview / system open path; Editor only follows text.
        if matches!(
            extension.as_str(),
            "pdf"
                | "epub"
                | "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "bmp"
                | "svg"
                | "ico"
                | "heic"
                | "avif"
        ) {
            return Err("请在文件浏览窗口预览此类型的文件。".into());
        }
        let owner = app.state::<EditorWindows>();
        let _restore = owner.restoring.lock().map_err(|_| "编辑器恢复状态不可用")?;
        let source = {
            let sessions = owner.registry()?;
            let state = sessions.get(window.label())?;
            state
                .files
                .iter()
                .find(|file| {
                    file.id == source_id && state.current.as_deref() == Some(source_id.as_str())
                })
                .cloned()
                .ok_or("来源文件已切换，请重新打开链接")?
        };
        let (root, _) =
            editor_link_origin(&app, &source)?.ok_or("当前文件没有可用于跳转的授权目录")?;
        if root != root_id {
            return Err("来源授权目录已变化，请重新打开链接".into());
        }
        let label = window.label().to_owned();
        let file = disk_editor_file(window, &app, root, node, None)?;
        let opened = publish_restored_file(
            &app,
            file,
            true,
            EditorOpenOrigin::Link(&label, &source_id, fragment.as_deref()),
        )?;
        Ok((!opened.redirected).then_some(opened.id))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_editor_open_tree_file(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
    replace: Option<TreeTabReplacement>,
    encoding: Option<local_files::TextEncoding>,
) -> Result<String, String> {
    let remote = root_id.starts_with(super::remote::PREFIX);
    if replace.is_some() && !remote {
        editor(&window)?;
        local_files::local_files_read(
            window.clone(),
            window.state(),
            root_id.clone(),
            node.clone(),
            Some(encoding.unwrap_or(local_files::TextEncoding::Auto)),
        )
        .await?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        editor(&window)?;
        let app = window.app_handle().clone();
        if replace.is_some() && remote {
            let roots = app.state::<super::remote::RemoteRoots>();
            let request = if roots.profile(&root_id)?.scope.text_encodings {
                json!({"action":"readEncoded","node":node,"encoding":encoding.unwrap_or(local_files::TextEncoding::Auto)})
            } else {
                if !matches!(encoding, None | Some(local_files::TextEncoding::Auto | local_files::TextEncoding::Utf8)) {
                    return Err("远程服务仅支持 UTF-8。请更新 cross-files-server 并重新连接。".into());
                }
                json!({"action":"read","node":node})
            };
            roots.request(&root_id, request)?;
        }
        let label = window.label().to_owned();
        let file = disk_editor_file(window, &app, root_id, node, None)?;
        let owner = app.state::<EditorWindows>();
        let _restore = owner.restoring.lock().map_err(|_| "编辑器恢复状态不可用")?;
        publish_restored_file(
            &app,
            file,
            true,
            EditorOpenOrigin::Tree(&label, replace.as_ref()),
        ).map(|opened|opened.id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeTabReplacement {
    id: String,
    discard_untitled: bool,
}

fn editor_link_origin(
    app: &tauri::AppHandle,
    source: &EditorFile,
) -> Result<Option<(String, String)>, String> {
    if source.library_id().is_some() {
        return Ok(None);
    }
    if !source.file["bufferId"].is_null() {
        return match source.file["bufferPath"].as_str() {
            Some(path) => app
                .state::<local_files::LocalFiles>()
                .authorized_document_origin(std::path::Path::new(path)),
            None => Ok(None),
        };
    }
    Ok(source.file["rootId"]
        .as_str()
        .zip(source.file["node"]["id"].as_str())
        .map(|(root, node)| (root.to_owned(), node.to_owned())))
}

#[tauri::command]
pub fn workbench_editor_link_origin(
    window: tauri::WebviewWindow,
    source_id: String,
) -> Result<Option<Value>, String> {
    editor(&window)?;
    let source = {
        let owner = window.state::<EditorWindows>();
        let sessions = owner.registry()?;
        sessions
            .get(window.label())?
            .files
            .iter()
            .find(|file| file.id == source_id)
            .cloned()
    };
    let Some(source) = source else {
        return Ok(None);
    };
    Ok(editor_link_origin(window.app_handle(), &source)?
        .map(|(root_id, node)| json!({ "rootId": root_id, "node": node })))
}

fn disk_editor_file(
    window: tauri::WebviewWindow,
    app: &tauri::AppHandle,
    root_id: String,
    node: String,
    location: Option<Location>,
) -> Result<EditorFile, String> {
    if root_id.starts_with(super::remote::PREFIX) {
        let id = super::remote::file_id(&root_id, &node).ok_or("无效的远程文件路径")?;
        let remote = app.state::<super::remote::RemoteRoots>();
        let profile = remote.profile(&root_id)?;
        let metadata = remote.request(&root_id, json!({ "action": "details", "node": node }))?;
        if metadata["directory"] != false {
            return Err("只能在编辑器中打开文件".into());
        }
        let filename = node.rsplit('/').next().ok_or("无效文件名")?;
        let display = format!(
            "{}:{}",
            profile.host,
            metadata["path"].as_str().ok_or("远程文件路径不可用")?
        );
        return Ok(EditorFile {
            id,
            open_revision: 1,
            file: json!({ "rootId": root_id, "rootName": profile.host, "remoteHost": profile.host, "remotePath": display, "remoteReadOnly": profile.scope.read_only,
                "node": { "id": node, "name": filename, "directory": false, "size": metadata["size"], "modifiedMs": metadata["modifiedMs"] }, "location": location }),
        });
    }
    let path = local_files::local_files_display_path(
        window,
        app.state::<local_files::LocalFiles>(),
        root_id.clone(),
        node.clone(),
    )?;
    let meta = std::fs::metadata(&path).map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Err("只能在编辑器中打开文件".into());
    }
    let filename = std::path::Path::new(&path)
        .file_name()
        .ok_or("无效文件名")?
        .to_string_lossy()
        .to_string();
    Ok(EditorFile {
        id: path,
        open_revision: 1,
        file: json!({ "rootId": root_id, "rootName": "本地文件", "node": { "id": node, "name": filename, "directory": false, "size": meta.len(), "modifiedMs": meta.modified().ok().and_then(|value| value.duration_since(UNIX_EPOCH).ok()).map(|value| value.as_millis()) }, "location": location }),
    })
}

pub(super) fn require_remote_file(
    window: &tauri::WebviewWindow,
    root_id: &str,
    node: &str,
) -> Result<(), String> {
    let id = super::remote::file_id(root_id, node).ok_or("无效的远程文件")?;
    let state = window.state::<EditorWindows>();
    let sessions = state.registry()?;
    let state = sessions.get(window.label())?;
    if state.files.iter().any(|file| {
        file.id == id && file.file["rootId"] == root_id && file.file["node"]["id"] == node
    }) {
        Ok(())
    } else {
        Err("请先在 Editor 打开此远程文件".into())
    }
}

pub(crate) fn open_native_path(
    app: &tauri::AppHandle,
    normalized: &std::path::Path,
    root_id: String,
    node: String,
) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("文件浏览窗口不可用")?;
    let file = disk_editor_file(main, app, root_id, node, None)?;
    if std::path::Path::new(&file.id) != normalized {
        return Err("目录授权已变化，请重新打开文件".into());
    }
    publish_file(app, file, true)
}

pub fn publish_file(app: &tauri::AppHandle, file: EditorFile, protect: bool) -> Result<(), String> {
    publish_from(app, file, protect, "main")
}

pub(super) fn publish_from(
    app: &tauri::AppHandle,
    file: EditorFile,
    protect: bool,
    caller: &str,
) -> Result<(), String> {
    let origin = if caller == "main" {
        EditorOpenOrigin::External
    } else {
        EditorOpenOrigin::Caller(caller)
    };
    publish_request(app, file, protect, origin)
}
fn publish_request(
    app: &tauri::AppHandle,
    file: EditorFile,
    protect: bool,
    origin: EditorOpenOrigin<'_>,
) -> Result<(), String> {
    let owner = app.state::<EditorWindows>();
    let _restore = owner.restoring.lock().map_err(|_| "编辑器恢复状态不可用")?;
    if app
        .state::<super::editor_session::EditorSessionStore>()
        .restoring
        .load(Ordering::SeqCst)
    {
        return Err("编辑器正在恢复标签，请稍后重试".into());
    }
    if window(app).is_none() {
        restore_locked(app)?;
    }
    publish_restored_file(app, file, protect, origin).map(|_| ())
}

fn update_closed_tabs(
    mut history: Vec<ClosedTab>,
    document: ClosedDocument,
    position: usize,
    retain: bool,
) -> (Vec<ClosedTab>, Option<ClosedDocument>) {
    history.retain(|entry| entry.document != document);
    if retain {
        history.push(ClosedTab { document, position });
    }
    let evicted = (history.len() > CLOSED_TAB_LIMIT).then(|| history.remove(0).document);
    (history, evicted)
}

fn remaining_closed_tabs(
    history: &[ClosedTab],
    entry: &ClosedTab,
) -> Result<Vec<ClosedTab>, String> {
    let (latest, remaining) = history.split_last().ok_or("没有可恢复的标签")?;
    if latest != entry {
        return Err("最近关闭的标签已变化，请重试".into());
    }
    Ok(remaining.to_vec())
}

fn resolve_closed_tab(
    app: &tauri::AppHandle,
    entry: &ClosedTab,
) -> Result<Option<(EditorFile, bool)>, String> {
    match &entry.document {
        ClosedDocument::Library(id) => {
            Ok(super::document_library::resolve(app, id)?.map(|file| (file, false)))
        }
        ClosedDocument::Remote { root_id, node } => {
            let main = app.get_webview_window("main").ok_or("文件浏览窗口不可用")?;
            disk_editor_file(main, app, root_id.clone(), node.clone(), None)
                .map(|file| Some((file, true)))
        }
        ClosedDocument::Disk(path) => {
            let library = app.state::<local_files::LocalFiles>();
            let Some((root, node)) = library.reopen_document_origin(path)? else {
                return Ok(None);
            };
            let main = app.get_webview_window("main").ok_or("文件浏览窗口不可用")?;
            let file = disk_editor_file(main, app, root, node, None)?;
            // Resolve under the current grant again before publishing the session.
            Ok((Path::new(&file.id) == path).then_some((file, true)))
        }
        ClosedDocument::Buffer(id) => {
            let documents = app.state::<super::buffers::BufferDocuments>();
            let Some(record) = documents.find(id)? else {
                return Ok(None);
            };
            if let Some(path) = &record.path {
                let valid = std::fs::symlink_metadata(path).and_then(|meta| {
                    if !meta.is_file() {
                        return Ok(false);
                    }
                    std::fs::canonicalize(path).map(|resolved| resolved == *path)
                });
                match valid {
                    Ok(true) => {}
                    Ok(false) => return Ok(None),
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                        ) =>
                    {
                        return Ok(None)
                    }
                    Err(error) => return Err(error.to_string()),
                }
            }
            Ok(Some((record.session(), record.path.is_some())))
        }
    }
}

fn reopen_closed_tab(app: &tauri::AppHandle, caller: &str) -> Result<Vec<String>, String> {
    let owner = app.state::<EditorWindows>();
    let _restore = owner
        .restoring
        .try_lock()
        .map_err(|_| "编辑器正在打开或恢复标签，请稍后重试")?;
    let store = app.state::<EditorSessionStore>();
    if store.restoring.load(Ordering::SeqCst) {
        return Err("编辑器正在恢复标签，请稍后重试".into());
    }
    if store.closed_tabs()?.is_empty() {
        return Ok(Vec::new());
    }
    if window(app).is_none() {
        restore_locked(app)?;
    }
    let mut skipped = Vec::new();
    let result = (|| loop {
        {
            if owner.registry()?.busy() {
                return Err("编辑器正在确认关闭或移动文件，请稍后重试".into());
            }
        }
        let Some(entry) = store.closed_tabs()?.pop() else {
            return Ok(());
        };
        if let Some((file, protect)) = resolve_closed_tab(app, &entry)? {
            publish_restored_file(app, file, protect, EditorOpenOrigin::Reopen(caller, &entry))?;
            return Ok(());
        }
        let sessions = owner.registry()?;
        let mut snapshot = store.read()?.ok_or("没有可恢复的标签")?;
        if sessions.busy() {
            return Err("编辑器正在确认关闭或移动文件，请稍后重试".into());
        }
        snapshot.recently_closed = remaining_closed_tabs(&snapshot.recently_closed, &entry)?;
        store.commit_value(snapshot)?;
        let label = match entry.document {
            ClosedDocument::Disk(path) => path.display().to_string(),
            ClosedDocument::Buffer(id) => id,
            ClosedDocument::Library(id) => format!("文档库 · {id}"),
            ClosedDocument::Remote { node, .. } => node,
        };
        skipped.push(format!("{label}（文件或草稿不存在，或访问授权已失效）"));
    })();
    super::view_menu::refresh_reopen(app);
    match result {
        Ok(()) => Ok(skipped),
        Err(error) if skipped.is_empty() => Err(error),
        Err(error) => Err(format!("{error}\n已跳过：\n{}", skipped.join("\n"))),
    }
}

#[tauri::command]
pub async fn workbench_editor_reopen_closed_tab(
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if window.label() != "main" {
        editor(&window)?;
    }
    let app = window.app_handle().clone();
    let caller = window.label().to_owned();
    let reopened = tauri::async_runtime::spawn_blocking(move || reopen_closed_tab(&app, &caller))
        .await
        .map_err(|error| error.to_string())??;
    if !reopened.is_empty() {
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        let target = self::window(window.app_handle()).unwrap_or(window);
        target
            .dialog()
            .message(format!("已跳过以下标签：\n{}", reopened.join("\n")))
            .title("Cross · 恢复关闭的标签")
            .kind(MessageDialogKind::Warning)
            .parent(&target)
            .show(|_| {});
    }
    Ok(())
}

enum EditorOpenOrigin<'a> {
    External,
    NewWindow(&'a str),
    Link(&'a str, &'a str, Option<&'a str>),
    Tree(&'a str, Option<&'a TreeTabReplacement>),
    Reopen(&'a str, &'a ClosedTab),
    Caller(&'a str),
}
struct PublishedFile {
    id: String,
    redirected: bool,
}
fn publish_restored_file(
    app: &tauri::AppHandle,
    mut file: EditorFile,
    protect: bool,
    origin: EditorOpenOrigin<'_>,
) -> Result<PublishedFile, String> {
    let owner = app.state::<EditorWindows>();
    let _creation = owner.creating.lock().map_err(|_| "编辑器创建状态不可用")?;
    let reopening = matches!(origin, EditorOpenOrigin::Reopen(..));
    if (file.file["bufferId"].is_null() || reopening)
        && app.state::<super::buffers::BufferDocuments>().is_saving()?
    {
        return Err("新建文档正在保存，请完成保存后再打开文件".into());
    }
    let caller = match origin {
        EditorOpenOrigin::Tree(label, _)
        | EditorOpenOrigin::Link(label, _, _)
        | EditorOpenOrigin::Caller(label) => Some(label),
        EditorOpenOrigin::Reopen(label, _) | EditorOpenOrigin::NewWindow(label)
            if label != "main" =>
        {
            Some(label)
        }
        _ => None,
    };
    let mut reusing = false;
    let destination = {
        let sessions = owner.registry()?;
        if sessions.quitting() {
            return Err("编辑器正在退出".into());
        }
        if let Some(label) = caller {
            if sessions.get(label)?.closing.is_some() {
                return Err("请先完成或取消关闭确认".into());
            }
        }
        if let Some((label, existing)) = sessions.document(&file) {
            reusing = true;
            // First saves keep their original buffer id and mounted undo stack.
            let location = file.file["location"].clone();
            let fragment = file.file["headingFragment"].clone();
            file = existing.clone();
            file.file["location"] = location;
            file.file["headingFragment"] = fragment;
            Some(label.to_owned())
        } else if matches!(origin, EditorOpenOrigin::NewWindow(_)) {
            if sessions.files().count() >= 32 {
                return Err("所有编辑器窗口最多同时保留32个文件，请先关闭部分标签".into());
            }
            None
        } else {
            caller.or_else(|| sessions.recent()).map(str::to_owned)
        }
    };
    let created = destination.is_none();
    let target = match destination {
        Some(label) => app.get_webview_window(&label).ok_or("编辑器窗口已关闭")?,
        None => create_window(app, &owner)?,
    };
    let label = target.label();
    let redirected = caller.is_some_and(|caller| caller != label);
    let access = app.state::<FileWindowAccess>();
    let protected_path = app
        .state::<super::remote::RemoteRoots>()
        .reservation(file.file["bufferPath"].as_str().unwrap_or(&file.id));
    let opened_id = file.id.clone();
    let mut new_path = false;
    let opened = (|| {
        let mut sessions = owner.registry()?;
        if sessions.quitting() {
            return Err("编辑器正在退出".into());
        }
        if let Some(caller) = caller {
            let source = sessions.get(caller)?;
            if source.closing.is_some() {
                return Err("请先完成或取消关闭确认".into());
            }
            if let EditorOpenOrigin::Link(_, id, fragment) = origin {
                if redirected {
                    file.file["headingFragment"] = json!(fragment);
                }
                if source.current.as_deref() != Some(id) {
                    return Err("来源文件已切换，请重新打开链接".into());
                }
            }
        }
        let mut next = sessions.get(label)?.clone();
        // The window lookup released the registry. Never recreate a stale
        // first-save buffer if it was closed or relocated in the meantime.
        if reusing
            && !next
                .files
                .iter()
                .any(|open| open.id == file.id && open.disk_path() == file.disk_path())
        {
            return Err("目标标签已变化，请重新打开文件".into());
        }
        if next.relocation.is_some() {
            return Err("文件正在移动，请稍后重试".into());
        }
        new_path = protect && access.protect_editor_path(label, &protected_path)?;
        if let EditorOpenOrigin::Tree(_, Some(replace)) = origin {
            if !redirected {
                if next.replace_current(&replace.id, file)? {
                    let removal = if replace.discard_untitled {
                        BufferRemoval::DiscardUntitled
                    } else {
                        BufferRemoval::Close
                    };
                    publish_session_removal(&target, &mut sessions, next, &replace.id, removal)?;
                }
                return Ok(());
            }
        }
        if let EditorOpenOrigin::Reopen(_, entry) = origin {
            let store = app.state::<EditorSessionStore>();
            let snapshot = store.read()?.ok_or("没有可恢复的标签")?;
            let history = remaining_closed_tabs(&snapshot.recently_closed, entry)?;
            let position = entry.position.min(next.files.len());
            next.open_at(file, position)?;
            let manifest = sessions.manifest(label, &next)?;
            store.save_history(&manifest, history)?;
            *sessions.get_mut(label)? = next;
            return Ok(());
        }
        if matches!(origin, EditorOpenOrigin::Tree(_, None)) {
            let position = next.tree_tab_position(&file);
            next.open_at(file, position)?;
        } else {
            next.open(file)?;
        }
        sessions.persist(app, label, next)
    })();
    if let Err(error) = opened {
        if new_path {
            access.release_editor_path(label, &protected_path);
        }
        if created {
            let _ = target.destroy();
        }
        return Err(error);
    }
    changed(app, label);
    if created
        || reopening
        || redirected
        || matches!(
            origin,
            EditorOpenOrigin::External | EditorOpenOrigin::NewWindow(_)
        )
    {
        present(&target)?;
    }
    Ok(PublishedFile {
        id: opened_id,
        redirected,
    })
}

pub(crate) fn require_library(window: &tauri::WebviewWindow, id: &str) -> Result<(), String> {
    editor(window)?;
    let owner = window.state::<EditorWindows>();
    let sessions = owner.registry()?;
    let state = sessions.get(window.label())?;
    if !state.files.iter().any(|item| item.library_id() == Some(id)) {
        return Err("此窗口没有打开该文档库文档。".into());
    }
    Ok(())
}

pub(crate) fn require_buffer(window: &tauri::WebviewWindow, id: &str) -> Result<(), String> {
    let owner = window.state::<EditorWindows>();
    let sessions = owner.registry()?;
    let state = sessions.get(window.label())?;
    if !state
        .files
        .iter()
        .any(|item| item.file["bufferId"].as_str() == Some(id))
    {
        return Err("未命名文档已经关闭。".into());
    }
    Ok(())
}

pub(crate) fn reserve_buffer_save(
    window: &tauri::WebviewWindow,
    id: &str,
) -> Result<super::buffers::Saving, String> {
    let owner = window.state::<EditorWindows>();
    let _publication = owner.creating.lock().map_err(|_| "编辑器创建状态不可用")?;
    require_buffer(window, id)?;
    window
        .state::<super::buffers::BufferDocuments>()
        .begin_save(id)
}
pub fn update_buffer(window: &tauri::WebviewWindow, file: EditorFile) -> Result<(), String> {
    let owner = window.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    let state = sessions.get_mut(window.label())?;
    let current = state
        .files
        .iter_mut()
        .find(|item| item.id == file.id)
        .ok_or("编辑文档标签已关闭")?;
    // The committed buffer record supplies file metadata on restore. The
    // manifest already keeps its identity, order and selection.
    current.file = file.file;
    state.revision += 1;
    drop(sessions);
    changed(window.app_handle(), window.label());
    Ok(())
}
pub fn path_is_open(
    app: &tauri::AppHandle,
    path: &std::path::Path,
    except: &str,
) -> Result<bool, String> {
    let owner = app.state::<EditorWindows>();
    let identity = nine_rings_file_host::window_access::EditorFileIdentity::new(path);
    let sessions = owner.registry()?;
    let found = sessions.files().any(|(_, item)| {
        item.id != except && item.disk_path().is_some_and(|path| identity.matches(path))
    });
    Ok(found)
}

#[tauri::command]
pub async fn workbench_buffer_watch(
    window: tauri::WebviewWindow,
    id: String,
    watch_id: String,
) -> Result<(), String> {
    editor(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = {
            let owner = window.state::<EditorWindows>();
            let sessions = owner.registry()?;
            let session = sessions.get(window.label())?;
            session
                .files
                .iter()
                .find(|file| file.file["bufferId"].as_str() == Some(id.as_str()))
                .and_then(|file| file.file["bufferPath"].as_str())
                .map(std::path::PathBuf::from)
                .ok_or("编辑文件路径已变化")?
        };
        let library = window.state::<local_files::LocalFiles>();
        library.watch_open_file(window.clone(), watch_id, path)?;
        if editor(&window).is_err() {
            library.release_window_watches(window.label());
            return Err("编辑器窗口已关闭".into());
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn workbench_editor_state(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, EditorWindows>,
) -> Result<Session, String> {
    editor(&window)?;
    let mut sessions = state.registry()?;
    let state = sessions.get_mut(window.label())?;
    state.ready = true;
    Ok(state.clone())
}
#[tauri::command]
pub fn workbench_editor_select(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    editor(&window)?;
    let state = window.state::<EditorWindows>();
    let mut sessions = state.registry()?;
    select_file(window.app_handle(), &mut sessions, window.label(), id)?;
    drop(sessions);
    changed(window.app_handle(), window.label());
    Ok(())
}
fn select_file(
    app: &tauri::AppHandle,
    sessions: &mut Registry,
    label: &str,
    id: String,
) -> Result<(), String> {
    let state = sessions.get(label)?;
    if state.closing.is_some() || !state.files.iter().any(|file| file.id == id) {
        return Err("文件会话已变化，请重试".into());
    }
    let mut next = state.clone();
    next.activate(id);
    next.revision += 1;
    sessions.persist(app, label, next)
}
#[tauri::command]
pub fn workbench_editor_remove(
    window: tauri::WebviewWindow,
    id: String,
    discard_untitled: Option<bool>,
) -> Result<(), String> {
    let removal = if discard_untitled.unwrap_or(false) {
        BufferRemoval::DiscardUntitled
    } else {
        BufferRemoval::Close
    };
    remove_file(window, id, removal)
}

/// Temporarily release clean disk tabs for a checkout without adding entries
/// to Recently Closed or starting window shutdown when the last tab is parked.
pub(super) fn park_git_tabs(
    window: &tauri::WebviewWindow,
    worktree: &Path,
    revision: u64,
    ids: &[String],
) -> Result<(), String> {
    editor(window)?;
    let owner = window.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    let state = sessions.get(window.label())?;
    if state.revision != revision
        || state.closing.is_some()
        || state.relocation.is_some()
        || state.unsynced_move.is_some()
    {
        return Err("The Editor tabs changed. Review the branch switch again.".into());
    }
    let mut next = state.clone();
    for id in ids {
        let path = Path::new(id);
        if !path.starts_with(worktree)
            || !next
                .files
                .iter()
                .any(|file| file.id == *id && file.file["bufferId"].is_null())
        {
            return Err("Only local disk tabs within this worktree can be parked.".into());
        }
        next.close(id)?;
    }
    sessions.persist(window.app_handle(), window.label(), next)?;
    let access = window.state::<FileWindowAccess>();
    for id in ids {
        access.release_editor_path(window.label(), Path::new(id));
    }
    drop(sessions);
    changed(window.app_handle(), window.label());
    Ok(())
}

#[tauri::command]
pub fn workbench_editor_reorder(
    window: tauri::WebviewWindow,
    id: String,
    anchor: String,
    after: bool,
) -> Result<(), String> {
    editor(&window)?;
    let owner = window.state::<EditorWindows>();
    let _restoring = owner
        .restoring
        .try_lock()
        .map_err(|_| "标签清单仍在恢复，请稍后调整顺序")?;
    let mut sessions = owner.registry()?;
    let mut next = sessions.get(window.label())?.clone();
    if next.reorder(&id, &anchor, after)? {
        sessions.persist(window.app_handle(), window.label(), next)?;
        drop(sessions);
        changed(window.app_handle(), window.label());
    }
    Ok(())
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum BufferRemoval {
    Close,
    DiscardDraft,
    DiscardUntitled,
}
pub(crate) fn discard_buffer(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    remove_file(window, id, BufferRemoval::DiscardDraft)
}
fn remove_file(
    window: tauri::WebviewWindow,
    id: String,
    removal: BufferRemoval,
) -> Result<(), String> {
    editor(&window)?;
    let state = window.state::<EditorWindows>();
    let mut sessions = state.registry()?;
    let value = sessions.get(window.label())?;
    if value.closing.is_some() || value.relocation.is_some() {
        return Err("编辑器正在确认关闭或移动标签，请等待完成".into());
    }
    remove_session_file(&window, &mut sessions, &id, removal)?;
    let value = sessions.get_mut(window.label())?;
    if value.files.is_empty() {
        value.begin_close(false, None);
    }
    drop(sessions);
    changed(window.app_handle(), window.label());
    Ok(())
}
fn remove_session_file(
    window: &tauri::WebviewWindow,
    sessions: &mut Registry,
    id: &str,
    removal: BufferRemoval,
) -> Result<(), String> {
    let mut next = sessions.get(window.label())?.clone();
    next.close(id)?;
    publish_session_removal(window, sessions, next, id, removal)
}

fn publish_session_removal(
    window: &tauri::WebviewWindow,
    sessions: &mut Registry,
    next: Session,
    id: &str,
    removal: BufferRemoval,
) -> Result<(), String> {
    let value = sessions.get(window.label())?;
    let position = value
        .files
        .iter()
        .position(|item| item.id == id)
        .ok_or("文件会话已关闭")?;
    let file = &value.files[position];
    let buffer = file.file["bufferId"].as_str();
    let path = file.file["bufferPath"].as_str();
    if removal == BufferRemoval::DiscardUntitled && (buffer.is_none() || path.is_some()) {
        return Err("只有尚未保存的未命名文档可以丢弃".into());
    }
    let protected = file.library_id().is_none().then(|| {
        window
            .state::<super::remote::RemoteRoots>()
            .reservation(path.unwrap_or(id))
    });
    let document = if let Some(id) = file.library_id() {
        ClosedDocument::Library(id.to_owned())
    } else {
        match buffer {
            Some(id) => ClosedDocument::Buffer(id.to_owned()),
            None if id.starts_with(super::remote::PREFIX) => ClosedDocument::Remote {
                root_id: file.file["rootId"]
                    .as_str()
                    .ok_or("无效的远程目录")?
                    .to_owned(),
                node: file.file["node"]["id"]
                    .as_str()
                    .ok_or("无效的远程文件")?
                    .to_owned(),
            },
            None => ClosedDocument::Disk(Path::new(id).to_owned()),
        }
    };
    let store = window.state::<EditorSessionStore>();
    let previous = store.read()?.ok_or("编辑器会话尚未保存")?;
    let (history, evicted) = update_closed_tabs(
        previous.recently_closed.clone(),
        document,
        position,
        removal == BufferRemoval::Close,
    );
    let documents = window.state::<super::buffers::BufferDocuments>();
    if let Some(buffer) = buffer {
        if removal == BufferRemoval::Close {
            documents.retain_for_reopen(buffer)?;
        }
    }
    let manifest = sessions.manifest(window.label(), &next)?;
    store.save_history(&manifest, history)?;
    if let Some(buffer) = buffer {
        let discarded = match removal {
            BufferRemoval::Close => Ok(()),
            BufferRemoval::DiscardDraft => documents.discard(buffer),
            BufferRemoval::DiscardUntitled => documents.discard_untitled(buffer),
        };
        if let Err(error) = discarded {
            store
                .commit_value(previous)
                .map_err(|rollback| format!("{error}；标签记录回滚失败：{rollback}"))?;
            return Err(error);
        }
    }
    *sessions.get_mut(window.label())? = next;
    if let Some(ClosedDocument::Buffer(id)) = evicted {
        if !sessions
            .files()
            .any(|(_, file)| file.file["bufferId"] == id)
        {
            // Only clean disk-bound records are reclaimed. Drafts remain in recovery.
            let _ = documents.close(&id);
        }
    }
    if let Some(protected) = protected {
        window
            .state::<FileWindowAccess>()
            .release_editor_path(window.label(), &protected);
    }
    Ok(())
}

#[tauri::command]
pub fn workbench_show_browser(
    window: tauri::WebviewWindow,
    id: Option<String>,
) -> Result<(), String> {
    editor(&window)?;
    if let Some(id) = id {
        let state = window.state::<EditorWindows>();
        let sessions = state.registry()?;
        let file = sessions
            .get(window.label())?
            .files
            .iter()
            .find(|file| file.id == id)
            .ok_or("文件会话已关闭")?;
        if file.library_id().is_some() {
            return Err("文档库文档没有磁盘位置。".into());
        }
        let location = if file.file["bufferId"].is_string() {
            let path = file.file["bufferPath"]
                .as_str()
                .ok_or("此文件尚未保存到磁盘")?;
            let (root_id, node) = window
                .state::<local_files::LocalFiles>()
                .authorized_document_origin(std::path::Path::new(path))?
                .ok_or("请先在文件浏览中授权此文件所在的目录")?;
            json!({ "rootId": root_id, "node": node })
        } else {
            json!({ "rootId": file.file["rootId"], "node": file.file["node"]["id"] })
        };
        window
            .emit_to("main", "workbench:reveal-file", location)
            .map_err(|e| e.to_string())?;
    }
    super::show_workbench(window.app_handle());
    Ok(())
}
#[tauri::command]
pub async fn workbench_show_editor(window: tauri::WebviewWindow) -> Result<(), String> {
    super::main_window(&window)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let editor = tool_window(&app)?;
        present(&editor)
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub fn workbench_editor_saved(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
) -> Result<(), String> {
    editor(&window)?;
    let state = window.state::<EditorWindows>();
    if !state
        .registry()?
        .get(window.label())?
        .files
        .iter()
        .any(|file| {
            file.library_id().is_none()
                && file.file["rootId"] == root_id
                && file.file["node"]["id"] == node
        })
    {
        return Err("文件会话不存在".into());
    }
    window
        .emit_to(
            "main",
            "workbench:files-changed",
            json!({ "kind": "refresh", "rootId": root_id, "node": node }),
        )
        .map_err(|e| e.to_string())
}
pub fn request_close(app: &tauri::AppHandle, label: &str, quit: bool) -> Result<(), String> {
    let owner = app.state::<EditorWindows>();
    let store = app.state::<EditorSessionStore>();
    if store.restoring.load(Ordering::SeqCst) {
        return Err("编辑器正在恢复标签，请稍后关闭".into());
    }
    let frames = geometry::capture_all(app);
    let mut sessions = owner.registry()?;
    if sessions.quitting() {
        let reviewing = sessions
            .iter()
            .find(|(_, state)| state.phase() == Some(QuitPhase::Review))
            .map(|(key, _)| key.to_owned());
        drop(sessions);
        if let Some(target) = reviewing.and_then(|label| app.get_webview_window(&label)) {
            present(&target)?;
        }
        return Ok(());
    }
    // Record geometry and focus before the quit review visits other windows.
    // Never replace a pending move or an unrestored manifest with an empty tool.
    sessions.get(label)?;
    if !sessions.busy()
        && sessions
            .iter()
            .all(|(_, s)| s.ready && s.unsynced_move.is_none())
    {
        for (key, frame) in frames {
            if let Ok(state) = sessions.get_mut(&key) {
                state.frame = Some(frame);
            }
        }
        if (quit || sessions.iter().count() == 1) && sessions.files().next().is_some() {
            let active = sessions.recent().unwrap_or(label);
            let manifest = sessions.manifest(active, sessions.get(active)?)?;
            if let Err(error) = store.checkpoint_layout(manifest) {
                eprintln!("Editor layout: {error}");
            }
        }
    }
    if quit && sessions.iter().count() > 1 {
        sessions.start_quit(label)?;
        let labels = sessions.labels();
        drop(sessions);
        if let Some(window) = app.get_webview_window(label) {
            if let Err(error) = present(&window) {
                owner.registry()?.cancel_quit();
                return Err(error);
            }
        }
        notify_windows(app, &labels);
        return Ok(());
    }
    let state = sessions.get_mut(label)?;
    if !state.ready {
        drop(sessions);
        if let Some(window) = app.get_webview_window(label) {
            window.destroy().map_err(|error| error.to_string())?;
        }
        if quit && app.state::<super::ClosePolicy>().confirm() {
            app.exit(0);
        }
        return Ok(());
    }
    if state.relocation.is_some() {
        return Err("文件移动尚未完成，请稍后关闭编辑器".into());
    }
    if state.closing.is_some() {
        return Ok(());
    }
    state.begin_close(quit, None);
    drop(sessions);
    changed(app, label);
    if let Some(window) = app.get_webview_window(label) {
        present(&window)?;
    }
    Ok(())
}
#[tauri::command]
pub fn workbench_editor_confirm_file(
    window: tauri::WebviewWindow,
    token: u64,
    id: String,
) -> Result<(), String> {
    editor(&window)?;
    let owner = window.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    sessions.get_mut(window.label())?.confirm_file(token, &id)
}
pub fn restore(app: &tauri::AppHandle) -> Result<(), String> {
    let owner = app.state::<EditorWindows>();
    let _restore = owner.restoring.lock().map_err(|_| "编辑器恢复状态不可用")?;
    restore_locked(app)
}
fn restore_locked(app: &tauri::AppHandle) -> Result<(), String> {
    let store = app.state::<super::editor_session::EditorSessionStore>();
    struct RestoreGuard<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for RestoreGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _restoring = RestoreGuard(&store.restoring);
    let saved = match store.read()? {
        Some(saved) => saved,
        None => {
            let files = app
                .state::<super::buffers::BufferDocuments>()
                .list()?
                .into_iter()
                .map(|record| record.session())
                .collect::<Vec<_>>();
            let current = files.last().map(|file| file.id.clone());
            store.initialize(&files, current.as_deref())?;
            super::editor_session::Snapshot {
                version: 1,
                files,
                current,
                windows: Vec::new(),
                recently_closed: Vec::new(),
                relocation: None,
            }
        }
    };
    store.restoring.store(true, Ordering::SeqCst);
    restore::open(app, saved)
}
#[tauri::command]
pub fn workbench_editor_finish_close(
    window: tauri::WebviewWindow,
    token: u64,
    cancelled: bool,
    discard_untitled: Option<Vec<String>>,
    commit_prepared: Option<bool>,
) -> Result<(), String> {
    editor(&window)?;
    let app = window.app_handle().clone();
    let owner = app.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    let label = window.label();
    let phase = sessions.get(label)?.phase();
    let coordinated = phase.is_some();
    if !cancelled
        && (!matches!(phase, None | Some(QuitPhase::Review | QuitPhase::Commit))
            || commit_prepared.unwrap_or(false) != (phase == Some(QuitPhase::Commit)))
    {
        return Err("窗口退出阶段已变化".into());
    }
    let labels = if coordinated {
        sessions.labels()
    } else {
        vec![label.to_owned()]
    };
    let Some(quit) = sessions.get_mut(label)?.finish(token, cancelled)? else {
        if coordinated {
            sessions.cancel_quit();
        }
        drop(sessions);
        notify_windows(&app, &labels);
        return Ok(());
    };
    let result = (|| {
        if quit && app.state::<super::tools::ToolJobs>().active() {
            return Err("命令行工具仍在运行，请稍后退出".to_owned());
        }
        if phase != Some(QuitPhase::Review) {
            discard_untitled_files(&window, &mut sessions, discard_untitled.unwrap_or_default())?;
        }
        if coordinated {
            sessions.next_quit(label)
        } else {
            Ok(None)
        }
    })();
    let next = match result {
        Ok(next) => next,
        Err(error) => {
            if coordinated {
                sessions.cancel_quit();
            } else {
                sessions.get_mut(label)?.finish(token, true)?;
            }
            drop(sessions);
            notify_windows(&app, &labels);
            return Err(error);
        }
    };
    if let Some(next) = next {
        let review = sessions.get(&next)?.phase() == Some(QuitPhase::Review);
        drop(sessions);
        if review {
            if let Err(error) = app
                .get_webview_window(&next)
                .ok_or_else(|| "待确认的编辑器窗口已关闭".to_owned())
                .and_then(|target| present(&target))
            {
                owner.registry()?.cancel_quit();
                notify_windows(&app, &labels);
                return Err(error);
            }
        }
        notify_windows(&app, &labels);
        return Ok(());
    }
    if quit {
        drop(sessions);
        if app.state::<super::ClosePolicy>().confirm() {
            app.exit(0);
        }
        return Ok(());
    }
    // A closed secondary window leaves the other sessions in the restart
    // manifest. Closing the final editor keeps its tabs for the next launch.
    let previous = if sessions.iter().count() > 1 {
        let previous = sessions.get(label)?.clone();
        let mut cleared = previous.clone();
        cleared.clear();
        cleared.closing = previous.closing.clone();
        sessions.persist(&app, label, cleared)?;
        Some(previous)
    } else {
        None
    };
    drop(sessions);
    if let Err(error) = window.destroy() {
        if let Some(previous) = previous {
            owner.registry()?.persist(&app, label, previous)?;
        }
        return Err(error.to_string());
    }
    Ok(())
}

fn discard_untitled_files(
    window: &tauri::WebviewWindow,
    sessions: &mut Registry,
    ids: Vec<String>,
) -> Result<(), String> {
    let state = sessions.get(window.label())?;
    for (index, id) in ids.iter().enumerate() {
        if ids[..index].contains(id)
            || !state.files.iter().any(|item| {
                item.id == *id
                    && item.file["bufferId"].is_string()
                    && item.file["bufferPath"].is_null()
            })
        {
            return Err("丢弃列表包含无效或已保存的文件".into());
        }
    }
    for id in &ids {
        let name = sessions
            .get(window.label())?
            .files
            .iter()
            .find(|item| item.id == *id)
            .and_then(|item| item.file["node"]["name"].as_str())
            .unwrap_or(id)
            .to_owned();
        remove_session_file(window, sessions, id, BufferRemoval::DiscardUntitled)
            .map_err(|error| format!("未能丢弃 {name}：{error}"))?;
    }
    Ok(())
}
#[tauri::command]
pub fn workbench_editor_request_quit(window: tauri::WebviewWindow) -> Result<(), String> {
    editor(&window)?;
    window
        .emit_to("main", "workbench:request-close", ())
        .map_err(|e| e.to_string())
}
pub fn destroyed(app: &tauri::AppHandle, label: &str) {
    app.state::<FileWindowAccess>().revoke_editor(label);
    app.state::<super::buffers::batch::Destinations>()
        .revoke(label, None);
    let owner = app.state::<EditorWindows>();
    if let Ok(mut sessions) = owner.registry() {
        let interrupted = sessions
            .get(label)
            .is_ok_and(|state| state.phase().is_some());
        sessions.unregister(label);
        if interrupted {
            sessions.cancel_quit();
            let labels = sessions.labels();
            drop(sessions);
            notify_windows(app, &labels);
        }
    }
    publish_presence(app);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closed_tabs_are_bounded_and_consumed_in_close_order() {
        let mut history = Vec::new();
        for index in 0..=CLOSED_TAB_LIMIT {
            let (next, evicted) = update_closed_tabs(
                history,
                ClosedDocument::Buffer(format!("buffer-{index}")),
                1,
                true,
            );
            if index == CLOSED_TAB_LIMIT {
                assert_eq!(evicted, Some(ClosedDocument::Buffer("buffer-0".into())));
            }
            history = next;
        }
        assert_eq!(history.len(), CLOSED_TAB_LIMIT);
        let latest = history.last().unwrap().clone();
        assert!(remaining_closed_tabs(&history, &history[0]).is_err());
        assert_eq!(
            remaining_closed_tabs(&history, &latest).unwrap().len(),
            CLOSED_TAB_LIMIT - 1
        );
        let (deduplicated, _) = update_closed_tabs(history, latest.document.clone(), 3, true);
        assert_eq!(deduplicated.len(), CLOSED_TAB_LIMIT);
        assert_eq!(deduplicated.last().unwrap().position, 3);
        let (after_discard, _) =
            update_closed_tabs(deduplicated, latest.document.clone(), 0, false);
        assert!(!after_discard
            .iter()
            .any(|entry| entry.document == latest.document));
    }

    #[test]
    fn reopening_keeps_existing_tab_position_or_inserts_at_the_closed_slot() {
        let mut session = Session::default();
        for id in ["a", "b", "c"] {
            session.open(file(id)).unwrap();
        }
        session.close("b").unwrap();
        session.open_at(file("b"), 1).unwrap();
        assert_eq!(
            session
                .files
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "b", "c"]
        );
        session.open_at(file("b"), 0).unwrap();
        assert_eq!(session.files[1].id, "b");
        assert_eq!(session.current.as_deref(), Some("b"));
    }
    fn file(id: &str) -> EditorFile {
        EditorFile {
            id: id.into(),
            file: json!({ "node": { "name": id } }),
            open_revision: 1,
        }
    }
    #[test]
    fn duplicate_open_preserves_session_order_and_close_returns_to_previous_file() {
        let mut state = Session::default();
        state.open(file("a")).unwrap();
        state.open(file("b")).unwrap();
        state.open(file("a")).unwrap();
        assert_eq!(state.files.len(), 2);
        assert_eq!(state.files[0].id, "a");
        assert_eq!(state.files[0].open_revision, 2);
        state.close("a").unwrap();
        assert_eq!(state.current.as_deref(), Some("b"));
        assert!(state.close("a").is_err());
    }
    #[test]
    fn tree_open_inserts_by_name_using_the_actual_parent_and_preserves_existing_tabs() {
        let root = if cfg!(windows) { "C:/root" } else { "/root" };
        let path = |relative| format!("{root}/{relative}");
        let mut state = Session::default();
        let mut saved = file("workbench-buffer:saved");
        saved.file["bufferId"] = json!("saved");
        saved.file["bufferPath"] = json!(path("docs/file2.md"));
        let mut unsaved = file("workbench-buffer:unsaved");
        unsaved.file["bufferId"] = json!("unsaved");
        for item in [saved, file(&path("other/file1.md")), unsaved] {
            state.open(item).unwrap();
        }
        let open_from_tree = |state: &mut Session, relative| {
            let item = file(&path(relative));
            let position = state.tree_tab_position(&item);
            state.open_at(item, position).unwrap();
        };
        open_from_tree(&mut state, "docs/file10.md");
        open_from_tree(&mut state, "docs/file3.md");
        open_from_tree(&mut state, "docs/nested/file1.md");
        assert_eq!(
            state
                .files
                .iter()
                .map(|item| item.id.clone())
                .collect::<Vec<_>>(),
            [
                path("docs/file10.md"),
                "workbench-buffer:saved".into(),
                path("docs/file3.md"),
                path("other/file1.md"),
                "workbench-buffer:unsaved".into(),
                path("docs/nested/file1.md")
            ]
        );
        state
            .reorder(&path("docs/file10.md"), &path("other/file1.md"), true)
            .unwrap();
        open_from_tree(&mut state, "docs/file10.md");
        assert_eq!(state.files[3].id, path("docs/file10.md"));
        assert_eq!(state.files[3].open_revision, 2);
        open_from_tree(&mut state, "docs/File9.md");
        assert_eq!(state.files[0].id, path("docs/File9.md"));
        assert_eq!(state.files[4].id, path("docs/file10.md"));
    }
    #[test]
    fn replace_keeps_the_slot_reuses_the_target_and_rejects_a_stale_active_tab() {
        let mut state = Session::default();
        for id in ["a", "b", "c", "d"] {
            state.open(file(id)).unwrap();
        }
        state.activate("b".into());
        assert!(state.replace_current("a", file("new")).is_err());
        assert!(!state.replace_current("b", file("b")).unwrap());
        assert!(state.replace_current("b", file("new")).unwrap());
        assert_eq!(state.files[1].id, "new");
        assert_eq!(state.current.as_deref(), Some("new"));
        assert!(state.replace_current("new", file("d")).unwrap());
        assert_eq!(
            state
                .files
                .iter()
                .map(|file| file.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "d", "c"]
        );
        assert_eq!(state.current.as_deref(), Some("d"));
        assert!(state.replace_current("d", file("a")).unwrap());
        assert_eq!(
            state
                .files
                .iter()
                .map(|file| file.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "c"]
        );
    }
    #[test]
    fn close_active_tab_uses_activation_order_even_after_reordering() {
        let mut state = Session::default();
        for id in ["a", "b", "c", "d"] {
            state.open(file(id)).unwrap();
        }
        state.activate("a".into());
        state.activate("d".into());
        state.reorder("d", "a", false).unwrap();
        state.close("b").unwrap();
        assert_eq!(state.current.as_deref(), Some("d"));
        state.close("d").unwrap();
        assert_eq!(state.current.as_deref(), Some("a"));
        state.close("a").unwrap();
        assert_eq!(state.current.as_deref(), Some("c"));
        state.close("c").unwrap();
        assert_eq!(state.current, None);
    }
    #[test]
    fn duplicate_open_updates_the_transient_heading_destination() {
        let mut state = Session::default();
        state.open(file("a")).unwrap();
        let mut targeted = file("a");
        targeted.file["headingFragment"] = json!("目标章节");
        state.open(targeted).unwrap();
        assert_eq!(state.files[0].open_revision, 2);
        assert_eq!(state.files[0].file["headingFragment"], "目标章节");
        state.open(file("a")).unwrap();
        assert!(state.files[0].file["headingFragment"].is_null());
    }
    #[test]
    fn reorder_uses_file_id_and_drop_edge_while_retaining_selection() {
        let mut state = Session::default();
        for id in ["a", "b", "c", "d"] {
            state.open(file(id)).unwrap();
        }
        assert!(!state.reorder("b", "c", false).unwrap());
        assert!(state.reorder("b", "d", true).unwrap());
        assert!(state.reorder("b", "a", false).unwrap());
        assert!(state.reorder("a", "d", true).unwrap());
        assert!(state.reorder("a", "missing", false).is_err());
        assert_eq!(
            state
                .files
                .iter()
                .map(|file| file.id.as_str())
                .collect::<Vec<_>>(),
            ["b", "c", "d", "a"]
        );
        assert_eq!(state.current.as_deref(), Some("d"));
    }
    #[test]
    fn closing_and_capacity_do_not_admit_new_sessions() {
        let mut state = Session::default();
        for index in 0..32 {
            state.open(file(&index.to_string())).unwrap();
        }
        assert!(state.open(file("extra")).is_err());
        state.open(file("0")).unwrap();
        state.closing = Some(Close {
            token: 3,
            quit: false,
            phase: None,
            confirmed: Vec::new(),
        });
        assert!(state.open(file("0")).is_err());
    }
    #[test]
    fn close_confirmation_rejects_stale_tokens_and_remaining_files_and_cancel_keeps_sessions() {
        let mut state = Session::default();
        state.open(file("a")).unwrap();
        state.closing = Some(Close {
            token: 5,
            quit: true,
            phase: None,
            confirmed: Vec::new(),
        });
        assert!(state.finish(4, true).is_err());
        assert!(state.finish(5, false).is_err());
        assert_eq!(state.finish(5, true).unwrap(), None);
        assert_eq!(state.files.len(), 1);
        assert!(state.closing.is_none());
        assert!(state.finish(5, false).is_err());
        state.closing = Some(Close {
            token: 6,
            quit: true,
            phase: None,
            confirmed: Vec::new(),
        });
        state.close("a").unwrap();
        assert_eq!(state.finish(6, false).unwrap(), Some(true));
    }
    #[test]
    fn window_close_confirms_contents_without_closing_tabs_and_rejects_stale_acknowledgements() {
        let mut state = Session::default();
        state.open(file("a")).unwrap();
        state.open(file("b")).unwrap();
        state.closing = Some(Close {
            token: 12,
            quit: true,
            phase: None,
            confirmed: Vec::new(),
        });
        assert!(state.confirm_file(11, "a").is_err());
        assert!(state.confirm_file(12, "missing").is_err());
        state.confirm_file(12, "a").unwrap();
        state.confirm_file(12, "a").unwrap();
        assert!(state.finish(12, false).is_err());
        state.confirm_file(12, "b").unwrap();
        assert_eq!(state.finish(12, false).unwrap(), Some(true));
        assert_eq!(state.files.len(), 2);
        assert_eq!(state.current.as_deref(), Some("b"));
        state.finish(12, true).unwrap();
        assert!(state.closing.is_none());
        assert_eq!(state.files.len(), 2);
    }
    #[test]
    fn failed_or_destroyed_windows_clear_sessions_without_rewinding_presence_versions() {
        let mut state = Session::default();
        state.open(file("a")).unwrap();
        state.ready = true;
        let before = state.revision;
        state.clear();
        assert!(state.revision > before);
        assert!(state.files.is_empty());
        assert!(state.current.is_none());
        assert!(!state.ready);
        let cleared = state.revision;
        state.open(file("b")).unwrap();
        assert!(state.revision > cleared);
    }
}
