#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod backup;
mod export;
mod files;
mod proxy;
mod upload;

fn main() {
    // On AMD and Intel, the hardware video decoder hands WebKit frames it cannot read: every picture is empty.
    // Decoding on the processor works and is fast enough. Set the variable yourself to choose otherwise.
    #[cfg(target_os = "linux")]
    if std::env::var_os("GST_PLUGIN_FEATURE_RANK").is_none() {
        // Safe: nothing else runs yet.
        unsafe { std::env::set_var("GST_PLUGIN_FEATURE_RANK", "vah264dec:NONE,vah265dec:NONE,vavp8dec:NONE,vavp9dec:NONE,vaav1dec:NONE") };
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(files::Allowed::default())
        .manage(export::Exports::default())
        .manage(proxy::Proxies::default())
        .manage(backup::Backups::default())
        .invoke_handler(tauri::generate_handler![
            files::pick_media, files::open_media, files::save_dialog, files::begin_media_copy, files::write_chunk,
            files::store_project, files::list_projects, files::load_project, files::delete_project, files::sweep_copies,
            export::export_dialog, export::export_begin, export::export_title, export::export_run, export::export_cancel,
            proxy::proxy_open, proxy::proxy_make, proxy::proxy_cancel, proxy::proxy_pause, proxy::proxy_begin, proxy::proxy_stored,
            backup::backup_settings, backup::backup_save_settings, backup::backup_plan, backup::backup_run, backup::backup_stop,
            backup::backup_list, backup::backup_fetch, backup::backup_originals,
            upload::upload_limit,
        ])
        .run(tauri::generate_context!())
        .expect("SeEnder could not start");
}
