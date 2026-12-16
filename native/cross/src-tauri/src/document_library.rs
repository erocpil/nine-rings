//! Database documents use opaque identities. Opening one never registers a
//! filesystem path. Only the browser can enumerate or create entries.
use super::{
    editor_window::{self, EditorFile},
    main_window,
};
use cross_library::{Change, Document, Entry, Library, NewDocument, Stamp};
use serde_json::json;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub const ROOT: &str = "cross-library";
pub struct DocumentLibrary(PathBuf);
impl DocumentLibrary {
    pub fn new(directory: &Path) -> Self {
        Self(directory.join("cross-library.sqlite3"))
    }
    fn open(&self) -> Result<Library, String> {
        Library::open(&self.0).map_err(|error| error.to_string())
    }
}

pub fn session(entry: &Entry) -> EditorFile {
    EditorFile {
        id: format!("{ROOT}:{}", entry.id),
        open_revision: 1,
        file: json!({
            "libraryDocumentId": entry.id, "rootId": ROOT, "rootName": "文档库",
            "node": { "id": entry.id, "name": entry.title, "directory": false,
                      "size": entry.size, "modifiedMs": entry.modified_ms }
        }),
    }
}

pub fn valid_session(item: &EditorFile) -> bool {
    let file = &item.file;
    let Some(id) = file["libraryDocumentId"].as_str() else {
        return false;
    };
    cross_library::valid_id(id)
        && item.id == format!("{ROOT}:{id}")
        && file["rootId"] == ROOT
        && file["node"]["id"] == id
        && file["node"]["directory"] == false
        && file["node"]["name"].as_str().is_some_and(|name| {
            !name.trim().is_empty() && name.chars().count() <= cross_library::MAX_TITLE_CHARS
        })
        && [
            "remoteHost",
            "remotePath",
            "bufferId",
            "bufferPath",
            "untitled",
            "sessionKey",
            "relocatedFrom",
        ]
        .iter()
        .all(|key| file[key].is_null())
}

pub fn resolve(app: &AppHandle, id: &str) -> Result<Option<EditorFile>, String> {
    let db = app.state::<DocumentLibrary>().open()?;
    Ok(db
        .entry(id)
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(session))
}

async fn background<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| e.to_string())?
}

fn changed(window: &WebviewWindow) {
    // The transaction already succeeded. Never invite duplicate creation on
    // notification failure, or broadcast text to unrelated windows.
    let _ = window.emit_to("main", "workbench:library-changed", ());
}

#[tauri::command]
pub async fn workbench_library_list(window: WebviewWindow) -> Result<Vec<Entry>, String> {
    main_window(&window)?;
    background(move || {
        window
            .state::<DocumentLibrary>()
            .open()?
            .list()
            .map_err(|e| e.to_string())
    })
    .await
}
#[tauri::command]
pub async fn workbench_library_search(
    window: WebviewWindow,
    query: String,
) -> Result<Vec<String>, String> {
    main_window(&window)?;
    background(move || {
        window
            .state::<DocumentLibrary>()
            .open()?
            .search(&query)
            .map_err(|e| e.to_string())
    })
    .await
}
#[tauri::command]
pub async fn workbench_library_create(
    window: WebviewWindow,
    parent_id: Option<String>,
    title: String,
) -> Result<Entry, String> {
    main_window(&window)?;
    background(move || {
        let entry = window
            .state::<DocumentLibrary>()
            .open()?
            .create(parent_id.as_deref(), &title)
            .map_err(|e| e.to_string())?;
        changed(&window);
        Ok(entry)
    })
    .await
}
#[tauri::command]
pub async fn workbench_library_import(
    window: WebviewWindow,
    parent_id: Option<String>,
    documents: Vec<NewDocument>,
) -> Result<Vec<String>, String> {
    main_window(&window)?;
    background(move || {
        let ids = window
            .state::<DocumentLibrary>()
            .open()?
            .insert_batch(parent_id.as_deref(), &documents)
            .map_err(|e| e.to_string())?;
        changed(&window);
        Ok(ids)
    })
    .await
}
#[tauri::command]
pub async fn workbench_library_open(window: WebviewWindow, id: String) -> Result<(), String> {
    main_window(&window)?;
    background(move || {
        let app = window.app_handle();
        let file = resolve(app, &id)?.ok_or("此文档已不存在。")?;
        editor_window::publish_file(app, file, false)
    })
    .await
}

#[tauri::command]
pub async fn workbench_library_read(window: WebviewWindow, id: String) -> Result<Document, String> {
    background(move || {
        editor_window::require_library(&window, &id)?;
        let record = window
            .state::<DocumentLibrary>()
            .open()?
            .read(&id)
            .map_err(|e| e.to_string())?;
        editor_window::require_library(&window, &id)?;
        Ok(record)
    })
    .await
}
#[tauri::command]
pub async fn workbench_library_write(
    window: WebviewWindow,
    id: String,
    expected_version: i64,
    change: Change,
) -> Result<Stamp, String> {
    background(move || {
        editor_window::require_library(&window, &id)?;
        let mut db = window.state::<DocumentLibrary>().open()?;
        editor_window::require_library(&window, &id)?;
        let stamp = db
            .write(&id, expected_version, change)
            .map_err(|e| e.to_string())?;
        changed(&window);
        Ok(stamp)
    })
    .await
}
