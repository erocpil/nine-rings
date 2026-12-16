//! A synchronization inventory is stricter than a paged file listing.
//! Missing entries are meaningful, so failures must invalidate the entire scan.
use super::{
    checked_path, identity, inspect, io, is_link, target, valid_name, Revision, ScopedDirectory,
    CHANGED, UNKNOWN,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Entry {
    Directory { identity: String },
    File { revision: Revision },
    Excluded,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Inventory {
    pub identity: String,
    pub entries: BTreeMap<String, Entry>,
}

pub fn directory(scope: &ScopedDirectory, node: &str) -> Result<String, String> {
    let path = checked_path(scope.root(), node)?;
    if !path.is_dir() {
        return Err(CHANGED.into());
    }
    identity(&path)
}

pub fn create(scope: &ScopedDirectory, node: &str, parent: &str) -> Result<String, String> {
    let (path, actual) = target(scope, node)?;
    if actual != parent {
        return Err(CHANGED.into());
    }
    fs::create_dir(&path).map_err(io)?;
    directory(scope, node).map_err(|e| format!("{UNKNOWN} 创建后未能核对目录。{e}"))
}

pub(super) fn excluded(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".git" || lower.starts_with(".cross-part-") || lower.starts_with(".cross-recovery-")
}

pub fn scan(scope: &ScopedDirectory, node: &str) -> Result<Inventory, String> {
    let root = directory(scope, node)?;
    let mut entries = BTreeMap::new();
    let mut pending = vec![(node.to_owned(), String::new(), root.clone())];
    let mut bytes = 0u64;
    let mut path_bytes = 0;
    while let Some((parent, prefix, expected)) = pending.pop() {
        let path = checked_path(scope.root(), &parent)?;
        if directory(scope, &parent)? != expected {
            return Err(CHANGED.into());
        }
        let modified = fs::metadata(&path).and_then(|m| m.modified()).map_err(io)?;
        for item in fs::read_dir(&path).map_err(io)? {
            let name = item
                .map_err(io)?
                .file_name()
                .into_string()
                .map_err(|_| "同步目录中有非 UTF-8 文件名")?;
            valid_name(&name)?;
            // Generated recoveries are outside the logical sync set. Keep nested
            // ones visible as exclusions so their parent cannot be removed.
            if prefix.is_empty()
                && name
                    .strip_prefix(".cross-recovery-")
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            {
                continue;
            }
            let relative = format!("{prefix}{name}");
            path_bytes += relative.len();
            if entries.len() >= 10_000
                || path_bytes > 2 * 1024 * 1024
                || relative.split('/').count() > 64
            {
                return Err("同步范围过大，请选择较小的子目录。".into());
            }
            let child = if parent.is_empty() {
                name.clone()
            } else {
                format!("{parent}/{name}")
            };
            let meta = fs::symlink_metadata(path.join(&name)).map_err(io)?;
            let entry = if excluded(&name) || is_link(&meta) {
                Entry::Excluded
            } else if meta.is_dir() {
                let id = directory(scope, &child)?;
                pending.push((child, format!("{relative}/"), id.clone()));
                Entry::Directory { identity: id }
            } else if meta.is_file() {
                bytes = bytes.saturating_add(meta.len());
                if bytes > 2 * super::MAX_DIGEST_BYTES {
                    return Err("单侧核验超过 512 MiB，请选择较小的子目录。".into());
                }
                let file = inspect(scope, &child).map_err(|e| format!("{relative}：{e}"))?;
                if file.parent != expected {
                    return Err(CHANGED.into());
                }
                let revision = file.file.ok_or(CHANGED)?;
                if revision.size != meta.len() {
                    return Err(CHANGED.into());
                }
                Entry::File { revision }
            } else {
                Entry::Excluded
            };
            if entries.insert(relative, entry).is_some() {
                return Err(CHANGED.into());
            }
        }
        if directory(scope, &parent)? != expected
            || modified != fs::metadata(&path).and_then(|m| m.modified()).map_err(io)?
        {
            return Err(CHANGED.into());
        }
    }
    Ok(Inventory {
        identity: root,
        entries,
    })
}
