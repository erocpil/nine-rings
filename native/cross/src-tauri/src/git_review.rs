//! Cross host adapter for Git queries and explicit workspace actions.
pub mod initialize;
use nine_rings_file_host::{
    local_files::{read_selected_file, LocalFiles},
    window_access::FileWindowAccess,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{Emitter, Manager, WebviewWindow};
use workbench_git_reader::{
    LocalBranch, Query, Reader, Repository, RepositoryInfo, StashEntry, WorkspaceAction,
};

#[derive(Default)]
pub struct GitReview {
    reader: Reader,
    initializing: Mutex<()>,
    open: Mutex<Option<(String, OpenRequest)>>,
    sequence: AtomicU64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    root_id: String,
    node: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewView {
    Changes,
    Diff,
    History,
    Compare,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFile {
    path: String,
    old_path: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ReviewReference {
    name: String,
    oid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tag: Option<bool>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ReviewEndpoint {
    oid: String,
    label: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ReviewSelection {
    Compare {
        left: ReviewEndpoint,
        right: ReviewEndpoint,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<ReviewFile>,
    },
    Changes {
        scope_only: bool,
        mode: workbench_git_reader::DiffKind,
        file: ReviewFile,
    },
    History {
        scope_only: bool,
        anchor: String,
        offset: usize,
        oid: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reference: Option<ReviewReference>,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<ReviewFile>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        search: Option<Box<workbench_git_reader::HistorySearch>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        graph: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        head_branch: Option<String>,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    sequence: u64,
    location: Location,
    view: ReviewView,
    directory: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    directory_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<ReviewSelection>,
}

fn caller(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        super::main_window(window)
    } else {
        super::editor_window::editor(window)
    }
    .map_err(|_| "Git Review is available only in trusted Cross windows.".into())
}

type Resolved = (PathBuf, PathBuf, Repository);
fn local_scope(file_host: &LocalFiles, location: &Location) -> Result<(PathBuf, PathBuf), String> {
    file_host
        .authorized_scope(&location.root_id, &location.node)
        .map_err(|_| {
            "The file or directory is unavailable. Check the directory grant and try again."
                .to_owned()
        })
}

fn resolve(file_host: &LocalFiles, location: &Location) -> Result<Option<Resolved>, String> {
    let (grant, path) = local_scope(file_host, location)?;
    let repo = Repository::discover(&grant, &path)?;
    Ok(repo.map(|repo| (grant, path, repo)))
}

fn watch_directories(scope: &Path, repo: &Repository) -> Vec<PathBuf> {
    let mut directories = BTreeSet::from([
        repo.worktree.clone(),
        repo.metadata.clone(),
        repo.common.clone(),
    ]);
    if let Some(directory) = if scope.is_dir() {
        Some(scope)
    } else {
        scope.parent()
    } {
        directories.insert(directory.to_owned());
    }
    // Watch metadata entries and loose refs without walking the object store
    // or allocating a kernel watch for every directory in the checkout.
    let mut pending = vec![repo.common.join("refs"), repo.metadata.join("refs")];
    while let Some(directory) = pending.pop() {
        if directories.len() >= 48 {
            break;
        }
        if fs::canonicalize(&directory).ok().as_deref() != Some(directory.as_path())
            || !directory.is_dir()
            || !directories.insert(directory.clone())
        {
            continue;
        }
        if let Ok(entries) = fs::read_dir(directory) {
            // Bound discovery even for namespaces containing many loose refs.
            pending.extend(entries.take(48).flatten().filter_map(|entry| {
                entry
                    .file_type()
                    .ok()
                    .filter(|kind| kind.is_dir())
                    .map(|_| entry.path())
            }));
        }
    }
    directories.into_iter().collect()
}

#[tauri::command]
pub async fn workbench_git_watch(
    window: WebviewWindow,
    location: Location,
    watch_id: String,
) -> Result<bool, String> {
    caller(&window)?;
    if location.root_id.starts_with(super::remote::PREFIX) {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        let files = window.state::<LocalFiles>();
        let Some((grant, scope, repo)) = resolve(&files, &location)? else {
            return Ok(false);
        };
        files.watch_granted_directories(
            window.clone(),
            watch_id,
            location.root_id,
            &grant,
            watch_directories(&scope, &repo),
        )?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn remote_repository(
    window: &WebviewWindow,
    location: &Location,
) -> Result<Option<RepositoryInfo>, String> {
    match window.state::<super::remote::RemoteRoots>().request(
        &location.root_id,
        json!({
            "action": "gitRepository", "node": location.node,
        }),
    ) {
        Ok(value) => serde_json::from_value(value).map_err(|error| error.to_string()),
        // Older servers can still serve files.
        Err(error)
            if matches!(
                error.as_str(),
                "Invalid Cross request." | "Invalid Workbench request."
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub async fn workbench_git_repository(
    window: WebviewWindow,
    location: Location,
) -> Result<Option<RepositoryInfo>, String> {
    caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        if location.root_id.starts_with(super::remote::PREFIX) {
            return remote_repository(&window, &location);
        }
        let (grant, path) = local_scope(&window.state::<LocalFiles>(), &location)?;
        if let Some(repo) = Repository::discover(&grant, &path)? {
            return repo.describe(&grant, &path).map(Some);
        }
        // Distinguish a missing Git installation from a possible new project.
        let directory = if path.is_dir() {
            path.as_path()
        } else {
            path.parent().ok_or("Missing directory.")?
        };
        workbench_git_reader::initialization_available(directory)?;
        Ok(None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_read(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
    query: Query,
) -> Result<Value, String> {
    caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        if location.root_id.starts_with(super::remote::PREFIX) {
            return window.state::<super::remote::RemoteRoots>().request(&location.root_id, json!({
                "action": "gitRead", "node": location.node, "repositoryKey": repository_key, "query": query,
            }));
        }
        let files = window.state::<LocalFiles>();
        let (grant, scope, repo) = resolve(&files, &location)?
            .ok_or("There is no authorized Git working tree for this path.")?;
        if repo.worktree.to_string_lossy() != repository_key {
            return Err("The Git working tree changed. Reopen Git Review.".into());
        }
        let expected_revision = match &query {
            Query::Blame { revision, .. } | Query::LineChanges { revision } => {
                Some(revision.clone())
            }
            _ => None,
        };
        let verify_source = || -> Result<(), String> {
            if let Some(expected) = &expected_revision {
                if read_selected_file(&scope)
                    .map_err(|_| "Could not verify the saved file.")?
                    .revision()
                    != expected
                {
                    return Err(
                        "The file changed on disk. Reload it before checking line attribution."
                            .into(),
                    );
                }
            }
            Ok(())
        };
        verify_source()?;
        let data = window
            .state::<GitReview>()
            .reader
            .read(&repo, &scope, query)?;
        caller(&window)?;
        verify_source()?;
        if resolve(&files, &location)? != Some((grant, scope, repo)) {
            return Err("The Git working tree or directory grant changed.".into());
        }
        serde_json::to_value(data).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn writable_repository(
    window: &WebviewWindow,
    location: &Location,
    key: &str,
) -> Result<Repository, String> {
    super::editor_window::editor(window)?;
    if location.root_id.starts_with(super::remote::PREFIX) {
        return Err(
            "Manage remote branches and worktrees from a Git client on the SSH host.".into(),
        );
    }
    let (_, _, repo) = resolve(&window.state::<LocalFiles>(), location)?
        .ok_or("There is no authorized Git working tree for this path.")?;
    if repo.worktree.to_string_lossy() != key {
        return Err("The Git working tree changed. Reopen Git Review.".into());
    }
    Ok(repo)
}

fn remote_index_action(
    window: &WebviewWindow,
    location: &Location,
    action: &WorkspaceAction,
) -> Result<Value, String> {
    super::editor_window::editor(window)?;
    if window
        .state::<super::remote::RemoteRoots>()
        .profile(&location.root_id)?
        .scope
        .read_only
    {
        return Err("This remote directory is read-only.".into());
    }
    match action {
        WorkspaceAction::Stage { path, old_path } => {
            Ok(json!({ "operation": "stage", "path": path, "oldPath": old_path }))
        }
        WorkspaceAction::Unstage { path, old_path } => {
            Ok(json!({ "operation": "unstage", "path": path, "oldPath": old_path }))
        }
        _ => Err("Only a single file can be staged or unstaged over SSH.".into()),
    }
}

fn authorized_action(
    window: &WebviewWindow,
    location: &Location,
    action: &WorkspaceAction,
) -> Result<WorkspaceAction, String> {
    let path = match action {
        WorkspaceAction::AddWorktree { path, .. } | WorkspaceAction::RemoveWorktree { path } => {
            path
        }
        _ => return Ok(action.clone()),
    };
    if path.contains(['\0', '\\', ':'])
        || path.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.eq_ignore_ascii_case(".git")
                || (cfg!(windows) && part.ends_with(['.', ' ']))
        })
    {
        return Err("Enter a relative worktree path inside the authorized directory.".into());
    }
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path.as_str()));
    let (grant, directory) = window
        .state::<LocalFiles>()
        .authorized_scope(&location.root_id, parent)?;
    if grant.join(parent) != directory || !directory.is_dir() {
        return Err(
            "Choose an existing parent directory within the grant, without symbolic links.".into(),
        );
    }
    let destination = directory.join(name);
    let path = destination
        .to_str()
        .ok_or("The worktree is not a Unicode path.")?
        .to_owned();
    Ok(match action {
        WorkspaceAction::AddWorktree { branch, .. } => WorkspaceAction::AddWorktree {
            branch: branch.clone(),
            path,
        },
        _ => WorkspaceAction::RemoveWorktree { path },
    })
}

fn worktree_action_path(action: &WorkspaceAction) -> Option<&str> {
    match action {
        WorkspaceAction::AddWorktree { path, .. } | WorkspaceAction::RemoveWorktree { path } => {
            Some(path)
        }
        _ => None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchesView {
    current: String,
    branches: Vec<LocalBranch>,
    worktrees: Vec<WorktreeView>,
}

#[derive(Serialize)]
struct WorktreeView {
    location: Option<Location>,
    path: Option<String>,
    branch: Option<String>,
    head: Option<String>,
    removable: bool,
}

#[tauri::command]
pub async fn workbench_git_branches(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
) -> Result<BranchesView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = writable_repository(&window, &location, &repository_key)?;
        let files = window.state::<LocalFiles>();
        let (grant, _) = files.authorized_scope(&location.root_id, &location.node)?;
        let result = workbench_git_reader::list_branches(&repo)?;
        let worktrees = result
            .worktrees
            .into_iter()
            .map(|tree| {
                let path = tree
                    .path
                    .canonicalize()
                    .ok()
                    .filter(|path| path.starts_with(&grant) && path.is_dir());
                let peer = path
                    .as_deref()
                    .and_then(|path| Repository::discover(&grant, path).ok().flatten());
                let path = path.filter(|path| {
                    peer.as_ref()
                        .is_some_and(|peer| peer.worktree == *path && peer.common == repo.common)
                });
                let node = path
                    .as_deref()
                    .and_then(|path| repo.path_id(&grant, path).ok());
                let removable = path
                    .as_ref()
                    .zip(peer.as_ref())
                    .is_some_and(|(path, peer)| {
                        !path.starts_with(&repo.worktree) && peer.metadata != repo.common
                    });
                WorktreeView {
                    location: node.map(|node| Location {
                        root_id: location.root_id.clone(),
                        node,
                    }),
                    path: path.and_then(|path| path.into_os_string().into_string().ok()),
                    branch: tree.branch,
                    head: tree.head,
                    removable,
                }
            })
            .collect();
        Ok(BranchesView {
            current: result.current,
            branches: result.branches,
            worktrees,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_reveal_worktree(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
    node: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = writable_repository(&window, &location, &repository_key)?;
        let files = window.state::<LocalFiles>();
        let (grant, path) = files.authorized_scope(&location.root_id, &node)?;
        let peer = Repository::discover(&grant, &path)?.ok_or("This worktree is unavailable.")?;
        if peer.worktree != path
            || peer.common != repo.common
            || !workbench_git_reader::list_branches(&repo)?
                .worktrees
                .into_iter()
                .any(|tree| tree.path.canonicalize().ok().as_deref() == Some(path.as_path()))
        {
            return Err("This directory is no longer a worktree of the current repository.".into());
        }
        let node = peer.path_id(&grant, &path)?;
        window
            .emit_to(
                "main",
                "workbench:reveal-directory",
                Location { node, ..location },
            )
            .map_err(|error| error.to_string())?;
        super::show_workbench(window.app_handle());
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn workbench_git_park_tabs(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
    revision: u64,
    ids: Vec<String>,
) -> Result<(), String> {
    let repo = writable_repository(&window, &location, &repository_key)?;
    super::editor_window::park_git_tabs(&window, &repo.worktree, revision, &ids)
}

#[tauri::command]
pub async fn workbench_git_prepare(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
    action: WorkspaceAction,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if location.root_id.starts_with(super::remote::PREFIX) {
            let file = remote_index_action(&window, &location, &action)?;
            return window.state::<super::remote::RemoteRoots>().request(&location.root_id, json!({
                "action": "gitPrepareIndex", "node": location.node, "repositoryKey": repository_key, "file": file,
            }));
        }
        let repo = writable_repository(&window, &location, &repository_key)?;
        serde_json::to_value(workbench_git_reader::prepare(&repo, &authorized_action(&window, &location, &action)?)?)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_stashes(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
) -> Result<Vec<StashEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        let (_, _, repo) = resolve(&window.state::<LocalFiles>(), &location)?
            .ok_or("There is no authorized Git working tree for this path.")?;
        if repo.worktree.to_string_lossy() != repository_key {
            return Err("The Git working tree changed.".into());
        }
        workbench_git_reader::list_stashes(&repo)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_write(
    window: WebviewWindow,
    location: Location,
    repository_key: String,
    action: WorkspaceAction,
    expected: String,
    message: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if location.root_id.starts_with(super::remote::PREFIX) {
            let file = remote_index_action(&window, &location, &action)?;
            return window.state::<super::remote::RemoteRoots>().request(&location.root_id, json!({
                "action": "gitWriteIndex", "node": location.node, "repositoryKey": repository_key, "file": file, "expected": expected,
            }));
        }
        let repo = writable_repository(&window, &location, &repository_key)?;
        let resolved_action = authorized_action(&window, &location, &action)?;
        let access = window.state::<FileWindowAccess>();
        let _lease = access.begin_paths(
            window.label(),
            action.touches_worktree(),
            vec![repo.worktree.clone(), repo.common.clone()],
        )?;
        let _destination_lease = if let Some(path) = worktree_action_path(&resolved_action) {
            Some(access.begin_paths(window.label(), true, vec![PathBuf::from(path)])?)
        } else {
            None
        };
        if writable_repository(&window, &location, &repository_key)? != repo {
            return Err("The Git repository changed before the operation.".into());
        }
        let rechecked = authorized_action(&window, &location, &action)?;
        if worktree_action_path(&resolved_action) != worktree_action_path(&rechecked) {
            return Err("The worktree path changed before the operation.".into());
        }
        serde_json::to_value(workbench_git_reader::write_reported(&repo, &rechecked, &expected, message.as_deref())?)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_open(
    window: WebviewWindow,
    location: Location,
    view: ReviewView,
    selection: Option<ReviewSelection>,
) -> Result<(), String> {
    super::main_window(&window).map_err(|_| "Open Git Review from the Cross browser window.")?;
    let service = window.state::<GitReview>();
    let sequence = service.sequence.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let (directory, directory_path, file_id) =
            if location.root_id.starts_with(super::remote::PREFIX) {
                let info = remote_repository(&window, &location)?
                    .ok_or("No remote Git worktree covers this path.")?;
                let profile = window
                    .state::<super::remote::RemoteRoots>()
                    .profile(&location.root_id)?;
                let path = if info.scope_path.is_empty() {
                    info.key
                } else {
                    format!(
                        "{}/{}",
                        info.key.trim_end_matches(['/', '\\']),
                        info.scope_path
                    )
                };
                (
                    info.directory,
                    info.directory.then(|| format!("{}:{path}", profile.host)),
                    super::remote::file_id(&location.root_id, &location.node)
                        .filter(|_| !info.directory),
                )
            } else {
                let (_, path, _) = resolve(&window.state::<LocalFiles>(), &location)?
                    .ok_or("There is no authorized Git working tree for this path.")?;
                let directory = path.is_dir();
                (
                    directory,
                    directory.then(|| path.to_string_lossy().into_owned()),
                    (!directory).then(|| path.to_string_lossy().into_owned()),
                )
            };
        let editor = super::editor_window::review_window(window.app_handle(), file_id.as_deref())
            .map_err(|_| "Could not open the Editor window for Git Review.")?;
        let state = window.state::<GitReview>();
        let mut slot = state
            .open
            .lock()
            .map_err(|_| "The Git Review window state is unavailable")?;
        if state.sequence.load(Ordering::SeqCst) != sequence {
            return Ok(());
        }
        *slot = Some((
            editor.label().into(),
            OpenRequest {
                sequence,
                location,
                view,
                directory,
                directory_path,
                selection,
            },
        ));
        drop(slot);
        editor
            .emit("workbench:git-open", ())
            .map_err(|error| error.to_string())?;
        super::editor_window::present(&editor)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn workbench_git_request(window: WebviewWindow) -> Result<Option<OpenRequest>, String> {
    super::editor_window::editor(&window)
        .map_err(|_| "Only a trusted Editor window can receive Git Review requests.")?;
    let state = window.state::<GitReview>();
    let slot = state
        .open
        .lock()
        .map_err(|_| "The Git Review window state is unavailable")?;
    Ok(slot
        .as_ref()
        .filter(|(label, _)| label == window.label())
        .map(|(_, request)| request.clone()))
}
