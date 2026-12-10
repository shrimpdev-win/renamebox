mod commands;
pub mod engine;
pub mod journal;
pub mod model;
pub mod preferences;
mod sample;
pub mod state;
pub mod storage;
pub mod win32;

use crate::commands::*;
use crate::state::AppState;
use tauri::{Emitter, Manager};

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let root = std::env::var_os("LOCALAPPDATA")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?);
            let state = AppState::new(root.join("RenameBox")).map_err(|e| {
                std::io::Error::other(format!("Could not initialize application: {e:?}"))
            })?;
            app.manage(state);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) =
                    event
            {
                let paths = paths.clone();
                let window = window.clone();
                std::thread::spawn(move || {
                    if let Some(state) = window.try_state::<AppState>()
                        && let Ok(id) = state.drop_intake(paths)
                    {
                        let _ = window.emit("rename://intake", id);
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_session,
            get_system_locale,
            pick_paths,
            pending_intakes,
            scan_paths,
            add_folders,
            remove_folder,
            rescan_session,
            list_folders,
            list_files,
            sync_selection,
            preview_batch,
            preview_virtual,
            preview_rows,
            preview_trace,
            execute_batch,
            inspect_undo,
            undo_check_rows,
            undo_batch,
            list_history,
            history_rows,
            recover_batch,
            dismiss_recovery,
            reset_journal,
            operation_status,
            operation_rows,
            cancel_check,
            list_presets,
            save_preset,
            delete_preset,
            restore_default_presets,
            get_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
}
