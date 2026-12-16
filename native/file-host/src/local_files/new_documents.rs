//! A picker-selected folder can publish new documents only. It is not a
//! persistent browser grant and does not permit reads or replacement.
use super::*;
use crate::file_core::transfer::inventory::directory;
use icu_normalizer::ComposingNormalizer;

pub struct NewDocumentFolder {
    scope: ScopedDirectory,
    identity: String,
}

impl NewDocumentFolder {
    pub fn open(folder: &Path) -> Result<Self, String> {
        let scope = ScopedDirectory::new(folder)?;
        let identity = directory(&scope, "")?;
        let selected = Self { scope, identity };
        selected.check()?;
        Ok(selected)
    }
    pub fn path(&self) -> &Path {
        self.scope.root()
    }
    fn check(&self) -> Result<(), String> {
        if directory(&self.scope, "")? != self.identity {
            return Err("目标目录已变化，请重新选择。".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let path = std::ffi::CString::new(self.path().as_os_str().as_bytes())
                .map_err(|e| e.to_string())?;
            if unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) } != 0 {
                return Err("无权向该目录写入文件。".into());
            }
        }
        Ok(())
    }

    pub fn target(&self, name: &str) -> Result<PathBuf, String> {
        valid_name(name)?;
        if name.len() > 255 || name.chars().any(char::is_control) {
            return Err("文件名过长或含控制字符。".into());
        }
        #[cfg(windows)]
        {
            let stem = name
                .split('.')
                .next()
                .unwrap_or("")
                .trim_end()
                .to_ascii_uppercase();
            if name.contains(['<', '>', '"', '|', '?', '*'])
                || name.ends_with('.')
                || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || (1..=9).any(|n| stem == format!("COM{n}") || stem == format!("LPT{n}"))
            {
                return Err("文件名在 Windows 上不可用。".into());
            }
        }
        self.check()?;
        let path = self.path().join(name);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(path),
            Err(e) => Err(e.to_string()),
            Ok(_) => Err("同名文件或目录已存在，请更换名称。".into()),
        }
    }

    pub fn name_key(name: &str) -> String {
        let nfc = ComposingNormalizer::new_nfc();
        nfc.normalize(&nfc.normalize(name).to_lowercase())
            .into_owned()
    }

    pub fn create(&self, name: &str, source: &str) -> Result<Snapshot, String> {
        let target = self.target(name)?;
        if source.len() as u64 > MAX_BYTES
            || source
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
        {
            return Err("文件超过 4 MiB 或含不支持的控制字符。".into());
        }
        let mut snapshot = snapshot_from_bytes(source.as_bytes(), 0)?;
        snapshot.modified_ms =
            write_save_as_checked(&target, source.as_bytes(), None, || self.check())?;
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn folder() -> PathBuf {
        let path = std::env::temp_dir().join(format!("nr-new-docs-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        fs::canonicalize(path).unwrap()
    }
    #[test]
    fn batch_names_and_exclusive_publication() {
        let root = folder();
        let grant = NewDocumentFolder::open(&root).unwrap();
        for invalid in [
            "",
            "  ",
            "a/b",
            "a\\b",
            "../file",
            "x:y",
            ".",
            "..",
            "line\nend",
        ] {
            assert!(grant.create(invalid, "source").is_err(), "{invalid}");
        }
        assert_eq!(
            NewDocumentFolder::name_key("Å.txt"),
            NewDocumentFolder::name_key("A\u{30a}.TXT")
        );
        assert!(grant.create("bad.txt", "a\0b").is_err());
        grant.target("a.txt").unwrap();
        fs::write(root.join("a.txt"), b"late").unwrap();
        assert!(grant.create("a.txt", "new").is_err());
        assert_eq!(fs::read(root.join("a.txt")).unwrap(), b"late");
        let saved = grant.create("笔记.md", "one\n中文\n").unwrap();
        assert_eq!(
            saved.revision,
            read_selected_file(&root.join("笔记.md")).unwrap().revision
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn refuses_replaced_directory_and_link_collisions() {
        let root = folder();
        let parent = root.join("selected");
        fs::create_dir(&parent).unwrap();
        let grant = NewDocumentFolder::open(&parent).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("missing", parent.join("link")).unwrap();
            assert!(grant.create("link", "new").is_err());
        }
        fs::rename(&parent, root.join("old")).unwrap();
        fs::create_dir(&parent).unwrap();
        assert!(grant.create("new", "text").is_err());
        assert!(!parent.join("new").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
