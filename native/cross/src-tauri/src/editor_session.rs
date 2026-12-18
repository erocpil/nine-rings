//! Persist user-open tabs independently of a window's close/quit transaction.
use super::editor_window::EditorFile;
use nine_rings_file_host::local_files::{replace_recovery_file, LocalFiles, RelocationStamp};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: u8,
    pub files: Vec<EditorFile>,
    pub current: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "read_windows"
    )]
    pub windows: Vec<WindowGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recently_closed: Vec<ClosedTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relocation: Option<Relocation>,
}
// Window layout is optional metadata. A broken layout must never quarantine
// the document list, recently closed tabs or a pending move journal.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowFrame {
    pub monitor: (i32, i32),
    pub offset: (i32, i32),
    pub size: (u32, u32),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowGroup {
    pub count: usize,
    pub active: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<WindowFrame>,
}

fn read_windows<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<WindowGroup>, D::Error> {
    let raw = serde_json::Value::deserialize(input)?;
    Ok(serde_json::from_value(raw).unwrap_or_default())
}

pub struct Manifest {
    pub files: Vec<EditorFile>,
    pub current: Option<String>,
    pub windows: Vec<WindowGroup>,
}

impl Manifest {
    pub fn flat(files: &[EditorFile], current: Option<&str>) -> Self {
        Self {
            files: files.to_vec(),
            current: current.map(str::to_owned),
            windows: vec![],
        }
    }
}

impl Snapshot {
    fn valid_layout(&self) -> bool {
        self.windows.is_empty()
            || self.windows.iter().try_fold(0usize, |offset, group| {
                if group.active >= group.count {
                    return None;
                }
                offset.checked_add(group.count)
            }) == Some(self.files.len())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClosedDocument {
    Disk(PathBuf),
    Buffer(String),
    Library(String),
    Remote { root_id: String, node: String },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClosedTab {
    pub document: ClosedDocument,
    pub position: usize,
}
pub const CLOSED_TAB_LIMIT: usize = 20;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relocation {
    pub source: String,
    pub target: EditorFile,
    pub stamp: RelocationStamp,
}
impl Relocation {
    pub fn apply(&self, files: &mut [EditorFile], current: &mut Option<String>) {
        if let Some(file) = files.iter_mut().find(|file| file.id == self.source) {
            *file = self.target.clone();
            if current.as_deref() == Some(&self.source) {
                *current = Some(file.id.clone());
            }
        }
    }
}
pub struct EditorSessionStore {
    path: Option<PathBuf>,
    snapshot: Mutex<Option<Snapshot>>,
    pub restoring: AtomicBool,
}

enum RelocationJournal {
    Preserve,
    Prepare(Relocation),
    Finish,
}

impl EditorSessionStore {
    pub fn load(path: &Path, notices: &mut Vec<String>) -> Self {
        let (path, snapshot) = match Self::read_snapshot(path) {
            Ok(Ok(snapshot)) => (Some(path.to_owned()), snapshot),
            Ok(Err(issue)) => match Self::quarantine(path) {
                Ok(backup) => {
                    notices.push(format!("{issue}。原记录已保留在 {}", backup.display()));
                    (Some(path.to_owned()), None)
                }
                Err(error) => {
                    notices.push(format!(
                        "{issue}，无法移存原记录（{error}）。本次标签仅在内存中保留。"
                    ));
                    (None, None)
                }
            },
            Err(error) => {
                notices.push(format!(
                    "无法读取标签记录 {}（{error}）。本次标签仅在内存中保留。",
                    path.display()
                ));
                (None, None)
            }
        };
        Self {
            path,
            snapshot: Mutex::new(snapshot),
            restoring: AtomicBool::new(false),
        }
    }
    const MAX_BYTES: usize = 768 * 1024;

    fn read_snapshot(path: &Path) -> io::Result<Result<Option<Snapshot>, String>> {
        match fs::symlink_metadata(path) {
            Ok(metadata) if !metadata.is_file() => {
                return Err(io::Error::other("标签记录须为普通文件"))
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Ok(None)),
            Err(error) => return Err(error),
        }
        let file = match fs::File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Ok(None)),
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::new();
        file.take(Self::MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > Self::MAX_BYTES {
            return Ok(Err("编辑器标签记录过大".into()));
        }
        Ok(serde_json::from_slice::<Snapshot>(&bytes)
            .map_err(|error| format!("编辑器标签记录无法解析（{error}）"))
            .and_then(|mut value| {
                let original_count = value.files.len();
                if value.relocation.is_none() && original_count <= 32 {
                    // Legacy lists may repeat a tab. Keep one copy. Never guess
                    // about the source or target of an unfinished relocation.
                    let mut ids = std::collections::HashSet::new();
                    value.files.retain(|file| ids.insert(file.id.clone()));
                }
                if original_count != value.files.len() || !value.valid_layout() {
                    value.windows.clear();
                }
                Self::validate(&value)?;
                Ok(Some(value))
            }))
    }

    fn quarantine(path: &Path) -> io::Result<PathBuf> {
        for index in 1..=1000 {
            let directory = path.with_extension(format!("recovery-{index}"));
            match fs::create_dir(&directory) {
                Ok(()) => {
                    let backup = directory.join("editor-session.json");
                    fs::rename(path, &backup)?;
                    return Ok(backup);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::other("标签恢复目录已满"))
    }
    fn validate(value: &Snapshot) -> Result<(), String> {
        let mut ids = std::collections::HashSet::new();
        if !value.valid_layout()
            || value.version != 1
            || value.files.len() > 32
            || value
                .current
                .as_ref()
                .is_some_and(|id| !value.files.iter().any(|file| &file.id == id))
        {
            return Err("编辑器标签记录无效".into());
        }
        for file in &value.files {
            if !ids.insert(&file.id) {
                return Err("编辑器标签重复".into());
            }
            if file.file["rootId"] == super::document_library::ROOT
                || !file.file["libraryDocumentId"].is_null()
            {
                if !super::document_library::valid_session(file) {
                    return Err("文档库标签身份无效".into());
                }
                continue;
            }
            if file.id.len() > 8192
                || (!Path::new(&file.id).is_absolute()
                    && !file.id.starts_with("workbench-buffer:buffer-")
                    && super::remote::file_id(
                        file.file["rootId"].as_str().unwrap_or_default(),
                        file.file["node"]["id"].as_str().unwrap_or_default(),
                    )
                    .as_ref()
                        != Some(&file.id))
                || file.file["rootId"].as_str().is_none_or(str::is_empty)
                || file.file["node"]["id"].as_str().is_none_or(str::is_empty)
                || file.file["node"]["name"].as_str().is_none_or(str::is_empty)
            {
                return Err("编辑器标签身份无效".into());
            }
        }
        if value.recently_closed.len() > CLOSED_TAB_LIMIT
            || value.recently_closed.iter().any(|entry| {
                entry.position >= 32
                    || match &entry.document {
                        ClosedDocument::Library(id) => !cross_library::valid_id(id),
                        ClosedDocument::Disk(path) => {
                            !path.is_absolute() || path.as_os_str().len() > 8192
                        }
                        ClosedDocument::Remote { root_id, node } => {
                            super::remote::file_id(root_id, node).is_none()
                        }
                        ClosedDocument::Buffer(id) => {
                            !id.starts_with("buffer-")
                                || id.len() > 100
                                || !id
                                    .bytes()
                                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                        }
                    }
            })
        {
            return Err("最近关闭的标签记录无效".into());
        }
        if let Some(relocation) = &value.relocation {
            let source = value
                .files
                .iter()
                .find(|file| file.id == relocation.source)
                .ok_or("编辑器迁移来源无效")?;
            if ids.contains(&relocation.target.id)
                || !source.file["bufferId"].is_null()
                || !relocation.target.file["bufferId"].is_null()
                || !Path::new(&source.id).is_absolute()
                || !Path::new(&relocation.target.id).is_absolute()
                || (source.file["rootId"] != relocation.target.file["rootId"]
                    && relocation.target.file["relocatedFrom"]
                        != format!(
                            "{}:{}",
                            source.file["rootId"].as_str().unwrap_or_default(),
                            source.file["node"]["id"].as_str().unwrap_or_default()
                        ))
            {
                return Err("编辑器迁移记录无效".into());
            }
            let mut finalized = value.clone();
            finalized.relocation = None;
            relocation.apply(&mut finalized.files, &mut finalized.current);
            Self::validate(&finalized)?;
        }
        Ok(())
    }
    pub fn read(&self) -> Result<Option<Snapshot>, String> {
        Ok(self
            .snapshot
            .lock()
            .map_err(|_| "编辑器标签存储不可用")?
            .clone())
    }
    pub fn recover_relocation(
        &mut self,
        library: &LocalFiles,
        notices: &mut Vec<String>,
    ) -> Result<(), String> {
        let Some(mut saved) = self.read()? else {
            return Ok(());
        };
        let Some(journal) = saved.relocation.take() else {
            return Ok(());
        };
        let matches = |file: &EditorFile| {
            let root = file.file["rootId"].as_str().unwrap_or_default();
            let node = file.file["node"]["id"].as_str().unwrap_or_default();
            library
                .editor_relocation_stamp(root, node, Path::new(&file.id))
                .is_ok_and(|stamp| stamp.same_file(&journal.stamp))
        };
        let source_matches = saved
            .files
            .iter()
            .find(|file| file.id == journal.source)
            .is_some_and(matches);
        match (source_matches, matches(&journal.target)) {
            (false, true) => journal.apply(&mut saved.files, &mut saved.current),
            (true, false) => {}
            _ => {
                let issue = "无法根据两端文件身份确认中断的移动。可能受影响的标签已跳过，请核对原文件和目标。";
                if let Some(path) = &self.path {
                    match Self::quarantine(path) {
                        Ok(backup) => {
                            notices.push(format!("{issue} 原记录位于 {}", backup.display()))
                        }
                        Err(error) => {
                            notices.push(format!(
                                "{issue} 原记录保持原位（{error}），本次标签仅保留在内存。"
                            ));
                            self.path = None;
                        }
                    }
                }
                saved.files.retain(|file| file.id != journal.source);
                saved.windows.clear();
                if saved.current.as_deref() == Some(&journal.source) {
                    saved.current = saved.files.last().map(|file| file.id.clone());
                }
            }
        }
        if let Err(error) = self.commit_value(saved.clone()) {
            notices.push(format!(
                "恢复结果无法写入（{error}），本次标签仅保留在内存。"
            ));
            self.path = None;
            self.commit_value(saved)?;
        }
        Ok(())
    }
    pub fn prepare_relocation(
        &self,
        manifest: &Manifest,
        relocation: Relocation,
    ) -> Result<(), String> {
        let path = self
            .path
            .as_deref()
            .ok_or("标签清单当前无法持久保存，请关闭此标签后再移动")?;
        self.commit(manifest, RelocationJournal::Prepare(relocation))?;
        nine_rings_file_host::local_files::sync_relocation_paths(path, path)
    }
    pub fn finish_relocation(&self, manifest: &Manifest) -> Result<(), String> {
        self.commit(manifest, RelocationJournal::Finish)
    }
    pub fn save(&self, manifest: &Manifest) -> Result<(), String> {
        if self.restoring.load(Ordering::SeqCst) {
            return Ok(());
        }
        self.commit(manifest, RelocationJournal::Preserve)
    }
    // Quitting without changing tabs must not make a temporary recovery
    // failure permanent. Only update layout for the exact same document set
    // and group boundaries. Normal tab operations still commit a full list.
    pub fn checkpoint_layout(&self, manifest: Manifest) -> Result<(), String> {
        let mut state = self.snapshot.lock().map_err(|_| "编辑器标签存储不可用")?;
        let Some(saved) = state.as_ref() else {
            return Ok(());
        };
        if saved.relocation.is_some()
            || saved
                .files
                .iter()
                .map(|f| &f.id)
                .ne(manifest.files.iter().map(|f| &f.id))
            || (!saved.windows.is_empty()
                && saved
                    .windows
                    .iter()
                    .map(|w| w.count)
                    .ne(manifest.windows.iter().map(|w| w.count)))
            || (saved.windows == manifest.windows && saved.current == manifest.current)
        {
            return Ok(());
        }
        let mut value = saved.clone();
        value.windows = manifest.windows;
        value.current = manifest.current;
        self.write_snapshot(&mut state, value)
    }

    pub fn save_history(
        &self,
        manifest: &Manifest,
        recently_closed: Vec<ClosedTab>,
    ) -> Result<(), String> {
        self.commit_with_history(manifest, RelocationJournal::Preserve, Some(recently_closed))
    }
    pub fn closed_tabs(&self) -> Result<Vec<ClosedTab>, String> {
        Ok(self
            .read()?
            .map(|value| value.recently_closed)
            .unwrap_or_default())
    }
    // Bootstrap must write the initial (including empty) manifest even while
    // partial UI publications are intentionally excluded from persistence.
    pub fn initialize(&self, files: &[EditorFile], current: Option<&str>) -> Result<(), String> {
        self.commit(&Manifest::flat(files, current), RelocationJournal::Preserve)
    }
    fn commit(&self, manifest: &Manifest, journal: RelocationJournal) -> Result<(), String> {
        self.commit_with_history(manifest, journal, None)
    }
    fn commit_with_history(
        &self,
        manifest: &Manifest,
        journal: RelocationJournal,
        recently_closed: Option<Vec<ClosedTab>>,
    ) -> Result<(), String> {
        let mut state = self.snapshot.lock().map_err(|_| "编辑器标签存储不可用")?;
        let pending = state.as_ref().and_then(|saved| saved.relocation.as_ref());
        let relocation = match journal {
            RelocationJournal::Preserve => {
                if pending.is_some_and(|record| {
                    !manifest.files.iter().any(|file| file.id == record.source)
                }) {
                    return Err("此文件的移动记录仍待核对，请重启 Cross".into());
                }
                pending.cloned()
            }
            RelocationJournal::Prepare(record) => {
                if pending.is_some() {
                    return Err("上一次移动仍待核对".into());
                }
                Some(record)
            }
            RelocationJournal::Finish => None,
        };
        let mut retained = manifest.files.clone();
        for file in &mut retained {
            if let Some(value) = file.file.as_object_mut() {
                value.remove("location");
                value.remove("headingFragment");
            }
        }
        let value = Snapshot {
            version: 1,
            files: retained,
            current: manifest.current.clone(),
            windows: manifest.windows.clone(),
            recently_closed: recently_closed.unwrap_or_else(|| {
                state
                    .as_ref()
                    .map(|saved| saved.recently_closed.clone())
                    .unwrap_or_default()
            }),
            relocation,
        };
        self.write_snapshot(&mut state, value)
    }
    pub(super) fn commit_value(&self, value: Snapshot) -> Result<(), String> {
        let mut state = self.snapshot.lock().map_err(|_| "编辑器标签存储不可用")?;
        self.write_snapshot(&mut state, value)
    }
    fn write_snapshot(&self, state: &mut Option<Snapshot>, value: Snapshot) -> Result<(), String> {
        Self::validate(&value)?;
        if let Some(path) = &self.path {
            let bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
            if bytes.len() > Self::MAX_BYTES {
                return Err("编辑器标签记录超过 768 KiB".into());
            }
            let temp = path.with_extension("tmp");
            let mut output = fs::File::create(&temp).map_err(|e| e.to_string())?;
            output
                .write_all(&bytes)
                .and_then(|_| output.sync_all())
                .map_err(|e| e.to_string())?;
            replace_recovery_file(&temp, path)?;
        }
        *state = Some(value);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            loop {
                let dir = std::env::temp_dir().join(format!(
                    "workbench-session-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::Relaxed),
                ));
                match fs::create_dir(&dir) {
                    Ok(()) => return Self(dir),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => panic!("cannot create editor session fixture: {error}"),
                }
            }
        }
        fn store(&self) -> EditorSessionStore {
            EditorSessionStore::load(&self.0.join("session.json"), &mut Vec::new())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn file(name: &str) -> EditorFile {
        EditorFile {
            id: std::env::temp_dir().join(name).to_string_lossy().into(),
            file: serde_json::json!({ "rootId":"root", "node":{"id":name,"name":name}, "location":{"from":10,"to":12,"revision":"old-search"} }),
            open_revision: 1,
        }
    }
    #[test]
    fn library_and_disk_tabs_survive_restart_with_independent_identities() {
        let fixture = Fixture::new();
        let mut db =
            cross_library::Library::open(&fixture.0.canonicalize().unwrap().join("test.db"))
                .unwrap();
        let entry = db.create(None, "same.md").unwrap();
        db.write(
            &entry.id,
            1,
            cross_library::Change::Save {
                source: "Only in SQLite".into(),
            },
        )
        .unwrap();
        let note = crate::document_library::session(&entry);
        let disk = file("same.md");
        let store = fixture.store();
        store
            .save(&Manifest::flat(
                &[disk.clone(), note.clone()],
                Some(&note.id),
            ))
            .unwrap();
        let restored = fixture.store().read().unwrap().unwrap();
        assert_eq!(restored.files[0].id, disk.id);
        assert_eq!(restored.files[1].id, note.id);
        assert_eq!(restored.current.as_ref(), Some(&note.id));
        assert!(!fs::read_to_string(fixture.0.join("session.json"))
            .unwrap()
            .contains("Only in SQLite"));
        let closed = ClosedTab {
            document: ClosedDocument::Library(entry.id),
            position: 1,
        };
        store
            .save_history(
                &Manifest::flat(std::slice::from_ref(&disk), Some(&disk.id)),
                vec![closed.clone()],
            )
            .unwrap();
        assert_eq!(fixture.store().closed_tabs().unwrap(), vec![closed]);
        for key in [
            "bufferId",
            "bufferPath",
            "remotePath",
            "remoteHost",
            "sessionKey",
            "libraryDocumentId",
            "rootId",
        ] {
            let mut forged = note.clone();
            forged.file[key] = serde_json::json!("unrelated");
            assert!(store.save(&Manifest::flat(&[forged], None)).is_err());
        }
        let mut forged = note.clone();
        forged.id = disk.id.clone();
        assert!(store.save(&Manifest::flat(&[forged], None)).is_err());
        let mut forged = note.clone();
        forged.file["node"]["id"] = serde_json::json!("other");
        assert!(store.save(&Manifest::flat(&[forged], None)).is_err());
        let invalid = ClosedTab {
            document: ClosedDocument::Library(disk.id.clone()),
            position: 1,
        };
        assert!(store
            .save_history(&Manifest::flat(&[disk], None), vec![invalid])
            .is_err());
        assert_eq!(fixture.store().read().unwrap().unwrap().files.len(), 1);
    }
    #[test]
    fn initial_empty_manifest_is_committed_during_bootstrap() {
        let fixture = Fixture::new();
        let store = fixture.store();
        store.restoring.store(true, Ordering::SeqCst);
        store.initialize(&[], None).unwrap();
        assert!(fixture.store().read().unwrap().unwrap().files.is_empty());
    }
    #[test]
    fn corrupt_manifest_is_preserved_and_a_fresh_manifest_can_be_saved() {
        let fixture = Fixture::new();
        let path = fixture.0.join("session.json");
        let mut notices = Vec::new();
        fs::write(&path, b"{truncated").unwrap();
        let store = EditorSessionStore::load(&path, &mut notices);
        assert_eq!(notices.len(), 1);
        assert!(store.read().unwrap().is_none());
        assert_eq!(
            fs::read(fixture.0.join("session.recovery-1/editor-session.json")).unwrap(),
            b"{truncated"
        );
        store.initialize(&[], None).unwrap();
        assert!(fixture.store().read().unwrap().unwrap().files.is_empty());
    }
    #[test]
    fn cross_grant_move_requires_both_grants_and_recovers_the_target_after_publication() {
        let fixture = Fixture::new();
        let root = fixture.0.canonicalize().unwrap();
        let from = root.join("from");
        let to = root.join("to");
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(to.join("sub")).unwrap();
        fs::write(
            root.join("local-file-roots.json"),
            serde_json::to_vec(&serde_json::json!([
                {"id":"root","path":from},{"id":"archive","path":to}
            ]))
            .unwrap(),
        )
        .unwrap();
        let library = LocalFiles::load(&root);
        fs::write(from.join("source.c"), "disk bytes").unwrap();
        let (src, dst, target_node) = library
            .editor_move_paths("root", "source.c", "archive", "sub", "source.c")
            .unwrap();
        let stamp = library
            .editor_relocation_stamp("root", "source.c", &src)
            .unwrap();
        let mut source = file("source.c");
        source.id = src.to_str().unwrap().to_owned();
        let mut target = source.clone();
        target.id = dst.to_str().unwrap().to_owned();
        target.file["rootId"] = serde_json::json!("archive");
        target.file["node"]["id"] = serde_json::json!(target_node);
        let store = fixture.store();
        let journal = |target: &EditorFile| Relocation {
            source: source.id.clone(),
            target: target.clone(),
            stamp: stamp.clone(),
        };
        assert!(store
            .prepare_relocation(
                &Manifest::flat(std::slice::from_ref(&source), Some(&source.id)),
                journal(&target)
            )
            .is_err());
        target.file["relocatedFrom"] = serde_json::json!("root:source.c");
        store
            .prepare_relocation(
                &Manifest::flat(std::slice::from_ref(&source), Some(&source.id)),
                journal(&target),
            )
            .unwrap();
        assert!(library
            .publish_editor_move(
                ("root", "source.c"),
                ("missing", &target_node),
                &src,
                &dst,
                &stamp
            )
            .is_err());
        assert!(library
            .publish_editor_move(
                ("archive", "source.c"),
                ("archive", &target_node),
                &src,
                &dst,
                &stamp
            )
            .is_err());
        fs::write(&dst, "other").unwrap();
        assert!(library
            .publish_editor_move(
                ("root", "source.c"),
                ("archive", &target_node),
                &src,
                &dst,
                &stamp
            )
            .is_err());
        assert_eq!(fs::read(&dst).unwrap(), b"other");
        fs::remove_file(&dst).unwrap();
        library
            .publish_editor_move(
                ("root", "source.c"),
                ("archive", &target_node),
                &src,
                &dst,
                &stamp,
            )
            .unwrap();
        let mut recovery = fixture.store();
        let mut notices = vec![];
        recovery.recover_relocation(&library, &mut notices).unwrap();
        let saved = recovery.read().unwrap().unwrap();
        assert!(notices.is_empty());
        assert_eq!(saved.current, Some(target.id));
        assert_eq!(saved.files[0].file["rootId"], "archive");
        assert_eq!(saved.files[0].file["relocatedFrom"], "root:source.c");
        assert!(!src.exists());
        assert_eq!(fs::read(&dst).unwrap(), b"disk bytes");
    }
    #[test]
    fn process_restart_resolves_open_relocation_from_the_original_file_identity() {
        for (published, ambiguous) in [(false, false), (true, false), (false, true)] {
            let fixture = Fixture::new();
            let root = fixture.0.canonicalize().unwrap();
            fs::write(
                root.join("local-file-roots.json"),
                serde_json::to_vec(&serde_json::json!([{ "id": "root", "path": root }])).unwrap(),
            )
            .unwrap();
            let library = LocalFiles::load(&root);
            let (source_path, target_path) = (root.join("source.c"), root.join("target.c"));
            fs::write(&source_path, "my edit").unwrap();
            let stamp = library
                .editor_relocation_stamp("root", "source.c", &source_path)
                .unwrap();
            let entry = |name: &str| {
                let mut value = file(name);
                value.id = root.join(name).to_str().unwrap().to_owned();
                value
            };
            let (source, target) = (entry("source.c"), entry("target.c"));
            let other = entry("other.md");
            let store = fixture.store();
            store
                .prepare_relocation(
                    &Manifest::flat(std::slice::from_ref(&source), Some(&source.id)),
                    Relocation {
                        source: source.id.clone(),
                        target: target.clone(),
                        stamp: stamp.clone(),
                    },
                )
                .unwrap();
            assert!(store
                .save(&Manifest::flat(
                    std::slice::from_ref(&other),
                    Some(&other.id)
                ))
                .is_err());
            let mut tabs = Manifest::flat(&[source.clone(), other.clone()], Some(&source.id));
            tabs.windows = vec![
                WindowGroup {
                    count: 1,
                    active: 0,
                    frame: None
                };
                2
            ];
            store.save(&tabs).unwrap();
            assert!(fixture
                .store()
                .read()
                .unwrap()
                .unwrap()
                .relocation
                .is_some());
            drop(store);
            if published {
                library
                    .publish_editor_relocation(
                        "root",
                        "source.c",
                        "target.c",
                        &source_path,
                        &target_path,
                        &stamp,
                    )
                    .unwrap();
            } else if ambiguous {
                fs::hard_link(&source_path, &target_path).unwrap();
            } else {
                fs::write(&target_path, "other process").unwrap();
                assert!(library
                    .publish_editor_relocation(
                        "root",
                        "source.c",
                        "target.c",
                        &source_path,
                        &target_path,
                        &stamp
                    )
                    .is_err());
                assert_eq!(fs::read_to_string(&target_path).unwrap(), "other process");
            }
            let mut notices = Vec::new();
            fixture
                .store()
                .recover_relocation(&library, &mut notices)
                .unwrap();
            let restored = fixture.store().read().unwrap().unwrap();
            assert!(restored.relocation.is_none());
            if ambiguous {
                assert!(restored.windows.is_empty());
                assert_eq!(restored.files.len(), 1);
                assert_eq!(restored.files[0].id, other.id);
                assert_eq!(restored.current.as_deref(), Some(other.id.as_str()));
                assert!(notices
                    .iter()
                    .any(|notice| notice.contains("无法根据两端文件身份")));
                assert_eq!(fs::read_to_string(&source_path).unwrap(), "my edit");
                assert_eq!(fs::read_to_string(&target_path).unwrap(), "my edit");
            } else {
                assert!(notices.is_empty());
                assert_eq!(restored.windows, tabs.windows);
                let expected = if published { target.id } else { source.id };
                assert_eq!(restored.files[0].id, expected);
                assert_eq!(restored.files[1].id, other.id);
                assert_eq!(restored.current.as_deref(), Some(expected.as_str()));
            }
        }
    }
    #[test]
    fn geometry_only_quit_does_not_drop_inaccessible_tabs_or_merged_groups() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let files = [file("a"), file("b")];
        let mut tabs = Manifest::flat(&files, Some(&files[0].id));
        tabs.windows = vec![
            WindowGroup {
                count: 1,
                active: 0,
                frame: None
            };
            2
        ];
        store.save(&tabs).unwrap();
        let mut merged = Manifest::flat(&files, Some(&files[1].id));
        merged.windows.push(WindowGroup {
            count: 2,
            active: 1,
            frame: None,
        });
        store.checkpoint_layout(merged).unwrap();
        store
            .checkpoint_layout(Manifest::flat(&files[..1], None))
            .unwrap();
        let saved = fixture.store().read().unwrap().unwrap();
        assert_eq!(saved.files.len(), 2);
        assert_eq!(saved.current, tabs.current);
        assert_eq!(saved.windows, tabs.windows);
        tabs.current = Some(files[1].id.clone());
        tabs.windows[1].frame = Some(WindowFrame {
            monitor: (0, 0),
            offset: (130, 50),
            size: (800, 480),
        });
        store.checkpoint_layout(tabs).unwrap();
        let saved = fixture.store().read().unwrap().unwrap();
        assert_eq!(saved.current.as_deref(), Some(files[1].id.as_str()));
        assert_eq!(saved.windows[1].frame.as_ref().unwrap().offset, (130, 50));
    }

    #[test]
    fn optional_window_layout_survives_history_and_invalid_layout_falls_back_to_flat() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let files = [file("a"), file("b"), file("c")];
        let mut tabs = Manifest::flat(&files, Some(&files[1].id));
        let closed = ClosedTab {
            document: ClosedDocument::Disk(PathBuf::from(&files[2].id)),
            position: 0,
        };
        tabs.windows = vec![
            WindowGroup {
                count: 2,
                active: 1,
                frame: Some(WindowFrame {
                    monitor: (-1400, 0),
                    offset: (14, 24),
                    size: (1100, 700),
                }),
            },
            WindowGroup {
                count: 1,
                active: 0,
                frame: None,
            },
        ];
        store.save_history(&tabs, vec![closed.clone()]).unwrap();
        let restored = fixture.store().read().unwrap().unwrap();
        assert_eq!(restored.windows, tabs.windows);
        assert_eq!(restored.current, tabs.current);
        assert_eq!(restored.recently_closed, vec![closed]);
        tabs.windows[1].active = 1;
        assert!(store.save(&tabs).is_err());
        let path = fixture.0.join("session.json");
        let raw = fs::read(&path).unwrap();
        for layout in [
            serde_json::json!({"bad": true}),
            serde_json::json!([{"count":0,"active":0}]),
            serde_json::json!([{"count":3,"active":3}]),
            serde_json::json!([{"count":3,"active":1,"frame":"malformed"}]),
            serde_json::json!([{"count":1,"active":0}]),
            serde_json::json!([{"count":usize::MAX,"active":0},{"count":4,"active":0}]),
        ] {
            let mut value: serde_json::Value = serde_json::from_slice(&raw).unwrap();
            value["windows"] = layout;
            fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
            let flat = fixture.store().read().unwrap().unwrap();
            assert!(flat.windows.is_empty());
            assert_eq!(flat.files.len(), 3);
            assert_eq!(flat.current, tabs.current);
            assert_eq!(flat.recently_closed, restored.recently_closed);
        }
        let mut duplicate: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        let first = duplicate["files"][0].clone();
        duplicate["files"].as_array_mut().unwrap().push(first);
        fs::write(&path, serde_json::to_vec(&duplicate).unwrap()).unwrap();
        let flat = fixture.store().read().unwrap().unwrap();
        assert_eq!(flat.files.len(), 3);
        assert!(flat.windows.is_empty());
    }

    #[test]
    fn process_restart_restores_tab_order_and_active_file_without_replaying_search() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let files = vec![file("b.c"), file("a.md")];
        store
            .save(&Manifest::flat(&files, Some(&files[0].id)))
            .unwrap();
        drop(store);
        let restored = fixture.store().read().unwrap().unwrap();
        assert_eq!(restored.files.len(), 2);
        assert_eq!(restored.files[0].id, files[0].id);
        assert_eq!(restored.current, Some(files[0].id.clone()));
        assert!(restored.files[0].file["location"].is_null());
    }
    #[test]
    fn closed_history_survives_restart_and_ordinary_manifest_updates() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let a = file("a.c");
        store
            .save(&Manifest::flat(std::slice::from_ref(&a), Some(&a.id)))
            .unwrap();
        assert!(fixture.store().closed_tabs().unwrap().is_empty());
        let closed = vec![ClosedTab {
            document: ClosedDocument::Disk((&a.id).into()),
            position: 0,
        }];
        store
            .save_history(&Manifest::flat(&[], None), closed.clone())
            .unwrap();
        let restarted = fixture.store();
        assert!(restarted.read().unwrap().unwrap().files.is_empty());
        assert_eq!(restarted.closed_tabs().unwrap(), closed);
        restarted.save(&Manifest::flat(&[], None)).unwrap();
        assert_eq!(fixture.store().closed_tabs().unwrap(), closed);
        fs::create_dir(fixture.0.join("session.tmp")).unwrap();
        assert!(restarted
            .save_history(
                &Manifest::flat(std::slice::from_ref(&a), Some(&a.id)),
                Vec::new()
            )
            .is_err());
        assert_eq!(fixture.store().closed_tabs().unwrap(), closed);
        assert!(fixture.store().read().unwrap().unwrap().files.is_empty());
        fs::remove_dir(fixture.0.join("session.tmp")).unwrap();
        restarted
            .save_history(
                &Manifest::flat(std::slice::from_ref(&a), Some(&a.id)),
                Vec::new(),
            )
            .unwrap();
        assert!(fixture.store().closed_tabs().unwrap().is_empty());
        assert_eq!(fixture.store().read().unwrap().unwrap().current, Some(a.id));
    }
    #[test]
    fn explicit_close_and_empty_session_persist_and_do_not_trigger_legacy_migration() {
        let fixture = Fixture::new();
        let store = fixture.store();
        assert!(store.read().unwrap().is_none());
        let files = vec![file("b.c"), file("a.md")];
        store
            .save(&Manifest::flat(&files, Some(&files[0].id)))
            .unwrap();
        store
            .save(&Manifest::flat(&files[1..], Some(&files[1].id)))
            .unwrap();
        assert_eq!(fixture.store().read().unwrap().unwrap().files.len(), 1);
        store.save(&Manifest::flat(&[], None)).unwrap();
        assert!(fixture.store().read().unwrap().unwrap().files.is_empty());
    }
    #[test]
    fn invalid_or_failed_publication_keeps_last_confirmed_manifest() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let file = file("a.c");
        store
            .save(&Manifest::flat(std::slice::from_ref(&file), Some(&file.id)))
            .unwrap();
        assert!(store
            .save(&Manifest::flat(
                &[file.clone(), file.clone()],
                Some(&file.id)
            ))
            .is_err());
        assert!(store
            .save(&Manifest::flat(
                std::slice::from_ref(&file),
                Some("missing")
            ))
            .is_err());
        fs::create_dir(fixture.0.join("session.tmp")).unwrap();
        assert!(store.save(&Manifest::flat(&[], None)).is_err());
        assert_eq!(fixture.store().read().unwrap().unwrap().files.len(), 1);
    }
    #[test]
    fn restore_does_not_replace_manifest_with_a_partial_tab_list() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let files = vec![file("a.c"), file("b.c")];
        store
            .save(&Manifest::flat(&files, Some(&files[0].id)))
            .unwrap();
        store.restoring.store(true, Ordering::SeqCst);
        store
            .save(&Manifest::flat(&files[..1], Some(&files[0].id)))
            .unwrap();
        assert_eq!(fixture.store().read().unwrap().unwrap().files.len(), 2);
    }
}
