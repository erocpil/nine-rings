//! Shared scoped filesystem host for Nine Rings and File Workbench.
//! Applications provide their own data directory; file rules and IPC stay identical.
#[cfg(feature = "desktop")]
mod external_open;
pub mod file_core;
#[cfg(feature = "desktop")]
mod file_watch;
#[cfg(feature = "desktop")]
mod local_file_transfer;
#[cfg(feature = "desktop")]
pub mod local_files;

#[cfg(feature = "desktop")]
pub mod window_access;

#[cfg(feature = "desktop")]
pub mod pdf_print;

#[cfg(any(target_os = "linux", test))]
pub mod webkit_renderer;
