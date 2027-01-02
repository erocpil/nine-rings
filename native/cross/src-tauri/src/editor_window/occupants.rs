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
    /// Session id, disclosed only to the window that owns the tab.
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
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
                    id: None,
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
            for (mut item, id) in matching_tabs(
                state,
                label,
                &paths,
                |id| remote.reservation(id),
                |path| window.label() != label && requested.matches(path),
            ) {
                if window.label() == label {
                    item.id = Some(id.clone());
                }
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

/// Close exactly the reviewed tabs under `target`, or none of them.
fn release_under(
    state: &Session,
    target: &Path,
    revision: u64,
    ids: &[String],
) -> Result<Session, String> {
    if state.revision != revision
        || state.closing.is_some()
        || state.relocation.is_some()
        || state.unsynced_move.is_some()
    {
        return Err("编辑标签已变化，未执行删除，请重试".into());
    }
    let mut next = state.clone();
    for id in ids {
        let releasable = Path::new(id).starts_with(target)
            && next.files.iter().any(|file| {
                file.id == *id && file.file["bufferId"].is_null() && file.library_id().is_none()
            });
        if !releasable {
            return Err("只能自动关闭删除范围内的本地文件标签".into());
        }
        next.close(id)?;
    }
    Ok(next)
}

/// Release clean tabs before their files are trashed. The window stays open
/// even when empty because it owns the queue that performs the deletion.
/// Released tabs skip Recently Closed; the caller reopens them on failure.
#[tauri::command]
pub fn workbench_editor_release_tabs(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
    revision: u64,
    ids: Vec<String>,
) -> Result<(), String> {
    editor(&window)?;
    if node.is_empty() || ids.is_empty() || root_id.starts_with(remote::PREFIX) {
        return Err("无效的删除范围".into());
    }
    let app = window.app_handle();
    let target = app
        .state::<local_files::LocalFiles>()
        .authorized_scope(&root_id, &node)?
        .1;
    let owner = app.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    let next = release_under(sessions.get(window.label())?, &target, revision, &ids)?;
    sessions.persist(app, window.label(), next)?;
    let access = app.state::<FileWindowAccess>();
    for id in &ids {
        access.release_editor_path(window.label(), Path::new(id));
    }
    drop(sessions);
    changed(app, window.label());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn releases_only_reviewed_disk_tabs_inside_the_deleted_path() {
        let mut state = Session::default();
        for (id, buffer) in [
            ("/r/d/a", None),
            ("/r/d/b", None),
            ("/r/dd", None),
            ("/r/d/c", Some("x")),
        ] {
            state
                .open(EditorFile {
                    id: id.into(),
                    open_revision: 1,
                    file: json!({"node": {"id": id, "name": id}, "bufferId": buffer}),
                })
                .unwrap();
        }
        let target = Path::new("/r/d");
        let release = |revision, ids: &[&str]| {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            release_under(&state, target, revision, &ids)
        };
        let next = release(state.revision, &["/r/d/a", "/r/d/b"]).unwrap();
        assert_eq!(next.files.len(), 2);
        assert!(release(state.revision + 1, &["/r/d/a"]).is_err());
        assert!(release(state.revision, &["/r/d/a", "/r/dd"]).is_err());
        assert!(release(state.revision, &["/r/d/c"]).is_err());
        assert!(release(state.revision, &["/r/d/missing"]).is_err());
    }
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
