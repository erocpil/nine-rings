use super::{args, oid, repository::read_file_limited, Repository, PATCH_EXPANDED_LIMIT};
use serde::Serialize;
use std::{fs, io::ErrorKind, path::Path};

#[derive(Debug, Serialize)]
pub struct ConflictText {
    pub(crate) text: Option<String>,
    note: Option<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct ConflictVersions {
    pub(crate) base: Option<ConflictText>,
    pub(crate) ours: Option<ConflictText>,
    pub(crate) theirs: Option<ConflictText>,
    pub(crate) working: Option<ConflictText>,
}

impl ConflictText {
    fn read(bytes: Option<Vec<u8>>) -> Self {
        let (text, note) = match bytes {
            None => (
                None,
                Some("This version exceeds the conflict preview limit."),
            ),
            Some(bytes) => match String::from_utf8(bytes) {
                Ok(text) if !text.contains('\0') => (Some(text), None),
                _ => (
                    None,
                    Some("This version is binary or uses an unsupported encoding."),
                ),
            },
        };
        Self { text, note }
    }
}

pub fn versions(repo: &Repository, git: &Path, name: &str) -> Result<ConflictVersions, String> {
    let path = repo.validate_path(name)?;
    let entries = repo.run(git, &args(["ls-files", "-u", "-z", "--", name]), 32 * 1024)?;
    if entries.is_empty() {
        return Err("This file is no longer in conflict. Refresh Git Review.".into());
    }
    let mut stages = [None, None, None];
    for entry in entries
        .split(|byte| *byte == 0)
        .filter(|row| !row.is_empty())
    {
        let (header, file) = std::str::from_utf8(entry)
            .ok()
            .and_then(|row| row.split_once('\t'))
            .ok_or("Git returned an invalid conflict entry.")?;
        if file != name {
            return Err("The conflict path changed. Refresh Git Review.".into());
        }
        let mut fields = header.split_whitespace();
        let mode = fields.next().ok_or("Git returned no conflict file mode.")?;
        let object = oid(fields.next().ok_or("Git returned no conflict object ID.")?)?;
        let stage = match fields.next() {
            Some("1") => 0,
            Some("2") => 1,
            Some("3") => 2,
            _ => return Err("Git returned an invalid conflict stage.".into()),
        };
        stages[stage] = Some(if matches!(mode, "100644" | "100755") {
            ConflictText::read(repo.run_limited(
                git,
                &args(["cat-file", "blob", object]),
                PATCH_EXPANDED_LIMIT,
            )?)
        } else {
            ConflictText {
                text: None,
                note: Some("This version is a link or submodule."),
            }
        });
    }
    let working = working_copy(&path)?;
    if repo.run(git, &args(["ls-files", "-u", "-z", "--", name]), 32 * 1024)? != entries {
        return Err("The conflict changed while it was being read. Refresh Git Review.".into());
    }
    let [base, ours, theirs] = stages;
    Ok(ConflictVersions {
        base,
        ours,
        theirs,
        working,
    })
}

fn working_copy(path: &Path) -> Result<Option<ConflictText>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && path.canonicalize().ok().as_deref() == Some(path) => {
            read_file_limited(path, PATCH_EXPANDED_LIMIT as u64)
                .map(|bytes| Some(ConflictText::read(bytes)))
        }
        Ok(_) => Ok(Some(ConflictText {
            text: None,
            note: Some("The working copy is not a regular file."),
        })),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn review_resolution(path: &Path) -> Result<String, String> {
    let Some(working) = working_copy(path)? else {
        return Ok("The working copy is absent. The resolution records its deletion.".into());
    };
    let text = working.text.ok_or(
        working
            .note
            .unwrap_or("The working copy cannot be reviewed."),
    )?;
    if text
        .lines()
        .any(|line| line.starts_with("<<<<<<< ") || line.starts_with(">>>>>>> "))
    {
        return Err(
            "Remove the conflict markers and save the working file before marking it resolved."
                .into(),
        );
    }
    Ok(text)
}
