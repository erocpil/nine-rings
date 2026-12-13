//! Explicit Git mutations. The desktop host owns grants and path leases.
use super::{
    args, current_branch, current_head, oid, parse_status, process, Change, Repository,
    STATUS_LIMIT,
};
use serde::{Deserialize, Serialize};
mod index_transaction;
mod updates;
pub use index_transaction::write_index;
use std::{
    collections::HashSet,
    ffi::OsString,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
pub use updates::write_reported;

const FILE_SELECTION_LIMIT: usize = 100;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    pub(crate) path: String,
    pub(crate) old_path: Option<String>,
}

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
    StageFiles {
        files: Vec<WorkspaceFile>,
    },
    UnstageFiles {
        files: Vec<WorkspaceFile>,
    },
    ResolveConflict {
        path: String,
    },
    FetchUpstream,
    FastForwardUpstream,
    PushUpstream,
    Commit,
    CompleteMerge,
    CreateStash {
        include_untracked: bool,
    },
    ApplyStash {
        oid: String,
    },
    DropStash {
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
    CreateBranch {
        branch: String,
    },
    SwitchBranch {
        branch: String,
    },
    RenameBranch {
        branch: String,
        name: String,
    },
    DeleteBranch {
        branch: String,
    },
    AddWorktree {
        branch: String,
        path: String,
    },
    RemoveWorktree {
        path: String,
    },
}

impl WorkspaceAction {
    pub fn touches_worktree(&self) -> bool {
        matches!(
            self,
            Self::CreateStash { .. }
                | Self::ApplyStash { .. }
                | Self::SwitchBranch { .. }
                | Self::FastForwardUpstream
        )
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
    let (entries, remainder) = records.as_chunks::<4>();
    debug_assert!(remainder.is_empty());
    entries
        .iter()
        .map(|[oid, parents, date, title]| {
            let oid = super::oid(text(oid)?)?.to_owned();
            let parents = text(parents)?;
            Ok(StashEntry {
                oid,
                date: text(date)?.into(),
                title: String::from_utf8_lossy(title).into_owned(),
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    #[serde(skip)]
    upstream: Option<(super::upstream::Upstream, Option<String>)>,
    #[serde(skip)]
    branch: String,
    #[serde(skip)]
    switch_target: Option<String>,
    #[serde(skip)]
    merge_parent: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceResult {
    pub commit: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<updates::OperationReport>,
}

#[derive(Serialize)]
pub struct LocalBranch {
    pub name: String,
    pub oid: String,
}

pub struct WorktreeEntry {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub head: Option<String>,
}

pub struct BranchInventory {
    pub current: String,
    pub branches: Vec<LocalBranch>,
    pub worktrees: Vec<WorktreeEntry>,
}

fn inventory(repo: &Repository, git: &Path) -> Result<BranchInventory, String> {
    let refs = command(
        repo,
        git,
        &args([
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            "refs/heads",
        ]),
    )?;
    let mut branches = Vec::new();
    for row in text(&refs)?.lines() {
        let (name, id) = row
            .split_once('\0')
            .ok_or("Git returned an invalid local branch.")?;
        branches.push(LocalBranch {
            name: name
                .strip_prefix("refs/heads/")
                .ok_or("Invalid local ref")?
                .to_owned(),
            oid: oid(id)?.to_owned(),
        });
    }
    let trees = command(repo, git, &args(["worktree", "list", "--porcelain", "-z"]))?;
    let mut worktrees = Vec::new();
    for field in trees.split(|byte| *byte == 0) {
        if let Some(path) = field.strip_prefix(b"worktree ") {
            worktrees.push(WorktreeEntry {
                path: PathBuf::from(
                    std::str::from_utf8(path).map_err(|_| "A worktree path is not UTF-8")?,
                ),
                branch: None,
                head: None,
            });
        } else if let Some(tree) = worktrees.last_mut() {
            if let Some(branch) = field.strip_prefix(b"branch refs/heads/") {
                tree.branch = Some(text(branch)?.into());
            } else if let Some(head) = field.strip_prefix(b"HEAD ") {
                tree.head = Some(oid(text(head)?)?.to_owned());
            }
        }
    }
    Ok(BranchInventory {
        current: current_branch(repo, git)?,
        branches,
        worktrees,
    })
}

pub fn list_branches(repo: &Repository) -> Result<BranchInventory, String> {
    let git = process::executable(&repo.worktree)?;
    repo.check_configuration(&git)?;
    inventory(repo, &git)
}

fn validate_branch(repo: &Repository, git: &Path, branch: &str) -> Result<(), String> {
    if branch.is_empty()
        || branch.len() > 1024
        || branch.starts_with('-')
        || branch == "HEAD"
        || branch.contains('\0')
    {
        return Err("Enter a valid local branch name.".into());
    }
    command(
        repo,
        git,
        &args(["check-ref-format", &format!("refs/heads/{branch}")]),
    )
    .map(|_| ())
}

fn available_tip(repo: &Repository, git: &Path, branch: &str) -> Result<String, String> {
    validate_branch(repo, git, branch)?;
    let state = inventory(repo, git)?;
    if state
        .worktrees
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch))
    {
        return Err("This branch is already checked out in a worktree.".into());
    }
    state
        .branches
        .into_iter()
        .find(|item| item.name == branch)
        .map(|item| item.oid)
        .ok_or_else(|| "The local branch no longer exists.".into())
}

fn removable_worktree(repo: &Repository, git: &Path, path: &str) -> Result<Repository, String> {
    let destination = Path::new(path);
    let scope = repo
        .common
        .ancestors()
        .find(|base| destination.starts_with(base))
        .ok_or("The linked worktree is unavailable.")?;
    if destination.starts_with(&repo.worktree)
        || destination.canonicalize().ok().as_deref() != Some(destination)
        || !inventory(repo, git)?
            .worktrees
            .iter()
            .any(|entry| entry.path.canonicalize().ok().as_deref() == Some(destination))
    {
        return Err("Choose an existing linked worktree outside the current checkout.".into());
    }
    let peer =
        Repository::discover(scope, destination)?.ok_or("The linked worktree is unavailable.")?;
    if peer.common != repo.common || peer.metadata == peer.common || peer.worktree != destination {
        return Err("Only a linked worktree of this repository can be removed.".into());
    }
    check_write(&peer, git, false)?;
    let pending = command(
        &peer,
        git,
        &args([
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--ignored=matching",
            "--ignore-submodules=all",
        ]),
    )?;
    if !pending.is_empty() {
        return Err("The worktree has changes, untracked files or ignored files. Review it before removing it.".into());
    }
    Ok(peer)
}

fn reviewed_stash(
    repo: &Repository,
    git: &Path,
    target: &str,
    unique: bool,
) -> Result<(usize, Vec<StashEntry>), String> {
    oid(target)?;
    let entries = stashes(repo, git)?;
    let mut matches = entries
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.oid == target);
    let position = matches
        .next()
        .map(|(position, _)| position)
        .ok_or("The stash is no longer available. Refresh the stash list.")?;
    if unique && matches.next().is_some() {
        return Err("The stash list contains duplicate commit IDs. Inspect the entries in an external Git client.".into());
    }
    Ok((position, entries))
}

fn stash_order(revision: &mut String, entries: &[StashEntry]) {
    for entry in entries {
        revision.push(':');
        revision.push_str(&entry.oid);
    }
}

fn new_worktree_path<'a>(repo: &Repository, path: &'a str) -> Result<&'a Path, String> {
    let path = Path::new(path);
    let parent = path
        .parent()
        .ok_or("Choose an existing parent directory.")?;
    if !path.is_absolute()
        || path.starts_with(&repo.worktree)
        || path.starts_with(&repo.common)
        || parent.canonicalize().ok().as_deref() != Some(parent)
        || !parent.is_dir()
    {
        return Err("Choose an existing parent outside this worktree.".into());
    }
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(path),
        Err(error) => Err(error.to_string()),
        Ok(_) => Err("The worktree destination already exists.".into()),
    }
}

fn workspace_arguments(options: &[OsString]) -> Vec<OsString> {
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
    command
}

fn command(repo: &Repository, git: &Path, options: &[OsString]) -> Result<Vec<u8>, String> {
    repo.run(git, &workspace_arguments(options), STATUS_LIMIT)
}

fn worktree_command(
    repo: &Repository,
    git: &Path,
    options: &[OsString],
) -> Result<Vec<u8>, String> {
    repo.run_worktree_command(git, &workspace_arguments(options), STATUS_LIMIT)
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
            super::repository::git_path(file),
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

fn check_write(repo: &Repository, git: &Path, allow_merge: bool) -> Result<(), String> {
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
            if allow_merge && name == "MERGE_HEAD" {
                check_metadata_tree(&dir.join(name), false)?;
            } else if fs::symlink_metadata(dir.join(name)).is_ok() {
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeState {
    remaining: usize,
    unavailable: Option<String>,
}

fn merge_parent(repo: &Repository) -> Result<String, String> {
    for path in [&repo.metadata, &repo.common] {
        for marker in [
            "MERGE_AUTOSTASH",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
        ] {
            match fs::symlink_metadata(path.join(marker)) {
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                _ => return Err("Use your Git client to finish this merge with another operation or autostash in progress.".into()),
            }
        }
    }
    let bytes = super::repository::read_file(&repo.metadata.join("MERGE_HEAD"), 4096)?;
    let parent = text(&bytes)?;
    oid(parent).map(str::to_owned).map_err(|_| {
        "Use your Git client to finish a merge with multiple parents or invalid metadata.".into()
    })
}

pub(super) fn merge_state(repo: &Repository, status: &super::Status) -> Option<MergeState> {
    match fs::symlink_metadata(repo.metadata.join("MERGE_HEAD")) {
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        _ => Some(MergeState {
            remaining: status
                .changes
                .iter()
                .filter(|change| change.conflict)
                .count(),
            unavailable: merge_parent(repo).err(),
        }),
    }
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
                    super::repository::git_path(path),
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

fn review_index_files<'a>(
    repo: &Repository,
    git: &Path,
    status: &[Change],
    files: impl Iterator<Item = (&'a str, Option<&'a str>)>,
    stage: bool,
    revision: &mut String,
) -> Result<Vec<Change>, String> {
    revision.push_str(if stage { ":stage" } else { ":unstage" });
    let mut changes = Vec::new();
    let mut checked = HashSet::new();
    for (path, old_path) in files {
        let change = status
            .iter()
            .find(|entry| {
                entry.addressable
                    && entry.path == path
                    && entry.old_path.as_deref() == old_path
                    && if stage {
                        entry.working != '.'
                    } else {
                        !matches!(entry.index, '.' | '?')
                    }
            })
            .ok_or("A selected file no longer has that change. Refresh Git Review.")?;
        for name in selection(change) {
            if !checked.insert(name) {
                continue;
            }
            let path = repo.validate_path(name)?;
            let entry = command(repo, git, &args(["ls-files", "--stage", "-z", "--", name]))?;
            if entry
                .split(|byte| *byte == 0)
                .any(|line| line.starts_with(b"160000 "))
            {
                return Err("Use an external Git client to modify submodule entries.".into());
            }
            revision.push_str(&format!(":{}:{name}", name.len()));
            if stage {
                revision.push(':');
                revision.push_str(&file_stamp(repo, git, &path)?);
            }
        }
        changes.push(change.clone());
    }
    Ok(changes)
}

// A single Git invocation takes the index lock for the entire reviewed selection.
fn update_index_files(
    repo: &Repository,
    git: &Path,
    plan: &WorkspacePlan,
    stage: bool,
    index: Option<&Path>,
) -> Result<(), String> {
    let options = if stage {
        args(["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"]).to_vec()
    } else if let Some(head) = &plan.head {
        args([
            "reset",
            "-q",
            head,
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ])
        .to_vec()
    } else {
        args(["update-index", "--force-remove", "-z", "--stdin"]).to_vec()
    };
    let mut input = Vec::new();
    let mut included = HashSet::new();
    for name in plan.changes.iter().flat_map(selection) {
        if included.insert(name) {
            input.extend_from_slice(name.as_bytes());
            input.push(0);
        }
    }
    repo.run_index_with_input(
        git,
        &workspace_arguments(&options),
        STATUS_LIMIT,
        input,
        index,
    )?;
    Ok(())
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
    repo.run_with_input(
        git,
        &workspace_arguments(&command),
        STATUS_LIMIT,
        patch.as_bytes().to_vec(),
    )?;
    Ok(())
}

fn plan(repo: &Repository, git: &Path, action: &WorkspaceAction) -> Result<WorkspacePlan, String> {
    let resolve_conflict = matches!(action, WorkspaceAction::ResolveConflict { .. });
    let complete_merge = matches!(action, WorkspaceAction::CompleteMerge);
    check_write(repo, git, resolve_conflict || complete_merge)?;
    if action.touches_worktree() || matches!(action, WorkspaceAction::AddWorktree { .. }) {
        check_worktree_write(repo, git)?;
    }
    let head = current_head(repo, git)?;
    let branch = current_branch(repo, git)?;
    let index = file_stamp(repo, git, &repo.metadata.join("index"))?;
    let status = status(repo, git)?;
    if status.head != head
        || (!resolve_conflict && status.changes.iter().any(|change| change.conflict))
    {
        return Err(
            "The repository changed or contains unresolved conflicts. Refresh Git Review.".into(),
        );
    }
    let mut revision = format!("{branch}:{}:{index}", head.as_deref().unwrap_or("-"));
    let mut patch = None;
    let mut detail = None;
    let mut resolution = None;
    let mut upstream = None;
    let mut switch_target = None;
    let mut pending_merge_parent = None;
    let changes = match action {
        WorkspaceAction::FetchUpstream
        | WorkspaceAction::FastForwardUpstream
        | WorkspaceAction::PushUpstream => {
            let push = matches!(action, WorkspaceAction::PushUpstream);
            let fast_forward = matches!(action, WorkspaceAction::FastForwardUpstream);
            let endpoint = super::upstream::current(repo, git, &branch, push)?;
            let tip = endpoint.tip(repo, git)?;
            if push || fast_forward {
                let from = head.as_deref().ok_or("HEAD is unavailable.")?;
                let to = tip
                    .as_deref()
                    .ok_or("Fetch the configured upstream before continuing.")?;
                if fast_forward && !status.changes.is_empty() {
                    return Err("Fast-forward with a clean working tree and index.".into());
                }
                if from == to {
                    return Err("HEAD already matches the fetched upstream.".into());
                }
                let (base, descendant) = if push { (to, from) } else { (from, to) };
                command(
                    repo,
                    git,
                    &args(["merge-base", "--is-ancestor", base, descendant]),
                )
                .map_err(|_| {
                    "This update is not a fast-forward. Inspect both branches before continuing."
                })?;
            }
            revision.push_str(&format!(
                ":{action:?}:{}:{}:{}",
                endpoint.tracking,
                endpoint.reviewed_url(repo, git)?,
                tip.as_deref().unwrap_or("-")
            ));
            detail = Some(format!(
                "{} · {}\nLocal HEAD {}\nLast fetched {}",
                endpoint.label,
                endpoint.host,
                head.as_deref().unwrap_or("-"),
                tip.as_deref().unwrap_or("unavailable")
            ));
            upstream = Some((endpoint, tip));
            Vec::new()
        }
        WorkspaceAction::ResolveConflict { path } => {
            let change = status
                .changes
                .into_iter()
                .find(|entry| entry.conflict && entry.addressable && &entry.path == path)
                .ok_or("The selected file is no longer in conflict. Refresh Git Review.")?;
            let target = repo.validate_path(path)?;
            let stages = command(repo, git, &args(["ls-files", "-u", "-z", "--", path]))?;
            if stages.is_empty()
                || stages
                    .split(|byte| *byte == 0)
                    .filter(|row| !row.is_empty())
                    .any(|row| !row.starts_with(b"100644 ") && !row.starts_with(b"100755 "))
            {
                return Err(
                    "Resolve link and submodule conflicts in an external Git client.".into(),
                );
            }
            let stamp = file_stamp(repo, git, &target)?;
            resolution = Some(super::conflict::review_resolution(&target)?);
            if file_stamp(repo, git, &target)? != stamp {
                return Err("The saved resolution changed. Review the current version.".into());
            }
            let merge = file_stamp(repo, git, &repo.metadata.join("MERGE_HEAD"))?;
            revision.push_str(&format!(":resolve:{merge}:{path}:{stamp}"));
            vec![change]
        }
        WorkspaceAction::Commit | WorkspaceAction::CompleteMerge => {
            if complete_merge {
                for marker in ["MERGE_MSG", "MERGE_MODE", "AUTO_MERGE"] {
                    check_metadata_tree(&repo.metadata.join(marker), false)?;
                }
                let base = head.as_deref().ok_or("HEAD is unavailable.")?;
                let source = merge_parent(repo)?;
                super::comparison::commits_only(repo, git, base, &source)?;
                if source == base {
                    return Err("This merge has the same commit on both sides.".into());
                }
                revision.push_str(&format!(":merge:{source}"));
                detail = Some(format!("First parent {base}\nSecond parent {source}"));
                // Check the same commit settings that execution will use.
                commit_options(repo, git)?;
                pending_merge_parent = Some(source);
            }
            let staged: Vec<_> = status
                .changes
                .into_iter()
                .filter(|file| !matches!(file.index, '.' | '?'))
                .collect();
            if staged.is_empty() && !complete_merge {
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
        WorkspaceAction::ApplyStash { oid: target }
        | WorkspaceAction::DropStash { oid: target } => {
            let apply = matches!(action, WorkspaceAction::ApplyStash { .. });
            if apply && !status.changes.is_empty() {
                return Err("Apply a stash to a clean working tree and index.".into());
            }
            let (position, entries) = reviewed_stash(repo, git, target, !apply)?;
            let stash = &entries[position];
            detail = Some(format!("{} · {}", stash.title, stash.oid));
            revision.push(':');
            revision.push_str(target);
            if !apply {
                check_metadata_tree(&repo.common.join("logs/refs/stash"), false)?;
                stash_order(&mut revision, &entries);
            }
            let mut files = super::commit_files(repo, git, target, None)?;
            if let Some(untracked) = &stash.untracked {
                files.extend(super::commit_files(repo, git, untracked, None)?);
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
        WorkspaceAction::CreateBranch { branch } => {
            validate_branch(repo, git, branch)?;
            let start = head
                .as_deref()
                .ok_or("Create a first commit before creating a branch.")?;
            if inventory(repo, git)?
                .branches
                .iter()
                .any(|existing| &existing.name == branch)
            {
                return Err("This local branch already exists.".into());
            }
            revision.push_str(&format!(":create:{branch}"));
            detail = Some(format!("{branch} · {start}"));
            Vec::new()
        }
        WorkspaceAction::SwitchBranch { branch } => {
            if !status.changes.is_empty() {
                return Err("Switch branches with a clean working tree and index.".into());
            }
            let target = available_tip(repo, git, branch)?;
            revision.push_str(&format!(":switch:{branch}:{target}"));
            detail = Some(format!("{branch} · {target}"));
            switch_target = Some(target);
            Vec::new()
        }
        WorkspaceAction::RenameBranch { branch, name } => {
            let start = available_tip(repo, git, branch)?;
            validate_branch(repo, git, name)?;
            if inventory(repo, git)?
                .branches
                .iter()
                .any(|existing| &existing.name == name)
            {
                return Err("This local branch already exists.".into());
            }
            revision.push_str(&format!(":rename:{branch}:{name}:{start}"));
            detail = Some(format!("{branch} → {name} · {start}"));
            Vec::new()
        }
        WorkspaceAction::DeleteBranch { branch } => {
            let start = available_tip(repo, git, branch)?;
            let current = head.as_deref().ok_or("HEAD is unavailable.")?;
            command(
                repo,
                git,
                &args(["merge-base", "--is-ancestor", &start, current]),
            )
            .map_err(|_| "Only branches already merged into the current HEAD can be deleted.")?;
            revision.push_str(&format!(":delete:{branch}:{start}"));
            detail = Some(format!("{branch} · {start}"));
            Vec::new()
        }
        WorkspaceAction::AddWorktree { branch, path } => {
            check_metadata_tree(&repo.common.join("worktrees"), true)?;
            let destination = new_worktree_path(repo, path)?;
            let target = available_tip(repo, git, branch)?;
            revision.push_str(&format!(":worktree:{branch}:{target}:{path}"));
            detail = Some(format!("{branch} · {target}\n{}", destination.display()));
            Vec::new()
        }
        WorkspaceAction::RemoveWorktree { path } => {
            let peer = removable_worktree(repo, git, path)?;
            let tip = current_head(&peer, git)?.ok_or("The linked worktree has no HEAD.")?;
            let branch = current_branch(&peer, git)?;
            revision.push_str(&format!(":remove:{tip}:{branch}:{path}"));
            detail = Some(format!(
                "{} · {tip}\n{path}",
                if branch.is_empty() {
                    "Detached HEAD"
                } else {
                    &branch
                }
            ));
            Vec::new()
        }
        WorkspaceAction::Stage { path, old_path } | WorkspaceAction::Unstage { path, old_path } => {
            review_index_files(
                repo,
                git,
                &status.changes,
                std::iter::once((path.as_str(), old_path.as_deref())),
                matches!(action, WorkspaceAction::Stage { .. }),
                &mut revision,
            )?
        }
        WorkspaceAction::StageFiles { files } | WorkspaceAction::UnstageFiles { files } => {
            if files.is_empty() || files.len() > FILE_SELECTION_LIMIT {
                return Err(format!(
                    "Select between 1 and {FILE_SELECTION_LIMIT} files."
                ));
            }
            review_index_files(
                repo,
                git,
                &status.changes,
                files
                    .iter()
                    .map(|file| (file.path.as_str(), file.old_path.as_deref())),
                matches!(action, WorkspaceAction::StageFiles { .. }),
                &mut revision,
            )?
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
        detail,
        resolution,
        upstream,
        branch,
        switch_target,
        merge_parent: pending_merge_parent,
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
    let result = write_reported(repo, action, expected, message)?;
    if let Some(failure) = result
        .operation
        .as_ref()
        .and_then(|operation| operation.failure.as_ref())
    {
        return Err(failure.message.clone());
    }
    Ok(result)
}

fn write_reviewed(
    repo: &Repository,
    git: &Path,
    action: &WorkspaceAction,
    current: WorkspacePlan,
    message: Option<&str>,
) -> Result<WorkspaceResult, String> {
    let commit = match action {
        WorkspaceAction::FetchUpstream
        | WorkspaceAction::PushUpstream
        | WorkspaceAction::FastForwardUpstream
        | WorkspaceAction::SwitchBranch { .. } => unreachable!(),
        WorkspaceAction::CreateBranch { branch } => {
            let head = current.head.as_deref().ok_or("HEAD is unavailable.")?;
            command(repo, git, &args(["branch", "--", branch, head]))?;
            None
        }
        WorkspaceAction::RenameBranch { branch, name } => {
            command(repo, git, &args(["branch", "--move", "--", branch, name]))?;
            None
        }
        WorkspaceAction::DeleteBranch { branch } => {
            command(repo, git, &args(["branch", "--delete", "--", branch]))?;
            None
        }
        WorkspaceAction::AddWorktree { branch, path } => {
            let destination = Path::new(path);
            let mut options = args(["worktree", "add", "--no-guess-remote", "--"]).to_vec();
            options.push(super::repository::git_path(destination));
            options.push(branch.into());
            worktree_command(repo, git, &options)?;
            let created = inventory(repo, git)?.worktrees.into_iter().any(|tree| {
                tree.branch.as_ref() == Some(branch)
                    && tree.path.canonicalize().ok().as_deref() == Some(destination)
                    && tree
                        .head
                        .as_deref()
                        .is_some_and(|head| current.revision.ends_with(&format!(":{head}:{path}")))
            });
            if !created {
                return Err("Created a worktree, but its branch or HEAD differs from the review. Inspect the new checkout.".into());
            }
            None
        }
        WorkspaceAction::RemoveWorktree { path } => {
            worktree_command(
                repo,
                git,
                &[
                    "worktree".into(),
                    "remove".into(),
                    "--".into(),
                    super::repository::git_path(Path::new(path)),
                ],
            )?;
            None
        }
        WorkspaceAction::Stage { .. }
        | WorkspaceAction::StageFiles { .. }
        | WorkspaceAction::ResolveConflict { .. } => {
            update_index_files(repo, git, &current, true, None)?;
            None
        }
        WorkspaceAction::Unstage { .. } | WorkspaceAction::UnstageFiles { .. } => {
            update_index_files(repo, git, &current, false, None)?;
            None
        }
        WorkspaceAction::Commit | WorkspaceAction::CompleteMerge => {
            let message = message
                .map(str::trim)
                .filter(|value| !value.is_empty() && value.len() <= 8192 && !value.contains('\0'))
                .ok_or("Enter a commit message of at most 8 KiB.")?;
            let mut arguments = commit_options(repo, git)?;
            let tree = command(repo, git, &args(["write-tree"]))?;
            arguments.extend(args([
                "commit",
                "--no-gpg-sign",
                "--no-verify",
                "--message",
                message,
            ]));
            if let Some(expected) = &current.merge_parent {
                if merge_parent(repo)? != *expected || current_head(repo, git)? != current.head {
                    return Err("The merge parents changed. Review the merge again.".into());
                }
            }
            command(repo, git, &arguments)?;
            let new = current_head(repo, git)?
                .ok_or("Could not verify the new commit. Refresh Git Review.")?;
            let verified = command(repo, git, &args(["show", "-s", "--format=%T %P", &new]))?;
            let actual = text(&verified)?.trim();
            let expected = format!(
                "{} {} {}",
                text(&tree)?,
                current.head.as_deref().unwrap_or(""),
                current.merge_parent.as_deref().unwrap_or("")
            );
            if actual != expected.trim() {
                return Err(format!("Created {new}, but its parent or tree differs from the review. Inspect the commit before continuing."));
            }
            if current.merge_parent.is_some() {
                match fs::symlink_metadata(repo.metadata.join("MERGE_HEAD")) {
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    _ => return Err(format!("Created {new}, but Git still reports a merge in progress. Inspect the repository before continuing.")),
                }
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
            worktree_command(repo, git, &arguments)?;
            None
        }
        WorkspaceAction::ApplyStash { oid } => {
            if let Err(error) = worktree_command(repo, git, &args(["stash", "apply", oid])) {
                let conflicts: Vec<_> = status(repo, git)
                    .map_err(|check| {
                        format!("{error}\nCould not verify the working tree: {check}")
                    })?
                    .changes
                    .into_iter()
                    .filter(|change| change.conflict)
                    .map(|change| change.path)
                    .collect();
                if conflicts.is_empty() {
                    return Err(error);
                }
                return Ok(WorkspaceResult {
                    commit: None,
                    conflicts,
                    operation: None,
                });
            }
            None
        }
        WorkspaceAction::DropStash { oid } => {
            let (position, entries) = reviewed_stash(repo, git, oid, true)?;
            let mut order = String::new();
            stash_order(&mut order, &entries);
            if !current.revision.ends_with(&order) {
                return Err("The stash list changed. Review the selected stash again.".into());
            }
            let selector = format!("stash@{{{position}}}");
            if text(&command(
                repo,
                git,
                &args(["rev-parse", "--verify", &selector]),
            )?)? != oid
            {
                return Err("The selected stash moved. Refresh the stash list.".into());
            }
            worktree_command(repo, git, &args(["stash", "drop", &selector]))?;
            let previous = entries
                .iter()
                .enumerate()
                .filter_map(|(index, entry)| (index != position).then_some(entry.oid.as_str()));
            let updated = stashes(repo, git)?;
            if updated.len() < entries.len() - 1
                || !previous.zip(&updated).all(|(oid, entry)| oid == entry.oid)
            {
                return Err("The stash list changed during deletion. Inspect the current list before continuing.".into());
            }
            None
        }
        WorkspaceAction::StageHunk { .. } | WorkspaceAction::UnstageHunk { .. } => {
            let patch = current
                .patch
                .as_deref()
                .ok_or("The reviewed patch is unavailable.")?;
            let reverse = matches!(action, WorkspaceAction::UnstageHunk { .. });
            apply_hunk(repo, git, patch, reverse, true)?;
            if plan(repo, git, action)?.revision != current.revision {
                return Err("The selected hunk or index changed. Review the current diff.".into());
            }
            apply_hunk(repo, git, patch, reverse, false)?;
            None
        }
    };
    Ok(WorkspaceResult {
        commit,
        conflicts: Vec::new(),
        operation: None,
    })
}
