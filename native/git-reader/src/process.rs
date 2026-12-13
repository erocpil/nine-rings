use std::{
    env,
    ffi::{OsStr, OsString},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const QUERY_TIMEOUT: Duration = Duration::from_secs(8);

pub fn executable(worktree: &Path) -> Result<PathBuf, String> {
    let from_path = env::var_os("PATH").unwrap_or_default();
    let mut directories: Vec<_> = env::split_paths(&from_path).collect();
    #[cfg(unix)]
    directories.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    #[cfg(windows)]
    for key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(path) = env::var_os(key) {
            let path = PathBuf::from(path);
            directories.push(path.join("Git/cmd"));
            directories.push(path.join("Programs/Git/cmd"));
        }
    }
    let name = if cfg!(windows) { "git.exe" } else { "git" };
    for directory in directories.into_iter().filter(|path| path.is_absolute()) {
        if let Ok(path) = directory.join(name).canonicalize() {
            if path.is_file() && !path.starts_with(worktree) {
                #[cfg(target_os = "macos")]
                if path == Path::new("/usr/bin/git")
                    && !Command::new("/usr/bin/xcode-select")
                        .arg("-p")
                        .output()
                        .is_ok_and(|result| result.status.success())
                {
                    continue;
                }
                return Ok(path);
            }
        }
    }
    Err("Git was not found. Install Git and try again.".into())
}

pub fn command(git: &Path, cwd: &Path, args: &[OsString], limit: usize) -> Result<Vec<u8>, String> {
    command_limited(git, cwd, args, limit)?.ok_or_else(|| {
        "Git output exceeds the review limit. Try a smaller scope or use an external Git client.".into()
    })
}

pub fn command_limited(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    limit: usize,
) -> Result<Option<Vec<u8>>, String> {
    run(git, cwd, args, limit, None, Some(QUERY_TIMEOUT), None, None)
}

pub(crate) fn command_with_input(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    limit: usize,
    input: Vec<u8>,
    index: Option<&Path>,
) -> Result<Vec<u8>, String> {
    run(
        git,
        cwd,
        args,
        limit,
        Some(input),
        Some(QUERY_TIMEOUT),
        None,
        index,
    )?
    .ok_or_else(|| "Git output exceeds the review limit.".into())
}

pub(crate) fn change_worktree(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    limit: usize,
) -> Result<Vec<u8>, String> {
    run(git, cwd, args, limit, None, None, None, None)?.ok_or_else(|| {
        "Git completed with additional output. Refresh Git Review to inspect its result.".into()
    })
}

pub(crate) fn network(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    limit: usize,
    protocol: &'static str,
) -> Result<Vec<u8>, String> {
    run(git, cwd, args, limit, None, None, Some(protocol), None)?
        .ok_or_else(|| "Git completed with additional output. Refresh Git Review.".into())
}

#[allow(clippy::too_many_arguments)]
fn run(
    git: &Path,
    cwd: &Path,
    args: &[OsString],
    limit: usize,
    input: Option<Vec<u8>>,
    timeout: Option<Duration>,
    protocol: Option<&'static str>,
    index: Option<&Path>,
) -> Result<Option<Vec<u8>>, String> {
    let mut command = Command::new(git);
    command.current_dir(cwd).env_clear();
    for key in ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    command
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_CONFIG_SYSTEM", null)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PROTOCOL_FROM_USER", "0")
        .env("GIT_ALLOW_PROTOCOL", protocol.unwrap_or(""))
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("LC_ALL", "C")
        .args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", super::repository::git_path(index));
    }
    if protocol == Some("ssh") {
        #[cfg(windows)]
        let ssh = PathBuf::from(env::var_os("WINDIR").ok_or("Windows OpenSSH is unavailable.")?)
            .join("System32/OpenSSH/ssh.exe");
        #[cfg(not(windows))]
        let ssh = PathBuf::from("/usr/bin/ssh");
        if !ssh.is_absolute() || !ssh.is_file() {
            return Err("System OpenSSH is unavailable. Use your configured Git client.".into());
        }
        let executable = ssh
            .to_string_lossy()
            .replace('\\', "/")
            .replace('\'', "'\\''");
        command.env("GIT_SSH_VARIANT", "ssh").env(
            "GIT_SSH_COMMAND",
            format!("'{executable}' -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3"),
        );
        if let Some(agent) = env::var_os("SSH_AUTH_SOCK") {
            command.env("SSH_AUTH_SOCK", agent);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let writer = input.map(|data| {
        let mut stdin = child.stdin.take().expect("input pipe");
        thread::spawn(move || stdin.write_all(&data))
    });
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let drain = timeout.is_none();
    let read = thread::spawn(move || capture(stdout, limit, drain));
    let errors = thread::spawn(move || capture(stderr, 16 * 1024, drain));
    let status = if let Some(timeout) = timeout {
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if start.elapsed() < timeout => {
                    thread::sleep(Duration::from_millis(8));
                }
                result => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(match result {
                        Err(error) => error.to_string(),
                        _ => "The Git query timed out. Try a smaller scope.".into(),
                    });
                }
            }
        }
    } else {
        // A checkout may still be writing files when a read deadline would expire.
        child.wait().map_err(|error| error.to_string())
    };
    let output = read.join().map_err(|_| "Could not read Git output")??;
    let errors = errors
        .join()
        .map_err(|_| "Could not read Git diagnostics")??;
    let written = writer
        .map(|worker| worker.join().map_err(|_| "Could not send Git input"))
        .transpose()?;
    let status = status?;
    if output.len() > limit {
        return Ok(None);
    }
    if !status.success() {
        let reason = String::from_utf8_lossy(&errors);
        return Err(format!("Git query failed ({})\n{}", status, reason.trim()));
    }
    if let Some(written) = written {
        written.map_err(|error| error.to_string())?;
    }
    Ok(Some(output))
}

fn capture(mut pipe: impl Read, limit: usize, drain: bool) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    (&mut pipe)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if drain {
        io::copy(&mut pipe, &mut io::sink()).map_err(|error| error.to_string())?;
    }
    Ok(bytes)
}

pub fn option(name: &str, value: &OsStr) -> OsString {
    let mut arg = OsString::from(name);
    arg.push(value);
    arg
}
