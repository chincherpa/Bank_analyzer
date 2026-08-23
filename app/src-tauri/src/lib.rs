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
            let exe_path = std::env::current_exe().expect("no exe path");
            let exe_dir = exe_path.parent().expect("exe has no parent dir");
            let db_path = exe_dir.join("bank_analyzer.sqlite");
            let conn = db::open(&db_path).expect("failed to open database");
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::init_db,
            commands::import_csv_file,
            commands::preview_csv_import,
            commands::get_transactions,
            commands::update_transaction_recipient,
            commands::update_transaction_note,
            commands::get_dashboard_stats,
            commands::get_category_rules,
            commands::upsert_category_rule,
            commands::delete_category_rule,
            commands::get_recipient_transaction_counts,
            commands::list_import_batches,
            commands::find_duplicate_groups,
            commands::delete_transaction,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
