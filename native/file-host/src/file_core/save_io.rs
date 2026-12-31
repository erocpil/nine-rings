use std::{
    fs::{self, File, Permissions},
    io::{self, Write},
    path::Path,
};

#[cfg(any(windows, test))]
mod dacl;
#[cfg(windows)]
#[path = "save_io/windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "save_io/macos.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "save_io/linux.rs"]
mod platform;
#[cfg(any(windows, test))]
mod streams;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod unix;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SaveMetadata {
    pub(crate) permissions: Permissions,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    extra: platform::Metadata,
}

impl SaveMetadata {
    pub(crate) fn read(path: &Path) -> Result<Self, String> {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            let file = unix::open_regular(path).map_err(metadata_error)?;
            Ok(Self {
                permissions: file.metadata().map_err(metadata_error)?.permissions(),
                extra: platform::Metadata::read(&file).map_err(metadata_error)?,
            })
        }
        #[cfg(windows)]
        {
            let (permissions, extra) = platform::read(path).map_err(metadata_error)?;
            Ok(Self { permissions, extra })
        }
        #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
        Ok(Self {
            permissions: fs::symlink_metadata(path)
                .map_err(metadata_error)?
                .permissions(),
        })
    }

    fn apply(&self, file: &File, _target: &Path) -> Result<(), String> {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            #[cfg(test)]
            faults::before_metadata_copy().map_err(metadata_error)?;
            let source = unix::open_regular(_target).map_err(metadata_error)?;
            if platform::Metadata::read(&source).map_err(metadata_error)? != self.extra {
                return Err("保存期间文件元数据发生变化，请核对后重试".into());
            }
            self.extra.copy_to(&source, file).map_err(metadata_error)?;
        }
        super::apply_save_permissions(file, &self.permissions).map_err(metadata_error)?;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        self.verify_file(file).map_err(metadata_error)?;
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn verify_file(&self, file: &File) -> io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata()?.permissions().mode() & 0o7777 != self.permissions.mode() & 0o777 {
            return Err(io::Error::other("文件权限位不同"));
        }
        let actual = platform::Metadata::read(file)?;
        if !self.extra.matches_overwrite(&actual) {
            #[cfg(target_os = "macos")]
            let detail = self.extra.mismatch(&actual);
            #[cfg(target_os = "linux")]
            let detail = "所有者、所属组、访问控制列表或扩展属性不同";
            return Err(io::Error::other(detail));
        }
        Ok(())
    }

    // ReplaceFileW keeps the incoming file ID, but merges the destination
    // security descriptor and streams. A pre-existing stream on the staged
    // file would silently win over the destination stream.
    #[cfg(windows)]
    pub(crate) fn expected_replacement(&self, staged: &Path) -> Result<Self, String> {
        let incoming = Self::read(staged)?;
        if incoming.extra.has_streams() {
            return Err("暂存文件包含意外的附加数据流，未覆盖目标".into());
        }
        let mut expected = self.clone();
        expected.extra.id = incoming.extra.id;
        Ok(expected)
    }

    pub(crate) fn matches_published(&self, _path: &Path) -> bool {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        return unix::open_regular(_path)
            .and_then(|file| self.verify_file(&file))
            .is_ok();
        #[cfg(windows)]
        return Self::read(_path).is_ok_and(|saved| {
            saved.permissions.readonly() == self.permissions.readonly()
                && self.extra.matches_published(&saved.extra)
        });
        #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
        true
    }
}

fn metadata_error(error: io::Error) -> String {
    format!("无法保留文件元数据，请另存为新文件（{error}）")
}

pub(crate) fn open_staged(path: &Path, _replacing: bool) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if _replacing {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

pub(crate) fn write_staged(
    file: &mut File,
    bytes: &[u8],
    expected: Option<(&Path, &SaveMetadata)>,
) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if expected.is_some() {
        platform::clear_inherited_acl(file).map_err(metadata_error)?;
    }
    #[cfg(test)]
    faults::write(file, bytes).map_err(|error| error.to_string())?;
    #[cfg(not(test))]
    file.write_all(bytes).map_err(|error| error.to_string())?;
    if let Some((target, metadata)) = expected {
        metadata.apply(file, target)?;
    }
    #[cfg(test)]
    faults::before_file_sync().map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())
}

pub(crate) fn sync_publication(parent: &Path) -> Result<(), String> {
    #[cfg(all(test, unix))]
    faults::before_directory_sync()?;
    sync_directory(parent)
}

pub(crate) fn sync_directory(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    fs::File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|e| e.to_string())?;
    #[cfg(not(unix))]
    let _ = path; // Windows exclusive publication uses MOVEFILE_WRITE_THROUGH.
    Ok(())
}

#[cfg(test)]
pub(crate) mod faults {
    use super::*;
    use std::cell::Cell;

    #[derive(Clone, Copy, Debug)]
    pub(crate) enum Fault {
        DiskFull,
        Interrupted,
        FileSync,
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        MetadataCopy,
        #[cfg(unix)]
        DirectorySync,
    }

    thread_local! {
        static NEXT: Cell<Option<Fault>> = const { Cell::new(None) };
    }

    pub(crate) fn injecting<T>(fault: Fault, operation: impl FnOnce() -> T) -> T {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                NEXT.set(None);
            }
        }

        assert!(NEXT.replace(Some(fault)).is_none(), "nested save fault");
        let _reset = Reset;
        let result = operation();
        assert!(NEXT.get().is_none(), "save did not reach {fault:?}");
        result
    }

    fn take_if(matches: impl FnOnce(Fault) -> bool) -> Option<Fault> {
        let fault = NEXT.get().filter(|fault| matches(*fault))?;
        NEXT.set(None);
        Some(fault)
    }

    pub(crate) fn disk_full() -> io::Error {
        #[cfg(unix)]
        return io::Error::from_raw_os_error(libc::ENOSPC);
        #[cfg(windows)]
        return io::Error::from_raw_os_error(windows::Win32::Foundation::ERROR_DISK_FULL.0 as i32);
        #[cfg(not(any(unix, windows)))]
        io::ErrorKind::StorageFull.into()
    }

    pub(crate) fn before_file_sync() -> io::Result<()> {
        if take_if(|fault| matches!(fault, Fault::FileSync)).is_some() {
            return Err(io::Error::other("injected staged file sync failure"));
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn before_metadata_copy() -> io::Result<()> {
        if take_if(|fault| matches!(fault, Fault::MetadataCopy)).is_some() {
            return Err(io::Error::other("injected metadata copy failure"));
        }
        Ok(())
    }

    #[cfg(unix)]
    pub(crate) fn before_directory_sync() -> Result<(), String> {
        if take_if(|fault| matches!(fault, Fault::DirectorySync)).is_some() {
            return Err("injected publication directory sync failure".into());
        }
        Ok(())
    }

    struct ShortWriter<'a> {
        file: &'a mut File,
        fault: Fault,
        writes: usize,
    }

    impl Write for ShortWriter<'_> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.writes += 1;
            match self.writes {
                1 => self.file.write(&bytes[..1]),
                2 if matches!(self.fault, Fault::DiskFull) => Err(disk_full()),
                2 => Err(io::ErrorKind::Interrupted.into()),
                _ => self.file.write(bytes),
            }
        }

        fn flush(&mut self) -> io::Result<()> {
            self.file.flush()
        }
    }

    pub(crate) fn write(file: &mut File, bytes: &[u8]) -> io::Result<()> {
        if let Some(fault) = take_if(|fault| matches!(fault, Fault::DiskFull | Fault::Interrupted))
        {
            assert!(bytes.len() > 1, "short write fixture needs multiple bytes");
            return ShortWriter {
                file,
                fault,
                writes: 0,
            }
            .write_all(bytes);
        }
        file.write_all(bytes)
    }
}
