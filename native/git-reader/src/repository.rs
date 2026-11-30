use super::process;
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::{ErrorKind, Read},
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct Repository {
    pub worktree: PathBuf,
    pub metadata: PathBuf,
    pub common: PathBuf,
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
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err("Git 阅读只支持普通文件。".into());
    }
    let mut result = Vec::new();
    fs::File::open(path)
        .map_err(|error| error.to_string())?
        .take(cap + 1)
        .read_to_end(&mut result)
        .map_err(|error| error.to_string())?;
    if result.len() as u64 > cap {
        return Err("文件超过 Git 查看上限。".into());
    }
    Ok(result)
}

fn path_pointer(file: &Path, prefix: &str, grant: &Path) -> Result<PathBuf, String> {
    let bytes = read_file(file, 16 * 1024)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "无法读取 Git 元数据路径")?;
    let value = text
        .strip_prefix(prefix)
        .map(|value| {
            value
                .strip_suffix("\r\n")
                .or_else(|| value.strip_suffix('\n'))
                .unwrap_or(value)
        })
        .filter(|value| !value.is_empty())
        .ok_or("无效的 Git 元数据路径")?;
    let pointer = file.parent().ok_or("无效的 Git 元数据路径")?.join(value);
    let target = pointer.canonicalize().map_err(|error| error.to_string())?;
    if !target.starts_with(grant) {
        return Err("Git 元数据位于授权目录之外，请授权包含工作树和元数据的目录。".into());
    }
    Ok(target)
}

impl Repository {
    /// Find the nearest worktree by walking only within an already resolved grant.
    pub fn discover(grant: &Path, node: &Path) -> Result<Option<Self>, String> {
        if !node.starts_with(grant) {
            return Err("文件超出授权目录。".into());
        }
        let start = if node.is_dir() {
            node
        } else {
            node.parent().ok_or("无效的文件路径")?
        };
        for worktree in start.ancestors().take_while(|path| path.starts_with(grant)) {
            let marker = worktree.join(".git");
            let meta = match fs::symlink_metadata(&marker) {
                Ok(meta) => meta,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(error.to_string()),
            };
            if is_link(&meta) {
                return Err("Git 元数据不能通过符号链接访问。".into());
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
                    return Err("不支持此 Git 工作树的元数据布局。".into());
                }
                common
            } else if metadata == marker {
                metadata.clone()
            } else {
                return Err("只支持普通 Git 仓库及已授权的关联工作树。".into());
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
        let relative = path.strip_prefix(base).map_err(|_| "路径不在工作树中")?;
        relative
            .iter()
            .map(|part| part.to_str().ok_or("路径不是 UTF-8"))
            .collect::<Result<Vec<_>, _>>()
            .map(|parts| parts.join("/"))
            .map_err(str::to_owned)
    }

    pub fn validate_path(&self, value: &str) -> Result<PathBuf, String> {
        if value.is_empty()
            || value.contains(['\0', '\\', ':'])
            || value.split('/').any(|part| {
                part.is_empty() || part == "." || part == ".." || part.eq_ignore_ascii_case(".git")
            })
        {
            return Err("无效的 Git 文件路径。".into());
        }
        let mut path = self.worktree.clone();
        let mut components = Path::new(value).components().peekable();
        while let Some(part) = components.next() {
            let Component::Normal(part) = part else {
                return Err("无效的 Git 文件路径。".into());
            };
            path.push(part);
            // A final symlink can appear in a Git patch as a link, but never read
            // its destination. A symlinked parent would change the checkout scope.
            if components.peek().is_some() {
                match fs::symlink_metadata(&path) {
                    Ok(meta) if is_link(&meta) => return Err("Git 路径经过符号链接。".into()),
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
                return Err("Git 元数据目录已变化或经过符号链接。".into());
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
                    return Err("不读取通过符号链接访问的 Git 元数据。".into())
                }
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        for name in ["alternates", "http-alternates"] {
            if fs::symlink_metadata(self.common.join("objects/info").join(name)).is_ok() {
                return Err("此 Git 仓库使用外部对象库。".into());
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
                    return Err("此 Git 仓库使用部分克隆或外部对象包。".into());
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
                        "此仓库启用了首版 Git 阅读暂未支持的配置。可通过外部 Git 客户端查看。"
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
        let top = std::str::from_utf8(&top).map_err(|_| "Git 工作树路径不是 UTF-8。")?;
        let top = top
            .strip_suffix("\r\n")
            .or_else(|| top.strip_suffix('\n'))
            .unwrap_or(top);
        if Path::new(top)
            .canonicalize()
            .map_err(|error| error.to_string())?
            != self.worktree
        {
            return Err("Git 工作树与授权位置不一致。".into());
        }
        Ok(())
    }

    pub fn run(&self, git: &Path, args: &[OsString], cap: usize) -> Result<Vec<u8>, String> {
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
        process::command(git, &self.worktree, &prefix, cap)
    }
}

fn git_path(path: &Path) -> OsString {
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
