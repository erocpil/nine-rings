//! Explicit trusted-window grants. Nine Rings does not install this optional state.
use icu_normalizer::ComposingNormalizer;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
#[derive(Default)]
struct Access {
    editors: HashMap<String, HashSet<PathBuf>>,
    mutations: HashMap<u64, Vec<PathBuf>>,
    sequence: u64,
}
#[derive(Default)]
pub struct FileWindowAccess(Arc<Mutex<Access>>);
pub struct FileMutationLease {
    state: Arc<Mutex<Access>>,
    id: u64,
    retain_until_restart: AtomicBool,
}
fn comparison_path(path: &Path) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path.to_owned();
    };
    let nfc = ComposingNormalizer::new_nfc();
    let folded = nfc.normalize(raw).to_lowercase();
    let key = nfc.normalize(&folded);
    #[cfg(target_os = "windows")]
    {
        if let Some(unc) = key.strip_prefix(r"\\?\unc\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(drive) = key.strip_prefix(r"\\?\") {
            if drive.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(drive);
            }
        }
    }
    PathBuf::from(key.into_owned())
}

fn overlaps(left: &Path, right: &Path) -> bool {
    // Normalization is conservative on case-sensitive volumes and never used
    // for an actual filesystem lookup. File identities cover hard links.
    let left_key = comparison_path(left);
    let right_key = comparison_path(right);
    left_key.starts_with(&right_key)
        || right_key.starts_with(&left_key)
        || crate::file_core::hard_link_identity(left)
            .is_some_and(|identity| crate::file_core::hard_link_identity(right) == Some(identity))
}

/// Compare already resolved editor targets. Normalization alone is not a
/// reason to redirect the user to another file on a case-sensitive volume.
pub struct EditorFileIdentity<'a> {
    path: &'a Path,
    key: PathBuf,
    identity: Option<(u64, u64, u64)>,
}
impl<'a> EditorFileIdentity<'a> {
    pub fn new(path: &'a Path) -> Self {
        Self {
            path,
            key: comparison_path(path),
            identity: crate::file_core::regular_file_identity(path),
        }
    }

    pub fn matches(&self, other: &Path) -> bool {
        self.path == other
            || self.identity.is_some_and(|(volume, index, links)| {
                (links > 1 || self.key == comparison_path(other))
                    && crate::file_core::regular_file_identity(other)
                        .is_some_and(|(dev, ino, _)| (volume, index) == (dev, ino))
            })
    }

    fn conflicts(&self, other: &Path) -> bool {
        self.key == comparison_path(other) || self.matches(other)
    }
}
impl FileWindowAccess {
    pub fn grant_editor(&self, label: &str) -> Result<(), String> {
        if !label
            .strip_prefix("workbench-editor-")
            .is_some_and(|suffix| suffix.parse::<u64>().is_ok_and(|number| number > 0))
        {
            return Err("不支持的编辑器窗口身份".into());
        }
        let mut state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        if !state.mutations.is_empty() {
            return Err("文件操作尚未完成，请稍后打开编辑器".into());
        }
        state.editors.entry(label.to_owned()).or_default();
        Ok(())
    }
    pub fn revoke_editor(&self, label: &str) {
        if let Ok(mut state) = self.0.lock() {
            state.editors.remove(label);
        }
    }
    pub fn allows(&self, label: &str) -> bool {
        label == "main"
            || self
                .0
                .lock()
                .is_ok_and(|state| state.editors.contains_key(label))
    }
    /// Publish a file reservation before exposing its editor session. Returns
    /// whether the path was newly reserved so a failed open can roll it back.
    pub fn protect_editor_path(&self, label: &str, path: &Path) -> Result<bool, String> {
        let mut state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        if !state.editors.contains_key(label) {
            return Err("编辑器未授权".into());
        }
        let identity = EditorFileIdentity::new(path);
        if state.editors.iter().any(|(owner, paths)| {
            owner != label && paths.iter().any(|file| identity.conflicts(file))
        }) {
            return Err("PATH_IN_USE: 此文件已在另一个编辑器窗口中打开".into());
        }
        if state
            .mutations
            .values()
            .any(|paths| paths.is_empty() || paths.iter().any(|other| overlaps(path, other)))
        {
            return Err("此文件或上级目录正在执行文件操作，请等待完成后打开".into());
        }
        Ok(state
            .editors
            .get_mut(label)
            .unwrap()
            .insert(path.to_owned()))
    }
    pub fn release_editor_path(&self, label: &str, path: &Path) {
        if let Ok(mut state) = self.0.lock() {
            if let Some(paths) = state.editors.get_mut(label) {
                paths.remove(path);
            }
        }
    }
    /// Diagnose a rejected operation using the same aliases as begin_paths.
    /// Callers must resolve the requested scope under a current grant first.
    pub fn editor_occupants(&self, label: &str, path: &Path) -> Result<HashSet<PathBuf>, String> {
        let state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        let paths = state.editors.get(label).ok_or("编辑器窗口已关闭")?.clone();
        drop(state);
        Ok(paths
            .into_iter()
            .filter(|file| overlaps(file, path))
            .collect())
    }
    pub fn begin_paths(
        &self,
        label: &str,
        directory_mutation: bool,
        paths: Vec<PathBuf>,
    ) -> Result<FileMutationLease, String> {
        if paths.is_empty() || paths.iter().any(|path| !path.is_absolute()) {
            return Err("无效的文件保护路径".into());
        }
        let mut state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        if label != "main" && !state.editors.contains_key(label) {
            return Err("此窗口无文件操作权限".into());
        }
        let in_use = if directory_mutation || label == "main" {
            state
                .editors
                .values()
                .flatten()
                .any(|file| paths.iter().any(|path| overlaps(file, path)))
        } else {
            // Index-only Git actions also lease a worktree directory. Only a
            // write to a file belonging to a different editor conflicts here.
            state.editors.len() > 1
                && paths.iter().any(|path| {
                    let target = EditorFileIdentity::new(path);
                    state.editors.iter().any(|(owner, files)| {
                        owner != label && files.iter().any(|file| target.conflicts(file))
                    })
                })
        };
        if in_use {
            return Err("PATH_IN_USE: 此文件或目录仍在编辑器中打开；请先保存并关闭相关文件".into());
        }
        if state.mutations.values().any(|other| {
            other.is_empty()
                || other
                    .iter()
                    .any(|left| paths.iter().any(|right| overlaps(left, right)))
        }) {
            return Err("PATH_BUSY: 相关路径正在写入，请等待当前操作完成".into());
        }
        state.sequence += 1;
        let id = state.sequence;
        state.mutations.insert(id, paths);
        Ok(FileMutationLease::new(&self.0, id))
    }
    /// Only the Workbench editor manager can transfer one exact reservation.
    /// Normal directory commands continue to reject all open paths.
    pub fn begin_editor_relocation(
        &self,
        editor: &str,
        source: &Path,
        target: &Path,
    ) -> Result<FileMutationLease, String> {
        let mut state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        if !source.is_absolute()
            || !target.is_absolute()
            || overlaps(source, target)
            || !state
                .editors
                .get(editor)
                .is_some_and(|paths| paths.contains(source))
            || state.editors.iter().any(|(label, paths)| {
                paths.iter().any(|path| {
                    !(label == editor && path == source)
                        && (overlaps(path, source) || overlaps(path, target))
                })
            })
        {
            return Err("PATH_IN_USE: 只能迁移该编辑器独占的普通文件，且目标不能被打开".into());
        }
        if state.mutations.values().any(|paths| {
            paths.is_empty()
                || paths
                    .iter()
                    .any(|path| overlaps(path, source) || overlaps(path, target))
        }) {
            return Err("PATH_BUSY: 相关文件正在保存或移动，请稍后重试".into());
        }
        state.sequence += 1;
        let id = state.sequence;
        state
            .mutations
            .insert(id, vec![source.to_owned(), target.to_owned()]);
        Ok(FileMutationLease::new(&self.0, id))
    }
    pub fn begin(
        &self,
        label: &str,
        directory_mutation: bool,
    ) -> Result<FileMutationLease, String> {
        let mut state = self.0.lock().map_err(|_| "文件窗口状态不可用")?;
        if label != "main" && (directory_mutation || !state.editors.contains_key(label)) {
            return Err("此窗口无文件操作权限".into());
        }
        if (label == "main" && !state.editors.is_empty())
            || (directory_mutation && !state.mutations.is_empty())
        {
            return Err(
                "编辑器或文件写入仍在使用授权目录；请先保存并关闭编辑器，再执行目录操作或撤销授权"
                    .into(),
            );
        }
        state.sequence += 1;
        let id = state.sequence;
        state.mutations.insert(id, Vec::new());
        Ok(FileMutationLease::new(&self.0, id))
    }
}
impl FileMutationLease {
    fn new(state: &Arc<Mutex<Access>>, id: u64) -> Self {
        Self {
            state: state.clone(),
            id,
            retain_until_restart: AtomicBool::new(false),
        }
    }

    pub fn publish_editor_relocation<T>(
        &self,
        label: &str,
        source: &Path,
        target: &Path,
        publish: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        if self.retain_until_restart.load(Ordering::Relaxed) {
            return Err("此移动仍待重启后核对".into());
        }
        let mut state = self.state.lock().map_err(|_| "文件窗口状态不可用")?;
        if !state
            .mutations
            .get(&self.id)
            .is_some_and(|paths| paths.as_slice() == [source, target])
        {
            return Err("文件迁移租约已失效".into());
        }
        let paths = state
            .editors
            .get_mut(label)
            .filter(|paths| paths.contains(source))
            .ok_or("来源标签已关闭")?;
        let result = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(publish)) {
            Ok(result) => result?,
            Err(_) => {
                // The move may already have changed the filesystem. Keep the
                // two path reservations and let startup verify the journal.
                self.retain_until_restart.store(true, Ordering::Relaxed);
                return Err("MOVE_RELOCATION_UNCERTAIN: 无法确认移动结果，两端路径已保留保护。请重启 Cross 核对移动记录。".into());
            }
        };
        paths.remove(source);
        paths.insert(target.to_owned());
        Ok(result)
    }
}
impl Drop for FileMutationLease {
    fn drop(&mut self) {
        if self.retain_until_restart.load(Ordering::Relaxed) {
            return;
        }
        if let Ok(mut state) = self.state.lock() {
            state.mutations.remove(&self.id);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_unicode_equivalence_preserves_component_boundaries() {
        assert!(overlaps(
            Path::new("/caf\u{e9}"),
            Path::new("/cafe\u{301}/notes.md")
        ));
        assert!(overlaps(
            Path::new("/\u{f43}.md"),
            Path::new("/\u{f42}\u{fb7}.md")
        ));
        assert!(!overlaps(Path::new("/office"), Path::new("/o\u{fb03}ce")));
        assert!(!overlaps(
            Path::new("/café"),
            Path::new("/cafe\u{301}-other.md")
        ));
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_names_are_not_collapsed_to_the_replacement_character() {
        use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
        let left = Path::new(OsStr::from_bytes(b"/files/\x80"));
        let right = Path::new(OsStr::from_bytes(b"/files/\x81"));
        assert!(!overlaps(left, right));
        assert!(overlaps(left, &left.join("notes.md")));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn extended_windows_paths_compare_with_standard_paths() {
        assert!(overlaps(
            Path::new(r"\\?\C:\code"),
            Path::new(r"c:\CODE\a.c")
        ));
        assert!(overlaps(
            Path::new(r"\\?\UNC\server\share\code"),
            Path::new(r"\\server\share\code\a.c")
        ));
    }

    #[cfg(any(unix, target_os = "windows"))]
    #[test]
    fn editor_reservation_protects_other_hard_link_names() {
        let directory = std::env::temp_dir().join(format!("nr-hard-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let original = directory.join("original");
        let alias = directory.join("alias");
        std::fs::write(&original, b"original").unwrap();
        std::fs::hard_link(&original, &alias).unwrap();
        let access = FileWindowAccess::default();
        let editor = "workbench-editor-1";
        access.grant_editor(editor).unwrap();
        access.protect_editor_path(editor, &original).unwrap();
        let second = "workbench-editor-2";
        access.grant_editor(second).unwrap();
        assert!(EditorFileIdentity::new(&original).matches(&alias));
        assert!(!EditorFileIdentity::new(&original).matches(&directory.join("unrelated")));
        assert!(access.protect_editor_path(second, &alias).is_err());
        assert!(access
            .begin_paths(second, false, vec![alias.clone()])
            .is_err());
        assert!(access
            .begin_paths("main", true, vec![alias.clone()])
            .is_err());
        access.release_editor_path(editor, &original);
        let lease = access.begin_paths("main", true, vec![alias]).unwrap();
        assert!(access.protect_editor_path(editor, &original).is_err());
        drop(lease);
        assert!(access.protect_editor_path(editor, &original).unwrap());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_worker_unwind_outside_the_state_lock_releases_its_lease() {
        let access = FileWindowAccess::default();
        let path = std::env::temp_dir().join("nr-lease-unwind");
        let failure = std::panic::catch_unwind(|| {
            let _lease = access
                .begin_paths("main", true, vec![path.clone()])
                .unwrap();
            panic!("worker failed after taking its lease");
        });
        assert!(failure.is_err());
        assert!(access.begin_paths("main", true, vec![path]).is_ok());
    }

    #[test]
    fn grants_are_explicit_and_mutations_cannot_race_editor_creation() {
        let access = FileWindowAccess::default();
        assert!(access.allows("main"));
        assert!(!access.allows("workbench-editor-1"));
        assert!(access.grant_editor("arbitrary").is_err());
        let write = access.begin("main", true).unwrap();
        assert!(access.grant_editor("workbench-editor-1").is_err());
        drop(write);
        access.grant_editor("workbench-editor-1").unwrap();
        assert!(access.allows("workbench-editor-1"));
        assert!(!access.allows("other"));
        assert!(access.begin("main", true).is_err());
        assert!(access.begin("workbench-editor-1", true).is_err());
        let save = access.begin("workbench-editor-1", false).unwrap();
        access.revoke_editor("workbench-editor-1");
        assert!(access.begin("main", true).is_err());
        drop(save);
        assert!(access.begin("main", true).is_ok());
        assert!(access.begin("workbench-editor-1", false).is_err());
    }
    #[test]
    fn a_recreated_editor_does_not_revive_the_old_window_identity() {
        let access = FileWindowAccess::default();
        access.grant_editor("workbench-editor-1").unwrap();
        access.revoke_editor("workbench-editor-1");
        access.grant_editor("workbench-editor-2").unwrap();
        assert!(!access.allows("workbench-editor-1"));
        assert!(access.begin("workbench-editor-1", false).is_err());
        assert!(access.begin("main", false).is_err());
        assert!(access.begin("workbench-editor-2", false).is_ok());
    }
}

#[cfg(test)]
mod scoped_tests {
    use super::*;
    #[test]
    fn editor_relocation_keeps_both_paths_locked_then_transfers_the_reservation() {
        let access = FileWindowAccess::default();
        let editor = "workbench-editor-1";
        let (old, new) = (path("one.c"), path("dest/two.c"));
        access.grant_editor(editor).unwrap();
        access.protect_editor_path(editor, &old).unwrap();
        let save = access
            .begin_paths(editor, false, vec![old.clone()])
            .unwrap();
        assert!(access.begin_editor_relocation(editor, &old, &new).is_err());
        drop(save);
        let lease = access.begin_editor_relocation(editor, &old, &new).unwrap();
        for reserved in [&old, &new] {
            assert!(access
                .begin_paths(editor, false, vec![reserved.clone()])
                .is_err());
        }
        lease
            .publish_editor_relocation(editor, &old, &new, || Ok(()))
            .unwrap();
        drop(lease);
        assert!(access.begin_paths("main", true, vec![old]).is_ok());
        assert!(access.begin_paths("main", true, vec![new.clone()]).is_err());
        assert!(access.begin_paths(editor, false, vec![new]).is_ok());
    }
    #[test]
    fn publisher_panic_keeps_both_paths_protected_without_poisoning_other_paths() {
        let access = FileWindowAccess::default();
        let editor = "workbench-editor-1";
        let (old, new) = (path("one.c"), path("dest/two.c"));
        access.grant_editor(editor).unwrap();
        access.protect_editor_path(editor, &old).unwrap();
        let lease = access.begin_editor_relocation(editor, &old, &new).unwrap();
        let result: Result<(), String> =
            lease.publish_editor_relocation(editor, &old, &new, || {
                panic!("interrupted during publication");
            });
        assert!(result
            .unwrap_err()
            .starts_with("MOVE_RELOCATION_UNCERTAIN:"));
        drop(lease);

        assert!(access.allows(editor));
        for endpoint in [old, new] {
            assert!(access
                .begin_paths(editor, false, vec![endpoint])
                .err()
                .unwrap()
                .starts_with("PATH_BUSY:"));
        }
        assert!(access
            .begin_paths("main", true, vec![path("elsewhere")])
            .is_ok());
    }
    fn path(value: &str) -> PathBuf {
        std::env::temp_dir().join("workbench-path-test").join(value)
    }
    #[test]
    fn second_window_can_neither_reserve_nor_save_the_first_windows_files() {
        let access = FileWindowAccess::default();
        let (first, second) = ("workbench-editor-8", "workbench-editor-9");
        let file = path("code/café.c");
        access.grant_editor(first).unwrap();
        access.grant_editor(second).unwrap();
        access.protect_editor_path(first, &file).unwrap();
        for name in [file.clone(), path("CODE/cafe\u{301}.c")] {
            assert!(access.protect_editor_path(second, &name).is_err());
            assert!(access.begin_paths(second, false, vec![name]).is_err());
        }
        assert!(access.begin_paths(first, false, vec![file.clone()]).is_ok());
        assert!(access
            .begin_paths(second, false, vec![path("code")])
            .is_ok());
        assert!(access
            .begin_paths(second, true, vec![path("code")])
            .is_err());
        assert!(access
            .protect_editor_path(second, &path("code/second.c"))
            .unwrap());
        access.revoke_editor(first);
        assert!(access.protect_editor_path(second, &file).unwrap());
        assert!(access
            .begin_paths(first, false, vec![file.clone()])
            .is_err());
        assert!(access.begin_paths(second, false, vec![file]).is_ok());
    }

    #[test]
    fn unrelated_operations_continue_but_open_files_and_parents_are_protected() {
        let editor = "workbench-editor-1";
        let access = FileWindowAccess::default();
        access.grant_editor("workbench-editor-1").unwrap();
        access
            .protect_editor_path("workbench-editor-1", &path("code/main.c"))
            .unwrap();
        assert!(access
            .begin_paths("main", true, vec![path("other/a.c"), path("target/a.c")])
            .is_ok());
        for blocked in ["code", "code/main.c", "CODE/MAIN.C"] {
            assert_eq!(
                access.editor_occupants(editor, &path(blocked)).unwrap(),
                HashSet::from([path("code/main.c")])
            );
            assert!(access
                .begin_paths("main", true, vec![path(blocked)])
                .err()
                .unwrap()
                .contains("PATH_IN_USE"));
        }
        assert!(access
            .editor_occupants(editor, &path("unrelated"))
            .unwrap()
            .is_empty());
        assert!(access
            .editor_occupants("workbench-editor-2", &path("code"))
            .is_err());
        assert!(access
            .begin_paths("main", false, vec![path("code/main.c")])
            .is_err());
        assert!(access
            .begin_paths(editor, true, vec![path("other")])
            .is_ok());
        assert!(access
            .begin_paths(editor, true, vec![path("code")])
            .is_err());
        assert!(access
            .begin_paths("untrusted", true, vec![path("other")])
            .is_err());
        assert!(access.begin(editor, true).is_err());
        access.release_editor_path("workbench-editor-1", &path("code/main.c"));
        assert!(access.begin_paths("main", true, vec![path("code")]).is_ok());
    }
    #[test]
    fn reservation_and_directory_leases_cannot_race() {
        let access = FileWindowAccess::default();
        access.grant_editor("workbench-editor-1").unwrap();
        let mutation = access
            .begin_paths("main", true, vec![path("dest")])
            .unwrap();
        assert!(access
            .protect_editor_path("workbench-editor-1", &path("dest/a.c"))
            .is_err());
        assert!(access
            .protect_editor_path("workbench-editor-1", &path("other/b.c"))
            .unwrap());
        assert!(access
            .begin_paths("main", true, vec![path("dest/a.c")])
            .is_err());
        assert!(access
            .begin_paths("main", true, vec![path("sibling")])
            .is_ok());
        drop(mutation);
        assert!(access
            .protect_editor_path("workbench-editor-1", &path("dest/a.c"))
            .unwrap());
    }
    #[test]
    fn save_lease_survives_window_revocation_and_excludes_overlapping_writes() {
        let access = FileWindowAccess::default();
        access.grant_editor("workbench-editor-1").unwrap();
        let save = access
            .begin_paths("workbench-editor-1", false, vec![path("file.c")])
            .unwrap();
        assert!(access
            .begin_paths("workbench-editor-1", false, vec![path("FILE.C")])
            .is_err());
        access.revoke_editor("workbench-editor-1");
        assert!(access
            .begin_paths("main", true, vec![path("file.c")])
            .is_err());
        assert!(access
            .begin_paths("main", true, vec![path("other.c")])
            .is_ok());
        drop(save);
        assert!(access
            .begin_paths("main", true, vec![path("file.c")])
            .is_ok());
        assert!(access
            .begin_paths("workbench-editor-1", false, vec![path("file.c")])
            .is_err());
        assert!(access.begin_paths("main", true, Vec::new()).is_err());
        assert!(access
            .begin_paths("main", true, vec![PathBuf::from("relative")])
            .is_err());
    }
}
