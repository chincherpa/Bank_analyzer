mod db;
mod models;
mod util;
mod import;
mod commands;

use std::sync::Mutex;
use tauri::Manager;

pub struct AppState {
    /// Every use of `conn.unchecked_transaction()` in this codebase is safe ONLY because
    /// every call site holds this mutex's guard for the transaction's entire lifetime —
    /// a future command that calls `unchecked_transaction()` without holding the lock
    /// (or that acquires the lock twice) would break this invariant.
    pub db: Mutex<rusqlite::Connection>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_dir = app.path().app_data_dir().expect("no app data dir");
            std::fs::create_dir_all(&app_dir).expect("failed to create app data dir");
            let db_path = app_dir.join("bank_analyzer.sqlite");
            let conn = db::open(&db_path).expect("failed to open database");
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::init_db,
            commands::import_csv_file,
            commands::get_transactions,
            commands::update_transaction_category,
            commands::get_dashboard_stats,
            commands::get_category_rules,
            commands::upsert_category_rule,
            commands::list_import_batches,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
