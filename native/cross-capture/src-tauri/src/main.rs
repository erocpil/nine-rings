fn main() {
    #[cfg(target_os = "macos")]
    cross_files::capture::panel::helper::run(tauri::generate_context!());
}
