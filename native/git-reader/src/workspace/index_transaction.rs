use super::*;
use std::io;

struct IndexLock {
    path: PathBuf,
    output: Option<fs::File>,
    published: bool,
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        drop(self.output.take());
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Update an SSH checkout's index under Git's filesystem lock. Git builds a
/// replacement in a scratch index while the real index stays readable.
pub fn write_index(
    repo: &Repository,
    action: &WorkspaceAction,
    expected: &str,
) -> Result<WorkspaceResult, String> {
    let stage = match action {
        WorkspaceAction::Stage { .. } => true,
        WorkspaceAction::Unstage { .. } => false,
        _ => return Err("Only a single file can be staged or unstaged over SSH.".into()),
    };
    let git = process::executable(&repo.worktree)?;
    repo.check_configuration(&git)?;
    let path = repo.metadata.join("index.lock");
    let output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| {
            if error.kind() == ErrorKind::AlreadyExists {
                "Git is updating the index. Review again after the other operation finishes.".into()
            } else {
                error.to_string()
            }
        })?;
    let mut lock = IndexLock {
        path,
        output: Some(output),
        published: false,
    };
    let index = repo.metadata.join("index");
    let current = plan(repo, &git, action)?;
    let stale = || {
        "The reviewed Git state changed. Refresh Git Review and review the current file.".to_owned()
    };
    if current.revision != expected {
        return Err(stale());
    }
    let scratch = tempfile::Builder::new()
        .prefix("cross-index-")
        .tempdir_in(&repo.metadata)
        .map_err(|error| error.to_string())?;
    let alternate = scratch.path().join("index");
    match fs::copy(&index, &alternate) {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    update_index_files(repo, &git, &current, stage, Some(&alternate))?;
    let mut updated = fs::File::open(&alternate).map_err(|error| error.to_string())?;
    let mut output = lock
        .output
        .take()
        .ok_or("The Git index lock is unavailable.")?;
    io::copy(&mut updated, &mut output).map_err(|error| error.to_string())?;
    if let Ok(metadata) = fs::metadata(&index) {
        output
            .set_permissions(metadata.permissions())
            .map_err(|error| error.to_string())?;
    }
    output.sync_all().map_err(|error| error.to_string())?;
    drop(output);
    // A save or checkout on the SSH host can still change the working file
    // while Git computes the new entry. Discard the replacement in that case.
    if plan(repo, &git, action).map_err(|_| stale())?.revision != expected {
        return Err(stale());
    }
    fs::rename(&lock.path, &index).map_err(|error| error.to_string())?;
    lock.published = true;
    Ok(WorkspaceResult {
        commit: None,
        conflicts: Vec::new(),
        operation: None,
    })
}
