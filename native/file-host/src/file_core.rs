//! File operations over an authorized directory, shared by desktop IPC and headless callers.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};
pub(crate) mod save_io;
mod text_encoding;
pub use text_encoding::TextEncoding;
pub(crate) use text_encoding::TextFormat;
pub mod transfer;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) mod unix_path;
pub(crate) use save_io::SaveMetadata;

pub(crate) const MAX_BYTES: u64 = 4 * 1024 * 1024;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub(crate) source: String,
    pub(crate) revision: String,
    pub(crate) bom: bool,
    pub(crate) encoding: TextEncoding,
    pub(crate) line_ending: String,
    pub(crate) modified_ms: u128,
    pub(crate) size: u64,
    #[serde(flatten)]
    pub(crate) version_hint: FileVersionHint,
}
impl Snapshot {
    pub fn revision(&self) -> &str {
        &self.revision
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    pub(crate) modified_ms: u128,
    pub(crate) size: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) download_required: bool,
    #[serde(flatten)]
    pub(crate) version_hint: FileVersionHint,
}
#[derive(Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileVersionHint {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) file_identity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) change_stamp: Option<String>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContentDigest {
    pub(crate) digest: String,
    pub(crate) size: u64,
    pub(crate) modified_ms: u128,
}
pub(crate) const MAX_DIGEST_BYTES: u64 = 256 * 1024 * 1024;

pub(crate) fn digest_stream(reader: impl Read, length: u64) -> Result<String, String> {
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
pub(crate) fn same_digest_identity(a: &fs::Metadata, b: &fs::Metadata) -> bool {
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
pub(crate) fn content_digest(root: &Path, node: &str) -> Result<ContentDigest, String> {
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
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) directory: bool,
    pub(crate) size: u64,
    pub(crate) modified_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) link: Option<FileLink>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum FileLink {
    File,
    Missing,
    OutsideRoot,
    Directory,
    Unsupported,
}
impl FileLink {
    pub(crate) fn message(self) -> &'static str {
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
    pub(crate) nodes: Vec<Node>,
    pub(crate) next: Option<usize>,
}
pub(crate) fn is_link(meta: &fs::Metadata) -> bool {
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
pub(crate) fn checked_path(root: &Path, node: &str) -> Result<PathBuf, String> {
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

pub(crate) fn checked_path_io(root: &Path, node: &str) -> std::io::Result<PathBuf> {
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

pub(crate) fn resolve_file_link(
    root: &Path,
    node: &str,
) -> Result<(String, fs::Metadata), FileLink> {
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
    if is_link(&meta) || (!meta.is_dir() && !meta.is_file()) {
        return Err(FileLink::Unsupported);
    }
    Ok((target_node, meta))
}

pub(crate) fn local_node(
    id: String,
    name: String,
    meta: &fs::Metadata,
    link: Option<FileLink>,
) -> Node {
    Node {
        id,
        name,
        directory: link.is_none() && meta.is_dir(),
        size: meta.len(),
        modified_ms: modified_millis(meta),
        link,
    }
}

pub(crate) fn file_properties(
    root: &Path,
    node: &str,
) -> Result<(PathBuf, serde_json::Value), String> {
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
pub(crate) fn valid_name(name: &str) -> Result<(), String> {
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
pub(crate) fn move_exclusive(source: &Path, target: &Path) -> std::io::Result<()> {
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
#[derive(Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum FileSort {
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
pub(crate) enum FileNameMatch {
    #[default]
    Contains,
    Exact,
    Prefix,
    Suffix,
    Glob,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum FileEntryType {
    #[default]
    All,
    File,
    Directory,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct FileListFilter {
    match_case: bool,
    name_match: FileNameMatch,
    pub(crate) entry_type: FileEntryType,
    extensions: Vec<String>,
    min_bytes: Option<u64>,
    max_bytes: Option<u64>,
    modified_from: Option<i64>,
    pub(crate) modified_before: Option<i64>,
}

pub(crate) fn file_name_glob(name: &str, pattern: &[char]) -> bool {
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
    pub(crate) sort: FileSort,
    pub(crate) show_hidden: bool,
    pub(crate) query: String,
    pub(crate) include_links: bool,
    pub(crate) filter_directories: bool,
    pub(crate) filter: FileListFilter,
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
pub(crate) fn list_with_options(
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
                    entry.link = Some(match resolve_file_link(root, &entry.id) {
                        Ok((_, meta)) if meta.is_dir() => FileLink::Directory,
                        Ok(_) => FileLink::File,
                        Err(error) => error,
                    });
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
pub(crate) fn read(root: &Path, node: &str) -> Result<Snapshot, String> {
    read_encoded(root, node, TextEncoding::Utf8)
}
pub(crate) fn read_encoded(
    root: &Path,
    node: &str,
    encoding: TextEncoding,
) -> Result<Snapshot, String> {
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
    let mut snapshot = snapshot_encoded(&bytes, modified_millis(&meta), encoding)?;
    snapshot.version_hint = version_hint;
    Ok(snapshot)
}

pub(crate) fn modified_millis(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_millis())
}

pub(crate) fn file_version_hint(_meta: &fs::Metadata, _file: Option<&fs::File>) -> FileVersionHint {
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

pub(crate) fn stat_version_hint(_path: &Path, meta: &fs::Metadata) -> FileVersionHint {
    #[cfg(windows)]
    {
        let file = open_windows_metadata(_path).ok();
        file_version_hint(meta, file.as_ref())
    }
    #[cfg(not(windows))]
    file_version_hint(meta, None)
}

pub(crate) fn matches_file_version_hint(left: &FileVersionHint, right: &FileVersionHint) -> bool {
    let matches = |a: &Option<String>, b: &Option<String>| a.is_none() || b.is_none() || a == b;
    matches(&left.file_identity, &right.file_identity)
        && matches(&left.change_stamp, &right.change_stamp)
}

#[cfg(feature = "desktop")]
pub(crate) fn snapshot_from_bytes(bytes: &[u8], modified_ms: u128) -> Result<Snapshot, String> {
    snapshot_encoded(bytes, modified_ms, TextEncoding::Utf8)
}
pub(crate) fn snapshot_encoded(
    bytes: &[u8],
    modified_ms: u128,
    encoding: TextEncoding,
) -> Result<Snapshot, String> {
    let (decoded, encoding, bom) = encoding.decode(bytes)?;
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
        encoding,
        line_ending: line_ending.into(),
        modified_ms,
        size: bytes.len() as u64,
        version_hint: FileVersionHint::default(),
    })
}
#[cfg(any(target_os = "macos", test))]
pub(crate) fn dataless(flags: u32) -> bool {
    // Darwin sys/stat.h SF_DATALESS. Sparse files alone are not placeholders.
    flags & 0x4000_0000 != 0
}

#[cfg(any(windows, test))]
pub(crate) fn recall_required(attributes: u32) -> bool {
    // WinNT.h FILE_ATTRIBUTE_OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS.
    attributes & (0x1000 | 0x0004_0000 | 0x0040_0000) != 0
}

#[cfg(windows)]
fn download_required(path: &Path, meta: &fs::Metadata) -> Result<bool, String> {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW},
    };
    if recall_required(meta.file_attributes()) {
        return Ok(true);
    }
    // RECALL_ON_OPEN is reported only by directory enumeration. Query the
    // exact validated leaf without opening a data handle or listing siblings.
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut data = WIN32_FIND_DATAW::default();
    // SAFETY: wide is NUL-terminated and data spans the entire call.
    let search = unsafe { FindFirstFileW(PCWSTR(wide.as_ptr()), &mut data) }
        .map_err(|error| error.to_string())?;
    // SAFETY: the successful search handle is owned here and closed once.
    unsafe { FindClose(search) }.map_err(|error| error.to_string())?;
    Ok(recall_required(data.dwFileAttributes))
}

pub(crate) fn stat(root: &Path, node: &str) -> Result<Fingerprint, String> {
    let path = checked_path(root, node)?;
    let meta = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    if !meta.is_file() || is_link(&meta) {
        return Err("节点不是普通文件".into());
    }
    #[cfg(target_os = "macos")]
    let download_required = {
        use std::os::macos::fs::MetadataExt;
        dataless(meta.st_flags())
    };
    #[cfg(windows)]
    let download_required = download_required(&path, &meta)?;
    #[cfg(not(any(windows, target_os = "macos")))]
    let download_required = false;
    Ok(Fingerprint {
        modified_ms: modified_millis(&meta),
        size: meta.len(),
        download_required,
        version_hint: if download_required {
            FileVersionHint::default()
        } else {
            stat_version_hint(&path, &meta)
        },
    })
}
pub(crate) fn save_digest(path: &Path) -> Result<String, String> {
    save_digest_with_limit(path, MAX_BYTES)
}

pub(crate) fn open_save_source(path: &Path) -> std::io::Result<fs::File> {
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

pub(crate) fn save_digest_with_limit(path: &Path, limit: u64) -> Result<String, String> {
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

pub(crate) fn apply_save_permissions(
    file: &fs::File,
    permissions: &fs::Permissions,
) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(permissions.mode() & 0o777))
    }
    #[cfg(not(unix))]
    file.set_permissions(permissions.clone())
}

#[cfg(target_os = "windows")]
pub(crate) fn open_windows_metadata(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(
            (FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS)
                .0,
        )
        .open(path)
}

#[cfg(target_os = "windows")]
pub(crate) fn windows_file_info(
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
#[cfg(feature = "desktop")]
pub(crate) fn hard_link_identity(path: &Path) -> Option<(u64, u64)> {
    let (volume, index, links) = regular_file_identity(path)?;
    (links > 1).then_some((volume, index))
}

#[cfg(feature = "desktop")]
pub(crate) fn regular_file_identity(path: &Path) -> Option<(u64, u64, u64)> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || is_link(&metadata) {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((metadata.dev(), metadata.ino(), metadata.nlink()))
    }
    #[cfg(target_os = "windows")]
    {
        let file = open_windows_metadata(path).ok()?;
        let opened = file.metadata().ok()?;
        if !opened.is_file() || is_link(&opened) {
            return None;
        }
        let info = windows_file_info(&file).ok()?;
        Some((
            u64::from(info.dwVolumeSerialNumber),
            u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow),
            u64::from(info.nNumberOfLinks),
        ))
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    None
}

/// Atomic replacement publishes a new inode or file index. An existing
/// second name would continue referring to the displaced file.
pub(crate) fn require_single_save_link(path: &Path) -> Result<(), String> {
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
pub(crate) fn replace_save_with_backup(
    temp: &Path,
    target: &Path,
    previous: &Path,
) -> Result<(), String> {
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
pub(crate) fn publish_save(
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

    #[cfg(windows)]
    let expected_publication = metadata.expected_replacement(temp)?;
    #[cfg(not(windows))]
    let expected_publication = metadata;

    before_exchange();
    require_single_save_link(target)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    unix_path::exchange_save(temp, target)?;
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
        || !expected_publication.matches_published(target)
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

/// Hash exactly the disk representation when an SSH save receipt is lost.
pub fn encoded_text_digest(
    source: &str,
    encoding: TextEncoding,
    bom: bool,
    line_ending: &str,
) -> Result<String, String> {
    let bytes = TextFormat {
        encoding,
        bom,
        line_ending,
    }
    .encode(source, false)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(crate) fn write(
    root: &Path,
    node: &str,
    source: &str,
    expected_revision: &str,
    bom: bool,
    line_ending: &str,
    authorization: (Arc<Mutex<HashMap<String, PathBuf>>>, String),
) -> Result<Snapshot, String> {
    write_encoded(
        root,
        node,
        source,
        expected_revision,
        TextFormat {
            encoding: TextEncoding::Utf8,
            bom,
            line_ending,
        },
        authorization,
    )
}

pub(crate) fn write_encoded(
    root: &Path,
    node: &str,
    source: &str,
    expected_revision: &str,
    format: TextFormat<'_>,
    authorization: (Arc<Mutex<HashMap<String, PathBuf>>>, String),
) -> Result<Snapshot, String> {
    let (roots, root_id) = authorization;
    let bytes = format.encode(source, false)?;
    let target = checked_path(root, node)?;
    require_single_save_link(&target)?;
    if save_digest(&target)? != expected_revision {
        return Err("STALE_REVISION: 磁盘文件已被外部修改".into());
    }
    if format.encoding != TextEncoding::Utf8 {
        let base = read_encoded(root, node, format.encoding)?;
        if base.revision != expected_revision || base.bom != format.bom {
            return Err("STALE_REVISION: 文件编码或磁盘修订已变化".into());
        }
    }
    let target_metadata = SaveMetadata::read(&target)?;
    if target_metadata.permissions.readonly() {
        return Err("文件为只读权限，无法保存".into());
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
    let saved = read_encoded(root, node, format.encoding)?;
    if saved.revision != format!("{:x}", Sha256::digest(&bytes)) {
        return Err("STALE_REVISION: 保存完成后磁盘文件再次变化".into());
    }
    Ok(saved)
}

pub(crate) fn read_asset_range(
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
fn selected_file_parts(path: &Path) -> Result<(&Path, &str), String> {
    let root = path.parent().ok_or("文件路径无效")?;
    let node = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名无效")?;
    Ok((root, node))
}
pub fn stat_selected_file(path: &Path) -> Result<Fingerprint, String> {
    let (root, node) = selected_file_parts(path)?;
    stat(root, node)
}
pub fn read_selected_file(path: &Path) -> Result<Snapshot, String> {
    let (root, node) = selected_file_parts(path)?;
    read(root, node)
}
pub fn write_selected_file(
    path: &Path,
    source: &str,
    revision: &str,
    bom: bool,
    eol: &str,
) -> Result<Snapshot, String> {
    let (root, node) = selected_file_parts(path)?;
    let id = "selected-file".to_owned();
    let roots = Arc::new(Mutex::new(HashMap::from([(id.clone(), root.to_owned())])));
    write(root, node, source, revision, bom, eol, (roots, id))
}

/// Constructed by a trusted host from a server-side grant. Callers can supply
/// only relative nodes to each operation.
pub struct ScopedDirectory {
    root: PathBuf,
    grants: Arc<Mutex<HashMap<String, PathBuf>>>,
}

impl ScopedDirectory {
    pub fn new(path: &Path) -> Result<Self, String> {
        let root = path.canonicalize().map_err(|error| error.to_string())?;
        checked_path(&root, "")?;
        let grants = Arc::new(Mutex::new(HashMap::from([("root".into(), root.clone())])));
        Ok(Self { root, grants })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn existing_path(&self, node: &str) -> Result<PathBuf, String> {
        checked_path(&self.root, node)
    }

    pub fn list(&self, node: &str, offset: usize, options: &ListOptions) -> Result<Page, String> {
        list_with_options(&self.root, node, offset, options)
    }

    pub fn details(&self, node: &str) -> Result<serde_json::Value, String> {
        file_properties(&self.root, node).map(|(_, details)| details)
    }

    pub fn resolve_link(&self, node: &str) -> Result<Node, String> {
        let (node, metadata) =
            resolve_file_link(&self.root, node).map_err(|status| status.message())?;
        let name = node.rsplit('/').next().ok_or("无效文件名")?.to_owned();
        Ok(local_node(node, name, &metadata, None))
    }

    pub fn stat(&self, node: &str) -> Result<Fingerprint, String> {
        stat(&self.root, node)
    }

    pub fn digest(&self, node: &str) -> Result<ContentDigest, String> {
        content_digest(&self.root, node)
    }

    pub fn read(&self, node: &str) -> Result<Snapshot, String> {
        read(&self.root, node)
    }

    pub fn read_encoded(&self, node: &str, encoding: TextEncoding) -> Result<Snapshot, String> {
        read_encoded(&self.root, node, encoding)
    }

    pub fn write_encoded(
        &self,
        node: &str,
        source: &str,
        revision: &str,
        bom: bool,
        line_ending: &str,
        encoding: TextEncoding,
    ) -> Result<Snapshot, String> {
        write_encoded(
            &self.root,
            node,
            source,
            revision,
            TextFormat {
                encoding,
                bom,
                line_ending,
            },
            (self.grants.clone(), "root".to_owned()),
        )
    }

    pub fn preview_range(&self, node: &str, offset: u64, length: usize) -> Result<Vec<u8>, String> {
        read_asset_range(&self.root, node, offset, Some(length))
    }

    pub fn write(
        &self,
        node: &str,
        source: &str,
        revision: &str,
        bom: bool,
        line_ending: &str,
    ) -> Result<Snapshot, String> {
        write(
            &self.root,
            node,
            source,
            revision,
            bom,
            line_ending,
            (self.grants.clone(), "root".to_owned()),
        )
    }
}
