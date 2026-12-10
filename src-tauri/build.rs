const APP_COMMANDS: &[&str] = &[
    "open_session",
    "get_system_locale",
    "pick_paths",
    "pending_intakes",
    "scan_paths",
    "add_folders",
    "remove_folder",
    "rescan_session",
    "list_folders",
    "list_files",
    "sync_selection",
    "preview_batch",
    "preview_virtual",
    "preview_rows",
    "preview_trace",
    "execute_batch",
    "inspect_undo",
    "undo_check_rows",
    "undo_batch",
    "list_history",
    "history_rows",
    "recover_batch",
    "dismiss_recovery",
    "reset_journal",
    "operation_status",
    "operation_rows",
    "cancel_check",
    "list_presets",
    "save_preset",
    "delete_preset",
    "restore_default_presets",
    "get_settings",
    "save_settings",
];

fn main() {
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS))
        .windows_attributes(
            tauri_build::WindowsAttributes::new().window_icon_path("icons/icon.ico"),
        );
    tauri_build::try_build(attrs).expect("failed to build RenameBox Tauri resources");
}
