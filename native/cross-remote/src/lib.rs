use nine_rings_file_host::file_core::{ListOptions, ScopedDirectory, TextEncoding};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{self, Read, Write},
    path::PathBuf,
};
pub mod client;
pub mod transfer;
use workbench_git_reader::{Query, Reader, Repository, WorkspaceAction};

pub const VERSION: u32 = 1;
// A 4 MiB text file can expand to six bytes per character when JSON-escaped.
const MAX_FRAME: usize = 25 * 1024 * 1024;

#[derive(Deserialize)]
struct Request {
    version: u32,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Action {
    Hello,
    Transfer {
        operation: transfer::Operation,
    },
    List {
        node: String,
        offset: usize,
        options: ListOptions,
    },
    Details {
        node: String,
    },
    ResolveLink {
        node: String,
    },
    Stat {
        node: String,
    },
    Digest {
        node: String,
    },
    Read {
        node: String,
    },
    // Distinct actions keep legacy servers from silently ignoring an encoding
    // option and overwriting a non-UTF-8 file with UTF-8 bytes.
    ReadEncoded {
        node: String,
        encoding: TextEncoding,
    },
    WriteEncoded {
        node: String,
        source: String,
        revision: String,
        bom: bool,
        line_ending: String,
        encoding: TextEncoding,
    },
    GitRepository {
        node: String,
    },
    GitRead {
        node: String,
        repository_key: String,
        query: Query,
    },
    GitPrepareIndex {
        node: String,
        repository_key: String,
        file: IndexFile,
    },
    GitWriteIndex {
        node: String,
        repository_key: String,
        file: IndexFile,
        expected: String,
    },
    Preview {
        node: String,
        offset: u64,
        length: usize,
    },
    Write {
        node: String,
        source: String,
        revision: String,
        bom: bool,
        line_ending: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndexFile {
    path: String,
    old_path: Option<String>,
    operation: IndexOperation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum IndexOperation {
    Stage,
    Unstage,
}

impl From<IndexFile> for WorkspaceAction {
    fn from(file: IndexFile) -> Self {
        let IndexFile {
            path,
            old_path,
            operation,
        } = file;
        match operation {
            IndexOperation::Stage => Self::Stage { path, old_path },
            IndexOperation::Unstage => Self::Unstage { path, old_path },
        }
    }
}

#[derive(Deserialize, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    #[serde(default)]
    pub text_encodings: bool,
    pub directory: String,
    pub read_only: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Reply {
    Ok { value: Value },
    Error { message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configuration {
    pub directory: PathBuf,
    #[serde(default)]
    pub read_only: bool,
}

pub fn serve(
    config: Configuration,
    mut input: impl Read,
    mut output: impl Write,
) -> io::Result<()> {
    if !config.directory.is_absolute() {
        return Err(io::Error::other(
            "The authorized directory must be an absolute path.",
        ));
    }
    let scope = ScopedDirectory::new(&config.directory).map_err(io::Error::other)?;
    let directory = scope
        .root()
        .to_str()
        .ok_or_else(|| io::Error::other("The authorized directory must have a UTF-8 path."))?
        .to_owned();
    let hello = Hello {
        text_encodings: true,
        directory,
        read_only: config.read_only,
    };
    let git = Reader::default();
    let mut receiver = transfer::Receiver::default();
    while let Some(frame) = read_frame(&mut input)? {
        let result = serde_json::from_slice::<Request>(&frame)
            .map_err(|_| "Invalid Cross request.".to_owned())
            .and_then(|request| {
                if request.version != VERSION {
                    return Err("Unsupported Cross protocol version.".into());
                }
                handle(&scope, &hello, &git, &mut receiver, request.action)
            });
        let reply = match result {
            Ok(value) => Reply::Ok { value },
            Err(message) => Reply::Error { message },
        };
        write_frame(&mut output, &reply)?;
    }
    Ok(())
}

fn handle(
    scope: &ScopedDirectory,
    hello: &Hello,
    git: &Reader,
    receiver: &mut transfer::Receiver,
    action: Action,
) -> Result<Value, String> {
    fn json<T: Serialize>(value: T) -> Result<Value, String> {
        serde_json::to_value(value).map_err(|error| error.to_string())
    }
    match action {
        Action::Hello => json(hello),
        Action::Transfer { operation } => receiver.apply(scope, hello.read_only, operation),
        Action::List {
            node,
            offset,
            options,
        } => json(scope.list(&node, offset, &options)?),
        Action::Details { node } => scope.details(&node),
        Action::ResolveLink { node } => json(scope.resolve_link(&node)?),
        Action::Stat { node } => json(scope.stat(&node)?),
        Action::Digest { node } => json(scope.digest(&node)?),
        Action::Read { node } => json(scope.read(&node)?),
        Action::ReadEncoded { node, encoding } => json(scope.read_encoded(&node, encoding)?),
        Action::WriteEncoded {
            node,
            source,
            revision,
            bom,
            line_ending,
            encoding,
        } => {
            if hello.read_only {
                return Err("This remote directory is read-only.".into());
            }
            json(scope.write_encoded(&node, &source, &revision, bom, &line_ending, encoding)?)
        }
        Action::GitRepository { node } => {
            let path = scope.existing_path(&node)?;
            let mut repository = Repository::discover(scope.root(), &path)?
                .map(|repo| repo.describe(scope.root(), &path))
                .transpose()?;
            if let Some(info) = repository.as_mut() {
                info.index_writes = Some(!hello.read_only);
            }
            json(repository)
        }
        Action::GitPrepareIndex {
            node,
            repository_key,
            file,
        } => {
            let repo = writable_git_repository(scope, hello, &node, &repository_key)?;
            json(workbench_git_reader::prepare(&repo, &file.into())?)
        }
        Action::GitWriteIndex {
            node,
            repository_key,
            file,
            expected,
        } => {
            let repo = writable_git_repository(scope, hello, &node, &repository_key)?;
            json(workbench_git_reader::write_index(
                &repo,
                &file.into(),
                &expected,
            )?)
        }
        Action::GitRead {
            node,
            repository_key,
            query,
        } => {
            if matches!(query, Query::Blame { .. } | Query::LineChanges { .. }) {
                return Err("Source attribution is currently available for local files.".into());
            }
            let path = scope.existing_path(&node)?;
            let repo = Repository::discover(scope.root(), &path)?
                .ok_or("No authorized Git worktree covers this path.")?;
            if repo.worktree.to_string_lossy() != repository_key {
                return Err("The remote Git working tree changed. Reopen Git Review.".into());
            }
            let result = git.read(&repo, &path, query)?;
            let current = scope.existing_path(&node)?;
            if current != path || Repository::discover(scope.root(), &current)? != Some(repo) {
                return Err("The remote Git working tree or directory scope changed.".into());
            }
            json(result)
        }
        Action::Preview {
            node,
            offset,
            length,
        } => json(scope.preview_range(&node, offset, length)?),
        Action::Write {
            node,
            source,
            revision,
            bom,
            line_ending,
        } => {
            if hello.read_only {
                return Err("This remote directory is read-only.".into());
            }
            json(scope.write(&node, &source, &revision, bom, &line_ending)?)
        }
    }
}

fn writable_git_repository(
    scope: &ScopedDirectory,
    hello: &Hello,
    node: &str,
    key: &str,
) -> Result<Repository, String> {
    if hello.read_only {
        return Err("This remote directory is read-only.".into());
    }
    let path = scope.existing_path(node)?;
    let repo = Repository::discover(scope.root(), &path)?
        .ok_or("No authorized Git worktree covers this path.")?;
    if repo.worktree.to_string_lossy() != key {
        return Err("The remote Git working tree changed. Reopen Git Review.".into());
    }
    Ok(repo)
}

pub fn read_frame(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut header = [0; 4];
    if input.read(&mut header[..1])? == 0 {
        return Ok(None);
    }
    input.read_exact(&mut header[1..])?;
    let length = u32::from_be_bytes(header) as usize;
    if length == 0 || length > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid Cross frame size.",
        ));
    }
    let mut frame = vec![0; length];
    input.read_exact(&mut frame)?;
    Ok(Some(frame))
}

pub fn write_frame(output: &mut impl Write, value: &impl Serialize) -> io::Result<()> {
    let frame = serde_json::to_vec(value).map_err(io::Error::other)?;
    if frame.len() > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Cross request or response exceeds its size limit.",
        ));
    }
    output.write_all(&(frame.len() as u32).to_be_bytes())?;
    output.write_all(&frame)?;
    output.flush()
}
