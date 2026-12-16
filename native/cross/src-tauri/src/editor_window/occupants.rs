//! Diagnostics for rejected filesystem operations. The caller can name a granted
//! node, never an arbitrary absolute path or a file to open.
use super::*;
use crate::remote;
use std::{collections::HashSet, path::PathBuf};

#[derive(Serialize)]
pub struct Occupant {
    token: String,
    window: String,
    name: String,
}

fn matching_tabs(
    state: &Session,
    label: &str,
    paths: &HashSet<PathBuf>,
    reservation: impl Fn(&str) -> PathBuf,
) -> Vec<(Occupant, String)> {
    state
        .files
        .iter()
        .enumerate()
        .filter_map(|(index, file)| {
            let path = file.file["bufferPath"].as_str().unwrap_or(&file.id);
            if !paths.contains(&reservation(path)) {
                return None;
            }
            let name = file.file["node"]["id"]
                .as_str()
                .filter(|_| !file.file["bufferId"].is_string())
                .or_else(|| file.file["node"]["name"].as_str())
                .unwrap_or("已打开的文件");
            Some((
                Occupant {
                    token: format!("{label}:{}:{index}", state.revision),
                    window: format!(
                        "Editor {}",
                        label.strip_prefix("workbench-editor-").unwrap_or(label)
                    ),
                    name: name.to_owned(),
                },
                file.id.clone(),
            ))
        })
        .collect()
}

#[tauri::command]
pub async fn workbench_editor_occupants(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
    focus: Option<String>,
) -> Result<Vec<Occupant>, String> {
    if window.label() != "main" {
        editor(&window)?;
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let stale = "占用标签已变化，请重新检查文件操作";
        let Some(target) = self::window(&app) else {
            return if focus.is_some() {
                Err(stale.to_owned())
            } else {
                Ok(vec![])
            };
        };
        let remote = app.state::<remote::RemoteRoots>();
        let path = if root_id.starts_with(remote::PREFIX) {
            remote.profile(&root_id)?;
            remote.reservation(&remote::file_id(&root_id, &node).ok_or("无效的远程文件路径")?)
        } else {
            app.state::<local_files::LocalFiles>()
                .authorized_scope(&root_id, &node)?
                .1
        };
        let paths = app
            .state::<FileWindowAccess>()
            .editor_occupants(target.label(), &path)?;
        let owner = app.state::<EditorWindows>();
        let mut state = owner.0.lock().map_err(|_| "编辑器状态不可用")?;
        let tabs = matching_tabs(&state, target.label(), &paths, |id| remote.reservation(id));
        if let Some(token) = focus {
            let (_, id) = tabs
                .into_iter()
                .find(|(item, _)| item.token == token)
                .ok_or(stale)?;
            if state.relocation.is_some() || !state.ready {
                return Err(stale.to_owned());
            }
            select_file(&app, &mut state, id)?;
            drop(state);
            changed(&app);
            target.unminimize().map_err(|e| e.to_string())?;
            target.show().map_err(|e| e.to_string())?;
            target.set_focus().map_err(|e| e.to_string())?;
            return Ok(vec![]);
        }
        Ok(tabs.into_iter().map(|(item, _)| item).collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_only_current_leases_and_invalidates_tokens_after_tab_changes() {
        let mut state = Session::default();
        for name in ["a", "b", "unrelated"] {
            let file = EditorFile {
                id: name.into(),
                open_revision: 1,
                file: json!({"node": {"id": name, "name":name}, "bufferId": (name == "b").then_some("buffer"), "bufferPath": (name == "b").then_some("saved")}),
            };
            state.open(file).unwrap();
        }
        let paths = HashSet::from([PathBuf::from("a"), PathBuf::from("saved")]);
        let find = |s: &Session, label| matching_tabs(s, label, &paths, |path| PathBuf::from(path));
        let initial = find(&state, "workbench-editor-2");
        assert_eq!(initial.len(), 2);
        assert_eq!(initial[1].1, "b");
        assert_eq!(initial[0].0.window, "Editor 2");
        assert_ne!(
            find(&state, "workbench-editor-3")[0].0.token,
            initial[0].0.token
        );
        state.files.swap(0, 1);
        state.revision += 1;
        assert!(!find(&state, "workbench-editor-2")
            .iter()
            .any(|(tab, _)| tab.token == initial[0].0.token));
    }
}
