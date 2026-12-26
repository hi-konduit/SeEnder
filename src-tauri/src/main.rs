#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod export;
mod files;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(files::Allowed::default())
        .manage(export::Exports::default())
        .invoke_handler(tauri::generate_handler![
            files::pick_media, files::open_media, files::save_dialog, files::begin_media_copy, files::write_chunk,
            files::store_project, files::list_projects, files::load_project,
            export::export_dialog, export::export_begin, export::export_title, export::export_run, export::export_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("SeEnder could not start");
}
