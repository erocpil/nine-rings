use std::{
    ffi::{CStr, CString, OsStr},
    fs, io,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    },
    path::{Component, Path},
};

pub(crate) const DIRECTORY: i32 = libc::O_RDONLY | libc::O_DIRECTORY;
pub(crate) fn status(result: libc::c_int) -> io::Result<()> {
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn name(segment: &OsStr) -> io::Result<CString> {
    CString::new(segment.as_bytes()).map_err(io::Error::other)
}
pub(crate) fn open_at(dir: &fs::File, name: &CStr, flags: i32) -> io::Result<fs::File> {
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600 as libc::c_uint,
        )
    };
    status(fd)?;
    // A successful openat returns a new owned descriptor.
    Ok(unsafe { fs::File::from_raw_fd(fd) })
}
pub(crate) fn directory(path: &Path) -> io::Result<fs::File> {
    let mut current = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY)
        .open("/")?;
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(segment) => current = open_at(&current, &name(segment)?, DIRECTORY)?,
            _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, "无效目录")),
        }
    }
    Ok(current)
}
pub(crate) fn parent(path: &Path) -> Result<(&Path, CString), String> {
    let parent = path.parent().ok_or("文件目录无效")?;
    let filename = path.file_name().ok_or("文件名称无效")?;
    Ok((parent, name(filename).map_err(|error| error.to_string())?))
}
pub(crate) fn rename_at(
    staging: &fs::File,
    incoming: &CStr,
    destination: &fs::File,
    name: &CStr,
    exchange: bool,
) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            staging.as_raw_fd(),
            incoming.as_ptr(),
            destination.as_raw_fd(),
            name.as_ptr(),
            if exchange {
                libc::RENAME_SWAP
            } else {
                libc::RENAME_EXCL
            },
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            staging.as_raw_fd(),
            incoming.as_ptr(),
            destination.as_raw_fd(),
            name.as_ptr(),
            if exchange {
                libc::RENAME_EXCHANGE
            } else {
                libc::RENAME_NOREPLACE
            },
        )
    };
    status(result)
}
pub(crate) fn exchange_save(temp: &Path, target: &Path) -> Result<(), String> {
    let (source, incoming) = parent(temp)?;
    let (destination, name) = parent(target)?;
    if source != destination {
        return Err("暂存与原文件必须位于同一目录".into());
    }
    let dir = directory(destination).map_err(|error| error.to_string())?;
    rename_at(&dir, &incoming, &dir, &name, true).map_err(|error| error.to_string())
}
