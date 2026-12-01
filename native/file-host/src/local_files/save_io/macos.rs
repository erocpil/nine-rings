use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::{c_void, CStr},
    fs::{File, OpenOptions},
    io,
    mem::MaybeUninit,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
    ptr,
};

const ACL_TYPE_EXTENDED: libc::c_int = 0x100;

unsafe extern "C" {
    fn acl_get_fd_np(fd: libc::c_int, kind: libc::c_int) -> *mut c_void;
    fn acl_init(entries: libc::c_int) -> *mut c_void;
    fn acl_set_fd_np(fd: libc::c_int, acl: *mut c_void, kind: libc::c_int) -> libc::c_int;
    fn acl_to_text(acl: *mut c_void, length: *mut libc::ssize_t) -> *mut libc::c_char;
    fn acl_free(allocation: *mut c_void) -> libc::c_int;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Metadata {
    owner: (libc::uid_t, libc::gid_t),
    acl: Option<Vec<u8>>,
    attributes: BTreeMap<Vec<u8>, [u8; 32]>,
}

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

pub(super) fn clear_inherited_acl(file: &File) -> io::Result<()> {
    let fd = file.as_raw_fd();
    if acl(fd)?.is_none() {
        return Ok(());
    }
    let empty = unsafe { acl_init(0) };
    if empty.is_null() {
        return Err(io::Error::last_os_error());
    }
    let result = libc_result(unsafe { acl_set_fd_np(fd, empty, ACL_TYPE_EXTENDED) });
    unsafe { acl_free(empty) };
    result
}

impl Metadata {
    pub(super) fn read(file: &File) -> io::Result<Self> {
        let fd = file.as_raw_fd();
        let mut stat = MaybeUninit::<libc::stat>::uninit();
        libc_result(unsafe { libc::fstat(fd, stat.as_mut_ptr()) })?;
        let stat = unsafe { stat.assume_init() };
        if stat.st_flags != 0 {
            return Err(io::Error::other("文件带有原生标志，无法安全替换"));
        }
        Ok(Self {
            owner: (stat.st_uid, stat.st_gid),
            acl: acl(fd)?,
            attributes: attributes(fd)?,
        })
    }

    pub(super) fn copy_to(&self, source: &File, destination: &File) -> io::Result<()> {
        let current = Self::read(destination)?;
        let fd = destination.as_raw_fd();
        if self.owner != current.owner {
            libc_result(unsafe { libc::fchown(fd, self.owner.0, self.owner.1) })?;
        }
        let mut flags = 0;
        if self.acl != current.acl {
            flags |= libc::COPYFILE_ACL;
        }
        if self.attributes != current.attributes {
            flags |= libc::COPYFILE_XATTR;
        }
        if flags != 0 {
            // Transfer metadata between the already-checked descriptors.
            // COPYFILE_DATA and COPYFILE_STAT would overwrite new bytes or times.
            libc_result(unsafe {
                libc::fcopyfile(source.as_raw_fd(), fd, ptr::null_mut(), flags)
            })?;
        }
        Ok(())
    }
}

fn libc_result(result: libc::c_int) -> io::Result<()> {
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn acl(fd: libc::c_int) -> io::Result<Option<Vec<u8>>> {
    let acl = unsafe { acl_get_fd_np(fd, ACL_TYPE_EXTENDED) };
    if acl.is_null() {
        let error = io::Error::last_os_error();
        return match error.raw_os_error() {
            Some(libc::ENOENT | libc::ENOTSUP) => Ok(None),
            _ => Err(error),
        };
    }
    let text = unsafe { acl_to_text(acl, ptr::null_mut()) };
    let result = if text.is_null() {
        Err(io::Error::last_os_error())
    } else {
        let value = unsafe { CStr::from_ptr(text) }.to_bytes().to_vec();
        unsafe { acl_free(text.cast()) };
        Ok(Some(value))
    };
    unsafe { acl_free(acl) };
    result
}

fn read_xattr_bytes(mut read: impl FnMut(*mut u8, usize) -> libc::ssize_t) -> io::Result<Vec<u8>> {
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

fn attributes(fd: libc::c_int) -> io::Result<BTreeMap<Vec<u8>, [u8; 32]>> {
    let options = libc::XATTR_SHOWCOMPRESSION;
    let names = match read_xattr_bytes(|buffer, size| unsafe {
        libc::flistxattr(fd, buffer.cast(), size, options)
    }) {
        Err(error) if error.raw_os_error() == Some(libc::ENOTSUP) => return Ok(BTreeMap::new()),
        result => result?,
    };
    let mut attributes = BTreeMap::new();
    for name in names.split_inclusive(|byte| *byte == 0) {
        let name = CStr::from_bytes_with_nul(name).map_err(io::Error::other)?;
        if name.to_bytes() == b"com.apple.decmpfs" {
            return Err(io::Error::other("无法保留与正文绑定的压缩属性"));
        }
        let value = read_xattr_bytes(|buffer, size| unsafe {
            libc::fgetxattr(fd, name.as_ptr(), buffer.cast(), size, 0, options)
        })?;
        attributes.insert(name.to_bytes().to_vec(), Sha256::digest(value).into());
    }
    Ok(attributes)
}
