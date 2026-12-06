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
    pub db_path: std::path::PathBuf,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;
            let db_path = app_data_dir.join("bank_analyzer.sqlite");
            if !db_path.exists() {
                let exe_path = std::env::current_exe()?;
                let legacy_db_path = exe_path
                    .parent()
                    .ok_or("Programmverzeichnis konnte nicht bestimmt werden")?
                    .join("bank_analyzer.sqlite");
                if legacy_db_path.is_file() {
                    std::fs::copy(legacy_db_path, &db_path)?;
                }
            }
            let conn = db::open(&db_path).expect("failed to open database");
            app.manage(AppState {
                db: Mutex::new(conn),
                db_path: db_path.to_path_buf(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::init_db,
            commands::import_csv_file,
            commands::preview_csv_import,
            commands::get_transactions,
            commands::update_transaction_recipient,
            commands::upsert_recipient_alias,
            commands::update_transaction_note,
            commands::get_dashboard_stats,
            commands::get_recipient_stats,
            commands::get_monthly_category_totals,
            commands::get_category_rules,
            commands::upsert_category_rule,
            commands::delete_category_rule,
            commands::get_recipient_transaction_counts,
            commands::list_import_batches,
            commands::find_duplicate_groups,
            commands::delete_transaction,
            commands::list_match_rules,
            commands::upsert_match_rule,
            commands::delete_match_rule,
            commands::preview_match_rule,
            commands::apply_match_rule,
            commands::bulk_set_recipient,
            commands::get_budgets,
            commands::upsert_budget,
            commands::delete_budget,
            commands::get_balance_anchor,
            commands::set_balance_anchor,
            commands::get_daily_totals,
            commands::get_review_count,
            commands::create_backup,
            commands::list_backups,
            commands::get_recipient_first_seen,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
