//! Coordinate a version-checked editor handoff around an exclusive native move.
use super::*;
use std::sync::mpsc;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelocationRequest {
    id: String,
    token: u64,
    target_node: String,
    target_root_id: String,
}
pub(super) struct PendingRelocation {
    label: String,
    token: u64,
    reply: mpsc::SyncSender<Result<String, String>>,
}
#[tauri::command]
pub async fn workbench_move_open_file(
    window: tauri::WebviewWindow,
    root_id: String,
    node: String,
    parent: String,
    name: String,
    inline_rename: Option<bool>,
    target_root_id: Option<String>,
) -> Result<String, String> {
    if window.label() != "main" {
        editor(&window)?;
    }
    let target_root_id = target_root_id.as_deref().unwrap_or(&root_id).to_owned();
    if inline_rename == Some(true)
        && (target_root_id != root_id
            || node.rsplit_once('/').map_or("", |(parent, _)| parent) != parent)
    {
        return Err("MOVE_RELOCATION_NOT_WRITTEN: 原地改名不能更改目录".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        relocate_open_file(&app, &root_id, &node, &target_root_id, &parent, &name)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| {
        if error.starts_with("MOVE_RELOCATION_PUBLISHED:")
            || error.starts_with("MOVE_RELOCATION_UNCERTAIN:")
        {
            error
        } else {
            format!("MOVE_RELOCATION_NOT_WRITTEN: {error}")
        }
    })
}

#[tauri::command]
pub fn workbench_editor_relocation_reply(
    window: tauri::WebviewWindow,
    token: u64,
    revision: Option<String>,
    reason: Option<String>,
) -> Result<(), String> {
    editor(&window)?;
    let owner = window.state::<EditorWindows>();
    let mut pending = owner.pending.lock().map_err(|_| "编辑器迁移状态不可用")?;
    if pending
        .as_ref()
        .is_some_and(|value| value.label == window.label() && value.token == token)
    {
        let request = pending.take().unwrap();
        let _ = request.reply.try_send(
            revision.ok_or_else(|| reason.unwrap_or_else(|| "此标签暂时无法移动".into())),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn workbench_editor_relocation_preferences_done(
    window: tauri::WebviewWindow,
    id: String,
    from: String,
) -> Result<(), String> {
    editor(&window)?;
    let owner = window.state::<EditorWindows>();
    let mut sessions = owner.registry()?;
    let mut next = sessions.get(window.label())?.clone();
    let Some(file) = next
        .files
        .iter_mut()
        .find(|item| item.id == id && item.file["relocatedFrom"] == from)
    else {
        return Ok(());
    };
    if let Some(descriptor) = file.file.as_object_mut() {
        descriptor.remove("relocatedFrom");
    }
    next.revision += 1;
    sessions.persist(window.app_handle(), window.label(), next)?;
    drop(sessions);
    changed(window.app_handle(), window.label());
    Ok(())
}

fn relocate_open_file(
    app: &tauri::AppHandle,
    root_id: &str,
    node: &str,
    target_root_id: &str,
    parent: &str,
    name: &str,
) -> Result<String, String> {
    let library = app.state::<local_files::LocalFiles>();
    let (source, target, target_node) =
        library.editor_move_paths(root_id, node, target_root_id, parent, name)?;
    let (old_id, new_id) = (
        source.to_str().ok_or("来源文件路径无法编码")?,
        target.to_str().ok_or("目标文件路径无法编码")?,
    );
    let owner = app.state::<EditorWindows>();
    let _restore = owner.restoring.lock().map_err(|_| "编辑器恢复状态不可用")?;
    let label = {
        let sessions = owner.registry()?;
        let (label, _) = sessions
            .files()
            .find(|(_, file)| file.id == old_id)
            .ok_or("来源标签已关闭，请重试普通移动")?;
        label.to_owned()
    };
    let access = app.state::<FileWindowAccess>();
    let lease = access.begin_editor_relocation(&label, &source, &target)?;
    let stamp = library.editor_relocation_stamp(root_id, node, &source)?;
    let (reply, receive) = mpsc::sync_channel(1);
    let (token, journal) = {
        let mut sessions = owner.registry()?;
        if sessions.quitting() {
            return Err("编辑器正在退出".into());
        }
        let state = sessions.get_mut(&label)?;
        if !state.ready || state.closing.is_some() || state.relocation.is_some() {
            return Err("编辑器正在加载、关闭或移动标签，请稍后重试".into());
        }
        let mut destination = state
            .files
            .iter()
            .find(|file| {
                file.id == old_id
                    && file.file["bufferId"].is_null()
                    && file.file["rootId"] == root_id
                    && file.file["node"]["id"] == node
            })
            .cloned()
            .ok_or("请从打开该文件时使用的目录授权移动普通文件")?;
        let from = format!("{root_id}:{node}");
        let session_key = destination.file["sessionKey"]
            .as_str()
            .unwrap_or(old_id)
            .to_owned();
        destination.id = new_id.to_owned();
        destination.file["rootId"] = json!(target_root_id);
        if target_root_id != root_id {
            destination.file["rootName"] = json!("本地文件");
        }
        destination.file["node"]["id"] = json!(target_node);
        destination.file["node"]["name"] = json!(name);
        destination.file["location"] = Value::Null;
        destination.file["sessionKey"] = json!(session_key);
        destination.file["relocatedFrom"] = json!(from);
        let journal = crate::editor_session::Relocation {
            source: old_id.to_owned(),
            target: destination,
            stamp,
        };
        let token = state.revision + 1;
        *owner.pending.lock().map_err(|_| "编辑器迁移状态不可用")? = Some(PendingRelocation {
            label: label.clone(),
            token,
            reply,
        });
        state.revision = token;
        state.relocation = Some(RelocationRequest {
            id: old_id.to_owned(),
            token,
            target_node: target_node.clone(),
            target_root_id: target_root_id.to_owned(),
        });
        (token, journal)
    };
    changed(app, &label);

    let result = (|| {
        let acknowledged = receive
            .recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| "编辑器未能确认暂停写入，文件保持原位")??;
        if acknowledged != journal.stamp.digest {
            return Err("磁盘版本与打开的标签不同，请先刷新文件".into());
        }
        let mut sessions = owner.registry()?;
        let state = sessions.get(&label)?;
        if !state
            .relocation
            .as_ref()
            .is_some_and(|value| value.token == token)
        {
            return Err("编辑器迁移请求已失效".into());
        }
        let store = app.state::<crate::editor_session::EditorSessionStore>();
        let (files, current) = sessions.manifest(&label, state)?;
        store.prepare_relocation(&files, current.as_deref(), journal.clone())?;
        let result = lease.publish_editor_relocation(&label, &source, &target, || {
            library.publish_editor_move(
                (root_id, node),
                (target_root_id, &target_node),
                &source,
                &target,
                &journal.stamp,
            )
        });
        if let Err(error) = result {
            if error.starts_with("MOVE_RELOCATION_UNCERTAIN:") {
                return Err(error);
            }
            return match store.finish_relocation(&files, current.as_deref()) {
                Ok(()) => Err(error),
                Err(cleanup) => Err(format!("{error}；迁移记录将在重启后核对（{cleanup}）")),
            };
        }
        let mut next = state.clone();
        journal.apply(&mut next.files, &mut next.current);
        for id in next
            .activation_order
            .iter_mut()
            .chain(&mut next.restored_files)
        {
            if *id == journal.source {
                *id = journal.target.id.clone();
            }
        }
        let (files, current) = sessions.manifest(&label, &next)?;
        let persisted = local_files::sync_relocation_paths(&source, &target)
            .and_then(|()| store.finish_relocation(&files, current.as_deref()));
        next.unsynced_move = persisted.is_err().then(|| (source.clone(), target.clone()));
        // The file moved and the native reservation follows its new path even
        // if final session publication failed. Startup replays the prepared record.
        *sessions.get_mut(&label)? = next;
        persisted.map_err(|error| {
            format!("MOVE_RELOCATION_PUBLISHED: 文件已移动，标签记录将在重启后核对（{error}）")
        })?;
        Ok(target_node)
    })();
    drop(lease);
    if let Ok(mut sessions) = owner.registry() {
        if let Ok(state) = sessions.get_mut(&label) {
            if state
                .relocation
                .as_ref()
                .is_some_and(|value| value.token == token)
            {
                state.relocation = None;
                state.revision += 1;
            }
        }
    }
    if let Ok(mut pending) = owner.pending.lock() {
        if pending
            .as_ref()
            .is_some_and(|value| value.label == label && value.token == token)
        {
            *pending = None;
        }
    }
    changed(app, &label);
    result
}
