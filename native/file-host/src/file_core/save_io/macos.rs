use super::unix::{libc_result, read_xattr_bytes};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::{c_void, CStr},
    fs::File,
    io,
    mem::MaybeUninit,
    os::fd::AsRawFd,
    ptr,
};

const QUARANTINE: &CStr = c"com.apple.quarantine";
const PROVENANCE: &[u8] = b"com.apple.provenance";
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
            return Err(io::Error::other(format!(
                "文件带有原生标志 {}，无法安全替换",
                describe_native_flags(stat.st_flags)
            )));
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
            let key = QUARANTINE.to_bytes();
            if current.attributes.contains_key(key)
                && current.attributes.get(key) != self.attributes.get(key)
            {
                return Err(io::Error::other(
                    "暂存文件已有不同的隔离属性 com.apple.quarantine",
                ));
            }
            flags |= libc::COPYFILE_XATTR;
        }
        if flags != 0 {
            // Transfer metadata between the already-checked descriptors.
            // COPYFILE_DATA and COPYFILE_STAT would overwrite new bytes or times.
            libc_result(unsafe {
                libc::fcopyfile(source.as_raw_fd(), fd, ptr::null_mut(), flags)
            })?;
        }
        if flags & libc::COPYFILE_XATTR != 0 {
            self.preserve_quarantine(source, destination)?;
        }
        Ok(())
    }

    // fcopyfile may parse and re-encode this record, changing even a trailing
    // NUL. Restore only the original record, never delete a quarantine set
    // by the system or replace a different one inherited at creation.
    fn preserve_quarantine(&self, source: &File, destination: &File) -> io::Result<()> {
        let name = QUARANTINE;
        let Some(expected) = self.attributes.get(name.to_bytes()) else {
            return Ok(());
        };
        let fd = destination.as_raw_fd();
        let operation = match attribute(fd, name) {
            Ok(value) if Sha256::digest(&value).as_slice() == expected => return Ok(()),
            Ok(_) => libc::XATTR_REPLACE,
            Err(error) if error.raw_os_error() == Some(libc::ENOATTR) => libc::XATTR_CREATE,
            Err(error) => return Err(error),
        };
        let original = attribute(source.as_raw_fd(), name)?;
        if Sha256::digest(&original).as_slice() != expected {
            return Err(io::Error::other(
                "保存期间隔离属性 com.apple.quarantine 发生变化",
            ));
        }
        libc_result(unsafe {
            libc::fsetxattr(
                fd,
                name.as_ptr(),
                original.as_ptr().cast(),
                original.len(),
                0,
                operation,
            )
        })
        .map_err(|e| io::Error::other(format!("无法原样保留隔离属性 com.apple.quarantine（{e}）")))
    }

    pub(super) fn matches_overwrite(&self, actual: &Self) -> bool {
        self.owner == actual.owner
            && self.acl == actual.acl
            && saved_attributes_match(&self.attributes, &actual.attributes)
    }

    pub(super) fn mismatch(&self, actual: &Self) -> String {
        if self.owner != actual.owner {
            return "所有者或所属组".into();
        }
        if self.acl != actual.acl {
            return "访问控制列表（ACL）".into();
        }
        for name in self.attributes.keys().chain(actual.attributes.keys()) {
            let difference = match (self.attributes.get(name), actual.attributes.get(name)) {
                (Some(a), Some(b)) if a == b => continue,
                (Some(_), None) => "缺少",
                (None, Some(_)) => "新增",
                _ => "内容不同",
            };
            if name.as_slice() == PROVENANCE && provenance_change_allowed(self, actual) {
                continue;
            }
            let label = String::from_utf8_lossy(name);
            return format!("扩展属性 {label:?} {difference}");
        }
        "文件元数据".into()
    }
}

fn provenance_change_allowed(expected: &Metadata, actual: &Metadata) -> bool {
    // The writing app may attach or restamp this tracking attribute.
    // Dropping an original provenance record is still a mismatch.
    actual.attributes.contains_key(PROVENANCE) || !expected.attributes.contains_key(PROVENANCE)
}

fn saved_attributes_match(
    expected: &BTreeMap<Vec<u8>, [u8; 32]>,
    actual: &BTreeMap<Vec<u8>, [u8; 32]>,
) -> bool {
    for (name, value) in expected {
        if name.as_slice() == PROVENANCE {
            if !actual.contains_key(name) {
                return false;
            }
            continue;
        }
        if actual.get(name) != Some(value) {
            return false;
        }
    }
    actual
        .keys()
        .all(|name| expected.contains_key(name) || name.as_slice() == PROVENANCE)
}

fn describe_native_flags(flags: u32) -> String {
    // Darwin sys/stat.h. Keep refusal; only name the bits that blocked replacement.
    const KNOWN: &[(u32, &str)] = &[
        (0x0000_0001, "nodump"),
        (0x0000_0002, "uchg"),
        (0x0000_0004, "uappnd"),
        (0x0000_0008, "opaque"),
        (0x0000_0020, "compressed"),
        (0x0000_0040, "tracked"),
        (0x0000_0080, "datavault"),
        (0x0000_8000, "hidden"),
        (0x0001_0000, "archived"),
        (0x0002_0000, "schg"),
        (0x0004_0000, "sappnd"),
        (0x0008_0000, "restricted"),
        (0x0010_0000, "sunlnk"),
        (0x0080_0000, "firmlink"),
        (0x4000_0000, "dataless"),
    ];
    let mut names = Vec::new();
    let mut rest = flags;
    for &(bit, name) in KNOWN {
        if flags & bit != 0 {
            names.push(name.to_owned());
            rest &= !bit;
        }
    }
    if rest != 0 {
        names.push(format!("0x{rest:x}"));
    }
    names.join("、")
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

fn attribute(fd: libc::c_int, name: &CStr) -> io::Result<Vec<u8>> {
    read_xattr_bytes(|buffer, size| unsafe {
        libc::fgetxattr(
            fd,
            name.as_ptr(),
            buffer.cast(),
            size,
            0,
            libc::XATTR_SHOWCOMPRESSION,
        )
    })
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
        let value = attribute(fd, name)?;
        attributes.insert(name.to_bytes().to_vec(), Sha256::digest(value).into());
    }
    Ok(attributes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_metadata_diagnostics_distinguish_changes_without_disclosing_values() {
        let name = b"com.ninerings.test".to_vec();
        let original = Metadata {
            owner: (501, 20),
            acl: None,
            attributes: BTreeMap::from([(name.clone(), [42; 32])]),
        };
        let mut changed = original.clone();
        changed.attributes.clear();
        assert!(original.mismatch(&changed).contains("缺少"));
        assert!(changed.mismatch(&original).contains("新增"));
        changed.attributes.insert(name, [17; 32]);
        assert_eq!(
            original.mismatch(&changed),
            "扩展属性 \"com.ninerings.test\" 内容不同"
        );
        changed.acl = Some(b"private ACL".to_vec());
        assert_eq!(original.mismatch(&changed), "访问控制列表（ACL）");
        changed.owner.1 = 99;
        assert_eq!(original.mismatch(&changed), "所有者或所属组");
    }

    #[test]
    fn macos_overwrite_allows_system_provenance_without_hiding_other_attributes() {
        let provenance = PROVENANCE.to_vec();
        let other = b"com.ninerings.test".to_vec();
        let original = Metadata {
            owner: (501, 20),
            acl: None,
            attributes: BTreeMap::from([(other.clone(), [42; 32])]),
        };
        let mut saved = original.clone();
        saved.attributes.insert(provenance.clone(), [7; 32]);
        assert!(original.matches_overwrite(&saved));
        saved.attributes.insert(provenance.clone(), [9; 32]);
        assert!(original.matches_overwrite(&saved));

        let mut missing = saved.clone();
        missing.attributes.remove(&other);
        assert!(!original.matches_overwrite(&missing));
        assert!(original.mismatch(&missing).contains("缺少"));

        let mut extra = saved.clone();
        extra
            .attributes
            .insert(b"com.ninerings.other".to_vec(), [1; 32]);
        assert!(!original.matches_overwrite(&extra));
        assert!(original.mismatch(&extra).contains("新增"));

        let mut tracked = original.clone();
        tracked.attributes.insert(provenance.clone(), [3; 32]);
        let mut dropped = tracked.clone();
        dropped.attributes.remove(&provenance);
        assert!(!tracked.matches_overwrite(&dropped));
        assert!(tracked.mismatch(&dropped).contains("缺少"));
        dropped.attributes.insert(provenance, [8; 32]);
        assert!(tracked.matches_overwrite(&dropped));
    }

    #[test]
    fn macos_native_flag_diagnostics_name_the_blocking_bits() {
        assert_eq!(describe_native_flags(0x20), "compressed");
        assert_eq!(describe_native_flags(0x8000), "hidden");
        assert_eq!(describe_native_flags(0x2), "uchg");
        assert_eq!(describe_native_flags(0x4000_0000), "dataless");
        assert_eq!(describe_native_flags(0x20 | 0x8000), "compressed、hidden");
        assert_eq!(describe_native_flags(0x100), "0x100");
    }
}
