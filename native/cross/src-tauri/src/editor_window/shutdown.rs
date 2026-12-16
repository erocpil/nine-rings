//! Quit is coordinated in two passes. Each editor reviews its own files, then
//! applies its deferred discards only after every other window has agreed.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum QuitPhase {
    Waiting,
    Review,
    Prepared,
    Commit,
    Finished,
}

impl Session {
    pub(super) fn begin_close(&mut self, quit: bool, phase: Option<QuitPhase>) {
        self.revision += 1;
        self.closing = Some(Close {
            token: self.revision,
            quit,
            confirmed: Vec::new(),
            phase,
        });
    }

    pub(super) fn phase(&self) -> Option<QuitPhase> {
        self.closing.as_ref().and_then(|request| request.phase)
    }
}

impl Registry {
    pub(super) fn labels(&self) -> Vec<String> {
        self.iter().map(|(label, _)| label.to_owned()).collect()
    }

    pub(super) fn start_quit(&mut self, first: &str) -> Result<(), String> {
        self.get(first)?;
        if self.busy() || self.iter().any(|(_, session)| !session.ready) {
            return Err("编辑器仍在打开、关闭或移动文件，请稍后退出".into());
        }
        for label in self.labels() {
            let phase = if label == first {
                QuitPhase::Review
            } else {
                QuitPhase::Waiting
            };
            self.get_mut(&label)?.begin_close(true, Some(phase));
        }
        Ok(())
    }

    pub(super) fn cancel_quit(&mut self) {
        for label in self.labels() {
            if let Ok(session) = self.get_mut(&label) {
                if session.phase().is_some() {
                    session.closing = None;
                    session.revision += 1;
                }
            }
        }
    }

    fn advance(&mut self, label: &str, phase: QuitPhase) -> Result<(), String> {
        let session = self.get_mut(label)?;
        let request = session.closing.as_mut().ok_or("退出请求已过期")?;
        request.phase = Some(phase);
        session.revision += 1;
        Ok(())
    }

    pub(super) fn next_quit(&mut self, label: &str) -> Result<Option<String>, String> {
        match self.get(label)?.phase() {
            Some(QuitPhase::Review) => self.advance(label, QuitPhase::Prepared)?,
            Some(QuitPhase::Commit) => self.advance(label, QuitPhase::Finished)?,
            _ => return Err("此窗口的退出请求已过期".into()),
        }
        for (from, to) in [
            (QuitPhase::Waiting, QuitPhase::Review),
            (QuitPhase::Prepared, QuitPhase::Commit),
        ] {
            let active = self
                .iter()
                .find(|(_, session)| session.phase() == Some(from))
                .map(|(owner, _)| owner.to_owned());
            if let Some(active) = active {
                self.advance(&active, to)?;
                return Ok(Some(active));
            }
        }
        if self
            .iter()
            .all(|(_, session)| session.phase() == Some(QuitPhase::Finished))
        {
            Ok(None)
        } else {
            Err("编辑器退出流程已变化，请重试".into())
        }
    }
}

pub(super) fn notify_windows(app: &tauri::AppHandle, labels: &[String]) {
    for label in labels {
        changed(app, label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn windows() -> Registry {
        let mut registry = Registry::default();
        for name in ["one", "two", "three"] {
            registry.register(name).unwrap();
            let session = registry.get_mut(name).unwrap();
            session.ready = true;
            session
                .open(EditorFile {
                    id: name.into(),
                    file: json!({}),
                    open_revision: 1,
                })
                .unwrap();
        }
        registry
    }

    #[test]
    fn closing_one_window_cannot_acknowledge_another_or_skip_review() {
        let mut registry = windows();
        registry.start_quit("two").unwrap();
        assert!(registry.start_quit("one").is_err());
        assert!(registry.register("new").is_err());
        assert!(registry.next_quit("three").is_err());
        let session = registry.get_mut("two").unwrap();
        let token = session.revision;
        assert!(session.confirm_file(token, "one").is_err());
        assert!(session.finish(token, false).is_err());
        session.confirm_file(token, "two").unwrap();
        assert_eq!(session.finish(token, false).unwrap(), Some(true));
        assert_eq!(registry.next_quit("two").unwrap().as_deref(), Some("one"));
        assert_eq!(
            registry.get("two").unwrap().phase(),
            Some(QuitPhase::Prepared)
        );
        assert!(registry
            .iter()
            .all(|(_, s)| s.phase() != Some(QuitPhase::Commit)));
        registry.cancel_quit();
        assert!(!registry.busy());
        assert!(registry
            .get_mut("two")
            .unwrap()
            .finish(token, false)
            .is_err());
        assert_eq!(registry.files().count(), 3);
    }
    #[test]
    fn quit_holds_all_windows_until_the_last_review_then_commits_once_each() {
        let mut registry = windows();
        registry.get_mut("one").unwrap().ready = false;
        assert!(registry.start_quit("three").is_err());
        assert!(!registry.quitting());
        registry.get_mut("one").unwrap().ready = true;
        registry.start_quit("three").unwrap();
        for (owner, next) in [("three", "one"), ("one", "two"), ("two", "one")] {
            let session = registry.get_mut(owner).unwrap();
            assert_eq!(session.phase(), Some(QuitPhase::Review));
            let token = session.closing.as_ref().unwrap().token;
            session.confirm_file(token, owner).unwrap();
            assert_eq!(session.finish(token, false).unwrap(), Some(true));
            assert_eq!(registry.next_quit(owner).unwrap().as_deref(), Some(next));
        }
        for (owner, next) in [
            ("one", Some("two")),
            ("two", Some("three")),
            ("three", None),
        ] {
            assert_eq!(
                registry.get(owner).unwrap().phase(),
                Some(QuitPhase::Commit)
            );
            assert_eq!(registry.next_quit(owner).unwrap().as_deref(), next);
            assert!(registry.next_quit(owner).is_err());
        }
        assert_eq!(registry.files().count(), 3);
    }
}
