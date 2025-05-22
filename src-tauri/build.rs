fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "window_minimize",
            "window_maximize",
            "window_close",
            "window_new",
            "window_set_title",
            "window_close_ack",
            "window_confirm_close",
            "window_start_drag",
            "dialog_open_directory",
            "dialog_open_file",
            "open_external",
        ])),
    )
    .expect("failed to run tauri-build");
}
