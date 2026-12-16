//! Cross-only transfer adapter. The UI can request a reviewed copy between
//! grants, never read raw chunks, select staging paths, or send SSH verbs.
use super::remote::{self, RemoteRoots};
use cross_remote::transfer::{self, Endpoint, Operation, Plan, Receiver};
use nine_rings_file_host::{
    file_core::{transfer::Review, ScopedDirectory},
    local_files::LocalFiles,
    window_access::FileWindowAccess,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Mutex};
use tauri::{ipc::Channel, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Location {
    root_id: String,
    node: String,
}

struct Side<'a> {
    window: &'a WebviewWindow,
    location: &'a Location,
    local: Option<(ScopedDirectory, Receiver)>,
    reserved: PathBuf,
}

impl<'a> Side<'a> {
    fn open(
        window: &'a WebviewWindow,
        location: &'a Location,
        writable: bool,
    ) -> Result<Self, String> {
        let Location { root_id, node } = location;
        if node.is_empty()
            || node.len() > 7800
            || node.contains([':', '\\', '\0'])
            || node.split('/').any(|part| matches!(part, "" | "." | ".."))
        {
            return Err("无效的传输路径。".into());
        }
        let (local, reserved) = if root_id.starts_with(remote::PREFIX) {
            let roots = window.state::<RemoteRoots>();
            let profile = roots.profile(root_id)?;
            if writable && profile.scope.read_only {
                return Err("远程目录为只读。".into());
            }
            let id = remote::file_id(root_id, node).ok_or("无效的远程路径。")?;
            (None, roots.reservation(&id))
        } else {
            let parent = node.rsplit_once('/').map_or("", |(parent, _)| parent);
            let (root, directory) = window
                .state::<LocalFiles>()
                .authorized_scope(root_id, parent)?;
            let path = directory.join(node.rsplit('/').next().ok_or("无效的传输路径。")?);
            (
                Some((ScopedDirectory::new(&root)?, Receiver::default())),
                path,
            )
        };
        Ok(Self {
            window,
            location,
            local,
            reserved,
        })
    }
}

impl Endpoint for Side<'_> {
    fn send(&mut self, request: Operation) -> Result<Value, String> {
        let root = &self.location.root_id;
        if let Some((scope, receiver)) = &mut self.local {
            if self
                .window
                .state::<LocalFiles>()
                .authorized_scope(root, "")?
                .0
                != scope.root()
            {
                return Err("目录授权已变化，请重新比较。".into());
            }
            receiver.apply(scope, false, request)
        } else {
            self.window
                .state::<RemoteRoots>()
                .request(root, json!({"action":"transfer","operation":request}))
        }
    }
}

#[derive(Default)]
pub struct Transfers(Mutex<Option<String>>);

struct Ticket<'a>(&'a Transfers);
impl Transfers {
    fn start(&self, id: &str) -> Result<Ticket<'_>, String> {
        let mut state = self.0.lock().map_err(|_| "传输不可用")?;
        if state.is_some() || id.is_empty() || id.len() > 128 {
            return Err("传输忙或编号无效。".into());
        }
        *state = Some(id.to_owned());
        Ok(Ticket(self))
    }
    fn cancel(&self, id: &str) -> Result<(), String> {
        let mut state = self.0.lock().map_err(|_| "传输不可用")?;
        if state.as_deref() == Some(id) {
            *state = Some(String::new());
        }
        Ok(())
    }
    fn check(&self, id: &str) -> Result<(), String> {
        if self
            .0
            .lock()
            .is_ok_and(|state| state.as_deref() == Some(id))
        {
            Ok(())
        } else {
            Err("已停止传输。".into())
        }
    }
}
impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0 .0.lock() {
            *state = None;
        }
    }
}

#[tauri::command]
pub async fn workbench_transfer_review(
    window: WebviewWindow,
    source: Location,
    target: Location,
) -> Result<Plan, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut from = Side::open(&window, &source, false)?;
        let mut to = Side::open(&window, &target, true)?;
        transfer::review(&mut from, &mut to, &source.node, &target.node)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn workbench_transfer_cancel(window: WebviewWindow, id: String) -> Result<(), String> {
    super::main_window(&window)?;
    window.state::<Transfers>().cancel(&id)
}

#[tauri::command]
pub async fn workbench_transfer_copy(
    window: WebviewWindow,
    id: String,
    source: Location,
    target: Location,
    plan: Plan,
    on_progress: Channel<u64>,
) -> Result<Review, String> {
    super::main_window(&window)?;
    let jobs = window.state::<Transfers>();
    let ticket = jobs.start(&id)?;
    let transfer = window.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut from = Side::open(&transfer, &source, false)?;
        let mut to = Side::open(&transfer, &target, true)?;
        let _lease = transfer.state::<FileWindowAccess>().begin_paths(
            transfer.label(),
            true,
            vec![from.reserved.clone(), to.reserved.clone()],
        )?;
        let running = transfer.state::<Transfers>();
        let job = transfer::Copy {
            id: &id,
            from: &source.node,
            to: &target.node,
            plan: &plan,
        };
        job.run(&mut from, &mut to, |offset| {
            running.check(&id)?;
            let _ = on_progress.send(offset);
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    drop(ticket);
    result
}

fn directory_query(
    window: &WebviewWindow,
    root: &str,
    operation: Operation,
) -> Result<Value, String> {
    if root.starts_with(remote::PREFIX) {
        window
            .state::<RemoteRoots>()
            .request(root, json!({"action":"transfer","operation":operation}))
    } else {
        let (path, _) = window.state::<LocalFiles>().authorized_scope(root, "")?;
        let scope = ScopedDirectory::new(&path)?;
        Receiver::default().apply(&scope, true, operation)
    }
}

#[tauri::command]
pub async fn workbench_transfer_scan(
    window: WebviewWindow,
    directory: Location,
) -> Result<nine_rings_file_host::file_core::transfer::inventory::Inventory, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let value = directory_query(
            &window,
            &directory.root_id,
            Operation::Scan {
                node: directory.node,
            },
        )?;
        serde_json::from_value(value).map_err(|_| "无效的同步目录清单。".to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn workbench_transfer_mkdir(
    window: WebviewWindow,
    source: Location,
    target: Location,
    identity: String,
    parent: String,
) -> Result<String, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut to = Side::open(&window, &target, true)?;
        let _lease = window.state::<FileWindowAccess>().begin_paths(
            window.label(),
            true,
            vec![to.reserved.clone()],
        )?;
        if directory_query(
            &window,
            &source.root_id,
            Operation::Directory { node: source.node },
        )? != identity
        {
            return Err("来源目录已变化，请重新比较。".to_owned());
        }
        let id = to.send(Operation::CreateDirectory {
            node: target.node.clone(),
            parent,
        })?;
        id.as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| "TRANSFER_UNKNOWN: 未收到新目录身份。".to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn workbench_transfer_retire(
    window: WebviewWindow,
    source: Location,
    target: Location,
    identity: String,
    request: nine_rings_file_host::file_core::transfer::retire::Removal,
) -> Result<String, String> {
    super::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let expected_node = if request.base.is_empty() {
            request.relative.clone()
        } else {
            format!("{}/{}", request.base, request.relative)
        };
        if target.node != expected_node || identity == request.identity {
            return Err("镜像范围无效，请重新比较。".to_owned());
        }
        let mut to = Side::open(&window, &target, true)?;
        let _lease = window.state::<FileWindowAccess>().begin_paths(
            window.label(),
            true,
            vec![to.reserved.clone()],
        )?;
        if directory_query(
            &window,
            &source.root_id,
            Operation::Missing {
                base: source.node,
                identity,
                relative: request.relative.clone(),
            },
        )? != true
        {
            return Err("来源已变化，请重新比较。".to_owned());
        }
        let receipt = to.send(Operation::Retire { request })?;
        receipt
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| "TRANSFER_UNKNOWN: 请检查目标目录中的恢复路径。".to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancelled_ticket_blocks_new_work_until_released_and_ignores_late_stop() {
        let jobs = Transfers::default();
        let ticket = jobs.start("1").unwrap();
        jobs.cancel("2").unwrap();
        assert!(jobs.check("1").is_ok());
        jobs.cancel("1").unwrap();
        assert!(jobs.check("1").is_err());
        assert!(jobs.start("2").is_err());
        drop(ticket);
        let _next = jobs.start("2").unwrap();
        jobs.cancel("1").unwrap();
        assert!(jobs.check("2").is_ok());
    }
}
