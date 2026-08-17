use serde::Serialize;
use tauri::State;
use crate::{db, import, AppState};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitResult {
    pub seeded: bool,
    pub transaction_count: i64,
}

#[tauri::command]
pub fn init_db(state: State<AppState>) -> Result<InitResult, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let count_before = db::transaction_count(&conn).map_err(|e| e.to_string())?;
    if count_before == 0 {
        import::seed::run_seed(&conn)?;
    }
    let count_after = db::transaction_count(&conn).map_err(|e| e.to_string())?;
    Ok(InitResult {
        seeded: count_before == 0,
        transaction_count: count_after,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub batch_id: i64,
    pub row_count: i64,
    pub new_count: i64,
    pub duplicate_count: i64,
    pub needs_review_count: i64,
    pub skipped: Vec<SkippedRowDto>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedRowDto {
    pub line: usize,
    pub reason: String,
}

#[tauri::command]
pub fn import_csv_file(state: State<AppState>, path: String) -> Result<ImportSummary, String> {
    let outcome = import::parser::parse_raw_export(std::path::Path::new(&path))?;
    let conn = state.db.lock().map_err(|e| e.to_string())?;

    let aliases = db::load_aliases(&conn).map_err(|e| e.to_string())?;
    let rules = db::load_rules(&conn).map_err(|e| e.to_string())?;

    let filename = std::path::Path::new(&path)
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or(path.clone());

    let mut new_count = 0i64;
    let mut duplicate_count = 0i64;
    let mut needs_review_count = 0i64;

    // Spec §6: import runs in one SQLite transaction, full rollback on failure.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    for row in &outcome.rows {
        let cat = import::matcher::categorize(&row.recipient_raw, &aliases, &rules, 0.85);
        let direction = if row.amount_cents >= 0 { "Einnahme" } else { "Ausgabe" }.to_string();
        let new_tx = db::NewTransaction {
            account_number: row.account_number.clone(),
            booking_datetime: row.booking_datetime.clone(),
            booking_day: row.booking_day.clone(),
            value_date: row.value_date.clone(),
            amount_cents: row.amount_cents,
            booking_key: row.booking_key.clone(),
            booking_type: row.booking_type.clone(),
            recipient_raw: row.recipient_raw.clone(),
            recipient_iban: row.recipient_iban.clone(),
            recipient_bic: row.recipient_bic.clone(),
            creditor_id: row.creditor_id.clone(),
            mandate_ref: row.mandate_ref.clone(),
            mandate_date: row.mandate_date.clone(),
            purpose: row.purpose.clone(),
            recipient_clean: cat.recipient_clean.clone(),
            category_0: cat.category_0.clone(),
            category_1: cat.category_1.clone(),
            category_2: cat.category_2.clone(),
            is_fixed: cat.is_fixed,
            flow_type: cat.flow_type.clone(),
            direction,
            dedup_hash: row.dedup_hash.clone(),
            category_source: cat.source.clone(),
            source_file: filename.clone(),
            imported_at: chrono::Utc::now().to_rfc3339(),
        };

        match db::insert_transaction(&tx, &new_tx).map_err(|e| e.to_string())? {
            Some(_) => {
                new_count += 1;
                if cat.source.as_deref() != Some("rule") {
                    needs_review_count += 1;
                }
            }
            None => duplicate_count += 1,
        }
    }

    let skipped: Vec<SkippedRowDto> = outcome
        .skipped
        .iter()
        .map(|(line, reason)| SkippedRowDto { line: *line, reason: reason.clone() })
        .collect();

    tx.execute(
        "INSERT INTO import_batches (filename, imported_at, row_count, new_count, duplicate_count, needs_review_count, skipped_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            filename,
            chrono::Utc::now().to_rfc3339(),
            outcome.rows.len() as i64,
            new_count,
            duplicate_count,
            needs_review_count,
            skipped.len() as i64,
        ],
    ).map_err(|e| e.to_string())?;
    let batch_id = tx.last_insert_rowid();
    tx.commit().map_err(|e| e.to_string())?;

    Ok(ImportSummary {
        batch_id,
        row_count: outcome.rows.len() as i64,
        new_count,
        duplicate_count,
        needs_review_count,
        skipped,
    })
}
