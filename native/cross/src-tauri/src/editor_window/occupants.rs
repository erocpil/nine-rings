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
    #[serde(rename = "otherWindow")]
    other_window: bool,
}

fn matching_tabs(
    state: &Session,
    label: &str,
    paths: &HashSet<PathBuf>,
    reservation: impl Fn(&str) -> PathBuf,
    redirect: impl Fn(&Path) -> bool,
) -> Vec<(Occupant, String)> {
    state
        .files
        .iter()
        .enumerate()
        .filter_map(|(index, file)| {
            let path = reservation(file.file["bufferPath"].as_str().unwrap_or(&file.id));
            if !paths.contains(&path) {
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
                    other_window: redirect(&path),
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
        let remote = app.state::<remote::RemoteRoots>();
        let path = if root_id.starts_with(remote::PREFIX) {
            remote.profile(&root_id)?;
            remote.reservation(&remote::file_id(&root_id, &node).ok_or("无效的远程文件路径")?)
        } else {
            app.state::<local_files::LocalFiles>()
                .authorized_scope(&root_id, &node)?
                .1
        };
        let requested = nine_rings_file_host::window_access::EditorFileIdentity::new(&path);
        let access = app.state::<FileWindowAccess>();
        let owner = app.state::<EditorWindows>();
        let mut sessions = owner.registry()?;
        let mut tabs = Vec::new();
        let mut selected = None;
        for (label, state) in sessions.iter() {
            let paths = access.editor_occupants(label, &path)?;
            // Directory occupants and conservative case collisions are
            // useful diagnostics, but cannot redirect a file-open request.
            for (item, id) in matching_tabs(
                state,
                label,
                &paths,
                |id| remote.reservation(id),
                |path| window.label() != label && requested.matches(path),
            ) {
                if focus.as_ref() == Some(&item.token) {
                    if state.relocation.is_some() || !state.ready {
                        return Err(stale.to_owned());
                    }
                    selected = Some((label.to_owned(), id));
                }
                tabs.push(item);
            }
        }
        if focus.is_some() {
            let (label, id) = selected.ok_or(stale)?;
            select_file(&app, &mut sessions, &label, id)?;
            drop(sessions);
            changed(&app, &label);
            let target = app.get_webview_window(&label).ok_or(stale)?;
            present(&target)?;
            return Ok(vec![]);
        }
        Ok(tabs)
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
        let find = |s: &Session, label| {
            matching_tabs(
                s,
                label,
                &paths,
                |path| PathBuf::from(path),
                |path| path == Path::new("saved"),
            )
        };
        let initial = find(&state, "workbench-editor-2");
        assert_eq!(initial.len(), 2);
        assert_eq!(initial[1].1, "b");
        assert!(!initial[0].0.other_window);
        assert!(initial[1].0.other_window);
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
