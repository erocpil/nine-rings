use cross_remote::{
    client::{validate_host, SshConnection},
    Hello, Reply, VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::Manager;

const MAX_PROFILES: usize = 16;
pub const PREFIX: &str = "workbench-remote-";

pub fn file_id(root: &str, node: &str) -> Option<String> {
    let valid_root = root.strip_prefix(PREFIX).is_some_and(|digest| {
        digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    let valid_node = !node.contains([':', '\\', '\0'])
        && node.len() < 7800
        && node.split('/').all(|part| !matches!(part, "" | "." | ".."));
    (valid_root && valid_node).then(|| format!("{root}:{node}"))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub host: String,
    #[serde(flatten)]
    pub scope: Hello,
}

struct Endpoint {
    profile: Profile,
    ssh: Mutex<Option<SshConnection>>,
}

pub struct RemoteRoots {
    path: PathBuf,
    entries: Mutex<BTreeMap<String, Arc<Endpoint>>>,
}

fn identity(host: &str, directory: &str) -> String {
    let value = Sha256::digest(format!("{host}\0{directory}").as_bytes());
    format!("{PREFIX}{value:x}")
}

impl RemoteRoots {
    pub fn load(path: &Path) -> Self {
        let entries = fs::read(path)
            .ok()
            .filter(|bytes| bytes.len() <= 256 * 1024)
            .and_then(|bytes| serde_json::from_slice::<Vec<Profile>>(&bytes).ok())
            .unwrap_or_default()
            .into_iter()
            .take(MAX_PROFILES)
            .filter(|profile| {
                validate_host(&profile.host).is_ok()
                    && profile.id == identity(&profile.host, &profile.scope.directory)
            })
            .map(|profile| {
                (
                    profile.id.clone(),
                    Arc::new(Endpoint {
                        profile,
                        ssh: Mutex::new(None),
                    }),
                )
            })
            .collect();
        Self {
            path: path.to_owned(),
            entries: Mutex::new(entries),
        }
    }

    fn insert(&self, profile: Profile, connection: SshConnection) -> Result<(), String> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| "Remote connections are unavailable.")?;
        if entries.len() >= MAX_PROFILES && !entries.contains_key(&profile.id) {
            return Err("Too many remote connections.".into());
        }
        let mut records: Vec<_> = entries
            .values()
            .filter(|entry| entry.profile.id != profile.id)
            .map(|entry| &entry.profile)
            .collect();
        records.push(&profile);
        self.persist(&records)?;
        entries.insert(
            profile.id.clone(),
            Arc::new(Endpoint {
                profile,
                ssh: Mutex::new(Some(connection)),
            }),
        );
        Ok(())
    }

    fn persist(&self, records: &[&Profile]) -> Result<(), String> {
        let parent = self
            .path
            .parent()
            .ok_or("Missing connection profile directory.")?;
        let staged = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
        serde_json::to_writer(staged.as_file(), records).map_err(|error| error.to_string())?;
        staged
            .as_file()
            .sync_all()
            .map_err(|error| error.to_string())?;
        let path = staged.into_temp_path();
        nine_rings_file_host::local_files::replace_recovery_file(&path, &self.path)
    }

    fn get(&self, id: &str) -> Result<Arc<Endpoint>, String> {
        self.entries
            .lock()
            .map_err(|_| "Remote connections are unavailable.")?
            .get(id)
            .cloned()
            .ok_or_else(|| "This remote workspace is unavailable. Connect to it from Cross.".into())
    }

    /// Lease namespace only. Never used as a local file authority.
    pub fn reservation(&self, id: &str) -> PathBuf {
        if let Some((root, node)) = id.split_once(':') {
            if file_id(root, node).as_deref() == Some(id) {
                return self.path.with_file_name("ssh-leases").join(root).join(node);
            }
        }
        PathBuf::from(id)
    }

    pub fn profile(&self, id: &str) -> Result<Profile, String> {
        Ok(self.get(id)?.profile.clone())
    }

    pub fn request(&self, id: &str, mut request: Value) -> Result<Value, String> {
        let endpoint = self.get(id)?;
        let request_fields = request.as_object_mut().ok_or("Invalid Cross request.")?;
        request_fields.insert("version".into(), json!(VERSION));
        let action = request_fields
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let publishing = action == "transfer"
            && matches!(
                request["operation"]["kind"].as_str(),
                Some("publish" | "createDirectory" | "retire")
            );
        let mut state = endpoint
            .ssh
            .lock()
            .map_err(|_| "The remote connection is unavailable.")?;
        if state.is_none() {
            let (connection, scope) = handshake(&endpoint.profile.host)?;
            if scope.directory != endpoint.profile.scope.directory
                || scope.read_only != endpoint.profile.scope.read_only
            {
                return Err(
                    "The remote directory or access mode changed. Connect again to confirm it."
                        .into(),
                );
            }
            *state = Some(connection);
        }
        match state
            .as_ref()
            .expect("connection is established")
            .request(request)
        {
            Ok(Reply::Ok { value }) => Ok(value),
            Ok(Reply::Error { message }) => Err(message),
            Err(error) => {
                *state = None;
                match action.as_str() {
                    "transfer" if publishing => Err(format!("TRANSFER_UNKNOWN: 远程文件回执缺失。{error}")),
                    "write" | "writeEncoded" => Err(format!("REMOTE_WRITE_UNKNOWN: The connection closed before confirming the save. {error}")),
                    "gitWriteIndex" => Err(format!("SSH_INDEX_WRITE_UNKNOWN: The SSH connection closed before confirming the index update. Reconnect and review the current index before applying another operation. {error}")),
                    _ => Err(error),
                }
            }
        }
    }
}

fn handshake(host: &str) -> Result<(SshConnection, Hello), String> {
    let connection = SshConnection::connect(host)?;
    let scope: Hello = match connection.request(json!({ "version": VERSION, "action": "hello" }))? {
        Reply::Ok { value } => {
            serde_json::from_value(value).map_err(|_| "Invalid remote workspace identity.")?
        }
        Reply::Error { message } => return Err(message),
    };
    if scope.directory.is_empty() || scope.directory.len() > 4096 {
        return Err("Invalid remote directory identity.".into());
    }
    Ok((connection, scope))
}

#[tauri::command]
pub async fn workbench_remote_connect(
    window: tauri::WebviewWindow,
    host: String,
) -> Result<Profile, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (connection, scope) = handshake(&host)?;
        let profile = Profile {
            id: identity(&host, &scope.directory),
            host,
            scope,
        };
        window
            .state::<RemoteRoots>()
            .insert(profile.clone(), connection)?;
        Ok(profile)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn workbench_remote_roots(window: tauri::WebviewWindow) -> Result<Vec<Profile>, String> {
    caller(&window)?;
    let library = window.state::<RemoteRoots>();
    let entries = library
        .entries
        .lock()
        .map_err(|_| "Remote connections are unavailable.")?;
    Ok(entries
        .values()
        .map(|entry| entry.profile.clone())
        .collect())
}

#[tauri::command]
pub async fn workbench_remote_remove(
    window: tauri::WebviewWindow,
    root_id: String,
) -> Result<(), String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        if super::editor_window::window(app).is_some() {
            return Err("请先关闭独立编辑器，再移除远程目录。".into());
        }
        let library = window.state::<RemoteRoots>();
        let mut entries = library
            .entries
            .lock()
            .map_err(|_| "Remote connections are unavailable.")?;
        if !entries.contains_key(&root_id) {
            return Ok(());
        }
        let remaining = entries
            .values()
            .filter(|entry| entry.profile.id != root_id)
            .map(|entry| &entry.profile)
            .collect::<Vec<_>>();
        library.persist(&remaining)?;
        entries.remove(&root_id);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn caller(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        super::main_window(window)
    } else {
        super::editor_window::editor(window)
    }
}

fn file_request_requires_editor(request: &Value) -> Result<bool, String> {
    match request["action"].as_str() {
        Some("write" | "writeEncoded") => Ok(true),
        Some(
            "list" | "details" | "resolveLink" | "stat" | "digest" | "read" | "readEncoded"
            | "preview",
        ) => Ok(false),
        _ => Err("Unsupported remote file request.".into()),
    }
}

/// Compute the expected digest locally. A dropped connection must not require
/// the remote server to be reachable in order to retain a proof of this save.
#[tauri::command]
pub async fn workbench_encoded_text_digest(
    window: tauri::WebviewWindow,
    source: String,
    encoding: nine_rings_file_host::file_core::TextEncoding,
    bom: bool,
    line_ending: String,
) -> Result<String, String> {
    super::editor_window::editor(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        nine_rings_file_host::file_core::encoded_text_digest(&source, encoding, bom, &line_ending)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workbench_remote_request(
    window: tauri::WebviewWindow,
    root_id: String,
    request: Value,
) -> Result<Value, String> {
    caller(&window)?;
    if file_request_requires_editor(&request)? {
        super::editor_window::editor(&window)?;
        let node = request["node"].as_str().ok_or("Missing remote file.")?;
        super::editor_window::require_remote_file(&window, &root_id, node)?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<RemoteRoots>().request(&root_id, request)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_reservations_distinguish_hosts_and_protect_open_descendants() {
        let fixtures = tempfile::tempdir().unwrap();
        let roots = RemoteRoots::load(&fixtures.path().join("profiles.json"));
        let editor = "workbench-editor-1";
        let a = identity("a", "/root");
        let b = identity("b", "/root");
        let file = roots.reservation(&file_id(&a, "docs/note").unwrap());
        let other = roots.reservation(&file_id(&b, "docs/note").unwrap());
        let access = nine_rings_file_host::window_access::FileWindowAccess::default();
        access.grant_editor(editor).unwrap();
        access.protect_editor_path(editor, &file).unwrap();
        assert!(access
            .begin_paths("main", true, vec![file.parent().unwrap().to_owned()])
            .is_err());
        assert!(access.begin_paths("main", true, vec![other]).is_ok());
        access.release_editor_path(editor, &file);
        let _lease = access
            .begin_paths("main", true, vec![file.clone()])
            .unwrap();
        assert!(access.protect_editor_path(editor, &file).is_err());
        assert_eq!(roots.reservation("/root/doc"), PathBuf::from("/root/doc"));
    }

    #[test]
    fn remote_file_ipc_does_not_bypass_the_git_command_boundary() {
        assert!(file_request_requires_editor(&json!({"action": "write"})).unwrap());
        assert!(file_request_requires_editor(&json!({"action": "writeEncoded"})).unwrap());
        assert!(!file_request_requires_editor(&json!({"action": "readEncoded"})).unwrap());
        assert!(!file_request_requires_editor(&json!({"action": "read"})).unwrap());
        for action in ["gitRead", "gitPrepareIndex", "gitWriteIndex", "transfer"] {
            assert!(file_request_requires_editor(&json!({"action": action})).is_err());
        }
    }
}
