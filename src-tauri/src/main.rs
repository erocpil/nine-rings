// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "linux")]
    // SAFETY: this runs before the Tauri runtime and WebKitGTK initialization.
    unsafe {
        nine_rings_file_host::webkit_renderer::configure_at_startup();
    }
    nine_rings_lib::run()
}
