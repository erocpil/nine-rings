use super::unix::{libc_result, read_xattr_bytes};
use std::{
    collections::BTreeMap,
    ffi::{CStr, CString},
    fs::File,
    io,
    os::{fd::AsRawFd, unix::fs::MetadataExt},
};

const ACCESS_ACL: &CStr = c"system.posix_acl_access";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Metadata {
    owner: (libc::uid_t, libc::gid_t),
    attributes: BTreeMap<CString, Vec<u8>>,
}

pub(super) fn clear_inherited_acl(file: &File) -> io::Result<()> {
    remove_xattr(file.as_raw_fd(), ACCESS_ACL)
}

impl Metadata {
    pub(super) fn matches_overwrite(&self, actual: &Self) -> bool {
        self == actual
    }

    pub(super) fn read(file: &File) -> io::Result<Self> {
        let fd = file.as_raw_fd();
        let stat = file.metadata()?;
        let mut attributes = BTreeMap::new();
        let names = match read_xattr_bytes(|buffer, size| unsafe {
            libc::flistxattr(fd, buffer.cast(), size)
        }) {
            Err(error) if error.raw_os_error() == Some(libc::ENOTSUP) => Vec::new(),
            result => result?,
        };
        let mut total_bytes = 0_u64;
        for name in names.split_inclusive(|byte| *byte == 0) {
            let name = CStr::from_bytes_with_nul(name).map_err(io::Error::other)?;
            let value = read_xattr_bytes(|buffer, size| unsafe {
                libc::fgetxattr(fd, name.as_ptr(), buffer.cast(), size)
            })?;
            total_bytes += value.len() as u64;
            if total_bytes > super::super::MAX_DIGEST_BYTES {
                return Err(io::Error::other("扩展属性超过可核验的大小"));
            }
            attributes.insert(name.to_owned(), value);
        }
        Ok(Self {
            owner: (stat.uid(), stat.gid()),
            attributes,
        })
    }

    pub(super) fn copy_to(&self, _source: &File, destination: &File) -> io::Result<()> {
        let current = Self::read(destination)?;
        let fd = destination.as_raw_fd();
        if self.owner != current.owner {
            libc_result(unsafe { libc::fchown(fd, self.owner.0, self.owner.1) })?;
        }
        // System policy such as SELinux may assign metadata at creation. We
        // can keep identical policy but never synthesize privileges or copy a
        // content-bound signature onto new bytes.
        for name in self.attributes.keys().chain(current.attributes.keys()) {
            if !copyable(name) && self.attributes.get(name) != current.attributes.get(name) {
                return Err(io::Error::other("无法安全迁移系统扩展属性"));
            }
        }
        for name in current.attributes.keys() {
            if !self.attributes.contains_key(name) {
                remove_xattr(fd, name)?;
            }
        }
        for (name, value) in &self.attributes {
            if copyable(name) && current.attributes.get(name) != Some(value) {
                libc_result(unsafe {
                    libc::fsetxattr(fd, name.as_ptr(), value.as_ptr().cast(), value.len(), 0)
                })?;
            }
        }
        Ok(())
    }
}

fn copyable(name: &CStr) -> bool {
    name == ACCESS_ACL || name.to_bytes().starts_with(b"user.")
}

fn remove_xattr(fd: libc::c_int, name: &CStr) -> io::Result<()> {
    libc_result(unsafe { libc::fremovexattr(fd, name.as_ptr()) }).or_else(|error| {
        if matches!(error.raw_os_error(), Some(libc::ENODATA | libc::ENOTSUP)) {
            Ok(())
        } else {
            Err(error)
        }
    })
}
