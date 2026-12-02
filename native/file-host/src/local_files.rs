//! Scoped local-file grants. Deliberately independent of image grants and document storage.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
mod relocation;
pub mod replacement;
mod save_io;
pub use relocation::{sync_relocation_paths, RelocationStamp};
use save_io::SaveMetadata;
const MAX_BYTES: u64 = 4 * 1024 * 1024;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    source: String,
    revision: String,
    bom: bool,
    line_ending: String,
    modified_ms: u128,
    size: u64,
    #[serde(flatten)]
    version_hint: FileVersionHint,
}
impl Snapshot {
    pub fn revision(&self) -> &str {
        &self.revision
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    modified_ms: u128,
    size: u64,
    #[serde(flatten)]
    version_hint: FileVersionHint,
}
#[derive(Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileVersionHint {
    #[serde(skip_serializing_if = "Option::is_none")]
    file_identity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    change_stamp: Option<String>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContentDigest {
    digest: String,
    size: u64,
    modified_ms: u128,
}
const MAX_DIGEST_BYTES: u64 = 256 * 1024 * 1024;

#[cfg(test)]
mod digest_tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("nr-digest-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn raw_digest_is_binary_safe_bounded_and_checks_exact_length() {
        for bytes in [vec![], vec![0, 255, 1, 13, 10], vec![17; 5 * 1024 * 1024]] {
            assert_eq!(
                digest_stream(bytes.as_slice(), bytes.len() as u64).unwrap(),
                format!("{:x}", Sha256::digest(&bytes))
            );
        }
        assert!(digest_stream(&b"ab"[..], 1).unwrap_err().contains("增长"));
        assert!(digest_stream(&b"a"[..], 2).unwrap_err().contains("截断"));
        assert!(digest_stream(&b""[..], MAX_DIGEST_BYTES + 1)
            .unwrap_err()
            .contains("256 MiB"));
        struct Failure;
        impl Read for Failure {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("read failed"))
            }
        }
        assert!(digest_stream(Failure, 1)
            .unwrap_err()
            .contains("read failed"));
    }
    #[test]
    fn digest_is_scoped_readonly_and_rejects_directories_and_oversized_files() {
        let fixture = Fixture::new();
        fs::write(fixture.0.join("data.bin"), [0, 255, 9]).unwrap();
        let result = content_digest(&fixture.0, "data.bin").unwrap();
        assert_eq!(result.size, 3);
        assert_eq!(result.digest, format!("{:x}", Sha256::digest([0, 255, 9])));
        assert_eq!(fs::read(fixture.0.join("data.bin")).unwrap(), [0, 255, 9]);
        assert!(content_digest(&fixture.0, "../escape").is_err());
        assert!(content_digest(&fixture.0, "").is_err());
        fs::create_dir(fixture.0.join("dir")).unwrap();
        assert!(content_digest(&fixture.0, "dir").is_err());
        fs::File::create(fixture.0.join("large.bin"))
            .unwrap()
            .set_len(MAX_DIGEST_BYTES + 1)
            .unwrap();
        assert!(content_digest(&fixture.0, "large.bin")
            .unwrap_err()
            .contains("256 MiB"));
    }
    #[test]
    fn digest_identity_detects_replacement_and_rejects_links() {
        let fixture = Fixture::new();
        let path = fixture.0.join("data");
        fs::write(&path, [0, 1]).unwrap();
        let before = fs::metadata(&path).unwrap();
        assert!(same_digest_identity(&before, &fs::metadata(&path).unwrap()));
        fs::write(&path, [0, 1, 2]).unwrap();
        assert!(!same_digest_identity(
            &before,
            &fs::metadata(&path).unwrap()
        ));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&path, fixture.0.join("link")).unwrap();
            assert!(content_digest(&fixture.0, "link").is_err());
            fs::write(fixture.0.join("other"), [0, 1]).unwrap();
            assert!(!same_digest_identity(
                &before,
                &fs::metadata(fixture.0.join("other")).unwrap()
            ));
        }
    }
}

fn digest_stream(reader: impl Read, length: u64) -> Result<String, String> {
    if length > MAX_DIGEST_BYTES {
        return Err("摘要比较单文件最多 256 MiB".into());
    }
    let mut reader = reader.take(length + 1);
    let mut buffer = [0u8; 65536];
    let mut hash = Sha256::new();
    let mut read = 0;
    loop {
        let count = reader.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        read += count as u64;
        if read > length {
            return Err("摘要读取期间文件增长".into());
        }
        hash.update(&buffer[..count]);
    }
    if read != length {
        return Err("摘要读取期间文件截断".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn same_digest_identity(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if a.dev() != b.dev()
            || a.ino() != b.ino()
            || (a.ctime(), a.ctime_nsec()) != (b.ctime(), b.ctime_nsec())
        {
            return false;
        }
    }
    a.is_file()
        && b.is_file()
        && !is_link(a)
        && !is_link(b)
        && a.len() == b.len()
        && a.modified().ok() == b.modified().ok()
        && a.created().ok() == b.created().ok()
}
fn content_digest(root: &Path, node: &str) -> Result<ContentDigest, String> {
    if node.is_empty() {
        return Err("请选择普通文件".into());
    }
    let path = checked_path(root, node)?;
    let before = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !before.is_file() || is_link(&before) {
        return Err("摘要仅支持普通文件".into());
    }
    // Check the budget before opening: never wait on a device/pipe or allocate
    // a buffer proportional to the file. The bounded stream rejects growth.
    if before.len() > MAX_DIGEST_BYTES {
        return Err("摘要比较单文件最多 256 MiB".into());
    }
    let file = fs::File::open(&path).map_err(|e| e.to_string())?;
    if !same_digest_identity(&before, &file.metadata().map_err(|e| e.to_string())?) {
        return Err("摘要打开期间文件变化".into());
    }
    let digest = digest_stream(&file, before.len())?;
    let current = checked_path(root, node)?;
    if path != current
        || !same_digest_identity(&before, &file.metadata().map_err(|e| e.to_string())?)
        || !same_digest_identity(
            &before,
            &fs::symlink_metadata(current).map_err(|e| e.to_string())?,
        )
    {
        return Err("摘要读取期间文件变化".into());
    }
    Ok(ContentDigest {
        digest,
        size: before.len(),
        modified_ms: before
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
            .unwrap_or_default(),
    })
}
#[tauri::command]
pub async fn local_files_digest(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<ContentDigest, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let expected = root.clone();
    let result = tauri::async_runtime::spawn_blocking(move || content_digest(&root, &node))
        .await
        .map_err(|e| e.to_string())??;
    if library.root(&root_id)? != expected {
        return Err("目录授权已变化".into());
    }
    Ok(result)
}
#[derive(Default)]
pub struct LocalFiles {
    watches: crate::file_watch::FileWatches,
    roots: Arc<Mutex<HashMap<String, PathBuf>>>,
    grants_path: Option<PathBuf>,
}
#[derive(Serialize, Deserialize)]
struct Grant {
    id: String,
    path: PathBuf,
}
#[derive(Serialize)]
pub struct Root {
    id: String,
    name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    id: String,
    name: String,
    directory: bool,
    size: u64,
    modified_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<FileLink>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum FileLink {
    File,
    Missing,
    OutsideRoot,
    Directory,
    Unsupported,
}
impl FileLink {
    fn message(self) -> &'static str {
        match self {
            Self::File => "文件链接可以打开",
            Self::Missing => "符号链接的目标不存在",
            Self::OutsideRoot => "符号链接的目标超出当前授权目录",
            Self::Directory => "当前不打开目录符号链接",
            Self::Unsupported => "无法打开此符号链接",
        }
    }
}
#[derive(Serialize)]
pub struct Page {
    nodes: Vec<Node>,
    next: Option<usize>,
}
fn caller(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("文件目录仅允许主窗口访问".into());
    }
    Ok(())
}
fn file_caller(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main"
        || window
            .try_state::<crate::window_access::FileWindowAccess>()
            .is_some_and(|access| access.allows(window.label()))
    {
        Ok(())
    } else {
        Err("文件目录未授权此窗口访问".into())
    }
}
fn mutation_caller(
    window: &tauri::WebviewWindow,
) -> Result<Option<crate::window_access::FileMutationLease>, String> {
    caller(window)?;
    window
        .try_state::<crate::window_access::FileWindowAccess>()
        .map(|access| access.begin(window.label(), true))
        .transpose()
}
fn scoped_caller(
    window: &tauri::WebviewWindow,
    directory_mutation: bool,
    paths: Vec<PathBuf>,
) -> Result<Option<crate::window_access::FileMutationLease>, String> {
    file_caller(window)?;
    window
        .try_state::<crate::window_access::FileWindowAccess>()
        .map(|access| access.begin_paths(window.label(), directory_mutation, paths))
        .transpose()
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
fn checked_path(root: &Path, node: &str) -> Result<PathBuf, String> {
    use std::io::ErrorKind;
    checked_path_io(root, node).map_err(|error| {
        // Preserve the general file API's message for an unavailable grant.
        if matches!(
            error.kind(),
            ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::PermissionDenied
        ) && !root.is_dir()
        {
            "授权目录已变化，请重新选择".into()
        } else {
            error.to_string()
        }
    })
}

fn checked_path_io(root: &Path, node: &str) -> std::io::Result<PathBuf> {
    use std::io::{Error, ErrorKind::InvalidInput};
    let root_meta = fs::symlink_metadata(root)?;
    if !root_meta.is_dir() || is_link(&root_meta) || fs::canonicalize(root)? != root {
        return Err(Error::new(InvalidInput, "授权目录已变化，请重新选择"));
    }
    if node.contains(['\\', ':', '\0'])
        || (!node.is_empty()
            && node
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == ".."))
    {
        return Err(Error::new(InvalidInput, "无效的文件节点"));
    }
    let mut path = root.to_path_buf();
    for part in Path::new(node).components() {
        if !matches!(part, Component::Normal(_)) {
            return Err(Error::new(InvalidInput, "无效的文件节点"));
        }
        path.push(part);
        if is_link(&fs::symlink_metadata(&path)?) {
            return Err(Error::new(InvalidInput, "不读取符号链接"));
        }
    }
    let resolved = fs::canonicalize(path)?;
    if !resolved.starts_with(root) {
        return Err(Error::new(InvalidInput, "文件超出授权目录"));
    }
    Ok(resolved)
}

fn resolve_file_link(root: &Path, node: &str) -> Result<(String, fs::Metadata), FileLink> {
    let path = Path::new(node);
    let parent = path
        .parent()
        .and_then(Path::to_str)
        .ok_or(FileLink::Unsupported)?;
    let name = path
        .file_name()
        .and_then(|part| part.to_str())
        .ok_or(FileLink::Unsupported)?;
    valid_name(name).map_err(|_| FileLink::Unsupported)?;
    let parent = checked_path(root, parent).map_err(|_| FileLink::Unsupported)?;
    let entry = parent.join(name);
    let target = fs::read_link(&entry).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            FileLink::Missing
        } else {
            FileLink::Unsupported
        }
    })?;

    let (mut resolved, relative) = if target.is_absolute() {
        (
            root.to_owned(),
            target
                .strip_prefix(root)
                .map_err(|_| FileLink::OutsideRoot)?,
        )
    } else {
        (parent, target.as_path())
    };
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        match part {
            Component::Normal(name) => {
                valid_name(name.to_str().ok_or(FileLink::Unsupported)?)
                    .map_err(|_| FileLink::Unsupported)?;
                resolved.push(name);
                let meta = fs::symlink_metadata(&resolved).map_err(|error| {
                    if error.kind() == std::io::ErrorKind::NotFound {
                        FileLink::Missing
                    } else {
                        FileLink::Unsupported
                    }
                })?;
                if is_link(&meta) || (parts.peek().is_some() && !meta.is_dir()) {
                    return Err(FileLink::Unsupported);
                }
            }
            Component::CurDir => {}
            Component::ParentDir if resolved != root => {
                resolved.pop();
            }
            Component::ParentDir => return Err(FileLink::OutsideRoot),
            _ => return Err(FileLink::Unsupported),
        }
    }

    let relative = |path: &Path| -> Result<String, FileLink> {
        path.strip_prefix(root)
            .map_err(|_| FileLink::OutsideRoot)?
            .iter()
            .map(|part| part.to_str().ok_or(FileLink::Unsupported))
            .collect::<Result<Vec<_>, _>>()
            .map(|names| names.join("/"))
    };
    let actual = checked_path(root, &relative(&resolved)?).map_err(|_| FileLink::Unsupported)?;
    let target_node = relative(&actual)?;
    let meta = fs::symlink_metadata(actual).map_err(|_| FileLink::Unsupported)?;
    if meta.is_dir() {
        return Err(FileLink::Directory);
    }
    if !meta.is_file() || is_link(&meta) {
        return Err(FileLink::Unsupported);
    }
    Ok((target_node, meta))
}

fn local_node(id: String, name: String, meta: &fs::Metadata, link: Option<FileLink>) -> Node {
    Node {
        id,
        name,
        directory: link.is_none() && meta.is_dir(),
        size: meta.len(),
        modified_ms: modified_millis(meta),
        link,
    }
}

#[tauri::command]
pub async fn local_files_resolve_link(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<Node, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let final_root = root.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (id, metadata) = resolve_file_link(&root, &node).map_err(|error| error.message())?;
        let name = id.rsplit('/').next().ok_or("链接目标无效")?.to_owned();
        Ok::<_, &str>(local_node(id, name, &metadata, None))
    })
    .await
    .map_err(|error| error.to_string())??;
    file_caller(&window)?;
    if library.root(&root_id)? != final_root {
        return Err("目录授权已变化".into());
    }
    Ok(result)
}

impl LocalFiles {
    /// Resolve an existing node for another host capability using the same grant checks.
    pub fn authorized_scope(&self, id: &str, node: &str) -> Result<(PathBuf, PathBuf), String> {
        let root = self.root(id)?;
        let path = checked_path(&root, node)?;
        Ok((root, path))
    }

    pub fn load(dir: &Path) -> Self {
        let grants: Vec<Grant> = fs::read(dir.join("local-file-roots.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            grants_path: Some(dir.join("local-file-roots.json")),
            watches: Default::default(),
            roots: Arc::new(Mutex::new(
                grants.into_iter().map(|g| (g.id, g.path)).collect(),
            )),
        }
    }
    /// Identify an existing disk buffer inside its most specific active grant.
    pub fn authorized_document_origin(
        &self,
        path: &Path,
    ) -> Result<Option<(String, String)>, String> {
        self.document_origin(path, false)
    }

    /// Reopening a closed tab can skip a missing or revoked target, but must
    /// retain the history entry when an authorized target has a transient I/O error.
    pub fn reopen_document_origin(&self, path: &Path) -> Result<Option<(String, String)>, String> {
        self.document_origin(path, true)
    }

    fn document_origin(
        &self,
        path: &Path,
        report_io: bool,
    ) -> Result<Option<(String, String)>, String> {
        let roots = self.roots.lock().map_err(|_| "目录状态不可用")?.clone();
        let mut candidates: Vec<_> = roots
            .iter()
            .filter_map(|(id, root)| {
                let relative = path.strip_prefix(root).ok()?;
                let parts = relative
                    .iter()
                    .map(|part| part.to_str())
                    .collect::<Option<Vec<_>>>()?;
                if parts.is_empty() {
                    return None;
                }
                Some((root, id, parts.join("/")))
            })
            .collect();
        candidates.sort_by(|(a, a_id, _), (b, b_id, _)| {
            b.components()
                .count()
                .cmp(&a.components().count())
                .then_with(|| a_id.cmp(b_id))
        });
        let mut failure = None;
        for (root, id, node) in candidates {
            match checked_path_io(root, &node).and_then(|resolved| {
                if resolved == path {
                    fs::metadata(&resolved).map(|meta| meta.is_file())
                } else {
                    Ok(false)
                }
            }) {
                Ok(true) => return Ok(Some((id.clone(), node))),
                Ok(false) => {}
                Err(error)
                    if report_io
                        && !matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound
                                | std::io::ErrorKind::NotADirectory
                                | std::io::ErrorKind::InvalidInput
                        ) =>
                {
                    failure.get_or_insert(error);
                }
                Err(_) => {}
            }
        }
        failure.map_or(Ok(None), |error| Err(error.to_string()))
    }

    pub fn release_window_watches(&self, window: &str) {
        self.watches.release_window(window);
    }

    /// Register bounded, already selected directories using the existing grant and window lifecycle.
    pub fn watch_granted_directories(
        &self,
        window: tauri::WebviewWindow,
        watch_id: String,
        root_id: String,
        grant: &Path,
        directories: Vec<PathBuf>,
    ) -> Result<(), String> {
        file_caller(&window)?;
        if directories.is_empty() || directories.len() > 48 {
            return Err("Invalid directory watch scope.".into());
        }
        for path in &directories {
            if !path.starts_with(grant)
                || !path.is_dir()
                || fs::canonicalize(path).ok().as_deref() != Some(path)
                || !crate::file_watch::native_watch_reliable(path)
            {
                return Err("This directory uses periodic checks.".into());
            }
        }
        let roots = self.roots.lock().map_err(|_| "目录状态不可用")?;
        if roots.get(&root_id).map(PathBuf::as_path) != Some(grant) {
            return Err("目录授权已撤销".into());
        }
        self.watches.subscribe_directories(
            window.clone(),
            watch_id.clone(),
            root_id,
            directories,
        )?;
        if window.get_webview_window(window.label()).is_none() || file_caller(&window).is_err() {
            self.watches.unsubscribe(window.label(), &watch_id);
            return Err("文件窗口已关闭".into());
        }
        Ok(())
    }

    /// Used by the editor only after resolving an exact file from its saved session.
    pub fn watch_open_file(
        &self,
        window: tauri::WebviewWindow,
        watch_id: String,
        path: PathBuf,
    ) -> Result<(), String> {
        file_caller(&window)?;
        let parent = path.parent().ok_or("文件没有可监听目录")?;
        if !path.is_absolute()
            || !parent.is_dir()
            || fs::canonicalize(parent).map_err(|error| error.to_string())? != parent
        {
            return Err("文件所在目录已变化".into());
        }
        if !crate::file_watch::native_watch_reliable(parent) {
            return Err("此文件系统使用定期检查".into());
        }
        self.watches.subscribe(window, watch_id, None, path, true)
    }

    fn root(&self, id: &str) -> Result<PathBuf, String> {
        self.roots
            .lock()
            .map_err(|_| "目录状态不可用")?
            .get(id)
            .cloned()
            .ok_or("目录授权已撤销".into())
    }
    fn revoke_root(&self, id: &str) -> Result<(), String> {
        let mut roots = self.roots.lock().map_err(|_| "目录状态不可用")?;
        let data: Vec<Grant> = roots
            .iter()
            .filter(|(key, _)| key.as_str() != id)
            .map(|(key, path)| Grant {
                id: key.clone(),
                path: path.clone(),
            })
            .collect();
        // Keep the in-memory grant on persistence failure; never revoke by path prefix.
        fs::write(
            self.grants_path.as_ref().ok_or("授权记录目录尚未初始化")?,
            serde_json::to_vec(&data).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        roots.remove(id);
        self.watches.release_root(id);
        Ok(())
    }
    fn save(&self, _app: &tauri::AppHandle) -> Result<(), String> {
        self.persist()
    }
    fn persist(&self) -> Result<(), String> {
        let roots = self.roots.lock().map_err(|_| "目录状态不可用")?;
        self.persist_roots(&roots)
    }
    fn persist_roots(&self, roots: &HashMap<String, PathBuf>) -> Result<(), String> {
        let data: Vec<Grant> = roots
            .iter()
            .map(|(id, path)| Grant {
                id: id.clone(),
                path: path.clone(),
            })
            .collect();
        fs::write(
            self.grants_path.as_ref().ok_or("授权记录目录尚未初始化")?,
            serde_json::to_vec(&data).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())
    }
}
#[tauri::command]
pub async fn local_files_choose(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<Root>, String> {
    file_caller(&window)?;
    let picker = app.dialog().file().set_parent(&window);
    let chosen = tauri::async_runtime::spawn_blocking(move || picker.blocking_pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    file_caller(&window)?;
    let path = fs::canonicalize(chosen.into_path().map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if !path.is_dir() {
        return Err("请选择目录".into());
    }
    let library = app.state::<LocalFiles>();
    let mut roots = library.roots.lock().map_err(|_| "目录状态不可用")?;
    let id = if let Some((id, _)) = roots.iter().find(|(_, root)| *root == &path) {
        id.clone()
    } else {
        let id = uuid::Uuid::new_v4().to_string();
        roots.insert(id.clone(), path.clone());
        if let Err(error) = library.persist_roots(&roots) {
            roots.remove(&id);
            return Err(error);
        }
        id
    };
    Ok(Some(Root {
        id,
        name: path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned(),
    }))
}
fn file_properties(root: &Path, node: &str) -> Result<(PathBuf, serde_json::Value), String> {
    let path = checked_path(root, node)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    let millis = |time: std::io::Result<std::time::SystemTime>| {
        time.ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
    };
    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::PermissionsExt;
        format!("{:o}", meta.permissions().mode() & 0o7777)
    };
    #[cfg(not(unix))]
    let permissions = if meta.permissions().readonly() {
        "只读".to_string()
    } else {
        "可写".to_string()
    };
    let details = serde_json::json!({ "path": path.to_string_lossy(), "size": meta.len(), "modifiedMs": millis(meta.modified()), "createdMs": millis(meta.created()), "accessedMs": millis(meta.accessed()), "readonly": meta.permissions().readonly(), "permissions": permissions, "directory": meta.is_dir(), "systemShown": false });
    Ok((path, details))
}
#[tauri::command]
pub async fn local_files_properties(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    system: bool,
) -> Result<serde_json::Value, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let roots = library.roots.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (path, mut details) = file_properties(&root, &node)?;
        if roots.lock().map_err(|_| "目录状态不可用")?.get(&root_id) != Some(&root)
            || checked_path(&root, &node)? != path
        {
            return Err("目录授权或文件已变化".into());
        }
        details["systemShown"] =
            serde_json::json!(system && super::external_open::properties(&path)?);
        Ok(details)
    })
    .await
    .map_err(|e| e.to_string())?
}
// A user-invoked OS handoff is deliberately separate from text reading and
// never changes file associations. The app path comes only from a native picker.
#[tauri::command]
pub async fn local_files_open_external(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    choose_application: bool,
) -> Result<bool, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let original = external_target(&root, &node)?;
    let application = if choose_application {
        let picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择用于打开文件的应用程序");
        #[cfg(target_os = "macos")]
        let picker = picker
            .set_directory("/Applications")
            .add_filter("应用程序", &["app"]);
        #[cfg(target_os = "windows")]
        let picker = picker.add_filter("应用程序", &["exe"]);
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let picker = picker
            .set_directory("/usr/share/applications")
            .add_filter("应用程序", &["desktop"]);
        let selected = tauri::async_runtime::spawn_blocking(move || picker.blocking_pick_file())
            .await
            .map_err(|e| e.to_string())?;
        let Some(selected) = selected else {
            return Ok(false);
        };
        Some(super::external_open::application(
            &selected.into_path().map_err(|e| e.to_string())?,
        )?)
    } else {
        None
    };
    // Recheck scope after the OS picker; a revoked/moved grant cannot launch.
    if library.root(&root_id)? != root || external_target(&root, &node)? != original {
        return Err("文件或目录授权已变化，请重新选择".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::external_open::launch(&original, application.as_deref())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(true)
}
fn external_target(root: &Path, node: &str) -> Result<PathBuf, String> {
    if node.is_empty() {
        return Err("请选择一个文件".into());
    }
    let path = checked_path(root, node)?;
    if !path.is_file() {
        return Err("打开方式仅用于普通文件".into());
    }
    Ok(path)
}
#[tauri::command]
pub fn local_files_roots(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
) -> Result<Vec<Root>, String> {
    file_caller(&window)?;
    Ok(library
        .roots
        .lock()
        .map_err(|_| "目录状态不可用")?
        .iter()
        .map(|(id, path)| Root {
            id: id.clone(),
            name: path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy()
                .into_owned(),
        })
        .collect())
}
#[tauri::command]
pub fn local_files_display_path(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<String, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    Ok(checked_path(&root, &node)?.to_string_lossy().into_owned())
}
#[tauri::command]
pub fn local_files_remove(
    _app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
) -> Result<(), String> {
    let _lease = mutation_caller(&window)?;
    library.revoke_root(&root_id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    root: Root,
    node_id: String,
}
fn valid_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty()
        || name.trim() != name
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '\0'])
    {
        return Err("名称不能为空，也不能包含路径分隔符".into());
    }
    Ok(())
}
// Never replace an entry created by another process between validation and rename.
fn move_exclusive(source: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let from = std::ffi::CString::new(source.as_os_str().as_bytes())
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
        let to = std::ffi::CString::new(target.as_os_str().as_bytes())
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
        #[cfg(target_os = "macos")]
        let result = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                from.as_ptr(),
                libc::AT_FDCWD,
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "当前平台不支持安全移动",
        ));
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if result != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
        let from: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            MoveFileExW(
                windows::core::PCWSTR(from.as_ptr()),
                windows::core::PCWSTR(to.as_ptr()),
                MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|e| std::io::Error::from_raw_os_error(e.code().0 & 0xffff))?;
    }
    Ok(())
}
fn create_entry(root: &Path, parent: &str, name: &str, directory: bool) -> Result<String, String> {
    valid_name(name)?;
    let parent_path = checked_path(root, parent)?;
    if !parent_path.is_dir() {
        return Err("目标不是目录".into());
    }
    let target = parent_path.join(name);
    if directory {
        fs::create_dir(&target).map_err(|e| e.to_string())?;
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| e.to_string())?
            .sync_all()
            .map_err(|e| e.to_string())?;
    }
    Ok(if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    })
}
#[tauri::command]
pub async fn local_files_create(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    parent: String,
    name: String,
    directory: bool,
) -> Result<String, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    valid_name(&name)?;
    let _lease = scoped_caller(
        &window,
        true,
        vec![checked_path(&root, &parent)?.join(&name)],
    )?;
    let grants = library.roots.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = _lease;
        let grants = grants.lock().map_err(|_| "目录状态不可用")?;
        if grants.get(&root_id) != Some(&root) {
            return Err("目录授权已变化".into());
        }
        create_entry(&root, &parent, &name, directory)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn move_entry(root: &Path, node: &str, parent: &str, name: &str) -> Result<String, String> {
    if node.is_empty() {
        return Err("不能移动授权根目录".into());
    }
    valid_name(name)?;
    let source = checked_path(root, node)?;
    let destination = checked_path(root, parent)?;
    if !destination.is_dir() || destination.starts_with(&source) {
        return Err("不能移动到自身或其子目录".into());
    }
    let target = destination.join(name);
    // A case-insensitive volume may already resolve the new spelling to the
    // source. Let the exclusive rename distinguish that from another entry.
    let case_only = source != target
        && source.parent() == Some(destination.as_path())
        && source
            .file_name()
            .and_then(|part| part.to_str())
            .is_some_and(|part| part.to_lowercase() == name.to_lowercase());
    if !case_only && fs::symlink_metadata(&target).is_ok() {
        return Err("目标名称已存在，未覆盖".into());
    }
    move_exclusive(&source, &target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "目标名称已存在，未覆盖".into()
        } else {
            error.to_string()
        }
    })?;
    Ok(if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    })
}
// Copy into an operation-owned staging directory. The final exclusive rename
// never replaces an existing destination, even when another process creates it.
#[cfg(test)]
fn copy_tree(
    source: &Path,
    target: &Path,
    depth: usize,
    remaining: &mut usize,
) -> Result<(), String> {
    copy_tree_reporting(source, target, depth, remaining, &mut |_, _| {})
}
fn copy_tree_reporting(
    source: &Path,
    target: &Path,
    depth: usize,
    remaining: &mut usize,
    report: &mut impl FnMut(&Path, Option<u64>),
) -> Result<(), String> {
    if depth > 64 || *remaining == 0 {
        return Err("复制超过目录深度或 10000 项预算".into());
    }
    *remaining -= 1;
    report(source, None);
    let meta = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if is_link(&meta) {
        return Err("不复制符号链接或重解析点".into());
    }
    if meta.is_dir() {
        super::local_file_transfer::create_private_directory(target).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_tree_reporting(
                &entry.path(),
                &target.join(entry.file_name()),
                depth + 1,
                remaining,
                report,
            )?;
        }
        fs::set_permissions(target, meta.permissions()).map_err(|e| e.to_string())?;
        super::local_file_transfer::sync_directory(target)?;
    } else if meta.is_file() {
        // Keep platform copy semantics (including Windows named streams),
        // rather than replacing the existing native copy with a text buffer.
        let copied = fs::copy(source, target).map_err(|e| e.to_string())?;
        if copied != meta.len() {
            return Err("复制期间源文件长度发生变化".into());
        }
        super::local_file_transfer::sync_copied_file(target, meta.permissions())?;
        let after = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
        if is_link(&after)
            || meta.len() != after.len()
            || meta.modified().ok() != after.modified().ok()
        {
            return Err("复制期间源文件发生变化，请刷新后重试".into());
        }
        report(source, Some(copied));
    } else {
        return Err("不复制设备、管道或其它特殊文件".into());
    }
    Ok(())
}
#[cfg(test)]
fn transfer_entry(
    source_root: &Path,
    node: &str,
    target_root: &Path,
    parent: &str,
    name: &str,
    moving: bool,
) -> Result<String, String> {
    guarded_transfer_entry(source_root, node, target_root, parent, name, moving, || {
        Ok(())
    })
}
#[cfg(test)]
fn guarded_transfer_entry(
    source_root: &Path,
    node: &str,
    target_root: &Path,
    parent: &str,
    name: &str,
    moving: bool,
    access: impl Fn() -> Result<(), String>,
) -> Result<String, String> {
    guarded_transfer_entry_reporting(
        source_root,
        node,
        target_root,
        parent,
        name,
        moving,
        access,
        &mut |_, _| {},
    )
}
#[allow(clippy::too_many_arguments)]
fn guarded_transfer_entry_reporting(
    source_root: &Path,
    node: &str,
    target_root: &Path,
    parent: &str,
    name: &str,
    moving: bool,
    access: impl Fn() -> Result<(), String>,
    report: &mut impl FnMut(&Path, Option<u64>),
) -> Result<String, String> {
    access()?;
    if node.is_empty() {
        return Err("不能传输授权根目录".into());
    }
    valid_name(name)?;
    let source = checked_path(source_root, node)?;
    let destination = checked_path(target_root, parent)?;
    if !destination.is_dir() || destination.starts_with(&source) {
        return Err("目标不是目录，或位于源目录内".into());
    }
    let target = destination.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err("TARGET_EXISTS: 目标名称已存在，未覆盖".into());
    }
    if moving {
        super::local_file_transfer::move_with_fallback(
            &source,
            &target,
            || {
                access()?;
                if checked_path(source_root, node)? != source
                    || checked_path(target_root, parent)? != destination
                {
                    return Err("移动期间授权路径发生变化".into());
                }
                Ok(())
            },
            move_exclusive,
            |from, to| copy_tree_reporting(from, to, 0, &mut 10000, report),
            |path| {
                super::local_file_transfer::recycle_verified_source(path)
                    .map_err(|e| format!("移入系统回收站失败（不执行永久删除）：{e}"))
            },
        )?;
    } else {
        let staging = destination.join(format!(".nine-rings-copy-{}", uuid::Uuid::new_v4()));
        super::local_file_transfer::create_private_directory(&staging)
            .map_err(|e| e.to_string())?;
        let item = staging.join("item");
        let result = copy_tree_reporting(&source, &item, 0, &mut 10000, report).and_then(|()| {
            access()?;
            if checked_path(source_root, node)? != source
                || checked_path(target_root, parent)? != destination
            {
                return Err("复制期间授权路径发生变化，未发布目标".into());
            }
            if fs::symlink_metadata(&target).is_ok() {
                return Err("TARGET_EXISTS: 目标名称已存在，未覆盖".into());
            }
            move_exclusive(&item, &target).map_err(|e| e.to_string())
        });
        // Only our newly-created staging directory is ever permanently removed.
        let cleanup = fs::remove_dir_all(&staging);
        result?;
        cleanup.map_err(|e| format!("复制已完成，但临时目录清理失败：{e}"))?;
    }
    Ok(if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    })
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    current: String,
    processed_bytes: u64,
    processed_files: u64,
    elapsed_ms: u64,
    phase: &'static str,
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum TransferResult {
    Legacy(String),
    WithProgress {
        node: String,
        progress: TransferProgress,
    },
}
// Keep the scoped IPC fields flat, matching move/create; two are injected context.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn local_files_transfer(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    target_root_id: String,
    parent: String,
    name: String,
    moving: bool,
    on_progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<TransferResult, String> {
    let on_progress: Option<tauri::ipc::Channel<TransferProgress>> =
        on_progress.map(|id| id.channel_on(window.as_ref().clone()));
    // Own the optional channel before fallible validation so errors also drop it.
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let target_root = library.root(&target_root_id)?;
    valid_name(&name)?;
    let _lease = scoped_caller(
        &window,
        true,
        vec![
            checked_path(&root, &node)?,
            checked_path(&target_root, &parent)?.join(&name),
        ],
    )?;
    let grants = library.roots.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = _lease;
        // Do not hold the global grant mutex over long copies/hashes: other
        // directories must remain browsable while a confirmed job executes.
        let started = std::time::Instant::now();
        let mut last = None;
        let mut progress = TransferProgress {
            current: node.clone(),
            processed_bytes: 0,
            processed_files: 0,
            elapsed_ms: 0,
            phase: "copying",
        };
        let result = guarded_transfer_entry_reporting(
            &root,
            &node,
            &target_root,
            &parent,
            &name,
            moving,
            || {
                let grants = grants.lock().map_err(|_| "目录状态不可用")?;
                if grants.get(&root_id) != Some(&root)
                    || grants.get(&target_root_id) != Some(&target_root)
                {
                    return Err("目录授权已变化".into());
                }
                Ok(())
            },
            &mut |path, bytes| {
                progress.current = path
                    .strip_prefix(&root)
                    .map(|relative| relative.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| node.clone());
                if let Some(bytes) = bytes {
                    progress.processed_bytes = progress.processed_bytes.saturating_add(bytes);
                    progress.processed_files += 1;
                }
                if last.is_none_or(|at: std::time::Instant| at.elapsed().as_millis() >= 100) {
                    progress.elapsed_ms =
                        started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    let authorized = grants
                        .lock()
                        .map(|values| {
                            values.get(&root_id) == Some(&root)
                                && values.get(&target_root_id) == Some(&target_root)
                        })
                        .unwrap_or(false);
                    if authorized {
                        if let Some(channel) = &on_progress {
                            let _ = channel.send(progress.clone());
                        }
                    }
                    last = Some(std::time::Instant::now());
                }
            },
        );
        progress.phase = if result.is_ok() {
            "confirming"
        } else {
            "failed"
        };
        progress.elapsed_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        let authorized = grants
            .lock()
            .map(|values| {
                values.get(&root_id) == Some(&root)
                    && values.get(&target_root_id) == Some(&target_root)
            })
            .unwrap_or(false);
        if authorized {
            if let Some(channel) = &on_progress {
                let _ = channel.send(progress.clone());
            }
        }
        // Return the final counters as well: channel delivery can lag behind
        // invoke completion, and the frontend stops accepting late messages.
        result.map(|node| {
            if on_progress.is_some() && authorized {
                TransferResult::WithProgress { node, progress }
            } else {
                TransferResult::Legacy(node)
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn local_files_move(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    parent: String,
    name: String,
) -> Result<String, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    valid_name(&name)?;
    let _lease = scoped_caller(
        &window,
        true,
        vec![
            checked_path(&root, &node)?,
            checked_path(&root, &parent)?.join(&name),
        ],
    )?;
    let grants = library.roots.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = _lease;
        let grants = grants.lock().map_err(|_| "目录状态不可用")?;
        if grants.get(&root_id) != Some(&root) {
            return Err("目录授权已变化".into());
        }
        move_entry(&root, &node, &parent, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn local_files_trash(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<(), String> {
    file_caller(&window)?;
    if node.is_empty() {
        return Err("不能删除授权根目录；可撤销其授权".into());
    }
    let root = library.root(&root_id)?;
    let _lease = scoped_caller(&window, true, vec![checked_path(&root, &node)?])?;
    let grants = library.roots.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = _lease;
        let grants = grants.lock().map_err(|_| "目录状态不可用")?;
        if grants.get(&root_id) != Some(&root) {
            return Err("目录授权已变化".into());
        }
        let target = checked_path(&root, &node)?;
        trash::delete(target).map_err(|e| format!("移入系统回收站失败（未执行永久删除）：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn local_files_rename(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    name: String,
) -> Result<RenameResult, String> {
    let _lease = mutation_caller(&window)?;
    if name.trim().is_empty()
        || name.trim() != name
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '\0'])
    {
        return Err("名称不能为空，也不能包含路径分隔符".into());
    }
    let root = library.root(&root_id)?;
    let source = checked_path(&root, &node)?;
    let parent = source.parent().ok_or("不能重命名文件系统根目录")?;
    let target = parent.join(&name);
    if target.exists() {
        return Err("同名文件或目录已存在".into());
    }
    move_exclusive(&source, &target).map_err(|e| e.to_string())?;
    let updated_root = if node.is_empty() {
        target.clone()
    } else {
        root.clone()
    };
    library
        .roots
        .lock()
        .map_err(|_| "目录状态不可用")?
        .insert(root_id.clone(), updated_root.clone());
    if let Err(error) = library.save(&app) {
        if move_exclusive(&target, &source).is_ok() {
            library
                .roots
                .lock()
                .map_err(|_| "目录状态不可用")?
                .insert(root_id.clone(), root.clone());
        }
        return Err(error);
    }
    Ok(RenameResult {
        root: Root {
            id: root_id,
            name: updated_root
                .file_name()
                .unwrap_or(updated_root.as_os_str())
                .to_string_lossy()
                .into_owned(),
        },
        node_id: if node.is_empty() {
            String::new()
        } else {
            let parent = node.rsplit_once('/').map(|(parent, _)| parent);
            match parent {
                Some(parent) => format!("{parent}/{name}"),
                None => name,
            }
        },
    })
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum FileSort {
    #[default]
    Name,
    NameDesc,
    Type,
    TypeDesc,
    Size,
    SizeDesc,
    Modified,
    ModifiedDesc,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum FileNameMatch {
    #[default]
    Contains,
    Exact,
    Prefix,
    Suffix,
    Glob,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum FileEntryType {
    #[default]
    All,
    File,
    Directory,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct FileListFilter {
    match_case: bool,
    name_match: FileNameMatch,
    entry_type: FileEntryType,
    extensions: Vec<String>,
    min_bytes: Option<u64>,
    max_bytes: Option<u64>,
    modified_from: Option<i64>,
    modified_before: Option<i64>,
}

fn file_name_glob(name: &str, pattern: &[char]) -> bool {
    let letters: Vec<_> = name.chars().collect();
    let (mut at, mut part, mut restart) = (0, 0, 0);
    let mut star = None;
    while at < letters.len() {
        match pattern.get(part) {
            Some('*') => {
                star = Some(part);
                part += 1;
                restart = at;
            }
            Some(c) if *c == '?' || *c == letters[at] => {
                part += 1;
                at += 1;
            }
            _ => match star {
                Some(previous) => {
                    part = previous + 1;
                    restart += 1;
                    at = restart;
                }
                None => return false,
            },
        }
    }
    pattern[part..].iter().all(|token| *token == '*')
}

impl FileListFilter {
    fn matches(&self, item: &Node, query: &str, glob: &[char], filter_directories: bool) -> bool {
        if (self.entry_type == FileEntryType::File && item.directory)
            || (self.entry_type == FileEntryType::Directory && !item.directory)
        {
            return false;
        }
        if !query.is_empty()
            && (!item.directory
                || filter_directories
                || self.entry_type == FileEntryType::Directory)
        {
            let name = if self.match_case {
                std::borrow::Cow::Borrowed(item.name.as_str())
            } else {
                std::borrow::Cow::Owned(item.name.to_lowercase())
            };
            let matches = match self.name_match {
                FileNameMatch::Contains => name.contains(query),
                FileNameMatch::Exact => name == query,
                FileNameMatch::Prefix => name.starts_with(query),
                FileNameMatch::Suffix => name.ends_with(query),
                FileNameMatch::Glob => file_name_glob(&name, glob),
            };
            if !matches {
                return false;
            }
        }
        if item.directory {
            return true;
        }
        if !self.extensions.is_empty() {
            let name = item.name.to_lowercase();
            if !self.extensions.iter().any(|extension| {
                name.strip_suffix(extension)
                    .and_then(|stem| stem.strip_suffix('.'))
                    .is_some_and(|stem| !stem.is_empty())
            }) {
                return false;
            }
        }
        self.min_bytes.is_none_or(|min| item.size >= min)
            && self.max_bytes.is_none_or(|max| item.size <= max)
            && self.modified_from.is_none_or(|from| {
                item.modified_ms != 0 && item.modified_ms as i128 >= i128::from(from)
            })
            && self.modified_before.is_none_or(|before| {
                item.modified_ms != 0 && (item.modified_ms as i128) < i128::from(before)
            })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ListOptions {
    sort: FileSort,
    show_hidden: bool,
    query: String,
    include_links: bool,
    filter_directories: bool,
    filter: FileListFilter,
}
impl Default for ListOptions {
    fn default() -> Self {
        Self {
            sort: FileSort::Name,
            show_hidden: true,
            query: String::new(),
            include_links: false,
            filter_directories: false,
            filter: FileListFilter::default(),
        }
    }
}
fn list_with_options(
    root: &Path,
    node: &str,
    offset: usize,
    options: &ListOptions,
) -> Result<Page, String> {
    if options.query.len() > 1024 {
        return Err("文件名过滤条件过长".into());
    }
    let query = if options.filter.match_case {
        options.query.trim().to_owned()
    } else {
        options.query.trim().to_lowercase()
    };
    let glob = if matches!(options.filter.name_match, FileNameMatch::Glob) {
        query.chars().collect()
    } else {
        Vec::new()
    };
    let path = checked_path(root, node)?;
    let mut nodes = Vec::new();
    for (count, item) in fs::read_dir(path).map_err(|e| e.to_string())?.enumerate() {
        if count >= 10000 {
            return Err("单目录超过 10000 项，请选择更具体的目录".into());
        }
        let item = item.map_err(|e| e.to_string())?;
        let meta = match fs::symlink_metadata(item.path()) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        };
        let link = is_link(&meta);
        if if link {
            !options.include_links
        } else {
            !meta.is_dir() && !meta.is_file()
        } {
            continue;
        }
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name.contains(['\\', ':', '\0']) {
            continue;
        }
        let hidden = name.starts_with('.');
        #[cfg(windows)]
        let hidden = {
            use std::os::windows::fs::MetadataExt;
            hidden || meta.file_attributes() & 0x2 != 0
        };
        if !options.show_hidden && hidden {
            continue;
        }
        let id = if node.is_empty() {
            name.clone()
        } else {
            format!("{node}/{name}")
        };
        let item = local_node(id, name, &meta, link.then_some(FileLink::Unsupported));
        if options
            .filter
            .matches(&item, &query, &glob, options.filter_directories)
        {
            nodes.push(item);
        }
    }
    nodes.sort_by(|a, b| {
        let extension = |item: &Node| {
            item.name
                .rsplit_once('.')
                .filter(|(stem, _)| !stem.is_empty())
                .map(|(_, ext)| ext.to_lowercase())
                .unwrap_or_default()
        };
        b.directory
            .cmp(&a.directory)
            .then_with(|| {
                if matches!(options.sort, FileSort::Type | FileSort::TypeDesc) && !a.directory {
                    if matches!(options.sort, FileSort::TypeDesc) {
                        extension(b).cmp(&extension(a))
                    } else {
                        extension(a).cmp(&extension(b))
                    }
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .then_with(|| {
                if a.directory {
                    return std::cmp::Ordering::Equal;
                }
                match options.sort {
                    FileSort::Size => a.size.cmp(&b.size),
                    FileSort::SizeDesc => b.size.cmp(&a.size),
                    FileSort::Modified => a.modified_ms.cmp(&b.modified_ms),
                    FileSort::ModifiedDesc => b.modified_ms.cmp(&a.modified_ms),
                    _ => std::cmp::Ordering::Equal,
                }
            })
            .then_with(|| {
                if matches!(options.sort, FileSort::NameDesc) {
                    compare_file_names(&b.name, &a.name)
                } else {
                    compare_file_names(&a.name, &b.name)
                }
            })
    });
    let next = if offset.saturating_add(200) < nodes.len() {
        Some(offset + 200)
    } else {
        None
    };
    Ok(Page {
        nodes: nodes
            .into_iter()
            .skip(offset)
            .take(200)
            .map(|mut entry| {
                if entry.link.is_some() {
                    entry.link = Some(
                        resolve_file_link(root, &entry.id)
                            .map_or_else(|error| error, |_| FileLink::File),
                    );
                }
                entry
            })
            .collect(),
        next,
    })
}

/// Name order used by the file list and the editor's directory-based tab insertion.
pub fn compare_file_names(left: &str, right: &str) -> std::cmp::Ordering {
    left.cmp(right)
}
#[cfg(test)]
fn list(root: &Path, node: &str, offset: usize) -> Result<Page, String> {
    list_with_options(root, node, offset, &ListOptions::default())
}
/// Subscribe to an authorized directory or an exact file in that directory.
#[tauri::command]
pub async fn local_files_watch(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
    file: bool,
    watch_id: String,
) -> Result<(), String> {
    file_caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let library = window.state::<LocalFiles>();
        let root = library.root(&root_id)?;
        let path = checked_path(&root, &node)?;
        let directory = if file {
            if !path.is_file() {
                return Err("监听目标类型不匹配".into());
            }
            path.parent().ok_or("文件没有可监听目录")?
        } else {
            path.as_path()
        };
        if !directory.is_dir() {
            return Err("监听目标类型不匹配".into());
        }
        if !crate::file_watch::native_watch_reliable(directory) {
            return Err("此文件系统使用定期检查".into());
        }
        let roots = library.roots.lock().map_err(|_| "目录状态不可用")?;
        if roots.get(&root_id) != Some(&root) {
            return Err("目录授权已撤销".into());
        }
        file_caller(&window)?;
        library
            .watches
            .subscribe(window.clone(), watch_id, Some((root_id, &root)), path, file)?;
        if window.get_webview_window(window.label()).is_none() || file_caller(&window).is_err() {
            library.release_window_watches(window.label());
            return Err("文件窗口已关闭".into());
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn local_files_unwatch(window: tauri::WebviewWindow, watch_id: String) {
    window
        .state::<LocalFiles>()
        .watches
        .unsubscribe(window.label(), &watch_id);
}

#[tauri::command]
pub async fn local_files_list(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    offset: usize,
    options: Option<ListOptions>,
) -> Result<Page, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let page = tauri::async_runtime::spawn_blocking(move || {
        list_with_options(&root, &node, offset, &options.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())??;
    library.root(&root_id)?;
    Ok(page)
}
fn read(root: &Path, node: &str) -> Result<Snapshot, String> {
    if node.is_empty() {
        return Err("请选择文件".into());
    }
    let path = checked_path(root, node)?;
    let file = open_save_source(&path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || is_link(&meta) || meta.len() > MAX_BYTES {
        return Err("只读源码入口最多打开 4 MiB 普通文件".into());
    }
    let mut bytes = Vec::new();
    let version_hint = file_version_hint(&meta, Some(&file));
    (&file)
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("文件超过 4 MiB".into());
    }
    let opened = file.metadata().map_err(|error| error.to_string())?;
    let current = checked_path(root, node)?;
    let on_disk = fs::symlink_metadata(&current).map_err(|error| error.to_string())?;
    if path != current
        || bytes.len() as u64 != meta.len()
        || !same_digest_identity(&meta, &opened)
        || !same_digest_identity(&meta, &on_disk)
        || file_version_hint(&opened, Some(&file)) != version_hint
        || !matches_file_version_hint(&version_hint, &stat_version_hint(&current, &on_disk))
    {
        return Err("读取期间磁盘文件已变化，请重试".into());
    }
    let mut snapshot = snapshot_from_bytes(&bytes, modified_millis(&meta))?;
    snapshot.version_hint = version_hint;
    Ok(snapshot)
}

fn modified_millis(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_millis())
}

fn file_version_hint(_meta: &fs::Metadata, _file: Option<&fs::File>) -> FileVersionHint {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        FileVersionHint {
            file_identity: Some(format!("{:x}:{:x}", _meta.dev(), _meta.ino())),
            change_stamp: Some(format!("{}:{}", _meta.ctime(), _meta.ctime_nsec())),
        }
    }
    #[cfg(windows)]
    {
        let identity = _file
            .and_then(|file| windows_file_info(file).ok())
            .map(|info| {
                format!(
                    "{:x}:{:08x}{:08x}",
                    info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
                )
            });
        FileVersionHint {
            file_identity: identity,
            change_stamp: None,
        }
    }
    #[cfg(not(any(unix, windows)))]
    FileVersionHint::default()
}

fn stat_version_hint(_path: &Path, meta: &fs::Metadata) -> FileVersionHint {
    #[cfg(windows)]
    {
        let file = open_windows_metadata(_path).ok();
        return file_version_hint(meta, file.as_ref());
    }
    #[cfg(not(windows))]
    file_version_hint(meta, None)
}

fn matches_file_version_hint(left: &FileVersionHint, right: &FileVersionHint) -> bool {
    let matches = |a: &Option<String>, b: &Option<String>| a.is_none() || b.is_none() || a == b;
    matches(&left.file_identity, &right.file_identity)
        && matches(&left.change_stamp, &right.change_stamp)
}

fn snapshot_from_bytes(bytes: &[u8], modified_ms: u128) -> Result<Snapshot, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "仅支持 UTF-8 文本文件")?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\x0b' | '\x0c'))
    {
        return Err("这是二进制或不支持的文本文件".into());
    }
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let content = if bom { &bytes[3..] } else { bytes };
    let decoded = std::str::from_utf8(content).map_err(|_| "仅支持 UTF-8 文本文件")?;
    let without_crlf = decoded.replace("\r\n", "");
    let kinds = usize::from(decoded.contains("\r\n"))
        + usize::from(without_crlf.contains('\n'))
        + usize::from(without_crlf.contains('\r'));
    let line_ending = if kinds > 1 {
        "mixed"
    } else if decoded.contains("\r\n") {
        "crlf"
    } else if decoded.contains('\r') {
        "cr"
    } else {
        "lf"
    };
    let source = decoded.replace("\r\n", "\n").replace('\r', "\n");
    Ok(Snapshot {
        source,
        revision: format!("{:x}", Sha256::digest(bytes)),
        bom,
        line_ending: line_ending.into(),
        modified_ms,
        size: bytes.len() as u64,
        version_hint: FileVersionHint::default(),
    })
}
fn stat(root: &Path, node: &str) -> Result<Fingerprint, String> {
    let path = checked_path(root, node)?;
    let meta = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    if !meta.is_file() || is_link(&meta) {
        return Err("节点不是普通文件".into());
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    Ok(Fingerprint {
        modified_ms,
        size: meta.len(),
        version_hint: stat_version_hint(&path, &meta),
    })
}
#[tauri::command]
pub async fn local_files_stat(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<Fingerprint, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let result = tauri::async_runtime::spawn_blocking(move || stat(&root, &node))
        .await
        .map_err(|error| error.to_string())??;
    library.root(&root_id)?;
    Ok(result)
}
#[tauri::command]
pub async fn local_files_read(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
) -> Result<Snapshot, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || read(&root, &node))
        .await
        .map_err(|e| e.to_string())??;
    library.root(&root_id)?;
    Ok(bytes)
}

fn save_digest(path: &Path) -> Result<String, String> {
    save_digest_with_limit(path, MAX_BYTES)
}

fn open_save_source(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    options.open(path)
}

fn save_digest_with_limit(path: &Path, limit: u64) -> Result<String, String> {
    let before = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !before.is_file() || is_link(&before) || before.len() > limit {
        return Err(format!(
            "磁盘文件已变化，或超过 {} MiB 保存核验上限",
            limit / (1024 * 1024)
        ));
    }
    let file = open_save_source(path).map_err(|error| error.to_string())?;
    if !same_digest_identity(
        &before,
        &file.metadata().map_err(|error| error.to_string())?,
    ) {
        return Err("检查期间文件已变化".into());
    }
    let digest = digest_stream(file, before.len())?;
    if !same_digest_identity(
        &before,
        &fs::symlink_metadata(path).map_err(|error| error.to_string())?,
    ) {
        return Err("检查期间文件已变化".into());
    }
    Ok(digest)
}

fn apply_save_permissions(file: &fs::File, permissions: &fs::Permissions) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(permissions.mode() & 0o777))
    }
    #[cfg(not(unix))]
    file.set_permissions(permissions.clone())
}

#[cfg(target_os = "windows")]
fn open_windows_metadata(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags((FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL).0)
        .open(path)
}

#[cfg(target_os = "windows")]
fn windows_file_info(
    file: &fs::File,
) -> Result<windows::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|error| error.to_string())?;
    Ok(info)
}

/// Only multi-linked regular files need a second comparison beyond their
/// resolved paths. Looking up identity does not read file contents.
pub(crate) fn hard_link_identity(path: &Path) -> Option<(u64, u64)> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || is_link(&metadata) {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (metadata.nlink() > 1).then(|| (metadata.dev(), metadata.ino()))
    }
    #[cfg(target_os = "windows")]
    {
        let file = open_windows_metadata(path).ok()?;
        let opened = file.metadata().ok()?;
        if !opened.is_file() || is_link(&opened) {
            return None;
        }
        let info = windows_file_info(&file).ok()?;
        (info.nNumberOfLinks > 1).then(|| {
            (
                u64::from(info.dwVolumeSerialNumber),
                u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow),
            )
        })
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    None
}

/// Atomic replacement publishes a new inode or file index. An existing
/// second name would continue referring to the displaced file.
fn require_single_save_link(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    let links = {
        use std::os::unix::fs::MetadataExt;
        let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
        if !metadata.is_file() || is_link(&metadata) {
            return Err("保存目标已不是普通文件".into());
        }
        metadata.nlink()
    };
    #[cfg(target_os = "windows")]
    let links = {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
            .map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() || is_link(&metadata) {
            return Err("保存目标已不是普通文件".into());
        }
        windows_file_info(&file)?.nNumberOfLinks
    };
    #[cfg(not(any(unix, target_os = "windows")))]
    let links = {
        let _ = path;
        0
    };

    match links {
        1 => Ok(()),
        0 => Err("无法确认保存目标的硬链接数量，请另存为副本".into()),
        _ => Err("此文件有多个硬链接。覆盖会使其它名称继续指向旧内容，请另存为新文件".into()),
    }
}

#[cfg(target_os = "windows")]
fn replace_save_with_backup(temp: &Path, target: &Path, previous: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{ReplaceFileW, REPLACE_FILE_FLAGS},
    };
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let (temp, target, previous) = (wide(temp), wide(target), wide(previous));
    unsafe {
        ReplaceFileW(
            PCWSTR(target.as_ptr()),
            PCWSTR(temp.as_ptr()),
            PCWSTR(previous.as_ptr()),
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    }
    .map_err(|error| error.to_string())
}

/// The file displaced by publication supplies the final revision evidence. A
/// racing external write remains recoverable even if it was too late to veto.
fn publish_save(
    temp: &Path,
    target: &Path,
    expected: &str,
    metadata: &SaveMetadata,
    incoming: &str,
    limit: u64,
    before_exchange: impl FnOnce(),
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let previous = temp.with_extension("previous");
    #[cfg(not(target_os = "windows"))]
    let previous = temp.to_owned();

    before_exchange();
    require_single_save_link(target)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    replacement::exchange_save(temp, target)?;
    #[cfg(target_os = "windows")]
    if let Err(error) = replace_save_with_backup(temp, target, &previous) {
        // Windows can move the old file to its backup before returning a
        // failure. Preserve both names in that case.
        if !matches!(fs::symlink_metadata(&previous), Err(ref error) if error.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(format!(
                "SAVE_PUBLISHED: 保存状态需要核对（{error}）。原文件备份 {}，待保存内容 {}",
                previous.display(),
                temp.display()
            ));
        }
        return Err(error);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    return Err("当前系统不支持可恢复的文件覆盖，请另存为副本。".into());

    let pending = |detail: &str| {
        format!(
            "SAVE_PUBLISHED: {detail}。请核对当前文件和保存前的内容 {}",
            previous.display()
        )
    };
    let parent = target.parent().ok_or_else(|| pending("无法核对保存目录"))?;
    save_io::sync_publication(parent).map_err(|error| pending(&error))?;
    require_single_save_link(&previous).map_err(|error| pending(&error))?;
    if SaveMetadata::read(&previous).as_ref() != Ok(metadata)
        || !metadata.matches_published(target)
        || save_digest_with_limit(&previous, limit).as_deref() != Ok(expected)
        || save_digest_with_limit(target, limit).as_deref() != Ok(incoming)
    {
        return Err(pending("保存时检测到外部文件变化，已保留保存前的内容"));
    }
    // Successful editing keeps the existing no-backup UX. A failed cleanup
    // leaves a harmless recovery copy rather than making a confirmed write retryable.
    let _ = fs::remove_file(previous);
    Ok(())
}

fn write(
    root: &Path,
    node: &str,
    source: &str,
    expected_revision: &str,
    bom: bool,
    line_ending: &str,
    authorization: (Arc<Mutex<HashMap<String, PathBuf>>>, String),
) -> Result<Snapshot, String> {
    let (roots, root_id) = authorization;
    if source.len() as u64 > MAX_BYTES {
        return Err("文件超过 4 MiB".into());
    }
    if source
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err("文本包含不支持的控制字符".into());
    }
    if line_ending == "mixed" {
        return Err("文件包含混合换行符；为避免静默改写格式，请使用另存为副本".into());
    }
    if !matches!(line_ending, "lf" | "crlf" | "cr") {
        return Err("换行格式无效".into());
    }
    let target = checked_path(root, node)?;
    require_single_save_link(&target)?;
    if save_digest(&target)? != expected_revision {
        return Err("STALE_REVISION: 磁盘文件已被外部修改".into());
    }
    let target_metadata = SaveMetadata::read(&target)?;
    if target_metadata.permissions.readonly() {
        return Err("文件为只读权限，无法保存".into());
    }
    let normalized = source.replace("\r\n", "\n").replace('\r', "\n");
    let encoded = match line_ending {
        "crlf" => normalized.replace('\n', "\r\n"),
        "cr" => normalized.replace('\n', "\r"),
        _ => normalized,
    };
    let mut bytes = Vec::with_capacity(encoded.len() + usize::from(bom) * 3);
    if bom {
        bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
    }
    bytes.extend_from_slice(encoded.as_bytes());
    if bytes.len() as u64 > MAX_BYTES {
        return Err("按原换行格式编码后文件超过 4 MiB".into());
    }
    let parent = target.parent().ok_or("文件路径无效")?;
    let temp = parent.join(format!(".nr-save-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = save_io::open_staged(&temp, true).map_err(|error| error.to_string())?;
    let result: Result<(), String> = (|| {
        save_io::write_staged(&mut file, &bytes, Some((&target, &target_metadata)))?;
        // ReplaceFileW opens the staged file without sharing; release this handle.
        drop(file);
        // Revalidate the authorized root immediately before replacing the file.
        if checked_path(root, node)? != target {
            return Err("授权路径在保存期间发生变化".into());
        }
        if save_digest(&target)? != expected_revision {
            return Err("STALE_REVISION: 磁盘文件在保存期间被外部修改".into());
        }
        if SaveMetadata::read(&target)? != target_metadata {
            return Err("保存期间文件元数据发生变化，请核对后重试".into());
        }
        let grants = roots.lock().map_err(|_| "目录状态不可用")?;
        if grants.get(&root_id).map(PathBuf::as_path) != Some(root) {
            return Err("目录授权已撤销，未写入文件".into());
        }
        let incoming = format!("{:x}", Sha256::digest(&bytes));
        publish_save(
            &temp,
            &target,
            expected_revision,
            &target_metadata,
            &incoming,
            MAX_BYTES,
            || {},
        )?;
        drop(grants);
        Ok(())
    })();
    if matches!(result, Err(ref error) if !error.starts_with("SAVE_PUBLISHED:")) {
        let _ = fs::remove_file(&temp);
    }
    result?;
    let saved = read(root, node)?;
    if saved.revision != format!("{:x}", Sha256::digest(&bytes)) {
        return Err("STALE_REVISION: 保存完成后磁盘文件再次变化".into());
    }
    Ok(saved)
}

// Keep the established IPC fields flat; two arguments are injected Tauri context.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn local_files_write(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    source: String,
    expected_revision: String,
    bom: bool,
    line_ending: String,
) -> Result<Snapshot, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let _lease = scoped_caller(&window, false, vec![checked_path(&root, &node)?])?;
    let roots = library.roots.clone();
    let write_root_id = root_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _lease = _lease;
        write(
            &root,
            &node,
            &source,
            &expected_revision,
            bom,
            &line_ending,
            (roots, write_root_id),
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    library.root(&root_id)?;
    Ok(result)
}

fn read_asset_range(
    root: &Path,
    node: &str,
    offset: u64,
    length: Option<usize>,
) -> Result<Vec<u8>, String> {
    let path = checked_path(root, node)?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "svg"
            | "avif"
            | "bmp"
            | "ico"
            | "tif"
            | "tiff"
            | "heic"
            | "heif"
            | "pdf"
            | "epub"
            | "zip"
    ) {
        return Err("仅允许预览常见图片、PDF、EPUB 或 ZIP 文件".into());
    }
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let meta = file.metadata().map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Err("不是普通预览文件".into());
    }
    let limit_mib = match extension.as_str() {
        "pdf" => 250,
        "epub" => 100,
        "zip" => 32,
        _ => 0,
    };
    if limit_mib > 0 && meta.len() > limit_mib * 1024 * 1024 {
        return Err(format!(
            "{} 内置预览最多 {limit_mib} MiB",
            extension.to_ascii_uppercase()
        ));
    }
    if matches!(extension.as_str(), "pdf" | "epub")
        && length.is_none()
        && meta.len() > 32 * 1024 * 1024
    {
        return Err("大型阅读文件须分段读取".into());
    }
    if length.is_some_and(|length| length == 0 || length > 1024 * 1024) {
        return Err("预览读取分段无效".into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(length.map(|v| v as u64).unwrap_or(u64::MAX))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}
#[tauri::command]
pub async fn local_files_read_asset(
    window: tauri::WebviewWindow,
    library: State<'_, LocalFiles>,
    root_id: String,
    node: String,
    offset: Option<u64>,
    length: Option<usize>,
) -> Result<tauri::ipc::Response, String> {
    file_caller(&window)?;
    let root = library.root(&root_id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_asset_range(&root, &node, offset.unwrap_or(0), length)
    })
    .await
    .map_err(|error| error.to_string())??;
    library.root(&root_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn local_files_save_as(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    source: String,
    bom: bool,
    line_ending: String,
) -> Result<bool, String> {
    choose_save_file(app, window, name, source, bom, line_ending, |_| Ok(()))
        .await
        .map(|path| path.is_some())
}

#[tauri::command]
pub async fn local_files_save_extracted(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("单个解压文件最多 8 MiB".into());
    }
    choose_save_bytes_with_collision_policy(app, window, name, bytes, |_| Ok(()), false)
        .await
        .map(|path| path.is_some())
}

/// Reuse the explicit native save dialog without granting its parent directory.
/// The caller can reserve the selected file before the atomic write begins.
pub async fn choose_save_file(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    source: String,
    bom: bool,
    line_ending: String,
    before_write: impl Fn(&Path) -> Result<(), String> + Send + 'static,
) -> Result<Option<(PathBuf, Snapshot)>, String> {
    if source.len() as u64 > MAX_BYTES {
        return Err("文件超过 4 MiB".into());
    }
    if source
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\t'))
    {
        return Err("文本包含不支持的控制字符".into());
    }
    let eol = if matches!(line_ending.as_str(), "lf" | "crlf" | "cr") {
        line_ending
    } else {
        "lf".into()
    };
    let normalized = source.replace("\r\n", "\n").replace('\r', "\n");
    let text = match eol.as_str() {
        "crlf" => normalized.replace('\n', "\r\n"),
        "cr" => normalized.replace('\n', "\r"),
        _ => normalized,
    };
    let mut bytes = Vec::with_capacity(text.len() + usize::from(bom) * 3);
    if bom {
        bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
    }
    bytes.extend_from_slice(text.as_bytes());
    if bytes.len() as u64 > MAX_BYTES {
        return Err("另存后文件超过 4 MiB".into());
    }
    let mut snapshot = snapshot_from_bytes(&bytes, 0)?;
    Ok(choose_save_bytes(app, window, name, bytes, before_write)
        .await?
        .map(|(path, modified_ms)| {
            snapshot.modified_ms = modified_ms;
            (path, snapshot)
        }))
}

pub(crate) async fn choose_save_bytes(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    bytes: Vec<u8>,
    before_write: impl Fn(&Path) -> Result<(), String> + Send + 'static,
) -> Result<Option<(PathBuf, u128)>, String> {
    choose_save_bytes_with_collision_policy(app, window, name, bytes, before_write, true).await
}

async fn choose_save_bytes_with_collision_policy(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    bytes: Vec<u8>,
    before_write: impl Fn(&Path) -> Result<(), String> + Send + 'static,
    replace_existing: bool,
) -> Result<Option<(PathBuf, u128)>, String> {
    file_caller(&window)?;
    if name.is_empty() || name.len() > 255 || name.contains(['/', '\\', ':', '\0']) {
        return Err("文件名无效".into());
    }
    let dialog = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<(PathBuf, u128)>, String> {
        let Some(chosen) = dialog
            .dialog()
            .file()
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let selected = chosen.into_path().map_err(|error| error.to_string())?;
        let parent = fs::canonicalize(selected.parent().ok_or("保存路径无效")?)
            .map_err(|error| error.to_string())?;
        let target = parent.join(selected.file_name().ok_or("保存路径无效")?);
        let expected = save_as_revision(&target)?;
        if !replace_existing && expected.is_some() {
            return Err("解压目标已存在，请选择新文件名".into());
        }
        before_write(&target)?;
        let _lease = scoped_caller(&window, false, vec![target.clone()])?;
        let modified_ms = write_save_as(&target, &bytes, expected, || {})?;
        Ok(Some((target, modified_ms)))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn save_as_revision(target: &Path) -> Result<Option<(String, SaveMetadata)>, String> {
    let metadata = match fs::symlink_metadata(target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if is_link(&metadata) || !metadata.is_file() || metadata.permissions().readonly() {
        return Err("目标必须是可写的普通文件".into());
    }
    require_single_save_link(target)?;
    Ok(Some((
        save_digest_with_limit(target, MAX_DIGEST_BYTES)?,
        SaveMetadata::read(target)?,
    )))
}

fn write_save_as(
    target: &Path,
    bytes: &[u8],
    expected: Option<(String, SaveMetadata)>,
    before_publish: impl FnOnce(),
) -> Result<u128, String> {
    if expected.is_some() && bytes.len() as u64 > MAX_DIGEST_BYTES {
        return Err("覆盖核验最多支持 256 MiB 文件，请另选文件名".into());
    }
    let parent = target.parent().ok_or("保存路径无效")?;
    let temp = parent.join(format!(".nr-save-as-{}.tmp", uuid::Uuid::new_v4()));
    let mut file =
        save_io::open_staged(&temp, expected.is_some()).map_err(|error| error.to_string())?;
    let result: Result<u128, String> = (|| {
        save_io::write_staged(
            &mut file,
            bytes,
            expected.as_ref().map(|(_, metadata)| (target, metadata)),
        )?;
        let modified_ms = modified_millis(&file.metadata().map_err(|error| error.to_string())?);
        drop(file);
        before_publish();
        if let Some((revision, metadata)) = &expected {
            if save_as_revision(target)? != expected {
                return Err("保存目标已变化，请重新确认文件名".into());
            }
            let incoming = format!("{:x}", Sha256::digest(bytes));
            publish_save(
                &temp,
                target,
                revision,
                metadata,
                &incoming,
                MAX_DIGEST_BYTES,
                || {},
            )?;
        } else {
            move_exclusive(&temp, target).map_err(|error| error.to_string())?;
            save_io::sync_publication(parent).map_err(|error| {
                format!("SAVE_PUBLISHED: 文件已写入，但目录同步失败，请核对：{error}")
            })?;
        }
        Ok(modified_ms)
    })();
    if matches!(result, Err(ref error) if !error.starts_with("SAVE_PUBLISHED:")) {
        let _ = fs::remove_file(&temp);
    }
    result
}
/// Atomic publication of private application recovery records.
pub fn replace_recovery_file(temp: &Path, target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let from: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            MoveFileExW(
                windows::core::PCWSTR(from.as_ptr()),
                windows::core::PCWSTR(to.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|error| error.to_string())?;
    }
    #[cfg(not(windows))]
    fs::rename(temp, target).map_err(|error| error.to_string())?;
    Ok(())
}
/// Exact-file capabilities for an application-owned save receipt. These Rust
/// helpers do not expose a new path-based IPC or authorize directory browsing.
pub fn read_selected_file(path: &Path) -> Result<Snapshot, String> {
    let root = path.parent().ok_or("文件路径无效")?;
    let node = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名无效")?;
    read(root, node)
}
pub fn write_selected_file(
    path: &Path,
    source: &str,
    revision: &str,
    bom: bool,
    eol: &str,
) -> Result<Snapshot, String> {
    let root = path.parent().ok_or("文件路径无效")?;
    let node = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名无效")?;
    let id = "selected-file".to_owned();
    let roots = Arc::new(Mutex::new(HashMap::from([(id.clone(), root.to_owned())])));
    write(root, node, source, revision, bom, eol, (roots, id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listing_filters_directory_names_only_when_requested() {
        let fixture = TransferFixture::new();
        let root = fixture.0.join("dest");
        fs::create_dir(root.join("report-sub")).unwrap();
        fs::create_dir(root.join("other")).unwrap();
        fs::write(root.join("report.txt"), "").unwrap();
        fs::write(root.join("unrelated.txt"), "").unwrap();
        let mut options = ListOptions {
            query: " REPORT ".into(),
            ..ListOptions::default()
        };
        let names = |options: &ListOptions| {
            list_with_options(&root, "", 0, options)
                .unwrap()
                .nodes
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&options), ["other", "report-sub", "report.txt"]);
        options.filter_directories = true;
        assert_eq!(names(&options), ["report-sub", "report.txt"]);
    }

    #[test]
    fn listing_combines_glob_extensions_type_and_metadata() {
        let fixture = TransferFixture::new();
        let root = fixture.0.join("dest");
        fs::create_dir(root.join("directory")).unwrap();
        let allowed = root.join("报告😀.MD");
        fs::write(&allowed, "abc").unwrap();
        for (name, bytes) in [("报告a.md", "ab"), ("报告xy.md", "abc"), ("报告b.c", "abc")] {
            fs::write(root.join(name), bytes).unwrap();
        }
        let stamp = fs::metadata(&allowed)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let mut options: ListOptions = serde_json::from_value(serde_json::json!({
            "query": "报告?.*",
            "filter": {
                "nameMatch": "glob", "entryType": "file", "extensions": ["md", "txt"],
                "minBytes": 3, "maxBytes": 3, "modifiedFrom": stamp, "modifiedBefore": stamp + 1,
            },
        }))
        .unwrap();
        let names = |options: &ListOptions| {
            list_with_options(&root, "", 0, options)
                .unwrap()
                .nodes
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&options), ["报告😀.MD"]);
        options.filter.entry_type = FileEntryType::All;
        options.filter.modified_before = Some(stamp);
        assert_eq!(names(&options), ["directory"]);
    }

    #[cfg(unix)]
    #[test]
    fn visible_links_only_resolve_to_ordinary_files_in_the_grant() {
        use std::os::unix::fs::symlink;
        let fixture = TransferFixture::new();
        let root = fixture.0.join("dest");
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("target.md"), "document").unwrap();
        fs::write(fixture.0.join("outside.md"), "outside").unwrap();
        symlink("sub/../target.md", root.join("alias.md")).unwrap();
        symlink(root.join("target.md"), root.join("absolute.md")).unwrap();
        symlink("../outside.md", root.join("outside-link.md")).unwrap();
        symlink("missing.md", root.join("missing-link.md")).unwrap();
        symlink("sub", root.join("directory-link")).unwrap();
        symlink("alias.md", root.join("chain.md")).unwrap();
        symlink("loop.md", root.join("loop.md")).unwrap();
        symlink("directory-link/../target.md", root.join("indirect.md")).unwrap();
        assert!(list(&root, "", 0)
            .unwrap()
            .nodes
            .iter()
            .all(|entry| entry.link.is_none()));
        let options = ListOptions {
            include_links: true,
            ..ListOptions::default()
        };
        let page = list_with_options(&root, "", 0, &options).unwrap();
        let status = |name| {
            page.nodes
                .iter()
                .find(|entry| entry.name == name)
                .unwrap()
                .link
        };
        assert_eq!(status("alias.md"), Some(FileLink::File));
        assert_eq!(status("absolute.md"), Some(FileLink::File));
        assert_eq!(status("outside-link.md"), Some(FileLink::OutsideRoot));
        assert_eq!(status("missing-link.md"), Some(FileLink::Missing));
        assert_eq!(status("directory-link"), Some(FileLink::Directory));
        assert_eq!(status("chain.md"), Some(FileLink::Unsupported));
        assert_eq!(status("loop.md"), Some(FileLink::Unsupported));
        assert_eq!(status("indirect.md"), Some(FileLink::Unsupported));
        let (target, _) = resolve_file_link(&root, "alias.md").unwrap();
        assert_eq!(target, "target.md");
        assert_eq!(read(&root, &target).unwrap().source, "document");
        assert!(read(&root, "alias.md").is_err());
        assert!(move_entry(&root, "alias.md", "", "other.md").is_err());
        fs::remove_file(root.join("alias.md")).unwrap();
        symlink("../outside.md", root.join("alias.md")).unwrap();
        assert_eq!(
            resolve_file_link(&root, "alias.md").unwrap_err(),
            FileLink::OutsideRoot
        );
    }

    #[test]
    fn save_as_keeps_a_file_created_after_checking_the_destination() {
        let fixture = TransferFixture::new();
        let target = fixture.target();
        let expected = save_as_revision(&target).unwrap();
        assert!(expected.is_none());
        assert!(write_save_as(&target, b"my document", expected, || {
            fs::write(&target, "external document").unwrap();
        })
        .is_err());
        assert_eq!(fs::read(&target).unwrap(), b"external document");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    #[test]
    fn editor_save_and_save_as_preserve_hard_links_by_refusing_to_replace_them() {
        let fixture = TransferFixture::new();
        let target = fixture.target();
        let alias = fixture.source();
        fs::write(&target, "confirmed baseline").unwrap();
        let baseline = save_digest(&target).unwrap();
        let expected = save_as_revision(&target).unwrap();
        fs::hard_link(&target, &alias).unwrap();
        let grants = Arc::new(Mutex::new(HashMap::from([("r".into(), fixture.0.clone())])));

        assert!(write(
            &fixture.0,
            "dest/target",
            "new text",
            &baseline,
            false,
            "lf",
            (grants.clone(), "r".into())
        )
        .err()
        .unwrap()
        .contains("硬链接"));
        assert!(save_as_revision(&target).unwrap_err().contains("硬链接"));
        assert!(write_save_as(&target, b"replacement", expected, || {})
            .unwrap_err()
            .contains("硬链接"));
        assert_eq!(fs::read(&target).unwrap(), b"confirmed baseline");
        assert_eq!(fs::read(&alias).unwrap(), b"confirmed baseline");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);

        fs::remove_file(&alias).unwrap();
        write(
            &fixture.0,
            "dest/target",
            "new text",
            &baseline,
            false,
            "lf",
            (grants, "r".into()),
        )
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new text");
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    #[test]
    fn an_alias_created_at_the_publish_boundary_keeps_both_names_on_the_old_bytes() {
        let fixture = TransferFixture::new();
        let target = fixture.target();
        let staged = fixture.0.join("dest/staged");
        let alias = fixture.source();
        fs::write(&target, "original").unwrap();
        fs::write(&staged, "replacement").unwrap();
        let metadata = SaveMetadata::read(&target).unwrap();
        let baseline = save_digest(&target).unwrap();
        let incoming = save_digest(&staged).unwrap();
        let error = publish_save(
            &staged,
            &target,
            &baseline,
            &metadata,
            &incoming,
            MAX_BYTES,
            || {
                fs::hard_link(&target, &alias).unwrap();
            },
        )
        .unwrap_err();
        assert!(error.contains("硬链接"));
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(fs::read(&alias).unwrap(), b"original");
        assert_eq!(fs::read(&staged).unwrap(), b"replacement");
    }

    #[test]
    fn save_as_rechecks_existing_targets_and_returns_the_staged_version() {
        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, "confirmed baseline").unwrap();
        let expected = save_as_revision(&target).unwrap();
        assert!(write_save_as(&target, b"my document", expected, || {
            fs::write(&target, "external edit").unwrap();
        })
        .is_err());
        assert_eq!(fs::read(&target).unwrap(), b"external edit");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);

        let bytes = b"\xef\xbb\xbfmy document\r\n";
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&target, fs::Permissions::from_mode(0o4640)).unwrap();
        }
        let expected = save_as_revision(&target).unwrap();
        let modified_ms = write_save_as(&target, bytes, expected, || {}).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&target).unwrap().permissions().mode() & 0o7777,
                0o640
            );
        }
        let committed = snapshot_from_bytes(bytes, modified_ms).unwrap();
        assert_eq!(committed.revision, save_digest(&target).unwrap());
        fs::write(&target, "edit after publication").unwrap();
        assert_eq!(committed.source, "my document\n");
        assert_eq!(committed.line_ending, "crlf");
        assert!(committed.bom);
        assert_ne!(committed.revision, save_digest(&target).unwrap());
    }

    #[cfg(target_os = "macos")]
    fn set_save_test_attribute(path: &Path, value: &[u8]) {
        use std::os::fd::AsRawFd;

        let file = fs::File::open(path).unwrap();
        assert_eq!(
            unsafe {
                libc::fsetxattr(
                    file.as_raw_fd(),
                    c"com.ninerings.save-test".as_ptr(),
                    value.as_ptr().cast(),
                    value.len(),
                    0,
                    0,
                )
            },
            0,
            "{}",
            std::io::Error::last_os_error()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_save_and_overwrite_preserve_owner_group_acl_and_xattrs() {
        use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
        use std::process::Command;

        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, b"original").unwrap();
        let groups = Command::new("/usr/bin/id").arg("-G").output().unwrap();
        assert!(groups.status.success());
        let original = fs::metadata(&target).unwrap();
        if let Some(group) = String::from_utf8(groups.stdout)
            .unwrap()
            .split_whitespace()
            .filter_map(|name| name.parse::<libc::gid_t>().ok())
            .find(|group| *group != original.gid())
        {
            let file = fs::File::open(&target).unwrap();
            assert_eq!(
                unsafe { libc::fchown(file.as_raw_fd(), original.uid(), group) },
                0
            );
            assert_eq!(file.metadata().unwrap().gid(), group);
        }
        assert!(Command::new("/bin/chmod")
            .args(["+a", "everyone allow readattr"])
            .arg(&target)
            .status()
            .unwrap()
            .success());
        set_save_test_attribute(&target, b"value\0with null");
        let metadata = SaveMetadata::read(&target).unwrap();

        let revision = save_digest(&target).unwrap();
        write_selected_file(&target, "normal save", &revision, false, "lf").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"normal save");
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);

        let expected = save_as_revision(&target).unwrap();
        write_save_as(&target, b"overwrite", expected, || {}).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"overwrite");
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_metadata_failure_or_change_before_publication_keeps_old_file() {
        use save_io::faults::{injecting, Fault};

        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, b"original").unwrap();
        set_save_test_attribute(&target, b"first");
        let original = SaveMetadata::read(&target).unwrap();
        let expected = save_as_revision(&target).unwrap();
        let baseline = save_digest(&target).unwrap();
        let error = injecting(Fault::MetadataCopy, || {
            write_selected_file(&target, "normal save", &baseline, false, "lf")
        })
        .err()
        .unwrap();
        assert!(error.contains("injected metadata copy failure"));
        assert_eq!(SaveMetadata::read(&target).unwrap(), original);
        assert_eq!(fs::read(&target).unwrap(), b"original");

        let error = write_save_as(&target, b"overwrite", expected, || {
            set_save_test_attribute(&target, b"external change");
        })
        .unwrap_err();
        assert!(!error.starts_with("SAVE_PUBLISHED:"));
        assert_ne!(SaveMetadata::read(&target).unwrap(), original);
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_save_keeps_original_acl_when_directory_has_a_new_inheritable_acl() {
        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, b"original").unwrap();
        let metadata = SaveMetadata::read(&target).unwrap();
        let parent = target.parent().unwrap();
        assert!(std::process::Command::new("/bin/chmod")
            .args(["+a", "everyone allow read,file_inherit"])
            .arg(parent)
            .status()
            .unwrap()
            .success());
        let probe = parent.join("inherited");
        fs::write(&probe, b"probe").unwrap();
        assert_ne!(SaveMetadata::read(&probe).unwrap(), metadata);
        fs::remove_file(probe).unwrap();

        let revision = save_digest(&target).unwrap();
        write_selected_file(&target, "updated", &revision, false, "lf").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"updated");
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_metadata_race_at_exchange_keeps_displaced_file_with_its_attributes() {
        use std::cell::RefCell;

        let fixture = TransferFixture::new();
        let target = fixture.target();
        let staged = target.with_file_name("staged");
        fs::write(&target, b"original").unwrap();
        set_save_test_attribute(&target, b"baseline");
        let metadata = SaveMetadata::read(&target).unwrap();
        let baseline = save_digest(&target).unwrap();
        let replacement = b"updated";
        let mut file = save_io::open_staged(&staged, true).unwrap();
        save_io::write_staged(&mut file, replacement, Some((&target, &metadata))).unwrap();
        drop(file);

        let displaced = RefCell::new(None);
        let error = publish_save(
            &staged,
            &target,
            &baseline,
            &metadata,
            &format!("{:x}", Sha256::digest(replacement)),
            MAX_BYTES,
            || {
                set_save_test_attribute(&target, b"external change");
                *displaced.borrow_mut() = Some(SaveMetadata::read(&target).unwrap());
            },
        )
        .unwrap_err();
        assert!(error.starts_with("SAVE_PUBLISHED:"));
        assert_eq!(fs::read(&staged).unwrap(), b"original");
        assert_eq!(
            Some(SaveMetadata::read(&staged).unwrap()),
            displaced.into_inner()
        );
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
        assert_eq!(fs::read(&target).unwrap(), replacement);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_save_and_overwrite_preserve_access_acl_and_user_attributes() {
        use save_io::faults::{injecting, Fault};
        use std::os::fd::AsRawFd;

        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, b"original").unwrap();
        {
            let file = fs::File::open(&target).unwrap();
            let mut acl = 2_u32.to_le_bytes().to_vec();
            // POSIX ACL xattr format on Linux: version, then tag, permission and ID.
            for (tag, permissions, id) in [
                (1_u16, 6_u16, u32::MAX),
                (2, 4, 12345),
                (4, 4, u32::MAX),
                (16, 4, u32::MAX),
                (32, 0, u32::MAX),
            ] {
                acl.extend(tag.to_le_bytes());
                acl.extend(permissions.to_le_bytes());
                acl.extend(id.to_le_bytes());
            }
            for (name, bytes) in [
                (c"system.posix_acl_access", acl.as_slice()),
                (c"user.ninerings-save", b"attribute\0value".as_slice()),
            ] {
                assert_eq!(
                    unsafe {
                        libc::fsetxattr(
                            file.as_raw_fd(),
                            name.as_ptr(),
                            bytes.as_ptr().cast(),
                            bytes.len(),
                            0,
                        )
                    },
                    0,
                    "{}",
                    std::io::Error::last_os_error()
                );
            }
        }
        let metadata = SaveMetadata::read(&target).unwrap();
        let revision = save_digest(&target).unwrap();
        let save = || write_selected_file(&target, "normal save", &revision, false, "lf");
        let error = injecting(Fault::MetadataCopy, save).err().unwrap();
        assert!(error.contains("injected metadata copy failure"));
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
        assert_eq!(fs::read(&target).unwrap(), b"original");

        save().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"normal save");
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
        write_save_as(
            &target,
            b"overwrite",
            save_as_revision(&target).unwrap(),
            || {},
        )
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"overwrite");
        assert_eq!(SaveMetadata::read(&target).unwrap(), metadata);
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn save_stage_failures_keep_old_bytes_and_allow_retry_with_the_same_revision() {
        use save_io::faults::{disk_full, injecting, Fault};

        for (fault, expected_error) in [
            (Fault::DiskFull, disk_full().to_string()),
            (Fault::FileSync, "injected staged file sync failure".into()),
        ] {
            let fixture = TransferFixture::new();
            let target = fixture.target();
            let sibling = target.with_file_name("keep");
            let old = b"\xef\xbb\xbforiginal\r\n";
            fs::write(&target, old).unwrap();
            fs::write(&sibling, b"unrelated").unwrap();
            let baseline = save_digest(&target).unwrap();
            let write = || write_selected_file(&target, "new\nline\n", &baseline, true, "crlf");
            assert_eq!(injecting(fault, write).err().unwrap(), expected_error);
            assert_eq!(fs::read(&target).unwrap(), old);
            assert_eq!(fs::read(&sibling).unwrap(), b"unrelated");
            assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 2);

            let saved = write().unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"\xef\xbb\xbfnew\r\nline\r\n");
            assert_eq!(saved.revision, save_digest(&target).unwrap());
            assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 2);
        }
    }

    #[test]
    fn save_as_stage_failures_never_publish_an_incomplete_copy() {
        use save_io::faults::{disk_full, injecting, Fault};

        for existing in [false, true] {
            let fixture = TransferFixture::new();
            let target = fixture.target();
            if existing {
                fs::write(&target, b"confirmed destination").unwrap();
            }
            let baseline = save_as_revision(&target).unwrap();
            let write = || write_save_as(&target, b"new copy", baseline.clone(), || {});

            for (fault, expected_error) in [
                (Fault::DiskFull, disk_full().to_string()),
                (Fault::FileSync, "injected staged file sync failure".into()),
            ] {
                assert_eq!(injecting(fault, write).unwrap_err(), expected_error);
                if existing {
                    assert_eq!(fs::read(&target).unwrap(), b"confirmed destination");
                } else {
                    assert!(!target.exists());
                }
                assert_eq!(
                    fs::read_dir(target.parent().unwrap()).unwrap().count(),
                    usize::from(existing)
                );
            }

            write().unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"new copy");
            assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
        }
    }

    #[test]
    fn interrupted_save_resumes_after_the_partial_write_without_repeating_bytes() {
        use save_io::faults::{injecting, Fault};

        let fixture = TransferFixture::new();
        let target = fixture.target();
        fs::write(&target, b"original").unwrap();
        let baseline = save_digest(&target).unwrap();
        let committed = injecting(Fault::Interrupted, || {
            write_selected_file(&target, "replacement\n", &baseline, false, "lf")
        })
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"replacement\n");
        assert_eq!(committed.revision, save_digest(&target).unwrap());
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn save_directory_sync_failure_keeps_the_displaced_version_and_refuses_a_stale_retry() {
        use save_io::faults::{injecting, Fault};

        for save_as in [false, true] {
            let fixture = TransferFixture::new();
            let target = fixture.target();
            fs::write(&target, b"confirmed original").unwrap();
            let baseline = save_digest(&target).unwrap();
            let expected = save_as_revision(&target).unwrap();

            let error = injecting(Fault::DirectorySync, || {
                if save_as {
                    write_save_as(&target, b"incoming text", expected, || {}).map(|_| ())
                } else {
                    write_selected_file(&target, "incoming text", &baseline, false, "lf")
                        .map(|_| ())
                }
            })
            .unwrap_err();
            assert!(error.starts_with("SAVE_PUBLISHED:"));
            let backups = fs::read_dir(target.parent().unwrap())
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path != &target)
                .collect::<Vec<_>>();
            let [backup] = &backups[..] else {
                panic!("expected one recovery copy: {backups:?}")
            };
            assert!(error.contains(&backup.display().to_string()));
            assert_eq!(fs::read(backup).unwrap(), b"confirmed original");
            assert_eq!(fs::read(&target).unwrap(), b"incoming text");

            let retry = write_selected_file(&target, "retry", &baseline, false, "lf");
            assert!(retry.err().unwrap().starts_with("STALE_REVISION:"));
            assert_eq!(fs::read(backup).unwrap(), b"confirmed original");
            assert_eq!(fs::read(&target).unwrap(), b"incoming text");
        }
    }

    #[cfg(unix)]
    #[test]
    fn new_save_as_directory_sync_failure_preserves_the_published_copy() {
        use save_io::faults::{injecting, Fault};

        let fixture = TransferFixture::new();
        let target = fixture.target();
        let error = injecting(Fault::DirectorySync, || {
            write_save_as(&target, b"new copy", None, || {})
        })
        .unwrap_err();
        assert!(error.starts_with("SAVE_PUBLISHED:"));
        assert_eq!(fs::read(&target).unwrap(), b"new copy");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);

        assert!(write_save_as(&target, b"unexpected replacement", None, || {}).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"new copy");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn save_keeps_the_exact_version_displaced_at_publication() {
        let fixture = TransferFixture::new();
        let target = fixture.0.join("document.md");
        let temp = fixture.0.join(".nr-save-pending.tmp");
        fs::write(&target, "baseline").unwrap();
        fs::write(&temp, "my edit").unwrap();
        let baseline = save_digest(&target).unwrap();
        let incoming = save_digest(&temp).unwrap();
        let metadata = SaveMetadata::read(&target).unwrap();
        let error = publish_save(
            &temp,
            &target,
            &baseline,
            &metadata,
            &incoming,
            MAX_BYTES,
            || {
                fs::write(&target, "external edit during save").unwrap();
            },
        )
        .unwrap_err();
        assert!(error.starts_with("SAVE_PUBLISHED:"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "my edit");
        #[cfg(windows)]
        let temp = temp.with_extension("previous");
        assert_eq!(
            fs::read_to_string(&temp).unwrap(),
            "external edit during save"
        );
    }
    #[cfg(unix)]
    #[test]
    fn save_keeps_the_displaced_file_if_its_permissions_changed_at_publication() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = TransferFixture::new();
        let target = fixture.target();
        let temp = target.with_file_name(".nr-save-pending.tmp");
        fs::write(&target, "baseline").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        let metadata = SaveMetadata::read(&target).unwrap();
        fs::write(&temp, "my edit").unwrap();
        let baseline = save_digest(&target).unwrap();
        let incoming = save_digest(&temp).unwrap();
        let error = publish_save(
            &temp,
            &target,
            &baseline,
            &metadata,
            &incoming,
            MAX_BYTES,
            || {
                fs::set_permissions(&target, fs::Permissions::from_mode(0o400)).unwrap();
            },
        )
        .unwrap_err();
        assert!(error.starts_with("SAVE_PUBLISHED:"));
        assert_eq!(fs::read_to_string(&temp).unwrap(), "baseline");
        assert_eq!(
            fs::metadata(&temp).unwrap().permissions().mode() & 0o777,
            0o400
        );
    }
    #[test]
    fn selected_file_receipt_keeps_revision_and_encoding_guards() {
        let fixture = TransferFixture::new();
        let file = fixture.0.join("selected.txt");
        fs::write(&file, b"\xef\xbb\xbfhello\r\n").unwrap();
        let original = read_selected_file(&file).unwrap();
        assert!(original.bom);
        assert_eq!(original.line_ending, "crlf");
        let saved = write_selected_file(&file, "new\n", &original.revision, true, "crlf").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"\xef\xbb\xbfnew\r\n");
        assert!(write_selected_file(&file, "stale", &original.revision, false, "lf").is_err());
        assert_eq!(read_selected_file(&file).unwrap().revision, saved.revision);
    }

    #[cfg(unix)]
    #[test]
    fn version_hint_distinguishes_replacements_with_the_same_size_and_mtime() {
        let fixture = TransferFixture::new();
        let file = fixture.0.join("selected.txt");
        let pending = fixture.0.join("replacement");
        let time = fs::FileTimes::new()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000));
        let put = |path: &Path, bytes: &[u8]| {
            fs::write(path, bytes).unwrap();
            fs::File::open(path).unwrap().set_times(time).unwrap();
        };
        put(&file, b"original");
        let before = stat(&fixture.0, "selected.txt").unwrap();
        assert!(before.version_hint.file_identity.is_some());
        assert!(before.version_hint == read_selected_file(&file).unwrap().version_hint);
        put(&pending, b"replaced");
        fs::rename(&pending, &file).unwrap();
        let replaced = stat(&fixture.0, "selected.txt").unwrap();
        assert_eq!(
            (replaced.size, replaced.modified_ms),
            (before.size, before.modified_ms)
        );
        assert_ne!(
            before.version_hint.file_identity,
            replaced.version_hint.file_identity
        );
        assert!(replaced.version_hint == read_selected_file(&file).unwrap().version_hint);

        // Keep an open handle so the filesystem cannot immediately reuse its inode.
        let retained = fs::File::open(&file).unwrap();
        fs::remove_file(&file).unwrap();
        assert!(stat(&fixture.0, "selected.txt").is_err());
        put(&file, b"recreate");
        let rebuilt = stat(&fixture.0, "selected.txt").unwrap();
        assert_ne!(
            replaced.version_hint.file_identity,
            rebuilt.version_hint.file_identity
        );
        drop(retained);
    }
    #[cfg(unix)]
    #[test]
    fn selected_file_receipt_never_follows_a_replaced_symlink() {
        let fixture = TransferFixture::new();
        let file = fixture.0.join("selected.txt");
        let other = fixture.0.join("other.txt");
        fs::write(&file, "original").unwrap();
        fs::write(&other, "private").unwrap();
        let original = read_selected_file(&file).unwrap();
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&other, &file).unwrap();
        assert!(read_selected_file(&file).is_err());
        assert!(write_selected_file(&file, "changed", &original.revision, false, "lf").is_err());
        assert_eq!(fs::read_to_string(&other).unwrap(), "private");
    }
    #[test]
    fn transfer_result_preserves_legacy_strings_and_camel_case_counters() {
        assert_eq!(
            serde_json::to_value(TransferResult::Legacy("dest/a".into())).unwrap(),
            serde_json::json!("dest/a")
        );
        let value = serde_json::to_value(TransferResult::WithProgress {
            node: "dest/a".into(),
            progress: TransferProgress {
                current: "src/a".into(),
                processed_bytes: 17,
                processed_files: 1,
                elapsed_ms: 9,
                phase: "confirming",
            },
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "node": "dest/a", "progress": { "current": "src/a", "processedBytes": 17, "processedFiles": 1, "elapsedMs": 9, "phase": "confirming" } })
        );
    }
    #[test]
    fn copy_progress_counts_verified_files_before_publication() {
        let fixture = TransferFixture::new();
        let source = fixture.0.join("source");
        let target = fixture.0.join("target");
        fs::create_dir_all(source.join("folder/nested")).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(source.join("folder/a.bin"), [0, 1, 255]).unwrap();
        fs::write(source.join("folder/empty"), []).unwrap();
        fs::write(source.join("folder/nested/b.bin"), [7; 9]).unwrap();
        let mut bytes = Vec::new();
        guarded_transfer_entry_reporting(
            &source,
            "folder",
            &target,
            "",
            "copied",
            false,
            || Ok(()),
            &mut |path, copied| {
                assert!(path.starts_with(&source));
                assert!(!target.join("copied").exists());
                if let Some(copied) = copied {
                    bytes.push(copied);
                }
            },
        )
        .unwrap();
        bytes.sort();
        assert_eq!(bytes, vec![0, 3, 9]);
        assert_eq!(
            fs::read(target.join("copied/a.bin")).unwrap(),
            vec![0, 1, 255]
        );
    }
    #[test]
    fn independent_parent_and_child_revocation_preserves_files_and_other_grants() {
        let fixture = TransferFixture::new();
        let child = fixture.0.join("child");
        fs::create_dir(&child).unwrap();
        fs::write(child.join("leaf.txt"), "kept").unwrap();
        let library = LocalFiles::load(&fixture.0);
        {
            let mut roots = library.roots.lock().unwrap();
            roots.insert("parent".into(), fixture.0.clone());
            roots.insert("child".into(), child.clone());
        }
        library.persist().unwrap();
        library.revoke_root("child").unwrap();
        assert!(library.root("child").is_err());
        assert_eq!(
            fs::read_to_string(
                checked_path(&library.root("parent").unwrap(), "child/leaf.txt").unwrap()
            )
            .unwrap(),
            "kept"
        );
        assert!(LocalFiles::load(&fixture.0).root("child").is_err());
        library
            .roots
            .lock()
            .unwrap()
            .insert("child-two".into(), child.clone());
        library.revoke_root("parent").unwrap();
        let restored = LocalFiles::load(&fixture.0);
        assert!(restored.root("parent").is_err());
        assert_eq!(restored.root("child-two").unwrap(), child);
        assert!(restored
            .root("child-two")
            .unwrap()
            .join("leaf.txt")
            .is_file());
    }
    #[test]
    fn failed_revocation_keeps_the_live_grant() {
        let mut library = LocalFiles::default();
        library
            .roots
            .lock()
            .unwrap()
            .insert("r".into(), std::env::temp_dir());
        assert!(library.revoke_root("r").is_err());
        assert!(library.root("r").is_ok());
        let fixture = TransferFixture::new();
        library.grants_path = Some(fixture.0.clone()); // Writing a file over a directory must fail.
        assert!(library.revoke_root("r").is_err());
        assert!(library.root("r").is_ok());
    }
    struct TransferFixture(PathBuf);
    impl TransferFixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("nr-cross-move-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            let root = fs::canonicalize(root).unwrap();
            fs::create_dir(root.join("dest")).unwrap();
            Self(root)
        }
        fn source(&self) -> PathBuf {
            self.0.join("source")
        }
        fn target(&self) -> PathBuf {
            self.0.join("dest/target")
        }
        fn copy(&self, source: &Path, target: &Path) -> Result<(), String> {
            copy_tree(source, target, 0, &mut 10000)
        }
        fn rename(&self, source: &Path, target: &Path) -> std::io::Result<()> {
            if source == self.source() {
                Err(std::io::ErrorKind::CrossesDevices.into())
            } else {
                move_exclusive(source, target)
            }
        }
        fn retire(&self, source: &Path) -> Result<(), String> {
            fs::rename(source, self.0.join("recovered-source")).map_err(|e| e.to_string())
        }
    }
    impl Drop for TransferFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn saved_document_links_use_the_most_specific_current_grant() {
        let area = TransferFixture::new();
        let nested = area.0.join("dest");
        let note = nested.join("notes.md");
        fs::write(&note, "# Notes").unwrap();
        let library = LocalFiles::default();
        library.roots.lock().unwrap().extend([
            ("outer".into(), area.0.clone()),
            ("nested".into(), nested.clone()),
        ]);

        assert_eq!(
            library.authorized_document_origin(&note).unwrap(),
            Some(("nested".into(), "notes.md".into()))
        );
        assert_eq!(library.authorized_document_origin(&nested).unwrap(), None);
        assert_eq!(
            library
                .authorized_document_origin(&nested.join("missing.md"))
                .unwrap(),
            None
        );
        let outside = TransferFixture::new();
        let outside_note = outside.0.join("notes.md");
        fs::write(&outside_note, "# Outside").unwrap();
        assert_eq!(
            library.authorized_document_origin(&outside_note).unwrap(),
            None
        );
    }
    #[test]
    fn reopening_disk_tabs_rechecks_the_file_and_current_grant() {
        let area = TransferFixture::new();
        let library = LocalFiles::load(&area.0);
        let target = area.0.join("reopen.c");
        fs::write(&target, "int reopening;").unwrap();
        library
            .roots
            .lock()
            .unwrap()
            .insert("root".into(), area.0.clone());
        assert_eq!(
            library.reopen_document_origin(&target).unwrap(),
            Some(("root".into(), "reopen.c".into()))
        );
        fs::remove_file(&target).unwrap();
        assert_eq!(library.reopen_document_origin(&target).unwrap(), None);
        fs::write(&target, "int restored;").unwrap();
        library.revoke_root("root").unwrap();
        assert_eq!(library.reopen_document_origin(&target).unwrap(), None);
    }

    #[test]
    fn type_sorting_supports_both_directions_without_moving_directories() {
        let area = TransferFixture::new();
        for name in ["a.c", "z.c", "a.txt"] {
            fs::write(area.0.join(name), "test").unwrap();
        }
        for (sort, expected) in [
            ("type", vec!["dest", "a.c", "z.c", "a.txt"]),
            ("type-desc", vec!["dest", "a.txt", "a.c", "z.c"]),
        ] {
            let options: ListOptions =
                serde_json::from_value(serde_json::json!({ "sort": sort })).unwrap();
            let page = list_with_options(&area.0, "", 0, &options).unwrap();
            assert_eq!(
                page.nodes
                    .iter()
                    .map(|node| node.name.as_str())
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }
    #[test]
    fn directory_metadata_uses_the_frontend_wire_contract() {
        let area = TransferFixture::new();
        let page = list_with_options(&area.0, "", 0, &ListOptions::default()).unwrap();
        let serialized = serde_json::to_value(&page).unwrap();
        let directory = serialized["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["name"] == "dest")
            .unwrap();
        assert_eq!(directory["directory"], true);
        assert!(directory["modifiedMs"].as_u64().unwrap() > 0);
        assert!(directory.get("modified_ms").is_none());
    }
    #[test]
    fn external_open_is_scoped_and_never_launches_links_or_directories() {
        let area = TransferFixture::new();
        fs::write(area.source(), "example").unwrap();
        assert_eq!(external_target(&area.0, "source").unwrap(), area.source());
        for node in ["", "..", "../outside", "dest", "/source", "source/.."] {
            assert!(external_target(&area.0, node).is_err(), "{node}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(area.source(), area.0.join("link")).unwrap();
            assert!(external_target(&area.0, "link").is_err());
        }
    }
    #[test]
    fn grant_storage_is_host_owned_and_isolated() {
        let area = TransferFixture::new();
        let first = LocalFiles::load(&area.0);
        first
            .roots
            .lock()
            .unwrap()
            .insert("one".into(), area.source());
        first.persist().unwrap();
        let second = LocalFiles::load(&area.0.join("dest"));
        assert!(second.root("one").is_err());
        second
            .roots
            .lock()
            .unwrap()
            .insert("two".into(), area.target());
        second.persist().unwrap();
        assert_eq!(
            LocalFiles::load(&area.0).root("one").unwrap(),
            area.source()
        );
        assert!(LocalFiles::load(&area.0).root("two").is_err());
        assert_eq!(
            LocalFiles::load(&area.0.join("dest")).root("two").unwrap(),
            area.target()
        );
        assert!(LocalFiles::default()
            .persist()
            .unwrap_err()
            .contains("尚未初始化"));
    }
    #[test]
    fn cross_move_verifies_hidden_binary_and_empty_directories_before_retiring_source() {
        let area = TransferFixture::new();
        fs::create_dir(area.source()).unwrap();
        fs::create_dir(area.source().join("empty")).unwrap();
        fs::write(area.source().join(".binary"), [0, 255, 5, 0]).unwrap();
        fs::write(area.0.join("dest/.nine-rings-copy-keep"), "other operation").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(area.source(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |from, to| area.copy(from, to),
            |path| {
                assert_eq!(
                    fs::read(area.target().join(".binary")).unwrap(),
                    [0, 255, 5, 0]
                );
                assert!(area.target().join("empty").is_dir());
                area.retire(path)
            },
        )
        .unwrap();
        assert!(!area.source().exists());
        assert_eq!(
            fs::read(area.0.join("recovered-source/.binary")).unwrap(),
            [0, 255, 5, 0]
        );
        assert_eq!(
            fs::read_to_string(area.0.join("dest/.nine-rings-copy-keep")).unwrap(),
            "other operation"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(area.target()).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 2);
    }
    #[test]
    fn same_device_move_and_other_errors_never_use_cross_device_fallback() {
        let area = TransferFixture::new();
        fs::write(area.source(), "keep").unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || panic!("unexpected validation"),
            move_exclusive,
            |_, _| panic!("unexpected copy"),
            |_| panic!("unexpected retire"),
        );
        result.unwrap();
        assert_eq!(fs::read_to_string(area.target()).unwrap(), "keep");
        fs::write(area.source(), "source").unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || panic!("unexpected validation"),
            |_, _| Err(std::io::ErrorKind::PermissionDenied.into()),
            |_, _| panic!("unexpected copy"),
            |_| panic!("unexpected retire"),
        );
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(area.source()).unwrap(), "source");
        #[cfg(unix)]
        assert_eq!(
            std::io::Error::from_raw_os_error(libc::EXDEV).kind(),
            std::io::ErrorKind::CrossesDevices
        );
        #[cfg(windows)]
        assert_eq!(
            std::io::Error::from_raw_os_error(17).kind(),
            std::io::ErrorKind::CrossesDevices
        );
    }
    #[test]
    fn cross_move_rejects_same_size_content_changes_even_when_modified_time_is_restored() {
        let area = TransferFixture::new();
        fs::write(area.source(), "old").unwrap();
        let modified = fs::metadata(area.source()).unwrap().modified().unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |from, to| {
                area.copy(from, to)?;
                fs::write(from, "new").unwrap();
                fs::OpenOptions::new()
                    .write(true)
                    .open(from)
                    .unwrap()
                    .set_times(fs::FileTimes::new().set_modified(modified))
                    .unwrap();
                Ok(())
            },
            |_| panic!("changed source must not be retired"),
        );
        assert!(result.unwrap_err().contains("来源内容"));
        assert!(!area.target().exists());
        assert_eq!(fs::read_to_string(area.source()).unwrap(), "new");
        assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 0);
    }
    #[test]
    fn cross_move_rejects_corruption_and_partial_copy_without_retiring_source() {
        for partial in [false, true] {
            let area = TransferFixture::new();
            fs::write(area.source(), "source").unwrap();
            let result = super::super::local_file_transfer::move_with_fallback(
                &area.source(),
                &area.target(),
                || Ok(()),
                |from, to| area.rename(from, to),
                |from, to| {
                    area.copy(from, to)?;
                    fs::write(to, "broken").unwrap();
                    if partial {
                        Err("simulated interruption".into())
                    } else {
                        Ok(())
                    }
                },
                |_| panic!("unverified copy must not retire source"),
            );
            assert!(result.is_err());
            assert!(!area.target().exists());
            assert_eq!(fs::read_to_string(area.source()).unwrap(), "source");
            assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 0);
        }
    }
    #[test]
    fn cross_move_publication_conflict_never_overwrites_or_retires_source() {
        let area = TransferFixture::new();
        fs::write(area.source(), "source").unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| {
                if from != area.source() {
                    fs::write(to, "external").unwrap();
                }
                area.rename(from, to)
            },
            |from, to| area.copy(from, to),
            |_| panic!("conflicting target must preserve source"),
        );
        assert!(result.unwrap_err().contains("TARGET_EXISTS"));
        assert_eq!(fs::read_to_string(area.target()).unwrap(), "external");
        assert_eq!(fs::read_to_string(area.source()).unwrap(), "source");
    }
    #[test]
    fn cross_move_post_publication_changes_preserve_both_sides_and_never_retire_source() {
        for change_source in [false, true] {
            let area = TransferFixture::new();
            fs::write(area.source(), "source").unwrap();
            let result = super::super::local_file_transfer::move_with_fallback(
                &area.source(),
                &area.target(),
                || Ok(()),
                |from, to| {
                    area.rename(from, to)?;
                    fs::write(
                        if change_source {
                            area.source()
                        } else {
                            area.target()
                        },
                        "external",
                    )
                    .unwrap();
                    Ok(())
                },
                |from, to| area.copy(from, to),
                |_| panic!("post-publication changes must preserve source"),
            );
            assert!(result.unwrap_err().starts_with("MOVE_COPY_PUBLISHED:"));
            assert!(area.source().exists() && area.target().exists());
            assert_eq!(
                fs::read_to_string(if change_source {
                    area.source()
                } else {
                    area.target()
                })
                .unwrap(),
                "external"
            );
        }
    }
    #[test]
    fn cross_move_retirement_failure_keeps_verified_target_and_source_for_review() {
        let area = TransferFixture::new();
        fs::write(area.source(), "source").unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |from, to| area.copy(from, to),
            |_| Err("TARGET_EXISTS: simulated trash failure".into()),
        );
        assert!(result.unwrap_err().starts_with("MOVE_COPY_PUBLISHED:"));
        assert_eq!(
            fs::read(area.source()).unwrap(),
            fs::read(area.target()).unwrap()
        );
        assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 1);
    }
    #[test]
    fn cross_move_binary_files_are_not_limited_by_the_text_editor_budget() {
        let area = TransferFixture::new();
        let bytes: Vec<u8> = (0..MAX_BYTES + 4096)
            .map(|index| (index % 251) as u8)
            .collect();
        fs::write(area.source(), &bytes).unwrap();
        super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |from, to| area.copy(from, to),
            |path| area.retire(path),
        )
        .unwrap();
        assert_eq!(fs::read(area.target()).unwrap(), bytes);
        assert!(!area.source().exists());
        assert_eq!(
            fs::metadata(area.0.join("recovered-source")).unwrap().len(),
            MAX_BYTES + 4096
        );
    }
    #[test]
    fn cross_move_checks_depth_budget_before_creating_a_final_target() {
        let area = TransferFixture::new();
        fs::create_dir(area.source()).unwrap();
        let mut folder = area.source();
        for _ in 0..65 {
            folder = folder.join("d");
            fs::create_dir(&folder).unwrap();
        }
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |_, _| panic!("invalid tree must not be copied"),
            |_| panic!("invalid tree must not be retired"),
        );
        assert!(result.unwrap_err().contains("预算"));
        assert!(area.source().exists());
        assert!(!area.target().exists());
        assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 0);
    }
    #[test]
    fn transfer_rechecks_access_before_copy_publication() {
        let area = TransferFixture::new();
        fs::write(area.source(), "source").unwrap();
        let calls = std::cell::Cell::new(0);
        let result = guarded_transfer_entry(
            &area.0,
            "source",
            &area.0.join("dest"),
            "",
            "target",
            false,
            || {
                calls.set(calls.get() + 1);
                if calls.get() == 2 {
                    Err("目录授权已变化".into())
                } else {
                    Ok(())
                }
            },
        );
        assert!(result.unwrap_err().contains("目录授权已变化"));
        assert_eq!(calls.get(), 2);
        assert!(!area.target().exists());
        assert_eq!(fs::read_to_string(area.source()).unwrap(), "source");
        assert_eq!(fs::read_dir(area.0.join("dest")).unwrap().count(), 0);
    }
    #[test]
    fn cross_move_revalidates_grants_before_publication_and_before_source_retirement() {
        for fail_at in [2, 3, 4] {
            let area = TransferFixture::new();
            fs::write(area.source(), "source").unwrap();
            let calls = std::cell::Cell::new(0);
            let result = super::super::local_file_transfer::move_with_fallback(
                &area.source(),
                &area.target(),
                || {
                    calls.set(calls.get() + 1);
                    if calls.get() == fail_at {
                        Err("grant changed".into())
                    } else {
                        Ok(())
                    }
                },
                |from, to| area.rename(from, to),
                |from, to| area.copy(from, to),
                |_| panic!("invalid grants must preserve source"),
            );
            let error = result.unwrap_err();
            assert_eq!(error.starts_with("MOVE_COPY_PUBLISHED:"), fail_at > 2);
            assert_eq!(area.target().exists(), fail_at > 2);
            assert_eq!(fs::read_to_string(area.source()).unwrap(), "source");
        }
    }
    #[cfg(unix)]
    #[test]
    fn cross_move_rejects_links_without_touching_external_contents() {
        let area = TransferFixture::new();
        fs::create_dir(area.source()).unwrap();
        fs::write(area.0.join("outside"), "keep").unwrap();
        std::os::unix::fs::symlink(area.0.join("outside"), area.source().join("link")).unwrap();
        let result = super::super::local_file_transfer::move_with_fallback(
            &area.source(),
            &area.target(),
            || Ok(()),
            |from, to| area.rename(from, to),
            |from, to| area.copy(from, to),
            |_| panic!("link must not be retired"),
        );
        assert!(result.is_err());
        assert!(!area.target().exists());
        assert_eq!(fs::read_to_string(area.0.join("outside")).unwrap(), "keep");
    }
    #[test]
    fn metadata_order_is_applied_to_the_whole_directory_before_paging() {
        let dir = std::env::temp_dir().join(format!("nr-file-sort-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        for i in 0..205 {
            fs::write(dir.join(format!("item-{i:03}")), vec![0; i + 1]).unwrap();
        }
        let options: ListOptions =
            serde_json::from_str(r#"{"sort":"size-desc","showHidden":true,"query":""}"#).unwrap();
        let page = list_with_options(&dir, "", 0, &options).unwrap();
        assert_eq!(page.nodes[0].name, "item-204");
        assert_eq!(page.next, Some(200));
        let tail = list_with_options(&dir, "", 200, &options).unwrap();
        assert_eq!(tail.nodes[4].name, "item-000");
        let options: ListOptions = serde_json::from_str(r#"{"sort":"modified-desc"}"#).unwrap();
        let page = list_with_options(&dir, "", 0, &options).unwrap();
        assert!(page
            .nodes
            .windows(2)
            .all(|pair| pair[0].modified_ms >= pair[1].modified_ms));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn create_and_move_are_scoped_and_never_replace_existing_entries() {
        let dir = std::env::temp_dir().join(format!("nr-file-ops-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        assert_eq!(create_entry(&dir, "", "src", true).unwrap(), "src");
        create_entry(&dir, "", "dest", true).unwrap();
        create_entry(&dir, "src", "file.c", false).unwrap();
        fs::write(dir.join("src/file.c"), "preserve").unwrap();
        assert!(create_entry(&dir, "src", "file.c", false).is_err());
        assert!(create_entry(&dir, "", "../escape", false).is_err());
        assert!(move_entry(&dir, "src", "src", "nested").is_err());
        assert!(move_entry(&dir, "", "dest", "root").is_err());
        assert!(move_entry(&dir, "src/file.c", "../", "escape").is_err());
        assert_eq!(
            move_entry(&dir, "src/file.c", "dest", "file.c").unwrap(),
            "dest/file.c"
        );
        assert!(!dir.join("src/file.c").exists());
        assert_eq!(
            fs::read_to_string(dir.join("dest/file.c")).unwrap(),
            "preserve"
        );
        create_entry(&dir, "src", "file.c", false).unwrap();
        assert!(move_entry(&dir, "src/file.c", "dest", "file.c").is_err());
        assert_eq!(
            fs::read_to_string(dir.join("dest/file.c")).unwrap(),
            "preserve"
        );
        create_entry(&dir, "src", "nested", true).unwrap();
        assert!(move_entry(&dir, "src", "src/nested", "cycle").is_err());
        assert_eq!(
            move_entry(&dir, "src", "dest", "moved").unwrap(),
            "dest/moved"
        );
        assert!(dir.join("dest/moved/nested").is_dir());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("dest"), dir.join("link")).unwrap();
            assert!(create_entry(&dir, "link", "escape", false).is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn case_only_move_updates_the_directory_entry_without_replacing_a_distinct_file() {
        let fixture = TransferFixture::new();
        let root = fixture.0.join("dest");
        let upper = root.join("EXAMPLE.txt");
        let lower = root.join("example.txt");
        fs::write(&upper, "source").unwrap();
        if !lower.exists() {
            fs::write(&lower, "other").unwrap();
            assert!(move_entry(&root, "EXAMPLE.txt", "", "example.txt").is_err());
            assert_eq!(fs::read_to_string(&lower).unwrap(), "other");
            fs::remove_file(&lower).unwrap();
        }
        assert_eq!(
            move_entry(&root, "EXAMPLE.txt", "", "example.txt").unwrap(),
            "example.txt"
        );
        assert_eq!(fs::read_to_string(&lower).unwrap(), "source");
        assert_eq!(
            fs::read_dir(&root)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .file_name(),
            "example.txt"
        );
    }
    #[test]
    fn scope_paging_and_text_limits() {
        let dir = std::env::temp_dir().join(format!("nr-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        fs::write(dir.join("sample.c"), "int main() {}\r\n").unwrap();
        fs::write(dir.join("binary"), [0u8, 1]).unwrap();
        for i in 0..205 {
            fs::write(dir.join(format!("item{i}")), "").unwrap();
        }
        assert_eq!(list(&dir, "", 0).unwrap().nodes.len(), 200);
        assert_eq!(list(&dir, "", 0).unwrap().next, Some(200));
        let snapshot = read(&dir, "sample.c").unwrap();
        assert_eq!(snapshot.source, "int main() {}\n");
        assert_eq!(snapshot.line_ending, "crlf");
        assert_eq!(snapshot.revision.len(), 64);
        assert!(read(&dir, "binary").is_err());
        assert!(checked_path(&dir, "../secret").is_err());
        assert!(checked_path(&dir, "/etc/passwd").is_err());
        assert!(checked_path(&dir, "a\\b").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("sample.c"), dir.join("link")).unwrap();
            assert!(read(&dir, "link").is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn transfer_between_grants_is_exclusive_and_preserves_binary_contents() {
        let dir = std::env::temp_dir().join(format!("nr-transfer-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        let left = dir.join("left");
        let right = dir.join("right");
        fs::create_dir(&left).unwrap();
        fs::create_dir(&right).unwrap();
        fs::create_dir(left.join("nested")).unwrap();
        fs::write(left.join("nested/data.bin"), [0, 255, 1, 0]).unwrap();
        transfer_entry(&left, "nested", &right, "", "copy", false).unwrap();
        assert_eq!(
            fs::read(right.join("copy/data.bin")).unwrap(),
            [0, 255, 1, 0]
        );
        assert!(left.join("nested/data.bin").exists());
        assert!(transfer_entry(&left, "nested", &right, "", "copy", false)
            .unwrap_err()
            .contains("TARGET_EXISTS"));
        assert!(transfer_entry(&left, "nested", &left, "nested", "cycle", false).is_err());
        assert!(transfer_entry(&left, "nested", &right, "../left", "escape", false).is_err());
        assert!(transfer_entry(&left, "", &right, "", "root", true).is_err());
        transfer_entry(&left, "nested", &right, "", "moved", true).unwrap();
        assert!(!left.join("nested").exists());
        assert!(right.join("moved/data.bin").exists());
        assert!(!fs::read_dir(&right).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".nine-rings-copy-")));
        fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn transfer_rejects_nested_links_and_cleans_only_its_staging_directory() {
        let dir = std::env::temp_dir().join(format!("nr-transfer-link-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        fs::create_dir(dir.join("src")).unwrap();
        fs::create_dir(dir.join("dest")).unwrap();
        fs::write(dir.join("outside"), "keep").unwrap();
        std::os::unix::fs::symlink(dir.join("outside"), dir.join("src/link")).unwrap();
        assert!(transfer_entry(&dir, "src", &dir, "dest", "copy", false).is_err());
        assert!(!dir.join("dest/copy").exists());
        assert_eq!(fs::read_to_string(dir.join("outside")).unwrap(), "keep");
        assert_eq!(fs::read_dir(dir.join("dest")).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod preview_properties_tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn large_image_ranges_and_properties_remain_scoped() {
        let temp =
            std::env::temp_dir().join(format!("nr-image-properties-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&temp).unwrap();
        let root = fs::canonicalize(&temp).unwrap();
        let mut file = fs::File::create(root.join("large.png")).unwrap();
        let size = 80 * 1024 * 1024;
        file.set_len(size).unwrap();
        file.seek(SeekFrom::Start(size - 3)).unwrap();
        file.write_all(&[1, 2, 3]).unwrap();
        drop(file);
        assert_eq!(
            read_asset_range(&root, "large.png", size - 3, Some(3)).unwrap(),
            vec![1, 2, 3]
        );
        assert!(read_asset_range(&root, "large.png", 0, Some(2 * 1024 * 1024)).is_err());
        assert!(read_asset_range(&root, "../large.png", 0, Some(3)).is_err());
        fs::write(root.join("document.pdf"), b"%PDF-test").unwrap();
        assert_eq!(
            read_asset_range(&root, "document.pdf", 0, Some(5)).unwrap(),
            b"%PDF-"
        );
        fs::write(root.join("book.epub"), b"PK-test").unwrap();
        assert_eq!(
            read_asset_range(&root, "book.epub", 0, Some(2)).unwrap(),
            b"PK"
        );
        for (name, mib) in [("large.epub", 100), ("large.pdf", 250)] {
            let file = fs::File::create(root.join(name)).unwrap();
            let limit = mib * 1024 * 1024;
            file.set_len(limit).unwrap();
            assert_eq!(
                read_asset_range(&root, name, limit - 3, Some(3)).unwrap(),
                [0; 3]
            );
            assert!(read_asset_range(&root, name, 0, None).is_err());
            file.set_len(limit + 1).unwrap();
            assert!(read_asset_range(&root, name, 0, Some(3))
                .unwrap_err()
                .contains(&format!("{mib} MiB")));
        }
        fs::write(root.join("archive.zip"), b"PK test").unwrap();
        assert_eq!(
            read_asset_range(&root, "archive.zip", 0, Some(2)).unwrap(),
            b"PK"
        );
        fs::File::create(root.join("large.zip"))
            .unwrap()
            .set_len(33 * 1024 * 1024)
            .unwrap();
        assert!(read_asset_range(&root, "large.zip", 0, Some(3)).is_err());
        fs::write(root.join("blocked.bin"), b"not a preview").unwrap();
        assert!(read_asset_range(&root, "blocked.bin", 0, Some(3)).is_err());
        let (_, details) = file_properties(&root, "large.png").unwrap();
        assert_eq!(details["size"], size);
        assert_eq!(details["directory"], false);
        assert!(details["modifiedMs"].is_number());
        assert!(details["permissions"].is_string());
        assert!(file_properties(&root, "../escape").is_err());
        assert_eq!(file_properties(&root, "").unwrap().1["directory"], true);
        fs::remove_dir_all(root).unwrap();
    }
}
