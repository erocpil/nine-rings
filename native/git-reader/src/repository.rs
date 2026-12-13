use super::process;
use serde::{Deserialize, Serialize};
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::{ErrorKind, Read},
    path::{Component, Path, PathBuf},
};

pub(super) fn validate_relative_path(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.contains(['\0', '\\', ':'])
        || value.split('/').any(|part| {
            part.is_empty() || part == "." || part == ".." || part.eq_ignore_ascii_case(".git")
        })
    {
        return Err("Invalid Git file path.".into());
    }
    Ok(())
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct Repository {
    pub worktree: PathBuf,
    pub metadata: PathBuf,
    pub common: PathBuf,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryInfo {
    pub key: String,
    pub name: String,
    pub repo_node: String,
    pub scope_path: String,
    pub directory: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_writes: Option<bool>,
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

pub fn read_file(path: &Path, cap: u64) -> Result<Vec<u8>, String> {
    read_file_limited(path, cap)?
        .ok_or_else(|| "The file exceeds the Git Review size limit.".into())
}

pub fn read_file_limited(path: &Path, cap: u64) -> Result<Option<Vec<u8>>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err("Git Review can read regular files only.".into());
    }
    if metadata.len() > cap {
        return Ok(None);
    }
    let mut result = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(cap + 1)
        .read_to_end(&mut result)
        .map_err(|error| error.to_string())?;
    Ok((result.len() as u64 <= cap).then_some(result))
}

fn path_pointer(file: &Path, prefix: &str, grant: &Path) -> Result<PathBuf, String> {
    let bytes = read_file(file, 16 * 1024)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "Could not read the Git metadata path")?;
    let value = text
        .strip_prefix(prefix)
        .map(|value| {
            value
                .strip_suffix("\r\n")
                .or_else(|| value.strip_suffix('\n'))
                .unwrap_or(value)
        })
        .filter(|value| !value.is_empty())
        .ok_or("Invalid Git metadata path")?;
    let pointer = file
        .parent()
        .ok_or("Invalid Git metadata path")?
        .join(value);
    let target = pointer.canonicalize().map_err(|error| error.to_string())?;
    if !target.starts_with(grant) {
        return Err("Git metadata is outside the authorized directory. Grant access to a directory that contains both the working tree and its metadata.".into());
    }
    Ok(target)
}

impl Repository {
    pub fn describe(&self, grant: &Path, scope: &Path) -> Result<RepositoryInfo, String> {
        Ok(RepositoryInfo {
            key: self.worktree.to_string_lossy().into_owned(),
            name: self
                .worktree
                .file_name()
                .unwrap_or(self.worktree.as_os_str())
                .to_string_lossy()
                .into_owned(),
            repo_node: self.path_id(grant, &self.worktree)?,
            scope_path: self.path_id(&self.worktree, scope)?,
            directory: scope.is_dir(),
            index_writes: None,
        })
    }

    /// Find the nearest worktree by walking only within an already resolved grant.
    pub fn discover(grant: &Path, node: &Path) -> Result<Option<Self>, String> {
        if !node.starts_with(grant) {
            return Err("The file is outside the authorized directory.".into());
        }
        let start = if node.is_dir() {
            node
        } else {
            node.parent().ok_or("Invalid file path")?
        };
        for worktree in start.ancestors().take_while(|path| path.starts_with(grant)) {
            let marker = worktree.join(".git");
            let meta = match fs::symlink_metadata(&marker) {
                Ok(meta) => meta,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(error.to_string()),
            };
            if is_link(&meta) {
                return Err("Git Review does not follow symbolic links to metadata.".into());
            }
            let metadata = if meta.is_dir() {
                marker.clone()
            } else {
                path_pointer(&marker, "gitdir: ", grant)?
            };
            let common_file = metadata.join("commondir");
            let common = if common_file.exists() {
                let common = path_pointer(&common_file, "", grant)?;
                if metadata.parent() != Some(common.join("worktrees").as_path())
                    || path_pointer(&metadata.join("gitdir"), "", grant)? != marker
                {
                    return Err("This Git working tree has an unsupported metadata layout.".into());
                }
                common
            } else if metadata == marker {
                metadata.clone()
            } else {
                return Err(
                    "Git Review supports regular repositories and authorized linked working trees."
                        .into(),
                );
            };
            return Ok(Some(Self {
                worktree: worktree.into(),
                metadata,
                common,
            }));
        }
        Ok(None)
    }

    pub fn path_id(&self, base: &Path, path: &Path) -> Result<String, String> {
        let relative = path
            .strip_prefix(base)
            .map_err(|_| "The path is outside the working tree")?;
        relative
            .iter()
            .map(|part| part.to_str().ok_or("The path is not valid UTF-8"))
            .collect::<Result<Vec<_>, _>>()
            .map(|parts| parts.join("/"))
            .map_err(str::to_owned)
    }

    pub fn validate_path(&self, value: &str) -> Result<PathBuf, String> {
        validate_relative_path(value)?;
        let mut path = self.worktree.clone();
        let mut components = Path::new(value).components().peekable();
        while let Some(part) = components.next() {
            let Component::Normal(part) = part else {
                return Err("Invalid Git file path.".into());
            };
            path.push(part);
            // A final symlink can appear in a Git patch as a link, but never read
            // its destination. A symlinked parent would change the checkout scope.
            if components.peek().is_some() {
                match fs::symlink_metadata(&path) {
                    Ok(meta) if is_link(&meta) => {
                        return Err("The Git path traverses a symbolic link.".into())
                    }
                    Ok(_) => {}
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
        }
        Ok(path)
    }

    pub fn check_configuration(&self, git: &Path) -> Result<(), String> {
        for directory in [&self.metadata, &self.common, &self.common.join("objects")] {
            if !directory.is_dir()
                || directory
                    .canonicalize()
                    .map_err(|error| error.to_string())?
                    != *directory
            {
                return Err(
                    "The Git metadata directory changed or traverses a symbolic link.".into(),
                );
            }
        }
        for file in [
            self.metadata.join("HEAD"),
            self.metadata.join("index"),
            self.common.join("packed-refs"),
            self.common.join("objects/info"),
            self.common.join("objects/pack"),
            self.common.join("refs"),
        ] {
            match fs::symlink_metadata(&file) {
                Ok(meta) if is_link(&meta) => {
                    return Err("Git Review cannot read metadata through a symbolic link.".into())
                }
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        for name in ["alternates", "http-alternates"] {
            if fs::symlink_metadata(self.common.join("objects/info").join(name)).is_ok() {
                return Err("This Git repository uses an external object store.".into());
            }
        }
        if let Ok(entries) = fs::read_dir(self.common.join("objects/pack")) {
            for entry in entries {
                let entry = entry.map_err(|error| error.to_string())?;
                if entry.path().extension() == Some(OsStr::new("promisor"))
                    || is_link(
                        &entry
                            .path()
                            .symlink_metadata()
                            .map_err(|error| error.to_string())?,
                    )
                {
                    return Err(
                        "This Git repository uses a partial clone or external object packs.".into(),
                    );
                }
            }
        }
        for config in [
            self.common.join("config"),
            self.metadata.join("config.worktree"),
        ] {
            if !config.exists() {
                continue;
            }
            read_file(&config, 256 * 1024)?;
            let args = [
                "config".into(),
                "--no-includes".into(),
                "--null".into(),
                "--name-only".into(),
                "--file".into(),
                git_path(&config),
                "--list".into(),
            ];
            let keys = process::command(git, &self.worktree, &args, 256 * 1024)?;
            for key in keys.split(|byte| *byte == 0) {
                let key = String::from_utf8_lossy(key).to_ascii_lowercase();
                if key.starts_with("include.")
                    || key.starts_with("includeif.")
                    || key.starts_with("filter.")
                    || key.ends_with(".promisor")
                    || key.ends_with(".partialclonefilter")
                    || key == "core.worktree"
                    || key == "core.attributesfile"
                    || (key.starts_with("extensions.")
                        && !matches!(
                            key.as_str(),
                            "extensions.objectformat" | "extensions.worktreeconfig"
                        ))
                {
                    return Err(
                        "This repository uses a configuration that Git Review does not support. Use an external Git client."
                            .into(),
                    );
                }
            }
        }
        // Preserve Git's repository ownership checks before using explicit
        // metadata arguments for subsequent, scoped commands.
        let top = process::command(
            git,
            &self.worktree,
            &["rev-parse".into(), "--show-toplevel".into()],
            32 * 1024,
        )?;
        let top = std::str::from_utf8(&top)
            .map_err(|_| "The Git working tree path is not valid UTF-8.")?;
        let top = top
            .strip_suffix("\r\n")
            .or_else(|| top.strip_suffix('\n'))
            .unwrap_or(top);
        if Path::new(top)
            .canonicalize()
            .map_err(|error| error.to_string())?
            != self.worktree
        {
            return Err("The Git working tree does not match the authorized location.".into());
        }
        Ok(())
    }

    fn command_args(&self, args: &[OsString]) -> Vec<OsString> {
        let mut prefix: Vec<OsString> = [
            "--no-optional-locks",
            "--literal-pathspecs",
            "--no-pager",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "color.ui=false",
            "-c",
            "diff.noprefix=false",
            "-c",
            "core.quotePath=false",
        ]
        .into_iter()
        .map(Into::into)
        .collect();
        prefix.push(process::option("--git-dir=", &git_path(&self.metadata)));
        prefix.push(process::option("--work-tree=", &git_path(&self.worktree)));
        prefix.extend_from_slice(args);
        prefix
    }

    pub fn run(&self, git: &Path, args: &[OsString], cap: usize) -> Result<Vec<u8>, String> {
        process::command(git, &self.worktree, &self.command_args(args), cap)
    }

    pub(crate) fn run_with_input(
        &self,
        git: &Path,
        args: &[OsString],
        cap: usize,
        input: Vec<u8>,
    ) -> Result<Vec<u8>, String> {
        self.run_index_with_input(git, args, cap, input, None)
    }

    pub(crate) fn run_index_with_input(
        &self,
        git: &Path,
        args: &[OsString],
        cap: usize,
        input: Vec<u8>,
        index: Option<&Path>,
    ) -> Result<Vec<u8>, String> {
        process::command_with_input(
            git,
            &self.worktree,
            &self.command_args(args),
            cap,
            input,
            index,
        )
    }

    /// Native worktree commands generate pathspecs internally. These calls
    /// only accept typed refs and options, with no user pathspec arguments.
    pub(crate) fn run_worktree_command(
        &self,
        git: &Path,
        args: &[OsString],
        cap: usize,
    ) -> Result<Vec<u8>, String> {
        let mut command = self.command_args(args);
        command.remove(1); // --literal-pathspecs
        process::change_worktree(git, &self.worktree, &command, cap)
    }

    pub(crate) fn run_network(
        &self,
        git: &Path,
        args: &[OsString],
        cap: usize,
        protocol: &'static str,
    ) -> Result<Vec<u8>, String> {
        process::network(git, &self.worktree, &self.command_args(args), cap, protocol)
    }

    pub fn run_limited(
        &self,
        git: &Path,
        args: &[OsString],
        cap: usize,
    ) -> Result<Option<Vec<u8>>, String> {
        process::command_limited(git, &self.worktree, &self.command_args(args), cap)
    }
}

pub(crate) fn git_path(path: &Path) -> OsString {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return OsString::from(format!(r"\\{unc}"));
        }
        if let Some(drive) = text.strip_prefix(r"\\?\") {
            return OsString::from(drive);
        }
    }
    path.as_os_str().into()
}
