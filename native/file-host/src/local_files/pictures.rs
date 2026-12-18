//! Publish a validated PNG under a live local grant. No overwrite or link traversal.
use super::*;

impl LocalFiles {
    pub fn create_png(
        &self,
        window: &tauri::WebviewWindow,
        root_id: &str,
        parent: &str,
        folder: Option<&str>,
        name: &str,
        image: &[u8],
    ) -> Result<String, String> {
        file_caller(window)?;
        let (root, dir) = self.authorized_scope(root_id, parent)?;
        let destination = picture_path(&dir, folder, name)?;
        let _lease = scoped_caller(window, true, vec![destination.clone()])?;
        let grants = self.roots.lock().map_err(|_| "目录状态不可用")?;
        if grants.get(root_id) != Some(&root) {
            return Err("目录授权已变化".into());
        }
        publish(&root, parent, folder, &destination, image, || {
            file_caller(window)
        })?;
        Ok([Some(parent), folder, Some(name)]
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("/"))
    }
}

fn picture_path(dir: &Path, folder: Option<&str>, name: &str) -> Result<PathBuf, String> {
    valid_name(name)?;
    if !name.ends_with(".png") {
        return Err("仅可创建 PNG 图片".into());
    }
    if let Some(child) = folder {
        valid_name(child)?;
        if child != "assets" && !child.ends_with(".assets") {
            return Err("图片目录无效".into());
        }
        Ok(dir.join(child).join(name))
    } else {
        Ok(dir.join(name))
    }
}

fn publish(
    root: &Path,
    parent: &str,
    folder: Option<&str>,
    destination: &Path,
    image: &[u8],
    check: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let dir = checked_path(root, parent)?;
    let mut relative = parent.to_string();
    if let Some(child) = folder {
        if destination.parent() != Some(dir.join(child).as_path()) {
            return Err("图片目录已变化".into());
        }
        match fs::create_dir(dir.join(child)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
        if !relative.is_empty() {
            relative.push('/');
        }
        relative.push_str(child);
    }
    let verify = || {
        if destination.parent() != Some(checked_path(root, &relative)?.as_path()) {
            return Err("图片目录已变化".to_string());
        }
        Ok(())
    };
    verify()?;
    write_save_as_checked(destination, image, None, || {
        check()?;
        verify()
    })
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn assets_stay_in_grant_and_never_replace_existing_files() {
        let temp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&temp).unwrap();
        let root = fs::canonicalize(temp).unwrap();
        let folder = Some("文档.assets");
        let path = picture_path(&root, folder, "test.png").unwrap();
        let save = |value: &[u8]| publish(&root, "", folder, &path, value, || Ok(()));
        save(b"original").unwrap();
        assert!(save(b"changed").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert!(picture_path(&root, Some("../bad.assets"), "safe.png").is_err());
        assert!(picture_path(&root, None, "../bad.png").is_err());
        assert!(picture_path(&root, None, "bad.txt").is_err());
        let direct = picture_path(&root, None, "safe.png").unwrap();
        assert!(publish(&root, "", None, &direct, b"bytes", || Err("revoked".into())).is_err());
        assert!(!direct.exists());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&root, root.join("assets")).unwrap();
            assert!(publish(
                &root,
                "",
                Some("assets"),
                &root.join("assets/safe.png"),
                b"bytes",
                || Ok(())
            )
            .is_err());
            assert!(!direct.exists());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
