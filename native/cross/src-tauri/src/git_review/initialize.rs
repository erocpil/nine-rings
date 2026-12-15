use super::{caller, GitReview, Location};
use nine_rings_file_host::{local_files::LocalFiles, window_access::FileWindowAccess};
use serde::Serialize;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use workbench_git_reader::Repository;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    location: Location,
    path: String,
    ignore_exists: bool,
}

#[derive(Serialize)]
pub struct Options {
    targets: Vec<Target>,
    existing: Option<Target>,
}

fn entry_exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

fn options(files: &LocalFiles, source: &Location) -> Result<(PathBuf, Options), String> {
    if source.root_id.starts_with(crate::remote::PREFIX) {
        return Err("Initialize remote repositories on the SSH host.".into());
    }
    let (root, path) = files
        .authorized_scope(&source.root_id, &source.node)
        .map_err(|_| "The source is unavailable. Check directory access.")?;
    let directory = if path.is_dir() {
        path.as_path()
    } else {
        path.parent().ok_or("Missing directory.")?
    };
    let (outer_id, outer) = files
        .enclosing_grant(directory)
        .map_err(|_| "Cannot verify parent directory access. Check directory grants.")?;
    let target = |dir: &Path| -> Result<Target, String> {
        let (root_id, grant) = if dir.starts_with(&root) {
            (&source.root_id, &root)
        } else {
            (&outer_id, &outer)
        };
        let node = dir
            .strip_prefix(grant)
            .map_err(|_| "Directory outside grant.")?
            .iter()
            .map(|part| part.to_str().ok_or("Unsupported directory name."))
            .collect::<Result<Vec<_>, _>>()?
            .join("/");
        Ok(Target {
            location: Location {
                root_id: root_id.clone(),
                node,
            },
            path: dir.to_str().ok_or("Unsupported directory name.")?.into(),
            ignore_exists: entry_exists(&dir.join(".gitignore"))?,
        })
    };
    if let Some(repo) = Repository::discover(&outer, directory)? {
        return Ok((
            outer.clone(),
            Options {
                targets: vec![],
                existing: Some(target(&repo.worktree)?),
            },
        ));
    }
    workbench_git_reader::initialization_available(directory)?;
    let targets = directory
        .ancestors()
        .take_while(|p| p.starts_with(&outer) && p.parent().is_some())
        .map(target)
        .collect::<Result<Vec<_>, _>>()?;
    if targets.is_empty() {
        return Err("Choose a project directory below the filesystem root.".into());
    }
    Ok((
        outer,
        Options {
            targets,
            existing: None,
        },
    ))
}

#[tauri::command]
pub async fn workbench_git_init_options(
    window: WebviewWindow,
    location: Location,
) -> Result<Options, String> {
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        options(&window.state::<LocalFiles>(), &location).map(|(_, result)| result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn workbench_git_initialize(
    window: WebviewWindow,
    location: Location,
    target: Location,
    expected_path: String,
    branch: String,
    ignore: bool,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        caller(&window)?;
        let service = window.state::<GitReview>();
        let _guard = service
            .initializing
            .lock()
            .map_err(|_| "Git initialization unavailable.")?;
        let files = window.state::<LocalFiles>();
        let check = || {
            caller(&window)?;
            let (grant, plan) = options(&files, &location)?;
            let choice = plan
                .targets
                .iter()
                .find(|item| {
                    item.location.root_id == target.root_id
                        && item.location.node == target.node
                        && item.path == expected_path
                })
                .ok_or("The directory or its repository changed. Check again.")?;
            if ignore && choice.ignore_exists {
                return Err(".gitignore already exists. Check again.".to_string());
            }
            let (_, dir) = files
                .authorized_scope(&target.root_id, &target.node)
                .map_err(|_| "The target directory is unavailable.")?;
            if dir.to_str() != Some(&expected_path) {
                return Err("The target directory changed.".into());
            }
            Ok((grant, dir))
        };
        let (grant, dir) = check()?;
        // No other worktree files are touched. Open documents can stay dirty.
        let mut writes = vec![dir.join(".git")];
        if ignore {
            writes.push(dir.join(".gitignore"));
        }
        let _lease = window
            .state::<FileWindowAccess>()
            .begin_paths(window.label(), true, writes)
            .map_err(|_| "The Git metadata or .gitignore is in use. Close it and try again.")?;
        workbench_git_reader::initialize(&grant, &dir, &branch, ignore, || {
            let (current, path) = check()?;
            if current != grant || path != dir {
                return Err("Project access changed. Check again.".into());
            }
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn targets_follow_grants_and_existing_ancestor_takes_precedence() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let project = base.join("project");
        let src = project.join("src");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("nested/main.rs"), "fn main() {}").unwrap();
        fs::write(src.join(".gitignore"), "keep").unwrap();
        let narrow = json!({"id":"src","path":src});
        let outer = json!({"id":"project","path":project});
        let load = |roots| {
            fs::write(
                base.join("local-file-roots.json"),
                serde_json::to_vec(&roots).unwrap(),
            )
            .unwrap();
            LocalFiles::load(&base)
        };
        let source = Location {
            root_id: "src".into(),
            node: "nested/main.rs".into(),
        };
        let files = load(json!([narrow]));
        let (_, plan) = options(&files, &source).unwrap();
        assert_eq!(plan.targets.len(), 2);
        assert_eq!(plan.targets[0].location.node, "nested");
        assert!(plan.targets[1].ignore_exists);
        assert!(options(
            &files,
            &Location {
                root_id: "src".into(),
                node: "../".into()
            }
        )
        .is_err());
        assert!(options(
            &files,
            &Location {
                root_id: format!("{}test", crate::remote::PREFIX),
                node: String::new()
            }
        )
        .is_err());
        let files = load(json!([narrow, outer]));
        let (_, plan) = options(&files, &source).unwrap();
        assert_eq!(plan.targets.len(), 3);
        assert_eq!(plan.targets[2].location.root_id, "project");
        workbench_git_reader::initialize(&project, &project, "main", false, || Ok(())).unwrap();
        let (_, plan) = options(&files, &source).unwrap();
        assert!(plan.targets.is_empty());
        let existing = plan.existing.unwrap();
        assert_eq!(existing.location.root_id, "project");
        assert_eq!(existing.location.node, "");
    }
}
