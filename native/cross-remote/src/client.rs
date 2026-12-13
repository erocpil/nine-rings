use crate::{read_frame, write_frame, Reply};
use serde_json::Value;
use std::{
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};

type Request = (Value, mpsc::Sender<Result<Reply, String>>);

pub struct SshConnection {
    child: Child,
    requests: mpsc::SyncSender<Request>,
    diagnostic: Arc<Mutex<String>>,
}

pub fn validate_host(host: &str) -> Result<(), String> {
    if host.len() > 253
        || !host.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("Use an SSH host alias from your SSH configuration.".into());
    }
    Ok(())
}

impl SshConnection {
    pub fn connect(host: &str) -> Result<Self, String> {
        validate_host(host)?;
        #[cfg(windows)]
        let executable =
            PathBuf::from(std::env::var_os("SystemRoot").ok_or("OpenSSH was not found.")?)
                .join("System32/OpenSSH/ssh.exe");
        #[cfg(not(windows))]
        let executable = PathBuf::from("/usr/bin/ssh");
        let mut child = Command::new(executable)
            .args([
                "-T",
                "-oBatchMode=yes",
                "-oStrictHostKeyChecking=yes",
                "-oNoHostAuthenticationForLocalhost=no",
                "-oClearAllForwardings=yes",
                "-oForwardAgent=no",
                "-oPermitLocalCommand=no",
                "-oConnectTimeout=8",
                "-oServerAliveInterval=5",
                "-oServerAliveCountMax=2",
                "--",
                host,
                "/bin/sh -c 'if command -v cross-files-server >/dev/null 2>&1; then exec cross-files-server --stdio; else exec file-workbench-server --stdio; fi'",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Could not start OpenSSH: {error}"))?;
        let mut input = child.stdout.take().expect("stdout is piped");
        let mut output = child.stdin.take().expect("stdin is piped");
        let mut errors = child.stderr.take().expect("stderr is piped");
        let diagnostic = Arc::new(Mutex::new(String::new()));
        let sink = diagnostic.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 512];
            while let Ok(count) = errors.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                let Ok(mut log) = sink.lock() else { break };
                if log.len() < 4096 {
                    log.push_str(&String::from_utf8_lossy(&buffer[..count]));
                }
            }
        });
        let (requests, receiver) = mpsc::sync_channel::<Request>(1);
        std::thread::spawn(move || {
            for (command, response) in receiver {
                let result = write_frame(&mut output, &command)
                    .and_then(|()| read_frame(&mut input))
                    .map_err(|error| error.to_string())
                    .and_then(|frame| {
                        let frame = frame.ok_or("The SSH connection closed without a reply.")?;
                        serde_json::from_slice(&frame)
                            .map_err(|_| "Invalid Cross server response.".into())
                    });
                let closed = result.is_err();
                let _ = response.send(result);
                if closed {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            requests,
            diagnostic,
        })
    }

    pub fn request(&self, command: Value) -> Result<Reply, String> {
        let (send, receive) = mpsc::channel();
        let result = self
            .requests
            .try_send((command, send))
            .map_err(|_| "The SSH connection is closed or busy.".to_owned())
            .and_then(|()| {
                receive
                    .recv_timeout(Duration::from_secs(24))
                    .map_err(|_| "The SSH server did not reply in time.".to_owned())
            })
            .and_then(|reply| reply);
        result.map_err(|reason| {
            let message = self.diagnostic.lock().ok();
            match message
                .as_deref()
                .map(|text| text.trim())
                .filter(|text| !text.is_empty())
            {
                Some(text) => format!("{reason}\n{text}"),
                None => reason,
            }
        })
    }
}

impl Drop for SshConnection {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
