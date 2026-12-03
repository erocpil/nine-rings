//! Explicit Git mutations. The desktop host owns grants and path leases.
use super::{
    args, current_branch, current_head, oid, parse_status, process, Change, Repository,
    STATUS_LIMIT,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceAction {
    Stage {
        path: String,
        old_path: Option<String>,
    },
    Unstage {
        path: String,
        old_path: Option<String>,
    },
    Commit,
    CreateStash {
        include_untracked: bool,
    },
    ApplyStash {
        oid: String,
    },
    StageHunk {
        path: String,
        hunk: usize,
    },
    UnstageHunk {
        path: String,
        hunk: usize,
    },
}

impl WorkspaceAction {
    pub fn touches_worktree(&self) -> bool {
        matches!(self, Self::CreateStash { .. } | Self::ApplyStash { .. })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub(crate) oid: String,
    date: String,
    pub(crate) title: String,
    pub(crate) untracked: Option<String>,
}

fn stashes(repo: &Repository, git: &Path) -> Result<Vec<StashEntry>, String> {
    let raw = command(
        repo,
        git,
        &args([
            "stash",
            "list",
            "-z",
            "--format=%H%x00%P%x00%ci%x00%gs",
            "-n",
            "100",
        ]),
    )?;
    let records: Vec<_> = raw
        .strip_suffix(&[0])
        .unwrap_or(&raw)
        .split(|byte| *byte == 0)
        .collect();
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if records.len() % 4 != 0 {
        return Err("Git returned an invalid stash list.".into());
    }
    records
        .chunks_exact(4)
        .map(|record| {
            let oid = super::oid(text(record[0])?)?.to_owned();
            let parents = text(record[1])?;
            Ok(StashEntry {
                oid,
                date: text(record[2])?.into(),
                title: String::from_utf8_lossy(record[3]).into_owned(),
                untracked: parents
                    .split_whitespace()
                    .nth(2)
                    .map(super::oid)
                    .transpose()?
                    .map(str::to_owned),
            })
        })
        .collect()
}

pub fn list_stashes(repo: &Repository) -> Result<Vec<StashEntry>, String> {
    let git = process::executable(&repo.worktree)?;
    repo.check_configuration(&git)?;
    stashes(repo, &git)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePlan {
    pub revision: String,
    pub head: Option<String>,
    pub changes: Vec<Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceResult {
    pub commit: Option<String>,
}

fn command(repo: &Repository, git: &Path, options: &[OsString]) -> Result<Vec<u8>, String> {
    let mut command = args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
        "-c",
        "rerere.enabled=false",
    ])
    .to_vec();
    command.extend_from_slice(options);
    repo.run(git, &command, STATUS_LIMIT)
}

fn worktree_command(
    repo: &Repository,
    git: &Path,
    options: &[OsString],
) -> Result<Vec<u8>, String> {
    let mut command = args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
        "-c",
        "rerere.enabled=false",
    ])
    .to_vec();
    command.extend_from_slice(options);
    repo.run_worktree_command(git, &command, STATUS_LIMIT)
}

fn text(output: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(output)
        .map(str::trim_end)
        .map_err(|_| "Git returned text that is not UTF-8.".into())
}

fn config_value(repo: &Repository, git: &Path, file: &Path, key: &str) -> Option<String> {
    if !file.is_file() {
        return None;
    }
    let output = command(
        repo,
        git,
        &[
            "config".into(),
            "--no-includes".into(),
            "--file".into(),
            file.into(),
            "--get".into(),
            key.into(),
        ],
    )
    .ok()?;
    text(&output)
        .ok()
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn config_dirs() -> Vec<PathBuf> {
    let home =
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let xdg = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|path| path.join(".config")));
    xdg.into_iter()
        .map(|path| path.join("git/config"))
        .chain(home.into_iter().map(|path| path.join(".gitconfig")))
        .collect()
}

fn check_metadata_tree(path: &Path, recursive: bool) -> Result<(), String> {
    let mut stack = vec![path.to_owned()];
    while let Some(path) = stack.pop() {
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        };
        if path.canonicalize().map_err(|error| error.to_string())? != path {
            return Err("Git metadata must stay inside the authorized repository.".into());
        }
        if meta.is_dir() && recursive {
            for entry in fs::read_dir(&path).map_err(|error| error.to_string())? {
                stack.push(entry.map_err(|error| error.to_string())?.path());
            }
        }
    }
    Ok(())
}

fn check_write(repo: &Repository, git: &Path) -> Result<(), String> {
    repo.check_configuration(git)?;
    for dir in [&repo.metadata, &repo.common] {
        for name in [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
        ] {
            if fs::symlink_metadata(dir.join(name)).is_ok() {
                return Err(
                    "Finish the in-progress Git operation before modifying this repository.".into(),
                );
            }
        }
        for name in ["refs", "logs"] {
            check_metadata_tree(&dir.join(name), true)?;
        }
    }
    for entry in fs::read_dir(repo.common.join("objects")).map_err(|error| error.to_string())? {
        check_metadata_tree(&entry.map_err(|error| error.to_string())?.path(), false)?;
    }
    Ok(())
}

fn check_worktree_write(repo: &Repository, git: &Path) -> Result<(), String> {
    let keys = command(
        repo,
        git,
        &args(["config", "--name-only", "--null", "--list"]),
    )?;
    if keys
        .split(|byte| *byte == 0)
        .any(|key| key.starts_with(b"merge.") && key.ends_with(b".driver"))
    {
        return Err("This repository uses a custom merge driver. Use your configured Git client for working tree operations.".into());
    }
    Ok(())
}

fn file_stamp(repo: &Repository, git: &Path, path: &Path) -> Result<String, String> {
    match fs::symlink_metadata(path) {
        Ok(meta)
            if meta.is_file()
                && path.canonicalize().map_err(|error| error.to_string())? == path =>
        {
            let output = command(
                repo,
                git,
                &[
                    "hash-object".into(),
                    "--no-filters".into(),
                    "--".into(),
                    path.into(),
                ],
            )?;
            let hash = oid(text(&output)?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                Ok(format!("{hash}:{}", meta.permissions().mode()))
            }
            #[cfg(not(unix))]
            Ok(hash.to_owned())
        }
        Ok(_) => Err("This action supports regular files and deleted files.".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok("-".into()),
        Err(error) => Err(error.to_string()),
    }
}

fn status(repo: &Repository, git: &Path) -> Result<super::Status, String> {
    parse_status(&command(
        repo,
        git,
        &args([
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "-z",
            "-M",
        ]),
    )?)
}

fn selection(change: &Change) -> impl Iterator<Item = &str> {
    std::iter::once(change.path.as_str()).chain(change.old_path.as_deref())
}

fn hunk_patch(
    repo: &Repository,
    git: &Path,
    stage: bool,
    path: &str,
    hunk: usize,
) -> Result<String, String> {
    repo.validate_path(path)?;
    let mut options = vec!["diff".into()];
    if !stage {
        options.push("--cached".into());
    }
    options.extend(args([
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        "-M",
        "--",
        path,
    ]));
    let raw = repo.run(git, &options, super::PATCH_EXPANDED_LIMIT)?;
    let patch = std::str::from_utf8(&raw).map_err(|_| "Only UTF-8 text hunks can be applied.")?;
    let start = patch
        .find("\n@@ -")
        .ok_or("There are no editable text hunks in this diff.")?
        + 1;
    let head = &patch[..start];
    if patch
        .lines()
        .filter(|line| line.starts_with("diff --git "))
        .count()
        != 1
        || head.lines().any(|line| {
            [
                "old mode ",
                "new mode ",
                "new file mode ",
                "deleted file mode ",
                "rename from ",
                "copy from ",
            ]
            .iter()
            .any(|prefix| line.starts_with(prefix))
        })
    {
        return Err("Stage this file as a whole to include its path or mode change.".into());
    }
    let boundaries: Vec<_> = std::iter::once(start)
        .chain(
            patch[start..]
                .match_indices("\n@@ -")
                .map(|(index, _)| start + index + 1),
        )
        .chain(std::iter::once(patch.len()))
        .collect();
    let Some(range) = boundaries.windows(2).nth(hunk) else {
        return Err("The selected hunk changed. Refresh the diff.".into());
    };
    Ok(format!("{head}{}", &patch[range[0]..range[1]]))
}

fn apply_hunk(
    repo: &Repository,
    git: &Path,
    patch: &str,
    reverse: bool,
    check: bool,
) -> Result<(), String> {
    let mut command = args(["apply", "--cached", "--whitespace=nowarn"]).to_vec();
    if reverse {
        command.push("--reverse".into());
    }
    if check {
        command.push("--check".into());
    }
    command.push("-".into());
    repo.run_with_input(git, &command, STATUS_LIMIT, patch.as_bytes().to_vec())?;
    Ok(())
}

fn plan(repo: &Repository, git: &Path, action: &WorkspaceAction) -> Result<WorkspacePlan, String> {
    check_write(repo, git)?;
    if action.touches_worktree() {
        check_worktree_write(repo, git)?;
    }
    let head = current_head(repo, git)?;
    let branch = current_branch(repo, git)?;
    let index = file_stamp(repo, git, &repo.metadata.join("index"))?;
    let status = status(repo, git)?;
    if status.head != head || status.changes.iter().any(|change| change.conflict) {
        return Err(
            "The repository changed or contains unresolved conflicts. Refresh Git Review.".into(),
        );
    }
    let mut revision = format!("{branch}:{}:{index}", head.as_deref().unwrap_or("-"));
    let mut patch = None;
    let changes = match action {
        WorkspaceAction::Commit => {
            let staged: Vec<_> = status
                .changes
                .into_iter()
                .filter(|file| !matches!(file.index, '.' | '?'))
                .collect();
            if staged.is_empty() {
                return Err("There are no staged changes to commit.".into());
            }
            staged
        }
        WorkspaceAction::CreateStash { include_untracked } => {
            if head.is_none() {
                return Err("Create a first commit before saving a stash.".into());
            }
            let changes: Vec<_> = status
                .changes
                .into_iter()
                .filter(|file| *include_untracked || file.working != '?')
                .collect();
            if changes.is_empty() {
                return Err("There are no changes to stash.".into());
            }
            for file in &changes {
                if !file.addressable {
                    return Err("A changed path cannot be addressed by the stash preview.".into());
                }
                for name in selection(file) {
                    revision.push(':');
                    revision.push_str(&file_stamp(repo, git, &repo.validate_path(name)?)?);
                }
            }
            changes
        }
        WorkspaceAction::ApplyStash { oid: target } => {
            oid(target)?;
            if !status.changes.is_empty() {
                return Err("Apply a stash to a clean working tree and index.".into());
            }
            let stash = stashes(repo, git)?
                .into_iter()
                .find(|entry| entry.oid == *target)
                .ok_or("The stash is no longer available. Refresh the stash list.")?;
            revision.push(':');
            revision.push_str(target);
            let mut files = super::commit_files(repo, git, target, None)?;
            if let Some(untracked) = stash.untracked {
                files.extend(super::commit_files(repo, git, &untracked, None)?);
            }
            files
        }
        WorkspaceAction::StageHunk { path, hunk } | WorkspaceAction::UnstageHunk { path, hunk } => {
            let stage = matches!(action, WorkspaceAction::StageHunk { .. });
            let file = status
                .changes
                .into_iter()
                .find(|file| {
                    file.addressable
                        && file.old_path.is_none()
                        && &file.path == path
                        && if stage {
                            file.working == 'M'
                        } else {
                            file.index == 'M'
                        }
                })
                .ok_or("The selected text change is unavailable.")?;
            let selected = hunk_patch(repo, git, stage, path, *hunk)?;
            let digest = repo.run_with_input(
                git,
                &args(["hash-object", "--stdin"]),
                256,
                selected.as_bytes().to_vec(),
            )?;
            revision.push(':');
            revision.push_str(oid(text(&digest)?)?);
            patch = Some(selected);
            vec![file]
        }
        WorkspaceAction::Stage { path, old_path } | WorkspaceAction::Unstage { path, old_path } => {
            let stage = matches!(action, WorkspaceAction::Stage { .. });
            let change = status
                .changes
                .into_iter()
                .find(|entry| {
                    entry.addressable
                        && &entry.path == path
                        && &entry.old_path == old_path
                        && if stage {
                            entry.working != '.'
                        } else {
                            !matches!(entry.index, '.' | '?')
                        }
                })
                .ok_or("The selected file no longer has that change. Refresh Git Review.")?;
            for name in selection(&change) {
                let path = repo.validate_path(name)?;
                let entry = command(
                    repo,
                    git,
                    &[
                        "ls-files".into(),
                        "--stage".into(),
                        "-z".into(),
                        "--".into(),
                        name.into(),
                    ],
                )?;
                if entry
                    .split(|byte| *byte == 0)
                    .any(|line| line.starts_with(b"160000 "))
                {
                    return Err("Use an external Git client to modify submodule entries.".into());
                }
                if stage {
                    revision.push(':');
                    revision.push_str(&file_stamp(repo, git, &path)?);
                }
            }
            vec![change]
        }
    };
    if current_head(repo, git)? != head
        || current_branch(repo, git)? != branch
        || file_stamp(repo, git, &repo.metadata.join("index"))? != index
    {
        return Err("HEAD or the index changed. Review the current staged contents first.".into());
    }
    Ok(WorkspacePlan {
        revision,
        head,
        changes,
        patch,
    })
}

pub fn prepare(repo: &Repository, action: &WorkspaceAction) -> Result<WorkspacePlan, String> {
    plan(repo, &process::executable(&repo.worktree)?, action)
}

fn commit_options(repo: &Repository, git: &Path) -> Result<Vec<OsString>, String> {
    let global = config_dirs();
    let local = [
        repo.common.join("config"),
        repo.metadata.join("config.worktree"),
    ];
    let value = |key| {
        global
            .iter()
            .chain(local.iter())
            .rev()
            .find_map(|file| config_value(repo, git, file, key))
    };
    if value("core.hookspath").is_some()
        || value("commit.gpgsign").is_some_and(|value| {
            !matches!(
                value.to_ascii_lowercase().as_str(),
                "false" | "no" | "off" | "0"
            )
        })
    {
        return Err("This repository uses custom Git hooks or commit signing. Commit using your configured Git client.".into());
    }
    if let Ok(hooks) = fs::read_dir(repo.common.join("hooks")) {
        if hooks
            .flatten()
            .any(|entry| !entry.file_name().to_string_lossy().ends_with(".sample"))
        {
            return Err(
                "This repository has Git hooks. Commit using your configured Git client.".into(),
            );
        }
    }
    let name = value("user.name").ok_or("Configure Git user.name before committing.")?;
    let email = value("user.email").ok_or("Configure Git user.email before committing.")?;
    Ok(vec![
        "-c".into(),
        format!("user.name={name}").into(),
        "-c".into(),
        format!("user.email={email}").into(),
    ])
}

pub fn write(
    repo: &Repository,
    action: &WorkspaceAction,
    expected: &str,
    message: Option<&str>,
) -> Result<WorkspaceResult, String> {
    let git = process::executable(&repo.worktree)?;
    let current = plan(repo, &git, action)?;
    if current.revision != expected {
        return Err("The reviewed Git state changed. Review it again before proceeding.".into());
    }
    let commit = match action {
        WorkspaceAction::Stage { .. } => {
            let mut arguments = args(["add", "-A", "--"]).to_vec();
            arguments.extend(selection(&current.changes[0]).map(OsString::from));
            command(repo, &git, &arguments)?;
            None
        }
        WorkspaceAction::Unstage { .. } => {
            let mut arguments = if current.head.is_some() {
                args(["reset", "-q", "HEAD", "--"]).to_vec()
            } else {
                args(["update-index", "--force-remove", "--"]).to_vec()
            };
            arguments.extend(selection(&current.changes[0]).map(OsString::from));
            command(repo, &git, &arguments)?;
            None
        }
        WorkspaceAction::Commit => {
            let message = message
                .map(str::trim)
                .filter(|value| !value.is_empty() && value.len() <= 8192 && !value.contains('\0'))
                .ok_or("Enter a commit message of at most 8 KiB.")?;
            let mut arguments = commit_options(repo, &git)?;
            let tree = command(repo, &git, &args(["write-tree"]))?;
            arguments.extend(args([
                "commit",
                "--no-gpg-sign",
                "--no-verify",
                "--message",
                message,
            ]));
            command(repo, &git, &arguments)?;
            let new = current_head(repo, &git)?
                .ok_or("Could not verify the new commit. Refresh Git Review.")?;
            let verified = command(repo, &git, &args(["show", "-s", "--format=%T %P", &new]))?;
            let actual = text(&verified)?.trim();
            let expected = format!("{} {}", text(&tree)?, current.head.as_deref().unwrap_or(""));
            if actual != expected.trim() {
                return Err(format!("Created {new}, but its parent or tree differs from the review. Inspect the commit before continuing."));
            }
            Some(new)
        }
        WorkspaceAction::CreateStash { include_untracked } => {
            let title = message
                .map(str::trim)
                .filter(|value| {
                    !value.is_empty() && value.len() <= 256 && !value.contains(['\0', '\r', '\n'])
                })
                .ok_or("Enter a one-line stash description of at most 256 bytes.")?;
            let mut arguments = args(["stash", "push", "--message", title]).to_vec();
            if *include_untracked {
                arguments.push("--include-untracked".into());
            }
            worktree_command(repo, &git, &arguments)?;
            None
        }
        WorkspaceAction::ApplyStash { oid } => {
            worktree_command(repo, &git, &args(["stash", "apply", oid]))?;
            None
        }
        WorkspaceAction::StageHunk { .. } | WorkspaceAction::UnstageHunk { .. } => {
            let patch = current
                .patch
                .as_deref()
                .ok_or("The reviewed patch is unavailable.")?;
            let reverse = matches!(action, WorkspaceAction::UnstageHunk { .. });
            apply_hunk(repo, &git, patch, reverse, true)?;
            if plan(repo, &git, action)?.revision != current.revision {
                return Err("The selected hunk or index changed. Review the current diff.".into());
            }
            apply_hunk(repo, &git, patch, reverse, false)?;
            None
        }
    };
    Ok(WorkspaceResult { commit })
}
