use nine_rings_file_host::window_access::FileWindowAccess;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Mutex};
use tauri::{Emitter, Manager, State, WebviewWindow};

const CHANGED: &str = "workbench:file-clipboard-changed";

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Copy,
    Cut,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contents {
    mode: Mode,
    root_id: String,
    root_name: String,
    parent: String,
    nodes: Vec<String>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: u64,
    contents: Option<Contents>,
    busy: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Request {
    Read,
    Write {
        contents: Contents,
    },
    Reserve {
        revision: u64,
    },
    Finish {
        revision: u64,
        consumed: Vec<String>,
    },
    ForgetSource {
        #[serde(rename = "rootId")]
        root_id: String,
        node: String,
    },
}

#[derive(Default)]
pub struct FileClipboard(Mutex<Clipboard>);
#[derive(Default)]
struct Clipboard {
    snapshot: Snapshot,
    owner: Option<String>,
}

fn relative(path: &str) -> bool {
    path.is_empty()
        || path.split('/').all(|part| {
            !part.is_empty() && part != "." && part != ".." && !part.contains(['\\', ':', '\0'])
        })
}

impl Clipboard {
    fn apply(&mut self, label: &str, request: Request) -> Result<bool, String> {
        match request {
            Request::Read => return Ok(false),
            Request::Write { contents } => {
                if self.owner.is_some() {
                    return Err("剪切项目正在粘贴，请等待文件操作结束。".into());
                }
                let nodes = &contents.nodes;
                if contents.root_id.is_empty()
                    || !relative(&contents.parent)
                    || nodes.is_empty()
                    || nodes.len() > 2000
                    || nodes.iter().collect::<HashSet<_>>().len() != nodes.len()
                    || nodes.iter().any(|node| {
                        node.is_empty()
                            || !relative(node)
                            || node.rsplit_once('/').map_or("", |(parent, _)| parent)
                                != contents.parent
                    })
                {
                    return Err("无效的文件剪贴板项目。".into());
                }
                self.snapshot.contents = Some(contents);
            }
            Request::Reserve { revision } => {
                if self.owner.is_some()
                    || self.snapshot.revision != revision
                    || !self
                        .snapshot
                        .contents
                        .as_ref()
                        .is_some_and(|clip| clip.mode == Mode::Cut)
                {
                    return Err("剪切项目已变化或正在粘贴，请重新操作。".into());
                }
                self.owner = Some(label.to_owned());
                self.snapshot.busy = true;
            }
            Request::Finish { revision, consumed } => {
                if self.owner.as_deref() != Some(label) || self.snapshot.revision != revision {
                    return Ok(false);
                }
                let consumed: HashSet<_> = consumed.into_iter().collect();
                if let Some(clip) = &mut self.snapshot.contents {
                    clip.nodes.retain(|node| !consumed.contains(node));
                    if clip.nodes.is_empty() {
                        self.snapshot.contents = None;
                    }
                }
                self.owner = None;
                self.snapshot.busy = false;
            }
            Request::ForgetSource { root_id, node } => {
                let Some(clip) = &mut self.snapshot.contents else {
                    return Ok(false);
                };
                if self.owner.is_some() || clip.root_id != root_id {
                    return Ok(false);
                }
                let before = clip.nodes.len();
                let descendants = format!("{node}/");
                clip.nodes.retain(|path| {
                    !node.is_empty() && path != &node && !path.starts_with(&descendants)
                });
                if clip.nodes.len() == before {
                    return Ok(false);
                }
                if clip.nodes.is_empty() {
                    self.snapshot.contents = None;
                }
            }
        }
        self.snapshot.revision += 1;
        Ok(true)
    }
}

impl FileClipboard {
    pub fn release_window(&self, app: &tauri::AppHandle, label: &str) {
        if let Ok(mut state) = self.0.lock() {
            if state.owner.as_deref() == Some(label) {
                // The window can no longer report which items reached disk.
                state.owner = None;
                state.snapshot.busy = false;
                state.snapshot.contents = None;
                state.snapshot.revision += 1;
                drop(state);
                let _ = app.emit(CHANGED, ());
            }
        }
    }
}

#[tauri::command]
pub fn workbench_file_clipboard(
    window: WebviewWindow,
    access: State<'_, FileWindowAccess>,
    clipboard: State<'_, FileClipboard>,
    request: Request,
) -> Result<Snapshot, String> {
    if !access.allows(window.label()) {
        return Err("此窗口无权访问文件剪贴板。".into());
    }
    let (changed, snapshot) = {
        let mut state = clipboard.0.lock().map_err(|_| "文件剪贴板不可用")?;
        let changed = state.apply(window.label(), request)?;
        (changed, state.snapshot.clone())
    };
    if changed {
        let _ = window.app_handle().emit(CHANGED, ());
    }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(mode: Mode, nodes: &[&str]) -> Request {
        Request::Write {
            contents: Contents {
                mode,
                root_id: "root".into(),
                root_name: "Root".into(),
                parent: "src".into(),
                nodes: nodes.iter().map(|node| (*node).into()).collect(),
            },
        }
    }

    #[test]
    fn cut_reservation_excludes_other_windows_and_keeps_unconsumed_items() {
        let mut clipboard = Clipboard::default();
        clipboard
            .apply("main", write(Mode::Cut, &["src/a", "src/b"]))
            .unwrap();
        clipboard
            .apply("editor", Request::Reserve { revision: 1 })
            .unwrap();
        assert!(clipboard.snapshot.busy);
        assert!(clipboard
            .apply("main", Request::Reserve { revision: 2 })
            .is_err());
        assert!(clipboard
            .apply("main", write(Mode::Copy, &["src/b"]))
            .is_err());
        assert!(!clipboard
            .apply(
                "main",
                Request::Finish {
                    revision: 2,
                    consumed: vec!["src/b".into()]
                }
            )
            .unwrap());
        clipboard
            .apply(
                "editor",
                Request::Finish {
                    revision: 2,
                    consumed: vec!["src/a".into()],
                },
            )
            .unwrap();
        assert!(!clipboard.snapshot.busy);
        assert_eq!(
            clipboard.snapshot.contents.as_ref().unwrap().nodes,
            ["src/b"]
        );
        assert!(clipboard
            .apply("main", Request::Reserve { revision: 2 })
            .is_err());
        clipboard
            .apply("main", Request::Reserve { revision: 3 })
            .unwrap();
        clipboard
            .apply(
                "main",
                Request::Finish {
                    revision: 4,
                    consumed: vec!["src/b".into()],
                },
            )
            .unwrap();
        assert!(clipboard.snapshot.contents.is_none());
    }

    #[test]
    fn copy_cannot_be_reserved_and_invalid_selections_preserve_the_clipboard() {
        let mut clipboard = Clipboard::default();
        clipboard
            .apply("main", write(Mode::Copy, &["src/a"]))
            .unwrap();
        for nodes in [
            &[][..],
            &["src/a", "src/a"],
            &["src/../x"],
            &["dest/z"],
            &["src/a/b"],
            &["src/b:c"],
        ] {
            assert!(clipboard.apply("main", write(Mode::Cut, nodes)).is_err());
        }
        assert!(clipboard
            .apply("main", Request::Reserve { revision: 1 })
            .is_err());
        assert_eq!(clipboard.snapshot.revision, 1);
        assert_eq!(clipboard.snapshot.contents.unwrap().nodes, ["src/a"]);
    }

    #[test]
    fn confirmed_moves_remove_only_affected_references() {
        let mut clipboard = Clipboard::default();
        clipboard
            .apply("main", write(Mode::Cut, &["src/a", "src/ab"]))
            .unwrap();
        for (root_id, node, changed) in [
            ("other", "src", false),
            ("root", "src/a", true),
            ("root", "src/a", false),
        ] {
            assert_eq!(
                clipboard
                    .apply(
                        "editor",
                        Request::ForgetSource {
                            root_id: root_id.into(),
                            node: node.into()
                        }
                    )
                    .unwrap(),
                changed
            );
        }
        assert_eq!(
            clipboard.snapshot.contents.as_ref().unwrap().nodes,
            ["src/ab"]
        );
        clipboard
            .apply(
                "editor",
                Request::ForgetSource {
                    root_id: "root".into(),
                    node: "src".into(),
                },
            )
            .unwrap();
        assert!(clipboard.snapshot.contents.is_none());
    }
}
