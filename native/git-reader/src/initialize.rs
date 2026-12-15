//! Prepare a new worktree in isolation. Never run "git init" on an existing
//! directory's metadata, including metadata that appeared after confirmation.
use super::{args, process, Repository};
use std::{fs, io, path::Path};

pub fn initialization_available(directory: &Path) -> Result<(), String> {
    process::executable(directory).map(|_| ())
}

fn vacant(grant: &Path, directory: &Path) -> Result<(), String> {
    if !directory.is_dir()
        || directory.parent().is_none()
        || directory.canonicalize().as_deref().ok() != Some(directory)
        || directory
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("Choose a local project directory outside Git metadata.".into());
    }
    if Repository::discover(grant, directory)?.is_some() {
        return Err("A working tree already covers this directory. Reopen Git Review.".into());
    }
    for ancestor in directory
        .ancestors()
        .take_while(|path| path.starts_with(grant))
    {
        if fs::symlink_metadata(ancestor.join("HEAD")).is_ok_and(|meta| meta.is_file())
            && fs::symlink_metadata(ancestor.join("objects")).is_ok_and(|meta| meta.is_dir())
            && fs::symlink_metadata(ancestor.join("refs")).is_ok_and(|meta| meta.is_dir())
        {
            return Err("Cannot initialize inside a bare Git repository.".into());
        }
    }
    Ok(())
}

fn publish(source: &Path, destination: &Path) -> io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE)?;
        Ok(())
    }
    #[cfg(windows)]
    {
        // Windows does not replace a destination directory on rename.
        fs::rename(source, destination)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        let _ = (source, destination);
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// Success may carry a notice for a separately requested, create-only .gitignore.
pub fn initialize(
    grant: &Path,
    directory: &Path,
    branch: &str,
    ignore: bool,
    revalidate: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    vacant(grant, directory)?;
    let git = process::executable(directory)?;
    if branch.is_empty()
        || branch.len() > 255
        || branch.starts_with('-')
        || branch == "HEAD"
        || branch.chars().any(char::is_control)
    {
        return Err("Enter a valid initial branch name.".into());
    }
    process::command(
        &git,
        directory,
        &args(["check-ref-format", &format!("refs/heads/{branch}")]),
        1024,
    )
    .map_err(|_| "Enter a valid initial branch name.")?;
    let scratch = tempfile::Builder::new()
        .prefix(".cross-init-")
        .tempdir_in(directory)
        .map_err(|e| format!("Cannot create a repository in this directory: {e}"))?;
    process::command(
        &git,
        scratch.path(),
        &args(["init", "--template=", "-b", branch]),
        8192,
    )?;
    let prepared = scratch.path().join(".git");
    if !fs::symlink_metadata(&prepared).is_ok_and(|meta| meta.is_dir())
        || fs::read(prepared.join("HEAD")).map_err(|e| e.to_string())?
            != format!("ref: refs/heads/{branch}\n").as_bytes()
    {
        return Err("Git did not create the expected branch.".into());
    }
    revalidate()?;
    vacant(grant, directory)?;
    publish(&prepared, &directory.join(".git"))
        .map_err(|e| format!("Could not install new Git metadata: {e}"))?;
    if ignore {
        if let Err(e) = fs::File::create_new(directory.join(".gitignore")) {
            return Ok(Some(format!(
                "Repository created. Could not create .gitignore: {e}"
            )));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_worktree_leaves_files_untracked_and_never_reinitializes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let project = root.join("项目");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("src/a.txt"), b"kept").unwrap();
        assert_eq!(
            initialize(&root, &project, "dev/start", true, || Ok(())).unwrap(),
            None
        );
        assert!(project.join(".gitignore").is_file());
        assert!(!project.join(".git/index").exists());
        assert_eq!(fs::read(project.join("src/a.txt")).unwrap(), b"kept");
        let repo = Repository::discover(&root, &project).unwrap().unwrap();
        let git = process::executable(&project).unwrap();
        let status = repo
            .run(&git, &args(["status", "--porcelain"]), 1024)
            .unwrap();
        assert!(String::from_utf8(status).unwrap().contains("?? src/"));
        for path in [&project, &project.join("src")] {
            assert!(initialize(&root, path, "main", false, || Ok(())).is_err());
        }
        assert_eq!(
            fs::read(project.join(".git/HEAD")).unwrap(),
            b"ref: refs/heads/dev/start\n"
        );
    }

    #[test]
    fn refuses_metadata_bare_directories_and_unrelated_grants() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        assert!(initialize(&nested, &root, "main", false, || Ok(())).is_err());
        fs::write(root.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        for name in ["refs", "objects"] {
            fs::create_dir(root.join(name)).unwrap();
        }
        assert!(initialize(&root, &nested, "main", false, || Ok(())).is_err());
        assert!(!nested.join(".git").exists());
        let metadata = root.join(".git");
        fs::create_dir(&metadata).unwrap();
        assert!(initialize(&metadata, &metadata, "main", false, || Ok(())).is_err());
    }

    #[test]
    fn invalid_branch_revocation_and_racing_creators_do_not_overwrite() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        for branch in ["", "--bare", "HEAD", "a..b", "a.lock", "two words", "x\ny"] {
            assert!(initialize(&root, &root, branch, true, || Ok(())).is_err());
        }
        assert!(initialize(&root, &root, "main", true, || Err("revoked".into())).is_err());
        assert_eq!(root.read_dir().unwrap().count(), 0);
        assert!(initialize(&root, &root, "main", true, || {
            fs::create_dir(root.join(".git")).unwrap();
            Ok(())
        })
        .is_err());
        assert_eq!(root.join(".git").read_dir().unwrap().count(), 0);
        assert!(!root.join(".gitignore").exists());
        fs::remove_dir(root.join(".git")).unwrap();
        fs::write(root.join(".gitignore"), "existing").unwrap();
        assert!(initialize(&root, &root, "main", true, || Ok(()))
            .unwrap()
            .is_some());
        assert_eq!(
            fs::read_to_string(root.join(".gitignore")).unwrap(),
            "existing"
        );
    }
}
