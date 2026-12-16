//! First-save scope, limited to the requesting editor and explicitly selected
//! untitled sessions. Never register the chosen folder as a browser root.
use super::{BufferDocuments, NEXT};
use crate::editor_window::{editor, path_is_open, require_buffer};
use nine_rings_file_host::local_files::NewDocumentFolder;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{atomic::Ordering, Arc, Mutex},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

pub struct Grant {
    key: String,
    ids: HashSet<String>,
    pub folder: NewDocumentFolder,
}

#[derive(Default)]
pub struct Destinations(Mutex<HashMap<String, Arc<Grant>>>);
impl Destinations {
    fn register(
        &self,
        label: &str,
        ids: HashSet<String>,
        folder: NewDocumentFolder,
    ) -> Result<Value, String> {
        let key = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
        let result =
            json!({"key":key,"path":folder.path().to_str().ok_or("无法显示该目录名称。")?});
        self.0
            .lock()
            .map_err(|_| "保存位置不可用")?
            .insert(label.into(), Arc::new(Grant { key, ids, folder }));
        Ok(result)
    }
    pub fn revoke(&self, label: &str, key: Option<&str>) {
        if let Ok(mut map) = self.0.lock() {
            if map
                .get(label)
                .is_some_and(|grant| key.is_none_or(|k| k == grant.key))
            {
                map.remove(label);
            }
        }
    }
    pub fn lookup(&self, label: &str, key: &str, id: &str) -> Result<Arc<Grant>, String> {
        self.0
            .lock()
            .map_err(|_| "保存位置不可用")?
            .get(label)
            .filter(|grant| grant.key == key && grant.ids.contains(id))
            .cloned()
            .ok_or_else(|| "保存位置已失效，请重新选择目录。".to_owned())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub key: String,
    pub name: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proposed {
    id: String,
    name: String,
}

fn untitled(window: &WebviewWindow, id: &str) -> Result<(), String> {
    require_buffer(window.app_handle(), id)?;
    if window.state::<BufferDocuments>().get(id)?.path.is_some() {
        return Err("该文件已有保存位置，请重新核对。".into());
    }
    Ok(())
}

pub fn resolve(
    window: &WebviewWindow,
    id: &str,
    target: &Target,
) -> Result<(Arc<Grant>, PathBuf), String> {
    editor(window)?;
    let grant = window
        .state::<Destinations>()
        .lookup(window.label(), &target.key, id)?;
    untitled(window, id)?;
    let path = grant.folder.target(&target.name)?;
    if path_is_open(
        window.app_handle(),
        &path,
        &format!("workbench-buffer:{id}"),
    )? {
        return Err("目标文件已在编辑器中打开。".into());
    }
    Ok((grant, path))
}

#[tauri::command]
pub async fn workbench_buffer_choose_destination(
    window: WebviewWindow,
    ids: Vec<String>,
) -> Result<Option<Value>, String> {
    editor(&window)?;
    if ids.is_empty() || ids.len() > 128 {
        return Err("无效的未命名文件清单。".into());
    }
    let ids: HashSet<_> = ids.into_iter().collect();
    for id in &ids {
        untitled(&window, id)?;
    }
    let dialog = window.app_handle().dialog().file().set_parent(&window);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(chosen) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let folder = NewDocumentFolder::open(&chosen.into_path().map_err(|e| e.to_string())?)?;
        editor(&window)?;
        for id in &ids {
            untitled(&window, id)?;
        }
        window
            .state::<Destinations>()
            .register(window.label(), ids, folder)
            .map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn workbench_buffer_check_destinations(
    window: WebviewWindow,
    key: String,
    items: Vec<Proposed>,
) -> Result<Vec<Option<String>>, String> {
    editor(&window)?;
    if items.is_empty() || items.len() > 128 {
        return Err("无效的待保存清单。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut keys = HashSet::new();
        let mut duplicate = HashSet::new();
        for item in &items {
            let name = NewDocumentFolder::name_key(&item.name);
            if !keys.insert(name.clone()) {
                duplicate.insert(name);
            }
        }
        items
            .into_iter()
            .map(|item| {
                if duplicate.contains(&NewDocumentFolder::name_key(&item.name)) {
                    return Some("清单中的文件名重复。".into());
                }
                resolve(
                    &window,
                    &item.id,
                    &Target {
                        key: key.clone(),
                        name: item.name,
                    },
                )
                .err()
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn workbench_buffer_release_destination(
    window: WebviewWindow,
    key: String,
) -> Result<(), String> {
    editor(&window)?;
    window
        .state::<Destinations>()
        .revoke(window.label(), Some(&key));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_is_bound_to_editor_instance_and_buffer_and_old_cleanup_is_harmless() {
        let dir = tempfile::tempdir().unwrap();
        let grants = Destinations::default();
        let pick = || {
            grants
                .register(
                    "editor-1",
                    HashSet::from(["a".into()]),
                    NewDocumentFolder::open(dir.path()).unwrap(),
                )
                .unwrap()["key"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let key = pick();
        assert!(grants.lookup("editor-1", &key, "a").is_ok());
        assert!(grants.lookup("editor-1", &key, "b").is_err());
        assert!(grants.lookup("editor-2", &key, "a").is_err());
        let fresh = pick();
        assert!(grants.lookup("editor-1", &key, "a").is_err());
        grants.revoke("editor-1", Some(&key));
        assert!(grants.lookup("editor-1", &fresh, "a").is_ok());
        grants.revoke("editor-1", None);
        assert!(grants.lookup("editor-1", &fresh, "a").is_err());
    }
}
