use super::Callback;
use std::{ffi::c_void, os::windows::ffi::OsStrExt, path::Path};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{CopyFileExW, LPPROGRESS_ROUTINE_CALLBACK_REASON},
        System::WindowsProgramming::{
            COPY_FILE_FAIL_IF_EXISTS, PROGRESS_CANCEL, PROGRESS_CONTINUE,
        },
    },
};

struct Streams<'a> {
    callback: Callback<'a>,
    main: u64,
}
unsafe extern "system" fn progress(
    _: i64,
    _: i64,
    _: i64,
    transferred: i64,
    stream: u32,
    _: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _: HANDLE,
    _: HANDLE,
    data: *const c_void,
) -> u32 {
    let streams = unsafe { &mut *data.cast_mut().cast::<Streams<'_>>() };
    if stream == 1 {
        streams.main = streams.main.max(transferred.max(0) as u64);
    }
    if streams.callback.update(streams.main) {
        PROGRESS_CONTINUE
    } else {
        PROGRESS_CANCEL
    }
}

pub(super) fn copy(
    source: &Path,
    target: &Path,
    size: u64,
    report: &mut dyn FnMut(u64) -> Result<(), String>,
) -> Result<(), String> {
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let from = wide(source);
    let to = wide(target);
    let mut streams = Streams {
        callback: Callback {
            report,
            error: None,
        },
        main: 0,
    };
    // Preserve named streams; their bytes do not belong to the primary stream.
    let result = unsafe {
        CopyFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            Some(progress),
            Some((&raw mut streams).cast()),
            None,
            COPY_FILE_FAIL_IF_EXISTS,
        )
    };
    if let Some(error) = streams.callback.error {
        return Err(error);
    }
    result.map_err(|e| e.to_string())?;
    if streams.main > size {
        return Err("复制期间源文件长度发生变化".into());
    }
    Ok(())
}
