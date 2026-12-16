//! Mirror removals are reversible renames within the reviewed target tree.
//! Never recursively delete or move a non-empty directory.
use super::{
    checked_path, identity, inspect,
    inventory::{directory, excluded, Entry},
    io, is_link, move_exclusive, save_io, target, valid_name, ScopedDirectory, CHANGED, UNKNOWN,
};
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Removal {
    pub base: String,
    pub identity: String,
    pub relative: String,
    pub parent: String,
    pub expected: Entry,
}

fn child(base: &str, relative: &str) -> Result<String, String> {
    for name in relative.split('/') {
        valid_name(name)?;
        if excluded(name) {
            return Err("不能移除同步排除项。".into());
        }
    }
    Ok(if base.is_empty() {
        relative.to_owned()
    } else {
        format!("{base}/{relative}")
    })
}

pub fn missing(
    scope: &ScopedDirectory,
    base: &str,
    root: &str,
    relative: &str,
) -> Result<(), String> {
    let node = child(base, relative)?;
    if directory(scope, base)? != root {
        return Err(CHANGED.into());
    }
    match super::super::checked_path_io(scope.root(), &node) {
        Err(e) if e.kind() == ErrorKind::NotFound && directory(scope, base)? == root => Ok(()),
        _ => Err("无法确认来源仍缺少该项目，请重新比较。".into()),
    }
}

fn empty(path: &Path) -> Result<(), String> {
    if fs::read_dir(path).map_err(io)?.next().is_some() {
        return Err("只允许移走已核对的空目录。".into());
    }
    Ok(())
}

fn verify(scope: &ScopedDirectory, request: &Removal, node: &str) -> Result<String, String> {
    let (path, parent) = target(scope, node)?;
    if parent != request.parent || directory(scope, &request.base)? != request.identity {
        return Err(CHANGED.into());
    }
    let metadata = fs::symlink_metadata(&path).map_err(io)?;
    if is_link(&metadata) || metadata.permissions().readonly() {
        return Err("不能移除链接或只读项目。".into());
    }
    let id = identity(&path)?;
    match &request.expected {
        Entry::File { revision } if metadata.is_file() => {
            super::super::require_single_save_link(&path)?;
            let review = inspect(scope, node)?;
            if review.parent != parent || review.file.as_ref() != Some(revision) {
                return Err(CHANGED.into());
            }
        }
        Entry::Directory { identity } if metadata.is_dir() && *identity == id => empty(&path)?,
        _ => return Err(CHANGED.into()),
    }
    Ok(id)
}

pub fn retire(scope: &ScopedDirectory, request: &Removal) -> Result<String, String> {
    let node = child(&request.base, &request.relative)?;
    let original = checked_path(scope.root(), &node)?;
    let root = checked_path(scope.root(), &request.base)?;
    let original_parent = original.parent().ok_or(CHANGED)?;
    let id = verify(scope, request, &node)?;
    let name = format!(".cross-recovery-{}", uuid::Uuid::new_v4());
    let recovery = root.join(&name);
    let backup_node = [request.base.as_str(), &name, &request.relative]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    // Preserve the path even if a disconnect prevents the client receiving
    // the receipt. Each private recovery has a single original item.
    let backup = recovery.join(&request.relative);
    let backup_parent = backup.parent().ok_or(CHANGED)?;
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    builder.create(&recovery).map_err(io)?;
    let mut parents = vec![recovery.clone()];
    let moved = (|| {
        let mut inside = recovery.clone();
        if let Some((parent, _)) = request.relative.rsplit_once('/') {
            for component in parent.split('/') {
                inside.push(component);
                builder.create(&inside).map_err(io)?;
                parents.push(inside.clone());
            }
        }
        if checked_path(scope.root(), &node)? != original
            || directory(scope, &request.base)? != request.identity
            || identity(original_parent)? != request.parent
            || identity(&original)? != id
            || checked_path(scope.root(), backup_node.rsplit_once('/').ok_or(CHANGED)?.0)?
                != backup_parent
        {
            return Err(CHANGED.into());
        }
        move_exclusive(&original, &backup).map_err(io)
    })();
    if let Err(error) = moved {
        for dir in parents.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
        return Err(error);
    }
    let confirmed = (|| {
        if checked_path(scope.root(), &backup_node)? != backup || identity(&backup)? != id {
            return Err(CHANGED.into());
        }
        match &request.expected {
            Entry::File { revision } => {
                let actual = inspect(scope, &backup_node)?.file.ok_or(CHANGED)?;
                if actual.digest != revision.digest || actual.size != revision.size {
                    return Err(CHANGED.into());
                }
            }
            Entry::Directory { .. } => empty(&backup)?,
            Entry::Excluded => return Err(CHANGED.into()),
        }
        for dir in parents.iter().rev() {
            save_io::sync_publication(dir)?;
        }
        save_io::sync_publication(&root)?;
        save_io::sync_publication(original_parent)
    })();
    if let Err(error) = confirmed {
        if checked_path(scope.root(), &backup_node).as_ref() == Ok(&backup)
            && identity(original_parent).as_ref() == Ok(&request.parent)
            && target(scope, &node)
                .is_ok_and(|(path, parent)| path == original && parent == request.parent)
            && move_exclusive(&backup, &original).is_ok()
        {
            for dir in parents.iter().rev() {
                let _ = fs::remove_dir(dir);
            }
            return Err(format!("移除后核验失败，已退回原位置。{error}"));
        }
        return Err(format!("{UNKNOWN} 请核对恢复路径 {backup_node}。{error}"));
    }
    Ok(backup_node)
}
