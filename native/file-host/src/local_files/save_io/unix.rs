use std::{
    fs::{File, OpenOptions},
    io,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    ptr,
};

pub(super) fn open_regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("保存目标已不是普通文件"));
    }
    Ok(file)
}

pub(super) fn libc_result(result: libc::c_int) -> io::Result<()> {
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub(super) fn read_xattr_bytes(
    mut read: impl FnMut(*mut u8, usize) -> libc::ssize_t,
) -> io::Result<Vec<u8>> {
    let length =
        usize::try_from(read(ptr::null_mut(), 0)).map_err(|_| io::Error::last_os_error())?;
    if length as u64 > super::super::MAX_DIGEST_BYTES {
        return Err(io::Error::other("扩展属性超过可核验的大小"));
    }
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(length.max(1))
        .map_err(io::Error::other)?;
    bytes.resize(length.max(1), 0_u8);
    let written = usize::try_from(read(bytes.as_mut_ptr(), bytes.len()))
        .map_err(|_| io::Error::last_os_error())?;
    if written != length {
        return Err(io::Error::other("核对期间扩展属性发生变化"));
    }
    bytes.truncate(written);
    Ok(bytes)
}
