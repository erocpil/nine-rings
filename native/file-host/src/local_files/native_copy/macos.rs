use super::Callback;
use std::{
    ffi::{c_void, CString},
    fs::File,
    io,
    os::{fd::AsRawFd, unix::ffi::OsStrExt},
    path::Path,
};

// Preserve APFS copy-on-write. Unlike a path-based clone, this uses the
// already checked descriptor. If unavailable, create a new file exclusively.
pub(super) fn clone_file(input: &File, target: &Path) -> Result<bool, String> {
    let path = CString::new(target.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    Ok(unsafe { libc::fclonefileat(input.as_raw_fd(), libc::AT_FDCWD, path.as_ptr(), 0) } == 0)
}

struct State(libc::copyfile_state_t);
impl Drop for State {
    fn drop(&mut self) {
        unsafe {
            libc::copyfile_state_free(self.0);
        }
    }
}

extern "C" fn progress(
    what: i32,
    stage: i32,
    state: libc::copyfile_state_t,
    _: *const libc::c_char,
    _: *const libc::c_char,
    context: *mut c_void,
) -> i32 {
    // Never ask copyfile to ignore an error (in particular an xattr failure).
    if stage == libc::COPYFILE_ERR {
        return libc::COPYFILE_QUIT;
    }
    if what != libc::COPYFILE_COPY_DATA || stage != libc::COPYFILE_PROGRESS {
        return libc::COPYFILE_CONTINUE;
    }
    let callback = unsafe { &mut *context.cast::<Callback<'_>>() };
    let mut copied: libc::off_t = 0;
    let rc = unsafe {
        libc::copyfile_state_get(
            state,
            libc::COPYFILE_STATE_COPIED as u32,
            (&raw mut copied).cast(),
        )
    };
    if rc != 0 || copied < 0 || !callback.update(copied as u64) {
        libc::COPYFILE_QUIT
    } else {
        libc::COPYFILE_CONTINUE
    }
}

pub(super) fn copy_data(
    input: &mut File,
    output: &mut File,
    report: &mut dyn FnMut(u64) -> Result<(), String>,
) -> Result<(), String> {
    let mut callback = Callback {
        report,
        error: None,
    };
    let raw = unsafe { libc::copyfile_state_alloc() };
    if raw.is_null() {
        return Err(io::Error::last_os_error().to_string());
    }
    let state = State(raw);
    // libcopyfile holds neither callback nor context beyond this synchronous
    // call and state teardown. Both pointers are passed by value.
    let rc = unsafe {
        if libc::copyfile_state_set(
            state.0,
            libc::COPYFILE_STATE_STATUS_CTX as u32,
            (&raw mut callback).cast(),
        ) != 0
            || libc::copyfile_state_set(
                state.0,
                libc::COPYFILE_STATE_STATUS_CB as u32,
                progress as *const c_void,
            ) != 0
        {
            return Err(io::Error::last_os_error().to_string());
        }
        libc::fcopyfile(
            input.as_raw_fd(),
            output.as_raw_fd(),
            state.0,
            libc::COPYFILE_METADATA | libc::COPYFILE_DATA,
        )
    };
    if let Some(error) = callback.error {
        return Err(error);
    }
    if rc != 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    Ok(())
}
