//! One in-memory session per trusted WebView. Only the bounded restart
//! manifest and recently closed history are shared across windows.
use super::*;
use nine_rings_file_host::window_access::EditorFileIdentity;

#[derive(Default)]
pub(super) struct Registry {
    windows: Vec<(String, Session)>,
    focus_order: Vec<String>,
}

impl Registry {
    pub(super) fn register(&mut self, label: &str) -> Result<(), String> {
        if self.quitting() || self.get(label).is_ok() {
            return Err("编辑器正在退出或窗口已存在".into());
        }
        self.windows.push((label.to_owned(), Session::default()));
        self.focus(label);
        Ok(())
    }

    pub(super) fn unregister(&mut self, label: &str) {
        self.windows.retain(|(key, _)| key != label);
        self.focus_order.retain(|key| key != label);
    }

    pub(super) fn focus(&mut self, label: &str) {
        if self.get(label).is_ok() {
            self.focus_order.retain(|key| key != label);
            self.focus_order.push(label.to_owned());
        }
    }

    pub(super) fn recent(&self) -> Option<&str> {
        self.focus_order.last().map(String::as_str)
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = (&str, &Session)> {
        self.windows
            .iter()
            .map(|(key, state)| (key.as_str(), state))
    }

    pub(super) fn get(&self, label: &str) -> Result<&Session, String> {
        self.iter()
            .find(|(key, _)| *key == label)
            .map(|(_, state)| state)
            .ok_or_else(|| "编辑器窗口已关闭".to_owned())
    }

    pub(super) fn get_mut(&mut self, label: &str) -> Result<&mut Session, String> {
        self.windows
            .iter_mut()
            .find(|(key, _)| key == label)
            .map(|(_, state)| state)
            .ok_or_else(|| "编辑器窗口已关闭".to_owned())
    }

    pub(super) fn quitting(&self) -> bool {
        self.iter()
            .any(|(_, state)| state.closing.as_ref().is_some_and(|request| request.quit))
    }

    pub(super) fn busy(&self) -> bool {
        self.iter()
            .any(|(_, state)| state.closing.is_some() || state.relocation.is_some())
    }

    pub(super) fn files(&self) -> impl Iterator<Item = (&str, &EditorFile)> {
        self.iter()
            .flat_map(|(label, session)| session.files.iter().map(move |file| (label, file)))
    }

    pub(super) fn document(&self, file: &EditorFile) -> Option<(&str, &EditorFile)> {
        self.matching(&file.id, file.disk_path())
    }

    pub(super) fn matching(&self, id: &str, path: Option<&Path>) -> Option<(&str, &EditorFile)> {
        if let Some(existing) = self.files().find(|(_, open)| open.id == id) {
            return Some(existing);
        }
        let requested = EditorFileIdentity::new(path?);
        self.files()
            .find(|(_, open)| open.disk_path().is_some_and(|path| requested.matches(path)))
    }

    /// Compute the complete next snapshot without publishing the changed
    /// session until the durable write (or relocation journal) succeeds.
    pub(super) fn manifest(
        &self,
        label: &str,
        next: &Session,
    ) -> Result<(Vec<EditorFile>, Option<String>), String> {
        self.get(label)?;
        let mut files = Vec::new();
        for (owner, session) in self.iter() {
            files.extend_from_slice(if owner == label {
                &next.files
            } else {
                &session.files
            });
        }
        if files.len() > 32 {
            return Err("所有编辑器窗口最多同时保留32个文件，请先关闭部分标签".into());
        }
        let current = next.current.clone().or_else(|| {
            self.focus_order
                .iter()
                .rev()
                .filter(|key| key.as_str() != label)
                .find_map(|key| self.get(key).ok()?.current.clone())
        });
        Ok((files, current))
    }

    pub(super) fn persist(
        &mut self,
        app: &tauri::AppHandle,
        label: &str,
        mut next: Session,
    ) -> Result<(), String> {
        let store = app.state::<EditorSessionStore>();
        let (files, current) = self.manifest(label, &next)?;
        if let Some((source, target)) = &next.unsynced_move {
            local_files::sync_relocation_paths(source, target)?;
            store.finish_relocation(&files, current.as_deref())?;
            next.unsynced_move = None;
        } else {
            store.save(&files, current.as_deref())?;
        }
        *self.get_mut(label)? = next;
        Ok(())
    }
}

impl EditorFile {
    pub(super) fn disk_path(&self) -> Option<&Path> {
        let path = Path::new(self.file["bufferPath"].as_str().unwrap_or(&self.id));
        path.is_absolute().then_some(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(id: &str) -> EditorFile {
        EditorFile {
            id: id.into(),
            file: json!({"node":{"name":id}}),
            open_revision: 1,
        }
    }
    #[test]
    fn focus_and_destruction_never_reassign_a_window() {
        let mut windows = Registry::default();
        windows.register("first").unwrap();
        windows.register("second").unwrap();
        assert!(windows.register("first").is_err());
        assert_eq!(windows.recent(), Some("second"));
        windows.focus("first");
        windows.focus("main");
        assert_eq!(windows.recent(), Some("first"));
        windows.unregister("first");
        windows.focus("first");
        assert_eq!(windows.recent(), Some("second"));
        assert!(windows.get_mut("first").is_err());
        windows.unregister("second");
        assert!(windows.recent().is_none());
    }
    #[test]
    fn aggregate_manifest_is_bounded_and_never_clobbers_sibling_tabs() {
        let mut windows = Registry::default();
        windows.register("a").unwrap();
        windows.register("b").unwrap();
        windows.get_mut("a").unwrap().open(file("first")).unwrap();
        windows.get_mut("b").unwrap().open(file("second")).unwrap();
        let mut proposed = windows.get("a").unwrap().clone();
        proposed.open(file("third")).unwrap();
        let (files, current) = windows.manifest("a", &proposed).unwrap();
        assert_eq!(
            files.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(),
            ["first", "third", "second"]
        );
        assert_eq!(current.as_deref(), Some("third"));
        assert_eq!(windows.get("a").unwrap().current.as_deref(), Some("first"));
        assert_eq!(
            windows
                .manifest("a", &Session::default())
                .unwrap()
                .1
                .as_deref(),
            Some("second")
        );
        for index in 0..29 {
            proposed.open(file(&index.to_string())).unwrap();
        }
        assert_eq!(windows.manifest("a", &proposed).unwrap().0.len(), 32);
        proposed.open(file("excess")).unwrap();
        assert!(windows.manifest("a", &proposed).is_err());
    }
    #[test]
    fn duplicate_disk_and_saved_buffer_requests_find_the_original_owner() {
        let mut windows = Registry::default();
        windows.register("a").unwrap();
        windows.register("b").unwrap();
        let path = std::env::temp_dir().join("one/report.md");
        let mut buffer = file("workbench-buffer:buffer-1");
        buffer.file["bufferPath"] = json!(path);
        windows.get_mut("a").unwrap().open(buffer).unwrap();
        windows
            .get_mut("b")
            .unwrap()
            .open(file("remote:report.md"))
            .unwrap();
        assert_eq!(
            windows.document(&file(path.to_str().unwrap())).unwrap().0,
            "a"
        );
        assert_eq!(windows.document(&file("remote:report.md")).unwrap().0, "b");
        assert!(windows
            .document(&file(
                std::env::temp_dir()
                    .join("other/report.md")
                    .to_str()
                    .unwrap()
            ))
            .is_none());
    }
}
