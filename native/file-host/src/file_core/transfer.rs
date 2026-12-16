//! A directory grant is the only way to name an endpoint. Review evidence
//! travels with the operation; temporary paths and file handles never do.
use super::{
    checked_path, file_version_hint, is_link, move_exclusive, open_save_source,
    save_digest_with_limit, save_io, stat_version_hint, valid_name, ScopedDirectory,
    MAX_DIGEST_BYTES,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

pub const CHUNK: usize = 512 * 1024;
pub const UNKNOWN: &str = "TRANSFER_UNKNOWN:";
pub mod inventory;
pub mod retire;
const CHANGED: &str = "目录或文件在预览后已变化，请重新比较。";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Revision {
    pub digest: String,
    pub size: u64,
    pub stamp: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub parent: String,
    pub file: Option<Revision>,
}

fn io(error: std::io::Error) -> String {
    error.to_string()
}

fn identity(path: &Path) -> Result<String, String> {
    let meta = fs::symlink_metadata(path).map_err(io)?;
    if is_link(&meta) {
        return Err("传输不跟随链接。".into());
    }
    stat_version_hint(path, &meta)
        .file_identity
        .ok_or_else(|| "无法核对文件身份。".to_owned())
}

fn stamp(file: &File) -> Result<String, String> {
    let meta = file.metadata().map_err(io)?;
    if !meta.is_file() || is_link(&meta) || meta.len() > MAX_DIGEST_BYTES {
        return Err("传输仅支持不超过 256 MiB 的普通文件。".into());
    }
    let hint = file_version_hint(&meta, Some(file));
    let id = hint.file_identity.ok_or("无法确认文件身份。")?;
    Ok(format!(
        "{id}:{:?}:{:?}",
        meta.modified().map_err(io)?,
        hint.change_stamp
    ))
}

fn target(scope: &ScopedDirectory, node: &str) -> Result<(PathBuf, String), String> {
    let (parent, name) = node.rsplit_once('/').unwrap_or(("", node));
    valid_name(name)?;
    if node.starts_with('/') || name.starts_with(".cross-part-") {
        return Err("无效的传输路径。".into());
    }
    let directory = checked_path(scope.root(), parent)?;
    if !directory.is_dir() {
        return Err("目标父目录不存在。".into());
    }
    Ok((directory.join(name), identity(&directory)?))
}

pub fn inspect(scope: &ScopedDirectory, node: &str) -> Result<Review, String> {
    let (path, parent) = target(scope, node)?;
    let meta = match fs::symlink_metadata(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Ok(Review { parent, file: None })
        }
        Err(error) => return Err(io(error)),
    };
    if !meta.is_file() || is_link(&meta) {
        return Err("只能传输普通文件，不能替换目录或链接。".into());
    }
    let file = open_save_source(&path).map_err(io)?;
    let before = stamp(&file)?;
    let size = file.metadata().map_err(io)?.len();
    let digest = super::digest_stream(&file, size)?;
    if stamp(&file)? != before
        || target(scope, node)? != (path.clone(), parent.clone())
        || stamp(&open_save_source(&path).map_err(io)?)? != before
    {
        return Err(CHANGED.into());
    }
    Ok(Review {
        parent,
        file: Some(Revision {
            size,
            digest,
            stamp: before,
        }),
    })
}

pub fn read_chunk(
    scope: &ScopedDirectory,
    node: &str,
    review: &Review,
    offset: u64,
) -> Result<Vec<u8>, String> {
    let expected = review.file.as_ref().ok_or(CHANGED)?;
    let (path, parent) = target(scope, node)?;
    if parent != review.parent
        || offset >= expected.size
        || checked_path(scope.root(), node)? != path
    {
        return Err(CHANGED.into());
    }
    let mut file = open_save_source(&path).map_err(io)?;
    if stamp(&file)? != expected.stamp || file.metadata().map_err(io)?.len() != expected.size {
        return Err(CHANGED.into());
    }
    file.seek(SeekFrom::Start(offset)).map_err(io)?;
    let mut bytes = vec![0; (expected.size - offset).min(CHUNK as u64) as usize];
    file.read_exact(&mut bytes).map_err(io)?;
    if stamp(&file)? != expected.stamp {
        return Err(CHANGED.into());
    }
    Ok(bytes)
}

/// One private staged file per receiver. Drop also runs when SSH closes mid-file.
pub struct Incoming {
    node: String,
    review: Review,
    source: Revision,
    part: PathBuf,
    part_id: String,
    file: Option<File>,
    offset: u64,
    cleanup: bool,
    replacing: Option<super::SaveMetadata>,
}

impl Drop for Incoming {
    fn drop(&mut self) {
        drop(self.file.take());
        // If someone substituted another path, it no longer belongs to us.
        if self.cleanup && identity(&self.part).as_ref() == Ok(&self.part_id) {
            let _ = fs::remove_file(&self.part);
        }
    }
}

impl Incoming {
    pub fn begin(
        scope: &ScopedDirectory,
        node: String,
        review: Review,
        source: Revision,
    ) -> Result<Self, String> {
        if source.size > MAX_DIGEST_BYTES
            || source.digest.len() != 64
            || !source.digest.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("无效的传输大小或摘要。".into());
        }
        if inspect(scope, &node)? != review {
            return Err("同名目标已存在或父目录已变化，请重新比较。".into());
        }
        let (path, parent) = target(scope, &node)?;
        if parent != review.parent {
            return Err(CHANGED.into());
        }
        let replacing = if let Some(previous) = &review.file {
            if previous.digest == source.digest {
                return Err("目标内容已相同，请重新比较。".into());
            }
            super::require_single_save_link(&path)?;
            let meta = super::SaveMetadata::read(&path)?;
            if meta.permissions.readonly() {
                return Err("目标为只读文件。".into());
            }
            Some(meta)
        } else {
            None
        };
        let part = path.with_file_name(format!(".cross-part-{}", uuid::Uuid::new_v4()));
        let file = save_io::open_staged(&part, true).map_err(io)?;
        let part_id = match file
            .metadata()
            .ok()
            .and_then(|meta| file_version_hint(&meta, Some(&file)).file_identity)
        {
            Some(id) => id,
            None => {
                drop(file);
                let _ = fs::remove_file(part);
                return Err("无法核对暂存文件身份。".into());
            }
        };
        Ok(Self {
            node,
            review,
            source,
            part,
            part_id,
            file: Some(file),
            offset: 0,
            cleanup: true,
            replacing,
        })
    }

    pub fn append(&mut self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        if offset != self.offset
            || bytes.is_empty()
            || bytes.len() > CHUNK
            || bytes.len() as u64 > self.source.size - self.offset
        {
            return Err("传输分段超出范围或顺序不符。".into());
        }
        self.file
            .as_mut()
            .ok_or(CHANGED)?
            .write_all(bytes)
            .map_err(io)?;
        self.offset += bytes.len() as u64;
        Ok(())
    }

    pub fn publish(mut self, scope: &ScopedDirectory) -> Result<Review, String> {
        if self.offset != self.source.size {
            return Err("尚未收到完整文件。".into());
        }
        let (path, parent) = target(scope, &self.node)?;
        if parent != self.review.parent || identity(&self.part)? != self.part_id {
            return Err(CHANGED.into());
        }
        let mut file = self.file.take().ok_or(CHANGED)?;
        save_io::write_staged(
            &mut file,
            &[],
            self.replacing.as_ref().map(|meta| (path.as_path(), meta)),
        )?;
        drop(file);
        let directory = path.parent().ok_or(CHANGED)?;
        if parent != self.review.parent
            || self.part.parent() != Some(directory)
            || identity(&self.part)? != self.part_id
            || save_digest_with_limit(&self.part, MAX_DIGEST_BYTES)? != self.source.digest
            || inspect(scope, &self.node)? != self.review
        {
            return Err(CHANGED.into());
        }
        if let (Some(previous), Some(metadata)) = (&self.review.file, &self.replacing) {
            if super::SaveMetadata::read(&path)? != *metadata {
                return Err(CHANGED.into());
            }
            let result = super::publish_save(
                &self.part,
                &path,
                &previous.digest,
                metadata,
                &self.source.digest,
                MAX_DIGEST_BYTES,
                || {},
            );
            // After exchange the staging name can own the displaced original.
            if result
                .as_ref()
                .is_err_and(|e| e.starts_with("SAVE_PUBLISHED:"))
            {
                self.cleanup = false;
            }
            result?;
        } else {
            move_exclusive(&self.part, &path).map_err(io)?;
        }
        self.cleanup = false;
        let verify = || -> Result<Review, String> {
            save_io::sync_publication(directory)?;
            let result = inspect(scope, &self.node)?;
            if result.parent != parent
                || result.file.as_ref().map(|file| &file.digest) != Some(&self.source.digest)
            {
                return Err(CHANGED.into());
            }
            Ok(result)
        };
        verify().map_err(|e| format!("{UNKNOWN} 传输后未能核验目标，请重新比较。{e}"))
    }
}
