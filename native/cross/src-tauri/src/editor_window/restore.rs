//! Restart each non-empty group with a fresh window identity. Opening a
//! document normally still routes to its existing owner or the recent editor.
use super::*;
use crate::editor_session::Snapshot;
use nine_rings_file_host::window_access::EditorFileIdentity;

struct Group {
    files: Vec<EditorFile>,
    active: String,
    focused: bool,
    frame: Option<WindowFrame>,
}

fn authorized(files: &local_files::LocalFiles, root: &str, node: &str, id: &str) -> bool {
    files
        .authorized_scope(root, node)
        .is_ok_and(|(_, path)| path == Path::new(id) && path.is_file())
}

fn resolve(app: &tauri::AppHandle, mut file: EditorFile) -> Option<EditorFile> {
    let document = if let Some(id) = file.file["bufferId"].as_str() {
        Some(ClosedDocument::Buffer(id.to_owned()))
    } else {
        file.library_id()
            .map(|id| ClosedDocument::Library(id.to_owned()))
    };
    if let Some(document) = document {
        let (resolved, _) = resolve_closed_tab(
            app,
            &ClosedTab {
                document,
                position: 0,
            },
        )
        .ok()??;
        return (resolved.id == file.id).then_some(resolved);
    }
    let root = file.file["rootId"].as_str()?;
    let node = file.file["node"]["id"].as_str()?;
    if root.starts_with(crate::remote::PREFIX) {
        if crate::remote::file_id(root, node)? != file.id {
            return None;
        }
        // Do not connect over SSH merely to discover the window layout.
        let profile = app
            .state::<crate::remote::RemoteRoots>()
            .profile(root)
            .ok()?;
        file.file["remoteHost"] = json!(profile.host);
        file.file["rootName"] = json!(profile.host);
        file.file["remoteReadOnly"] = json!(profile.scope.read_only);
    } else if !authorized(
        &app.state::<local_files::LocalFiles>(),
        root,
        node,
        &file.id,
    ) {
        return None;
    }
    let data = file.file.as_object_mut()?;
    for key in ["bufferPath", "untitled", "location", "headingFragment"] {
        data.remove(key);
    }
    Some(file)
}

fn groups(
    mut saved: Snapshot,
    mut resolve: impl FnMut(EditorFile) -> Option<EditorFile>,
) -> Vec<Group> {
    if saved.windows.is_empty() && !saved.files.is_empty() {
        let active = saved
            .files
            .iter()
            .position(|file| Some(&file.id) == saved.current.as_ref())
            .unwrap_or(saved.files.len() - 1);
        saved.windows.push(WindowGroup {
            count: saved.files.len(),
            active,
            frame: None,
        });
    }
    let mut source = saved.files.into_iter();
    let mut seen = Vec::<EditorFile>::new();
    let mut groups = Vec::new();
    for window in saved.windows {
        let mut focused = false;
        let mut active = 0;
        let start = seen.len();
        for (index, file) in source.by_ref().take(window.count).enumerate() {
            focused |= Some(&file.id) == saved.current.as_ref();
            if index == window.active {
                active = seen.len() - start;
            }
            let Some(file) = resolve(file) else { continue };
            let identity = file.disk_path().map(EditorFileIdentity::new);
            if seen.iter().any(|open| {
                open.id == file.id
                    || identity
                        .as_ref()
                        .is_some_and(|id| open.disk_path().is_some_and(|path| id.matches(path)))
            }) {
                continue;
            }
            seen.push(file);
        }
        let files = &seen[start..];
        if !files.is_empty() {
            let active = files[active.min(files.len() - 1)].id.clone();
            groups.push(Group {
                files: files.to_vec(),
                active,
                focused,
                frame: window.frame,
            });
        }
    }
    groups
}

impl Group {
    fn append(&mut self, other: Group) {
        self.files.extend(other.files);
        if other.focused {
            self.active = other.active;
            self.focused = true;
        }
    }
}

// A failed group joins the preceding window, or waits for the first
// successful window. Keep document order and the focused group's selection.
fn allocate<T>(
    groups: Vec<Group>,
    mut create: impl FnMut() -> Result<T, String>,
) -> Result<Vec<(T, Group)>, String> {
    let mut windows: Vec<(T, Group)> = Vec::new();
    let mut pending: Option<Group> = None;
    let mut failure = None;
    for group in groups {
        match create() {
            Ok(window) => {
                let group = if let Some(mut prefix) = pending.take() {
                    prefix.append(group);
                    prefix
                } else {
                    group
                };
                windows.push((window, group));
            }
            Err(error) => {
                failure = Some(error);
                if let Some((_, previous)) = windows.last_mut() {
                    previous.append(group);
                } else if let Some(prefix) = pending.as_mut() {
                    prefix.append(group);
                } else {
                    pending = Some(group);
                }
            }
        }
    }
    if let Some(error) = failure.filter(|_| windows.is_empty()) {
        return Err(error);
    }
    Ok(windows)
}

pub(super) fn open(app: &tauri::AppHandle, saved: Snapshot) -> Result<(), String> {
    let owner = app.state::<EditorWindows>();
    let _creation = owner.creating.lock().map_err(|_| "编辑器创建状态不可用")?;
    if owner.registry()?.recent().is_some() || saved.files.is_empty() {
        return Ok(());
    }
    let total = saved.files.len();
    let groups = groups(saved, |file| resolve(app, file));
    let count = groups.len();
    let windows = allocate(groups, || create_window(app, &owner))?;
    let merged = count - windows.len();
    let access = app.state::<FileWindowAccess>();
    let roots = app.state::<crate::remote::RemoteRoots>();
    let mut shown = Vec::new();
    let mut restored = 0;
    for (target, group) in windows {
        let label = target.label();
        if let Some(frame) = &group.frame {
            geometry::apply(&target, frame);
        }
        let mut sessions = owner.registry()?;
        let state = sessions.get_mut(label)?;
        state.frame = group.frame;
        for file in group.files {
            if file.library_id().is_none()
                && (file.file["bufferId"].is_null() || file.disk_path().is_some())
            {
                let path = roots.reservation(file.file["bufferPath"].as_str().unwrap_or(&file.id));
                if access.protect_editor_path(label, &path).is_err() {
                    continue;
                }
            }
            state.restored_files.push(file.id.clone());
            state.open(file)?;
            restored += 1;
        }
        if state.files.is_empty() {
            drop(sessions);
            let _ = target.destroy();
            continue;
        }
        if state.restored_files.contains(&group.active) {
            state.activate(group.active);
            state.revision += 1;
        }
        drop(sessions);
        shown.push((target, group.focused));
    }
    shown.sort_by_key(|(_, focused)| *focused);
    for (index, (target, _)) in shown.iter().enumerate() {
        changed(app, target.label());
        if index + 1 == shown.len() {
            present(target)?;
        } else {
            target.show().map_err(|e| e.to_string())?;
        }
    }
    if restored < total || merged > 0 {
        let mut message = Vec::new();
        if restored < total {
            message.push(format!(
                "跳过 {} 个重复、无权访问或暂不可用的标签。草稿仍保留。",
                total - restored
            ));
        }
        if merged > 0 {
            message.push(format!(
                "有 {merged} 个窗口无法单独创建，其标签已合并到其它窗口。"
            ));
        }
        crate::external_open::show_error(app, message.join("\n"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn saved() -> Snapshot {
        let files = ["a", "b", "c", "d"].map(|id| EditorFile {
            id: id.into(),
            file: json!({}),
            open_revision: 1,
        });
        Snapshot {
            version: 1,
            files: files.to_vec(),
            current: Some("c".into()),
            windows: vec![
                WindowGroup {
                    count: 2,
                    active: 0,
                    frame: None
                };
                2
            ],
            recently_closed: vec![],
            relocation: None,
        }
    }
    fn names(group: &Group) -> Vec<&str> {
        group.files.iter().map(|file| file.id.as_str()).collect()
    }

    #[test]
    fn legacy_groups_and_missing_active_documents_choose_a_surviving_tab() {
        let mut legacy = saved();
        legacy.windows.clear();
        let plan = groups(legacy, Some);
        assert_eq!(plan.len(), 1);
        assert_eq!(names(&plan[0]), ["a", "b", "c", "d"]);
        assert_eq!(plan[0].active, "c");
        let plan = groups(saved(), |file| (file.id == "d").then_some(file));
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].active, "d");
        assert!(plan[0].focused);
        assert!(groups(saved(), |_| None).is_empty());
        let mut last = saved();
        last.windows[0].active = 1;
        let plan = groups(last, |file| (file.id != "b").then_some(file));
        assert_eq!(plan[0].active, "a");
    }

    #[test]
    fn partial_window_failure_merges_in_order_and_only_total_failure_aborts() {
        for failed in 0..2 {
            let mut index = 0;
            let result = allocate(groups(saved(), Some), || {
                let current = index;
                index += 1;
                if current == failed {
                    Err("failed".into())
                } else {
                    Ok(current)
                }
            })
            .unwrap();
            assert_eq!(result.len(), 1);
            assert_eq!(names(&result[0].1), ["a", "b", "c", "d"]);
            assert_eq!(result[0].1.active, "c");
            assert!(result[0].1.focused);
        }
        let mut many = saved();
        many.windows = vec![
            WindowGroup {
                count: 1,
                active: 0,
                frame: None
            };
            4
        ];
        let mut outcomes = [false, false, true, true].into_iter();
        let result = allocate(groups(many, Some), || {
            outcomes
                .next()
                .unwrap()
                .then_some(())
                .ok_or("failed".into())
        })
        .unwrap();
        assert_eq!(names(&result[0].1), ["a", "b", "c"]);
        assert_eq!(result[0].1.active, "c");
        assert_eq!(names(&result[1].1), ["d"]);
        assert!(allocate::<()>(groups(saved(), Some), || Err("offline".into())).is_err());
        assert!(allocate::<()>(vec![], || unreachable!())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn rechecks_exact_grant_and_deduplicates_hard_links_and_bound_buffers() {
        let fixture = tempfile::tempdir().unwrap();
        let dir = fixture.path().canonicalize().unwrap();
        let roots = dir.join("local-file-roots.json");
        fs::write(&roots, json!([{"id":"root","path":dir}]).to_string()).unwrap();
        let library = local_files::LocalFiles::load(&dir);
        let first = dir.join("one.txt");
        let second = dir.join("alias.txt");
        fs::write(&first, b"one").unwrap();
        fs::hard_link(&first, &second).unwrap();
        let path = first.to_str().unwrap();
        assert!(authorized(&library, "root", "one.txt", path));
        assert!(!authorized(&library, "root", "alias.txt", path));
        assert!(!authorized(&library, "root", "missing", path));
        fs::write(&roots, "[]").unwrap();
        assert!(!authorized(
            &local_files::LocalFiles::load(&dir),
            "root",
            "one.txt",
            path
        ));
        let mut snapshot = saved();
        snapshot.files[0].file["bufferPath"] = json!(first);
        snapshot.files[2].id = second.to_string_lossy().into_owned();
        snapshot.files[3].id = path.into();
        let plan = groups(snapshot, Some);
        assert_eq!(plan.len(), 1);
        assert_eq!(names(&plan[0]), ["a", "b"]);
    }
}
