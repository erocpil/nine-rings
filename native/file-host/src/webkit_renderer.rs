use std::ffi::OsString;

const SHARED_MEMORY_OPTION: &str = "--webkit-renderer=shm";

fn requests_shared_memory(args: impl IntoIterator<Item = OsString>) -> bool {
    args.into_iter()
        .take_while(|arg| arg != "--")
        .any(|arg| arg == SHARED_MEMORY_OPTION)
}

/// Configure WebKitGTK rendering for the process being started.
///
/// # Safety
///
/// Call once at the entry point, before starting Tauri or other threads that
/// could read or mutate the process environment.
#[cfg(target_os = "linux")]
pub unsafe fn configure_at_startup() {
    if requests_shared_memory(std::env::args_os().skip(1)) {
        // SAFETY: the entry point has not started GTK or the async runtime.
        unsafe { std::env::set_var("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1") };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_only_the_shared_memory_option_before_the_separator() {
        let parse =
            |args: &[&str]| requests_shared_memory(args.iter().copied().map(OsString::from));
        assert!(parse(&[
            "notes.md",
            SHARED_MEMORY_OPTION,
            "--",
            "-draft.md"
        ]));
        assert!(!parse(&["notes.md"]));
        assert!(!parse(&[
            "--webkit-renderer=default",
            "--",
            SHARED_MEMORY_OPTION
        ]));
        assert!(!parse(&["./--webkit-renderer=shm"]));
    }
}
