//! Keep a non-delete-sharing handle on the checked file while resolving its
//! named streams. The handle must be released before ReplaceFileW.
use super::streams::{charge, named_suffix};
use crate::file_core::{digest_stream, is_link, windows_file_info, MAX_DIGEST_BYTES};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{File, OpenOptions, Permissions},
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::Path,
};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{ERROR_HANDLE_EOF, ERROR_INSUFFICIENT_BUFFER, HANDLE},
        Security::{GetKernelObjectSecurity, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR},
        Storage::FileSystem::{
            FindClose, FindFirstStreamW, FindNextStreamW, FindStreamInfoStandard,
            GetVolumeInformationByHandleW, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ, READ_CONTROL, WIN32_FIND_STREAM_DATA,
        },
        System::SystemServices::{FILE_NAMED_STREAMS, FILE_PERSISTENT_ACLS},
    },
};

type Streams = BTreeMap<OsString, String>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Metadata {
    pub(super) id: (u32, u64),
    dacl: Option<Vec<u32>>,
    streams: Option<Streams>,
}

impl Metadata {
    pub(super) fn matches_published(&self, actual: &Self) -> bool {
        self.id == actual.id
            && self.streams == actual.streams
            && super::dacl::matches_published(self.dacl.as_deref(), actual.dacl.as_deref())
    }

    pub(super) fn has_streams(&self) -> bool {
        self.streams
            .as_ref()
            .is_some_and(|streams| !streams.is_empty())
    }
}

pub(super) fn read(path: &Path) -> io::Result<(Permissions, Metadata)> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES.0 | READ_CONTROL.0)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(io::Error::other("需要普通文件"));
    }
    let id = identity(&file)?;
    let handle = HANDLE(file.as_raw_handle());
    let mut flags = 0;
    unsafe { GetVolumeInformationByHandleW(handle, None, None, None, Some(&mut flags), None) }
        .map_err(|error| io::Error::other(format!("读取卷信息失败（{error}）")))?;
    let dacl = (flags & FILE_PERSISTENT_ACLS != 0)
        .then(|| security(handle))
        .transpose()
        .map_err(|error| io::Error::other(format!("读取访问控制表失败（{error}）")))?;
    let streams = (flags & FILE_NAMED_STREAMS != 0)
        .then(|| enumerate(path, id))
        .transpose()
        .map_err(|error| io::Error::other(format!("核验附加数据流失败（{error}）")))?;
    Ok((meta.permissions(), Metadata { id, dacl, streams }))
}

fn identity(file: &File) -> io::Result<(u32, u64)> {
    let info = windows_file_info(file).map_err(io::Error::other)?;
    Ok((
        info.dwVolumeSerialNumber,
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

// The self-relative descriptor contains only the DACL and control bits.
// SACL inspection would require privileges outside an ordinary editor.
fn security(handle: HANDLE) -> io::Result<Vec<u32>> {
    let mut bytes = 0;
    let flags = DACL_SECURITY_INFORMATION.0;
    let first = unsafe {
        GetKernelObjectSecurity(
            handle,
            flags,
            PSECURITY_DESCRIPTOR::default(),
            0,
            &mut bytes,
        )
    };
    match first {
        Err(error) if error.code() == ERROR_INSUFFICIENT_BUFFER.to_hresult() => {}
        Err(error) => return Err(io::Error::other(error)),
        Ok(()) => return Err(io::Error::other("无法确认访问控制表长度")),
    }
    if !(1..=128 * 1024).contains(&bytes) {
        return Err(io::Error::other("访问控制表长度无效"));
    }
    let mut result = vec![0u32; bytes.div_ceil(4) as usize];
    let mut written = 0;
    unsafe {
        GetKernelObjectSecurity(
            handle,
            flags,
            PSECURITY_DESCRIPTOR(result.as_mut_ptr().cast()),
            bytes,
            &mut written,
        )
    }
    .map_err(io::Error::other)?;
    if written != bytes {
        return Err(io::Error::other("读取期间访问控制表发生变化"));
    }
    Ok(result)
}

struct Search(HANDLE);
impl Drop for Search {
    fn drop(&mut self) {
        let _ = unsafe { FindClose(self.0) };
    }
}

fn enumerate(path: &Path, id: (u32, u64)) -> io::Result<Streams> {
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut data = WIN32_FIND_STREAM_DATA::default();
    let mut streams = Streams::new();
    let mut left = MAX_DIGEST_BYTES;
    let handle = unsafe {
        FindFirstStreamW(
            PCWSTR(name.as_ptr()),
            FindStreamInfoStandard,
            (&raw mut data).cast(),
            0,
        )
    };
    let search = match handle {
        Ok(handle) => Search(handle),
        Err(error) if error.code() == ERROR_HANDLE_EOF.to_hresult() => return Ok(streams),
        Err(error) => return Err(io::Error::other(error)),
    };
    loop {
        if let Some(suffix) = named_suffix(&data.cStreamName)? {
            let size = charge(streams.len(), &mut left, data.StreamSize)?;
            let suffix = OsString::from_wide(suffix);
            let mut stream_path = path.as_os_str().to_os_string();
            stream_path.push(&suffix);
            let stream = OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ.0)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
                .open(stream_path)?;
            if identity(&stream)? != id || is_link(&stream.metadata()?) {
                return Err(io::Error::other("附加数据流不属于原文件"));
            }
            let digest = digest_stream(&stream, size).map_err(io::Error::other)?;
            if streams.insert(suffix, digest).is_some() {
                return Err(io::Error::other("重复的附加数据流"));
            }
        }
        match unsafe { FindNextStreamW(search.0, (&raw mut data).cast()) } {
            Ok(()) => {}
            Err(error) if error.code() == ERROR_HANDLE_EOF.to_hresult() => break,
            Err(error) => return Err(io::Error::other(error)),
        }
    }
    Ok(streams)
}
