//! Shared scoped filesystem host for Nine Rings and File Workbench.
//! Applications provide their own data directory; file rules and IPC stay identical.
mod external_open;
mod file_watch;
mod local_file_transfer;
pub mod local_files;

pub mod window_access;

pub mod pdf_print;

#[cfg(any(target_os = "linux", test))]
pub mod webkit_renderer;
