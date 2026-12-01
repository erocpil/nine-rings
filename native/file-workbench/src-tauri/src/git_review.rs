//! Workbench host adapter for the independent read-only Git reader.
use nine_rings_file_host::local_files::LocalFiles;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{Emitter, Manager, WebviewWindow};
use workbench_git_reader::{Query, Reader, Repository, ResultData};

#[derive(Default)]
pub struct GitReview {
    reader: Reader,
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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryView {
    key: String,
    name: String,
    repo_node: String,
    scope_path: String,
    directory: bool,
}

fn caller(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        super::main_window(window)
    } else {
        super::editor_window::editor(window)
    }
    .map_err(|_| "Git Review is available only in trusted Workbench windows.".into())
}

type Resolved = (PathBuf, PathBuf, Repository);
fn resolve(file_host: &LocalFiles, location: &Location) -> Result<Option<Resolved>, String> {
    let (grant, path) = file_host
        .authorized_scope(&location.root_id, &location.node)
        .map_err(|_| {
            "The file or directory is unavailable. Check the directory grant and try again."
        })?;
    let repo = Repository::discover(&grant, &path)?;
    Ok(repo.map(|repo| (grant, path, repo)))
}

fn repository_view(grant: &Path, path: &Path, repo: &Repository) -> Result<RepositoryView, String> {
    Ok(RepositoryView {
        key: repo.worktree.to_string_lossy().into_owned(),
        name: repo
            .worktree
            .file_name()
            .unwrap_or(repo.worktree.as_os_str())
            .to_string_lossy()
            .into_owned(),
        repo_node: repo.path_id(grant, &repo.worktree)?,
        scope_path: repo.path_id(&repo.worktree, path)?,
        directory: path.is_dir(),
    })
}

#[tauri::command]
pub async fn workbench_git_repository(
    window: WebviewWindow,
    location: Location,
) -> Result<Option<RepositoryView>, String> {
    caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        resolve(&window.state::<LocalFiles>(), &location)?
            .map(|(grant, path, repo)| repository_view(&grant, &path, &repo))
            .transpose()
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
) -> Result<ResultData, String> {
    caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        let files = window.state::<LocalFiles>();
        let (grant, scope, repo) = resolve(&files, &location)?
            .ok_or("There is no authorized Git working tree for this path.")?;
        if repo.worktree.to_string_lossy() != repository_key {
            return Err("The Git working tree changed. Reopen Git Review.".into());
        }
        let data = window
            .state::<GitReview>()
            .reader
            .read(&repo, &scope, query)?;
        caller(&window)?;
        if resolve(&files, &location)? != Some((grant, scope, repo)) {
            return Err("The Git working tree or directory grant changed.".into());
        }
        Ok(data)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_git_open(
    window: WebviewWindow,
    location: Location,
    view: ReviewView,
) -> Result<(), String> {
    super::main_window(&window)
        .map_err(|_| "Open Git Review from the File Workbench browser window.")?;
    let service = window.state::<GitReview>();
    let sequence = service.sequence.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let files = window.state::<LocalFiles>();
        let (_, path, _) = resolve(&files, &location)?
            .ok_or("There is no authorized Git working tree for this path.")?;
        let directory = path.is_dir();
        let editor = super::editor_window::tool_window(window.app_handle())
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
                directory_path: directory.then(|| path.to_string_lossy().into_owned()),
            },
        ));
        drop(slot);
        editor
            .emit("workbench:git-open", ())
            .map_err(|error| error.to_string())?;
        editor.unminimize().map_err(|error| error.to_string())?;
        editor.show().map_err(|error| error.to_string())?;
        editor.set_focus().map_err(|error| error.to_string())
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
