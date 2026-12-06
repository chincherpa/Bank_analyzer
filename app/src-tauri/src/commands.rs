use serde::{Deserialize, Serialize};
use tauri::State;
use crate::{db, import, AppState};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitResult {
    pub seeded: bool,
    pub transaction_count: i64,
    /// Only present on the run that actually seeded the database.
    pub seed_summary: Option<import::seed::SeedSummary>,
}

#[tauri::command]
pub fn init_db(state: State<AppState>) -> Result<InitResult, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let count_before = db::transaction_count(&conn).map_err(|e| e.to_string())?;
    let seed_summary = if count_before == 0 {
        Some(import::seed::run_seed(&conn)?)
    } else {
        None
    };
    import::seed::backfill_notes(&conn)?;
    let count_after = db::transaction_count(&conn).map_err(|e| e.to_string())?;
    Ok(InitResult {
        seeded: count_before == 0,
        transaction_count: count_after,
        seed_summary,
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
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    let aliases = db::load_aliases(&conn).map_err(|e| e.to_string())?;
    let rules = db::load_rules(&conn).map_err(|e| e.to_string())?;
    let match_rules = db::load_match_rules(&conn).map_err(|e| e.to_string())?;

    let filename = std::path::Path::new(&path)
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or(path.clone());

    let mut new_count = 0i64;
    let mut duplicate_count = 0i64;
    let mut needs_review_count = 0i64;

    // Safety net before every import (plan C5): an import that turns out to be
    // the wrong file or the wrong account can be rolled back by restoring this.
    // `:memory:` (tests) has no file to snapshot next to.
    if state.db_path.parent().is_some_and(|dir| dir.is_dir()) {
        db::backup_database(&conn, &state.db_path, db::BackupKind::PreImport)
            .map_err(|e| format!("Sicherung vor Import fehlgeschlagen: {e}"))?;
        db::prune_backups(&state.db_path, db::BackupKind::PreImport, db::MAX_PRE_IMPORT_BACKUPS);
    }

    // Spec §6: import runs in one SQLite transaction, full rollback on failure.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    for row in &outcome.rows {
        let cat = import::matcher::categorize(&row.match_fields(), &match_rules, &aliases, &rules, 0.85);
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
            note: None,
        };

        match db::insert_transaction(&tx, &new_tx).map_err(|e| e.to_string())? {
            Some(_) => {
                new_count += 1;
                if !matches!(cat.source.as_deref(), Some("rule") | Some("match_rule")) {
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRow {
    pub booking_day: String,
    pub amount_cents: i64,
    pub recipient_raw: String,
    pub recipient_clean: Option<String>,
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub category_source: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
}

/// Read-only: parses the CSV and resolves categories exactly like `import_csv_file`,
/// but writes nothing. Rows already present in the DB (by dedup_hash) are left out
/// so the preview only shows what a click on "Importieren" would actually insert.
#[tauri::command]
pub fn preview_csv_import(state: State<AppState>, path: String) -> Result<Vec<PreviewRow>, String> {
    let outcome = import::parser::parse_raw_export(std::path::Path::new(&path))?;
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    let aliases = db::load_aliases(&conn).map_err(|e| e.to_string())?;
    let rules = db::load_rules(&conn).map_err(|e| e.to_string())?;
    let match_rules = db::load_match_rules(&conn).map_err(|e| e.to_string())?;
    let mut seen_hashes = db::load_dedup_hashes(&conn).map_err(|e| e.to_string())?;

    let mut preview = Vec::new();
    for row in &outcome.rows {
        if !seen_hashes.insert(row.dedup_hash.clone()) {
            continue;
        }
        let cat = import::matcher::categorize(&row.match_fields(), &match_rules, &aliases, &rules, 0.85);
        preview.push(PreviewRow {
            booking_day: row.booking_day.clone(),
            amount_cents: row.amount_cents,
            recipient_raw: row.recipient_raw.clone(),
            recipient_clean: cat.recipient_clean,
            category_0: cat.category_0,
            category_1: cat.category_1,
            category_2: cat.category_2,
            category_source: cat.source,
            is_fixed: cat.is_fixed,
            flow_type: cat.flow_type,
        });
    }
    Ok(preview)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransactionFilter {
    pub from_date: Option<String>,      // YYYY-MM-DD, inclusive
    pub to_date: Option<String>,        // YYYY-MM-DD, inclusive
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub recipient_search: Option<String>,
    pub recipient_exact: Option<String>,
    pub note_search: Option<String>,
    pub is_fixed: Option<bool>,
    pub needs_review: Option<bool>,     // true => category_source IS NULL OR = 'fuzzy'
    pub min_amount_cents: Option<i64>,
    pub max_amount_cents: Option<i64>,
}

#[tauri::command]
pub fn get_transactions(state: State<AppState>, filter: TransactionFilter) -> Result<Vec<crate::models::Transaction>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    get_transactions_impl(&conn, &filter)
}

// Categories, is_fixed and flow_type are resolved live from category_rules by
// recipient_clean (the "Kategorien" tab) instead of the per-transaction snapshot
// columns, so a rule edit or a recipient reassignment takes effect immediately
// everywhere without touching every transaction row.
const TRANSACTION_SELECT: &str = "SELECT t.id, t.account_number, t.booking_datetime, t.booking_day, t.value_date, t.amount_cents, t.booking_key, t.booking_type, t.recipient_raw, t.recipient_iban, t.recipient_bic, t.creditor_id, t.mandate_ref, t.mandate_date, t.purpose, t.recipient_clean, cr.category_0, cr.category_1, cr.category_2, COALESCE(cr.is_fixed, 0), cr.flow_type, t.direction, t.dedup_hash, t.category_source, t.source_file, t.imported_at, t.note FROM transactions t LEFT JOIN category_rules cr ON cr.recipient_clean = t.recipient_clean";

fn row_to_transaction(row: &rusqlite::Row) -> rusqlite::Result<crate::models::Transaction> {
    Ok(crate::models::Transaction {
        id: row.get(0)?,
        account_number: row.get(1)?,
        booking_datetime: row.get(2)?,
        booking_day: row.get(3)?,
        value_date: row.get(4)?,
        amount_cents: row.get(5)?,
        booking_key: row.get(6)?,
        booking_type: row.get(7)?,
        recipient_raw: row.get(8)?,
        recipient_iban: row.get(9)?,
        recipient_bic: row.get(10)?,
        creditor_id: row.get(11)?,
        mandate_ref: row.get(12)?,
        mandate_date: row.get(13)?,
        purpose: row.get(14)?,
        recipient_clean: row.get(15)?,
        category_0: row.get(16)?,
        category_1: row.get(17)?,
        category_2: row.get(18)?,
        is_fixed: row.get::<_, i64>(19)? != 0,
        flow_type: row.get(20)?,
        direction: row.get(21)?,
        dedup_hash: row.get(22)?,
        category_source: row.get(23)?,
        source_file: row.get(24)?,
        imported_at: row.get(25)?,
        note: row.get(26)?,
    })
}

fn get_transactions_impl(conn: &rusqlite::Connection, filter: &TransactionFilter) -> Result<Vec<crate::models::Transaction>, String> {
    let mut sql = String::from(TRANSACTION_SELECT);
    sql.push_str(" WHERE 1=1");
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(v) = &filter.from_date {
        sql.push_str(" AND t.booking_day >= ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.to_date {
        sql.push_str(" AND t.booking_day <= ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_0 {
        sql.push_str(" AND cr.category_0 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_1 {
        sql.push_str(" AND cr.category_1 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_2 {
        sql.push_str(" AND cr.category_2 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.recipient_search {
        sql.push_str(" AND (t.recipient_raw LIKE ? OR t.recipient_clean LIKE ?)");
        let pattern = format!("%{v}%");
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern));
    }
    if let Some(v) = &filter.recipient_exact {
        sql.push_str(" AND t.recipient_clean = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.note_search {
        sql.push_str(" AND t.note LIKE ?");
        params.push(Box::new(format!("%{v}%")));
    }
    if let Some(v) = filter.is_fixed {
        sql.push_str(" AND COALESCE(cr.is_fixed, 0) = ?");
        params.push(Box::new(v as i64));
    }
    if let Some(true) = filter.needs_review {
        sql.push_str(" AND (t.category_source IS NULL OR t.category_source = 'fuzzy' OR cr.category_0 IS NULL)");
    }
    if let Some(v) = filter.min_amount_cents {
        sql.push_str(" AND t.amount_cents >= ?");
        params.push(Box::new(v));
    }
    if let Some(v) = filter.max_amount_cents {
        sql.push_str(" AND t.amount_cents <= ?");
        params.push(Box::new(v));
    }
    sql.push_str(" ORDER BY t.booking_day DESC, t.id DESC");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), row_to_transaction)
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRecipientInput {
    pub transaction_id: i64,
    pub recipient_clean: String,
}

// Only sets which recipient a transaction belongs to. Its category, is_fixed and
// flow_type are never stored here — they're always resolved live from category_rules
// by recipient_clean (see TRANSACTION_SELECT), so reassigning a transaction to an
// existing recipient picks up that recipient's category immediately without asking
// the user to re-enter it. To assign a category to a *new* recipient, upsert a
// category_rules row via upsert_category_rule instead.
#[tauri::command]
pub fn update_transaction_recipient(state: State<AppState>, input: UpdateRecipientInput) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    update_transaction_recipient_impl(&conn, &input)
}

fn update_transaction_recipient_impl(conn: &rusqlite::Connection, input: &UpdateRecipientInput) -> Result<(), String> {
    let recipient_clean = input.recipient_clean.trim();
    conn.execute(
        "UPDATE transactions SET recipient_clean = ?1, category_source = 'manual' WHERE id = ?2",
        rusqlite::params![recipient_clean, input.transaction_id],
    ).map_err(|e| e.to_string())?;

    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertRecipientAliasInput {
    pub recipient_raw: String,
    pub recipient_clean: String,
}

#[tauri::command]
pub fn upsert_recipient_alias(state: State<AppState>, input: UpsertRecipientAliasInput) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let raw_key = input.recipient_raw.trim().to_lowercase();
    let recipient_clean = input.recipient_clean.trim();
    if raw_key.is_empty() || recipient_clean.is_empty() {
        return Err("Empfaenger darf nicht leer sein".to_string());
    }
    db::upsert_alias(&conn, &raw_key, recipient_clean).map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoteInput {
    pub transaction_id: i64,
    pub note: Option<String>,
}

#[tauri::command]
pub fn update_transaction_note(state: State<AppState>, input: UpdateNoteInput) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let note = input.note.filter(|s| !s.is_empty());
    conn.execute(
        "UPDATE transactions SET note = ?1 WHERE id = ?2",
        rusqlite::params![note, input.transaction_id],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatsFilter {
    pub from_date: Option<String>,
    pub to_date: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyBucket {
    pub year_month: String, // "2025-04"
    pub income_cents: i64,
    pub expense_cents: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryBucket {
    pub category: String,
    pub total_cents: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedVsVariable {
    pub fixed_cents: i64,
    pub variable_cents: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipientBucket {
    pub recipient: String,
    pub total_cents: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub total_income_cents: i64,
    pub total_expense_cents: i64,
    pub net_cents: i64,
    pub monthly: Vec<MonthlyBucket>,
    pub by_category_0: Vec<CategoryBucket>,
    pub fixed_vs_variable: FixedVsVariable,
    pub top_recipients: Vec<RecipientBucket>,
}

#[tauri::command]
pub fn get_dashboard_stats(state: State<AppState>, filter: StatsFilter) -> Result<DashboardStats, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let from = filter.from_date.unwrap_or_else(|| "2000-01-01".to_string());
    let to = filter.to_date.unwrap_or_else(|| "9999-12-31".to_string());

    let (total_income_cents, total_expense_cents): (i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0)
         FROM transactions WHERE booking_day BETWEEN ?1 AND ?2",
        rusqlite::params![from, to],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|e| e.to_string())?;

    let mut monthly_stmt = conn.prepare(
        "SELECT substr(booking_day, 1, 7) AS ym,
            COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0)
         FROM transactions WHERE booking_day BETWEEN ?1 AND ?2
         GROUP BY ym ORDER BY ym"
    ).map_err(|e| e.to_string())?;
    let monthly = monthly_stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(MonthlyBucket { year_month: row.get(0)?, income_cents: row.get(1)?, expense_cents: row.get(2)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    let mut cat_stmt = conn.prepare(
        "SELECT COALESCE(cr.category_0, 'Unkategorisiert'), SUM(-t.amount_cents)
         FROM transactions t LEFT JOIN category_rules cr ON cr.recipient_clean = t.recipient_clean
         WHERE t.booking_day BETWEEN ?1 AND ?2 AND t.amount_cents < 0
         GROUP BY 1 ORDER BY 2 DESC"
    ).map_err(|e| e.to_string())?;
    let by_category_0 = cat_stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(CategoryBucket { category: row.get(0)?, total_cents: row.get(1)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    let (fixed_cents, variable_cents): (i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN COALESCE(cr.is_fixed, 0) = 1 AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN COALESCE(cr.is_fixed, 0) = 0 AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0)
         FROM transactions t LEFT JOIN category_rules cr ON cr.recipient_clean = t.recipient_clean
         WHERE t.booking_day BETWEEN ?1 AND ?2",
        rusqlite::params![from, to],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|e| e.to_string())?;

    let mut top_stmt = conn.prepare(
        "SELECT COALESCE(recipient_clean, recipient_raw), SUM(-amount_cents) AS total
         FROM transactions WHERE booking_day BETWEEN ?1 AND ?2 AND amount_cents < 0
         GROUP BY 1 ORDER BY total DESC LIMIT 10"
    ).map_err(|e| e.to_string())?;
    let top_recipients = top_stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(RecipientBucket { recipient: row.get(0)?, total_cents: row.get(1)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    Ok(DashboardStats {
        total_income_cents,
        total_expense_cents,
        net_cents: total_income_cents - total_expense_cents,
        monthly,
        by_category_0,
        fixed_vs_variable: FixedVsVariable { fixed_cents, variable_cents },
        top_recipients,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipientStats {
    pub total_cents: i64,
    pub count: i64,
    pub avg_cents: i64,
    pub first_day: String,
    pub last_day: String,
    pub monthly: Vec<MonthlyBucket>,
    pub by_category: Vec<CategoryBucket>,
}

/// Profile stats for one recipient (exact `recipient_clean` match — this is
/// the "profile" identity, not the fuzzy `recipient_search` used elsewhere).
/// A recipient with no transactions (e.g. reached via a stale link, or a
/// `category_rules` row with nothing booked yet) yields zeroed/empty fields
/// rather than an error, since every numeric aggregate here is NULL-safe via
/// COALESCE/optional MIN-MAX — the empty state falls out of the query for free.
#[tauri::command]
pub fn get_recipient_stats(state: State<AppState>, recipient_clean: String) -> Result<RecipientStats, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    get_recipient_stats_impl(&conn, &recipient_clean)
}

fn get_recipient_stats_impl(conn: &rusqlite::Connection, recipient_clean: &str) -> Result<RecipientStats, String> {
    let (total_cents, count, expense_count, first_day, last_day): (i64, i64, i64, Option<String>, Option<String>) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0),
            COUNT(*),
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN 1 ELSE 0 END), 0),
            MIN(booking_day),
            MAX(booking_day)
         FROM transactions WHERE recipient_clean = ?1",
        rusqlite::params![recipient_clean],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).map_err(|e| e.to_string())?;

    let avg_cents = if expense_count == 0 { 0 } else { total_cents / expense_count };

    let mut monthly_stmt = conn.prepare(
        "SELECT substr(booking_day, 1, 7) AS ym,
            COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0)
         FROM transactions WHERE recipient_clean = ?1
         GROUP BY ym ORDER BY ym"
    ).map_err(|e| e.to_string())?;
    let monthly = monthly_stmt.query_map(rusqlite::params![recipient_clean], |row| {
        Ok(MonthlyBucket { year_month: row.get(0)?, income_cents: row.get(1)?, expense_cents: row.get(2)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    let mut cat_stmt = conn.prepare(
        "SELECT COALESCE(cr.category_0, 'Unkategorisiert'), SUM(-t.amount_cents)
         FROM transactions t LEFT JOIN category_rules cr ON cr.recipient_clean = t.recipient_clean
         WHERE t.recipient_clean = ?1 AND t.amount_cents < 0
         GROUP BY 1 ORDER BY 2 DESC"
    ).map_err(|e| e.to_string())?;
    let by_category = cat_stmt.query_map(rusqlite::params![recipient_clean], |row| {
        Ok(CategoryBucket { category: row.get(0)?, total_cents: row.get(1)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    Ok(RecipientStats {
        total_cents,
        count,
        avg_cents,
        first_day: first_day.unwrap_or_default(),
        last_day: last_day.unwrap_or_default(),
        monthly,
        by_category,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyCategoryBucket {
    pub year_month: String, // "2025-04"
    pub category_0: String,
    pub category_1: Option<String>,
    pub is_fixed: bool,
    pub income_cents: i64,
    pub expense_cents: i64,
    pub count: i64,
}

#[tauri::command]
pub fn get_monthly_category_totals(state: State<AppState>, filter: StatsFilter) -> Result<Vec<MonthlyCategoryBucket>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    get_monthly_category_totals_impl(&conn, &filter)
}

fn get_monthly_category_totals_impl(conn: &rusqlite::Connection, filter: &StatsFilter) -> Result<Vec<MonthlyCategoryBucket>, String> {
    let from = filter.from_date.clone().unwrap_or_else(|| "2000-01-01".to_string());
    let to = filter.to_date.clone().unwrap_or_else(|| "9999-12-31".to_string());

    let mut stmt = conn.prepare(
        "SELECT substr(t.booking_day, 1, 7) AS ym,
            COALESCE(cr.category_0, 'Unkategorisiert'),
            cr.category_1,
            COALESCE(cr.is_fixed, 0),
            COALESCE(SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0),
            COUNT(*)
         FROM transactions t LEFT JOIN category_rules cr ON cr.recipient_clean = t.recipient_clean
         WHERE t.booking_day BETWEEN ?1 AND ?2
         GROUP BY ym, cr.category_0, cr.category_1, COALESCE(cr.is_fixed, 0)
         ORDER BY ym"
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(MonthlyCategoryBucket {
            year_month: row.get(0)?,
            category_0: row.get(1)?,
            category_1: row.get(2)?,
            is_fixed: row.get(3)?,
            income_cents: row.get(4)?,
            expense_cents: row.get(5)?,
            count: row.get(6)?,
        })
    }).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_category_rules(state: State<AppState>) -> Result<Vec<crate::models::CategoryRule>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = db::load_rules(&conn).map_err(|e| e.to_string())?;
    let mut list: Vec<_> = map.into_values().collect();
    list.sort_by(|a, b| a.recipient_clean.cmp(&b.recipient_clean));
    Ok(list)
}

#[tauri::command]
pub fn upsert_category_rule(state: State<AppState>, rule: crate::models::CategoryRule) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::upsert_rule(&conn, &rule).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_category_rule(state: State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::delete_rule(&conn, id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recipient_transaction_counts(state: State<AppState>) -> Result<std::collections::HashMap<String, i64>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::count_transactions_by_recipient(&conn).map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCriteria {
    pub match_datetime: bool,
    pub match_amount: bool,
    pub match_purpose: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub transactions: Vec<crate::models::Transaction>,
}

#[tauri::command]
pub fn find_duplicate_groups(state: State<AppState>, criteria: DuplicateCriteria) -> Result<Vec<DuplicateGroup>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut group_cols: Vec<&str> = Vec::new();
    if criteria.match_datetime { group_cols.push("booking_datetime"); }
    if criteria.match_amount { group_cols.push("amount_cents"); }
    if criteria.match_purpose { group_cols.push("purpose"); }
    if group_cols.is_empty() {
        return Ok(Vec::new());
    }
    let cols_csv = group_cols.join(", ");

    let group_sql = format!(
        "SELECT {cols_csv} FROM transactions GROUP BY {cols_csv} HAVING COUNT(*) > 1 ORDER BY MAX(id) DESC"
    );
    let mut group_stmt = conn.prepare(&group_sql).map_err(|e| e.to_string())?;
    let col_count = group_cols.len();
    let group_keys = group_stmt
        .query_map([], |row| {
            let mut key: Vec<rusqlite::types::Value> = Vec::with_capacity(col_count);
            for i in 0..col_count {
                key.push(row.get(i)?);
            }
            Ok(key)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let where_clause = group_cols
        .iter()
        .enumerate()
        .map(|(i, c)| format!("t.{c} = ?{}", i + 1))
        .collect::<Vec<_>>()
        .join(" AND ");
    let member_sql = format!("{TRANSACTION_SELECT} WHERE {where_clause} ORDER BY t.id DESC");
    let mut member_stmt = conn.prepare(&member_sql).map_err(|e| e.to_string())?;

    let mut groups = Vec::with_capacity(group_keys.len());
    for key in &group_keys {
        let params: Vec<&dyn rusqlite::ToSql> = key.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        let rows = member_stmt
            .query_map(params.as_slice(), row_to_transaction)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        groups.push(DuplicateGroup { transactions: rows });
    }

    Ok(groups)
}

#[tauri::command]
pub fn delete_transaction(state: State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    conn.execute("DELETE FROM transactions WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Match rules -----------------------------------------------------------

#[tauri::command]
pub fn list_match_rules(state: State<AppState>) -> Result<Vec<crate::models::MatchRule>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::load_all_match_rules(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_match_rule(state: State<AppState>, rule: crate::models::MatchRule) -> Result<i64, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::upsert_match_rule(&conn, &rule).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_match_rule(state: State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::delete_match_rule(&conn, id).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchPreview {
    /// Rows whose recipient_clean would change.
    pub affected_count: i64,
    /// Of those, rows a user set by hand.
    pub manual_count: i64,
    pub sample: Vec<crate::models::Transaction>,
}

const PREVIEW_SAMPLE_SIZE: usize = 20;

/// Ids of stored transactions the rule matches and would actually change,
/// split into (all, manual-only). Newest booking first.
fn matching_transaction_ids(conn: &rusqlite::Connection, rule: &crate::models::MatchRule) -> Result<(Vec<i64>, Vec<i64>), String> {
    let target = rule.recipient_clean.trim();
    let mut stmt = conn.prepare(
        "SELECT id, recipient_raw, purpose, recipient_iban, booking_type, amount_cents, recipient_clean, category_source
         FROM transactions ORDER BY booking_day DESC, id DESC"
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, Option<String>>(6)?,
            row.get::<_, Option<String>>(7)?,
        ))
    }).map_err(|e| e.to_string())?;

    let mut all = Vec::new();
    let mut manual = Vec::new();
    for row in rows {
        let (id, recipient_raw, purpose, iban, booking_type, amount_cents, recipient_clean, source) = row.map_err(|e| e.to_string())?;
        if recipient_clean.as_deref() == Some(target) {
            continue;
        }
        let fields = import::match_rule::TxFields {
            recipient_raw: &recipient_raw,
            purpose: &purpose,
            iban: iban.as_deref(),
            booking_type: booking_type.as_deref(),
            amount_cents,
        };
        if !rule.matches(&fields) {
            continue;
        }
        all.push(id);
        if source.as_deref() == Some("manual") {
            manual.push(id);
        }
    }
    Ok((all, manual))
}

fn load_transactions_by_ids(conn: &rusqlite::Connection, ids: &[i64]) -> Result<Vec<crate::models::Transaction>, String> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!("{TRANSACTION_SELECT} WHERE t.id IN ({placeholders}) ORDER BY t.booking_day DESC, t.id DESC");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(ids.iter()), row_to_transaction)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn preview_match_rule(state: State<AppState>, rule: crate::models::MatchRule) -> Result<MatchPreview, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    preview_match_rule_impl(&conn, &rule)
}

fn preview_match_rule_impl(conn: &rusqlite::Connection, rule: &crate::models::MatchRule) -> Result<MatchPreview, String> {
    let (all, manual) = matching_transaction_ids(conn, rule)?;
    let sample_ids: Vec<i64> = all.iter().take(PREVIEW_SAMPLE_SIZE).copied().collect();
    Ok(MatchPreview {
        affected_count: all.len() as i64,
        manual_count: manual.len() as i64,
        sample: load_transactions_by_ids(conn, &sample_ids)?,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyMatchRuleInput {
    pub id: i64,
    pub override_manual: bool,
}

#[tauri::command]
pub fn apply_match_rule(state: State<AppState>, input: ApplyMatchRuleInput) -> Result<i64, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    apply_match_rule_impl(&conn, input.id, input.override_manual)
}

fn set_recipient_for_ids(conn: &rusqlite::Connection, ids: &[i64], recipient_clean: &str, source: &str) -> Result<i64, String> {
    // Callers hold the AppState mutex for the whole call, which is what makes
    // unchecked_transaction safe here — see AppState docs.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut changed = 0i64;
    {
        let mut stmt = tx
            .prepare("UPDATE transactions SET recipient_clean = ?1, category_source = ?2 WHERE id = ?3")
            .map_err(|e| e.to_string())?;
        for id in ids {
            changed += stmt.execute(rusqlite::params![recipient_clean, source, id]).map_err(|e| e.to_string())? as i64;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed)
}

fn apply_match_rule_impl(conn: &rusqlite::Connection, id: i64, override_manual: bool) -> Result<i64, String> {
    let rule = db::load_match_rules(conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "Regel nicht gefunden oder inaktiv".to_string())?;
    let (all, manual) = matching_transaction_ids(conn, &rule)?;
    let ids: Vec<i64> = if override_manual {
        all
    } else {
        all.into_iter().filter(|id| !manual.contains(id)).collect()
    };
    set_recipient_for_ids(conn, &ids, rule.recipient_clean.trim(), "match_rule")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkSetRecipientInput {
    pub transaction_ids: Vec<i64>,
    pub recipient_clean: String,
}

#[tauri::command]
pub fn bulk_set_recipient(state: State<AppState>, input: BulkSetRecipientInput) -> Result<i64, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    bulk_set_recipient_impl(&conn, &input.transaction_ids, &input.recipient_clean)
}

fn bulk_set_recipient_impl(conn: &rusqlite::Connection, ids: &[i64], recipient_clean: &str) -> Result<i64, String> {
    let recipient_clean = recipient_clean.trim();
    if recipient_clean.is_empty() {
        return Err("Empfaenger darf nicht leer sein".to_string());
    }
    set_recipient_for_ids(conn, ids, recipient_clean, "manual")
}

// ---- Budgets -----------------------------------------------------------

#[tauri::command]
pub fn get_budgets(state: State<AppState>) -> Result<Vec<crate::models::Budget>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::load_budgets(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upsert_budget(state: State<AppState>, budget: crate::models::Budget) -> Result<i64, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::upsert_budget(&conn, &budget).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_budget(state: State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    db::delete_budget(&conn, id).map_err(|e| e.to_string())
}

// ---- Balance anchor ------------------------------------------------------

const BALANCE_ANCHOR_KEY: &str = "balance_anchor";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceAnchor {
    pub day: String,
    pub cents: i64,
}

#[tauri::command]
pub fn get_balance_anchor(state: State<AppState>) -> Result<Option<BalanceAnchor>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    match db::get_app_metadata(&conn, BALANCE_ANCHOR_KEY).map_err(|e| e.to_string())? {
        Some(raw) => serde_json::from_str(&raw).map(Some).map_err(|e| e.to_string()),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn set_balance_anchor(state: State<AppState>, anchor: BalanceAnchor) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let raw = serde_json::to_string(&anchor).map_err(|e| e.to_string())?;
    db::set_app_metadata(&conn, BALANCE_ANCHOR_KEY, &raw).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyTotal {
    pub day: String,
    pub net_cents: i64,
    /// Sum of positive bookings that day.
    pub income_cents: i64,
    /// Sum of negative bookings that day, as a positive number.
    pub expense_cents: i64,
}

/// Net booked amount per day (income positive + expense negative, raw
/// `SUM(amount_cents)` — unlike the expense-only aggregates elsewhere in this
/// file). A day with no transactions is simply absent; the frontend's
/// `reconstruct` fills gaps with 0 net.
#[tauri::command]
pub fn get_daily_totals(state: State<AppState>, filter: StatsFilter) -> Result<Vec<DailyTotal>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    get_daily_totals_impl(&conn, &filter)
}

fn get_daily_totals_impl(conn: &rusqlite::Connection, filter: &StatsFilter) -> Result<Vec<DailyTotal>, String> {
    let from = filter.from_date.clone().unwrap_or_else(|| "2000-01-01".to_string());
    let to = filter.to_date.clone().unwrap_or_else(|| "9999-12-31".to_string());

    let mut stmt = conn.prepare(
        "SELECT booking_day, SUM(amount_cents),
            COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0)
         FROM transactions
         WHERE booking_day BETWEEN ?1 AND ?2
         GROUP BY booking_day ORDER BY booking_day"
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(DailyTotal { day: row.get(0)?, net_cents: row.get(1)?, income_cents: row.get(2)?, expense_cents: row.get(3)? })
    }).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// First booking day per recipient over the whole history (key =
/// `recipient_clean`, falling back to `recipient_raw` like everywhere else).
/// Lets the insights feed tell a genuinely new recipient from a regular one.
#[tauri::command]
pub fn get_recipient_first_seen(state: State<AppState>) -> Result<std::collections::HashMap<String, String>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    get_recipient_first_seen_impl(&conn)
}

fn get_recipient_first_seen_impl(conn: &rusqlite::Connection) -> Result<std::collections::HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare("SELECT COALESCE(recipient_clean, recipient_raw), MIN(booking_day) FROM transactions GROUP BY 1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_import_batches(state: State<AppState>) -> Result<Vec<crate::models::ImportBatch>, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut stmt = conn.prepare(
        "SELECT id, filename, imported_at, row_count, new_count, duplicate_count, needs_review_count, skipped_count
         FROM import_batches ORDER BY imported_at DESC"
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |row| {
        Ok(crate::models::ImportBatch {
            id: row.get(0)?,
            filename: row.get(1)?,
            imported_at: row.get(2)?,
            row_count: row.get(3)?,
            new_count: row.get(4)?,
            duplicate_count: row.get(5)?,
            needs_review_count: row.get(6)?,
            skipped_count: row.get(7)?,
        })
    }).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_review_count(state: State<AppState>) -> Result<i64, String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut stmt = conn.prepare(
        "SELECT COUNT(*) FROM transactions t
         LEFT JOIN category_rules cr ON t.recipient_clean = cr.recipient_clean
         WHERE t.category_source IS NULL OR t.category_source = 'fuzzy' OR cr.category_0 IS NULL"
    ).map_err(|e| e.to_string())?;
    let count: i64 = stmt.query_row([], |row| row.get(0)).map_err(|e| e.to_string())?;
    Ok(count)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub created_at: String,
    pub bytes: u64,
    /// "manual" | "pre-import" | "pre-migration"
    pub kind: String,
}

#[tauri::command]
pub fn create_backup(state: State<AppState>) -> Result<String, String> {
    // Hold the guard so no command writes while the snapshot is taken.
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let backup_path = db::backup_database(&conn, &state.db_path, db::BackupKind::Manual).map_err(|e| e.to_string())?;
    Ok(backup_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_backups(state: State<AppState>) -> Result<Vec<BackupInfo>, String> {
    let db_dir = state.db_path.parent().ok_or("No parent directory")?;
    let db_name = state.db_path.file_name().ok_or("No file name")?;

    let prefix = format!("{}.backup-", db_name.to_string_lossy());

    let mut backups = Vec::new();
    if let Ok(entries) = std::fs::read_dir(db_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else { continue };
            let Some(suffix) = name.strip_prefix(&prefix) else { continue };
            // The filename timestamp is the creation time. File mtime is not:
            // `fs::copy` preserves the source's last-write time on Windows.
            let Some(created_at) = db::parse_backup_timestamp(suffix) else { continue };
            let Ok(metadata) = std::fs::metadata(&path) else { continue };
            backups.push(BackupInfo {
                path: path.to_string_lossy().to_string(),
                created_at: created_at.format("%Y-%m-%d %H:%M:%S").to_string(),
                bytes: metadata.len(),
                kind: db::BackupKind::from_file_suffix(suffix).as_str().to_string(),
            });
        }
    }
    backups.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(backups)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn sample_tx(hash: &str) -> db::NewTransaction {
        db::NewTransaction {
            account_number: "1242348989".into(),
            booking_datetime: "2026-08-07T09:00:00".into(),
            booking_day: "2026-08-07".into(),
            value_date: Some("2026-08-07".into()),
            amount_cents: -2420,
            booking_key: None,
            booking_type: None,
            recipient_raw: "Karlshoehe/Olgastr.120/Stuttgart/DE".into(),
            recipient_iban: None,
            recipient_bic: None,
            creditor_id: None,
            mandate_ref: None,
            mandate_date: None,
            purpose: "".into(),
            recipient_clean: None,
            category_0: None,
            category_1: None,
            category_2: None,
            is_fixed: false,
            flow_type: None,
            direction: "Ausgabe".into(),
            dedup_hash: hash.into(),
            category_source: None,
            source_file: "test.csv".into(),
            imported_at: "2026-08-19T00:00:00".into(),
            note: None,
        }
    }

    #[test]
    fn update_transaction_recipient_updates_only_the_selected_row() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let id1 = db::insert_transaction(&conn, &sample_tx("hash-a")).unwrap().unwrap();
        let id2 = db::insert_transaction(&conn, &sample_tx("hash-b")).unwrap().unwrap();

        update_transaction_recipient_impl(&conn, &UpdateRecipientInput {
            transaction_id: id1,
            recipient_clean: "Karlshoehe".into(),
        }).unwrap();

        let txs = get_transactions_impl(&conn, &TransactionFilter::default()).unwrap();
        let tx1 = txs.iter().find(|t| t.id == id1).unwrap();
        let tx2 = txs.iter().find(|t| t.id == id2).unwrap();
        assert_eq!(tx1.recipient_clean.as_deref(), Some("Karlshoehe"));
        assert_eq!(tx2.recipient_clean, None);
    }

    fn card_tx(hash: &str, purpose: &str, recipient_clean: Option<&str>, source: Option<&str>) -> db::NewTransaction {
        let mut tx = sample_tx(hash);
        tx.recipient_raw = "Kartenzahlung/-en".into();
        tx.purpose = purpose.into();
        tx.recipient_clean = recipient_clean.map(str::to_string);
        tx.category_source = source.map(str::to_string);
        tx
    }

    fn rewe_rule() -> crate::models::MatchRule {
        crate::models::MatchRule {
            id: 0,
            name: "Rewe".into(),
            priority: 100,
            active: true,
            recipient_clean: "Rewe".into(),
            recipient_contains: Some("Kartenzahlung".into()),
            purpose_contains: Some("REWE".into()),
            iban_equals: None,
            booking_type_equals: None,
            amount_min_cents: None,
            amount_max_cents: None,
        }
    }

    #[test]
    fn preview_match_rule_counts_only_rows_that_would_change() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        db::insert_transaction(&conn, &card_tx("h1", "EC REWE 1", None, None)).unwrap();
        db::insert_transaction(&conn, &card_tx("h2", "EC REWE 2", Some("Rewe"), Some("match_rule"))).unwrap();
        db::insert_transaction(&conn, &card_tx("h3", "EC REWE 3", Some("Sonstiges"), Some("manual"))).unwrap();
        db::insert_transaction(&conn, &card_tx("h4", "EC SHELL", None, None)).unwrap();

        let preview = preview_match_rule_impl(&conn, &rewe_rule()).unwrap();
        assert_eq!(preview.affected_count, 2, "h1 (new) + h3 (manual); h2 already Rewe, h4 no hit");
        assert_eq!(preview.manual_count, 1);
        let sample_purposes: Vec<&str> = preview.sample.iter().map(|t| t.purpose.as_str()).collect();
        assert!(sample_purposes.contains(&"EC REWE 1"));
        assert!(sample_purposes.contains(&"EC REWE 3"));
    }

    #[test]
    fn apply_match_rule_keeps_manual_rows_unless_overridden() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let id_new = db::insert_transaction(&conn, &card_tx("h1", "EC REWE 1", None, None)).unwrap().unwrap();
        let id_manual = db::insert_transaction(&conn, &card_tx("h3", "EC REWE 3", Some("Sonstiges"), Some("manual"))).unwrap().unwrap();
        let rule_id = db::upsert_match_rule(&conn, &rewe_rule()).unwrap();

        let changed = apply_match_rule_impl(&conn, rule_id, false).unwrap();
        assert_eq!(changed, 1);
        let txs = get_transactions_impl(&conn, &TransactionFilter::default()).unwrap();
        let by_id = |id: i64| txs.iter().find(|t| t.id == id).unwrap();
        assert_eq!(by_id(id_new).recipient_clean.as_deref(), Some("Rewe"));
        assert_eq!(by_id(id_new).category_source.as_deref(), Some("match_rule"));
        assert_eq!(by_id(id_manual).recipient_clean.as_deref(), Some("Sonstiges"));

        let changed = apply_match_rule_impl(&conn, rule_id, true).unwrap();
        assert_eq!(changed, 1);
        let txs = get_transactions_impl(&conn, &TransactionFilter::default()).unwrap();
        let manual = txs.iter().find(|t| t.id == id_manual).unwrap();
        assert_eq!(manual.recipient_clean.as_deref(), Some("Rewe"));
    }

    #[test]
    fn apply_match_rule_rejects_unknown_or_inactive_rule() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        assert!(apply_match_rule_impl(&conn, 999, false).is_err());
        let mut inactive = rewe_rule();
        inactive.active = false;
        let id = db::upsert_match_rule(&conn, &inactive).unwrap();
        assert!(apply_match_rule_impl(&conn, id, false).is_err());
    }

    #[test]
    fn bulk_set_recipient_marks_rows_manual() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let a = db::insert_transaction(&conn, &card_tx("h1", "x", None, None)).unwrap().unwrap();
        let b = db::insert_transaction(&conn, &card_tx("h2", "y", None, None)).unwrap().unwrap();
        let untouched = db::insert_transaction(&conn, &card_tx("h3", "z", None, None)).unwrap().unwrap();

        let changed = bulk_set_recipient_impl(&conn, &[a, b], "  Tanken ").unwrap();
        assert_eq!(changed, 2);
        let txs = get_transactions_impl(&conn, &TransactionFilter::default()).unwrap();
        let by_id = |id: i64| txs.iter().find(|t| t.id == id).unwrap();
        assert_eq!(by_id(a).recipient_clean.as_deref(), Some("Tanken"));
        assert_eq!(by_id(a).category_source.as_deref(), Some("manual"));
        assert_eq!(by_id(b).recipient_clean.as_deref(), Some("Tanken"));
        assert_eq!(by_id(untouched).recipient_clean, None);
        assert!(bulk_set_recipient_impl(&conn, &[a], " ").is_err());
    }

    #[test]
    fn get_monthly_category_totals_groups_by_month_category_and_fixed_flag() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        db::upsert_rule(&conn, &crate::models::CategoryRule {
            id: 0,
            recipient_clean: "Vermieter".into(),
            category_0: "Wohnen".into(),
            category_1: Some("Miete".into()),
            category_2: None,
            is_fixed: true,
            flow_type: None,
        }).unwrap();

        let mut rent_aug = sample_tx("hash-rent-aug");
        rent_aug.booking_day = "2026-08-05".into();
        rent_aug.recipient_clean = Some("Vermieter".into());
        rent_aug.amount_cents = -80000;
        db::insert_transaction(&conn, &rent_aug).unwrap();

        let mut rent_sep = sample_tx("hash-rent-sep");
        rent_sep.booking_day = "2026-09-05".into();
        rent_sep.recipient_clean = Some("Vermieter".into());
        rent_sep.amount_cents = -80000;
        db::insert_transaction(&conn, &rent_sep).unwrap();

        let mut salary_aug = sample_tx("hash-salary-aug");
        salary_aug.booking_day = "2026-08-25".into();
        salary_aug.recipient_clean = None; // no matching rule -> Unkategorisiert
        salary_aug.amount_cents = 250000;
        db::insert_transaction(&conn, &salary_aug).unwrap();

        let buckets = get_monthly_category_totals_impl(&conn, &StatsFilter::default()).unwrap();
        assert_eq!(buckets.len(), 3);

        let rent = buckets.iter().find(|b| b.year_month == "2026-08" && b.category_0 == "Wohnen").unwrap();
        assert_eq!(rent.category_1.as_deref(), Some("Miete"));
        assert!(rent.is_fixed);
        assert_eq!(rent.expense_cents, 80000);
        assert_eq!(rent.income_cents, 0);
        assert_eq!(rent.count, 1);

        let uncategorized = buckets.iter().find(|b| b.year_month == "2026-08" && b.category_0 == "Unkategorisiert").unwrap();
        assert_eq!(uncategorized.category_1, None);
        assert!(!uncategorized.is_fixed);
        assert_eq!(uncategorized.income_cents, 250000);
        assert_eq!(uncategorized.expense_cents, 0);

        let rent_sep_bucket = buckets.iter().find(|b| b.year_month == "2026-09").unwrap();
        assert_eq!(rent_sep_bucket.expense_cents, 80000);
    }

    #[test]
    fn get_recipient_stats_aggregates_expenses_income_and_categories() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        db::upsert_rule(&conn, &crate::models::CategoryRule {
            id: 0,
            recipient_clean: "Vermieter".into(),
            category_0: "Wohnen".into(),
            category_1: Some("Miete".into()),
            category_2: None,
            is_fixed: true,
            flow_type: None,
        }).unwrap();

        let mut rent_aug = sample_tx("hash-rent-aug");
        rent_aug.booking_day = "2026-08-05".into();
        rent_aug.recipient_clean = Some("Vermieter".into());
        rent_aug.amount_cents = -80000;
        db::insert_transaction(&conn, &rent_aug).unwrap();

        let mut rent_sep = sample_tx("hash-rent-sep");
        rent_sep.booking_day = "2026-09-05".into();
        rent_sep.recipient_clean = Some("Vermieter".into());
        rent_sep.amount_cents = -82000;
        db::insert_transaction(&conn, &rent_sep).unwrap();

        // A refund/income booking for the same recipient should count towards
        // `count` and the month's income_cents, but not towards total_cents/avg_cents.
        let mut refund = sample_tx("hash-refund");
        refund.booking_day = "2026-09-10".into();
        refund.recipient_clean = Some("Vermieter".into());
        refund.amount_cents = 5000;
        db::insert_transaction(&conn, &refund).unwrap();

        // A different recipient must not leak into these stats.
        let mut other = sample_tx("hash-other");
        other.recipient_clean = Some("Sonstiges".into());
        other.amount_cents = -100;
        db::insert_transaction(&conn, &other).unwrap();

        let stats = get_recipient_stats_impl(&conn, "Vermieter").unwrap();
        assert_eq!(stats.total_cents, 80000 + 82000);
        assert_eq!(stats.count, 3);
        assert_eq!(stats.avg_cents, (80000 + 82000) / 2);
        assert_eq!(stats.first_day, "2026-08-05");
        assert_eq!(stats.last_day, "2026-09-10");

        assert_eq!(stats.monthly.len(), 2);
        let aug = stats.monthly.iter().find(|m| m.year_month == "2026-08").unwrap();
        assert_eq!(aug.expense_cents, 80000);
        assert_eq!(aug.income_cents, 0);
        let sep = stats.monthly.iter().find(|m| m.year_month == "2026-09").unwrap();
        assert_eq!(sep.expense_cents, 82000);
        assert_eq!(sep.income_cents, 5000);

        assert_eq!(stats.by_category.len(), 1);
        assert_eq!(stats.by_category[0].category, "Wohnen");
        assert_eq!(stats.by_category[0].total_cents, 80000 + 82000);
    }

    #[test]
    fn get_recipient_stats_returns_zeroed_state_for_unknown_recipient() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let stats = get_recipient_stats_impl(&conn, "Nichtvorhanden").unwrap();
        assert_eq!(stats.total_cents, 0);
        assert_eq!(stats.count, 0);
        assert_eq!(stats.avg_cents, 0);
        assert_eq!(stats.first_day, "");
        assert_eq!(stats.last_day, "");
        assert!(stats.monthly.is_empty());
        assert!(stats.by_category.is_empty());
    }

    #[test]
    fn get_transactions_recipient_exact_matches_only_that_recipient() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let mut a = sample_tx("hash-a");
        a.recipient_clean = Some("Rewe".into());
        db::insert_transaction(&conn, &a).unwrap();
        let mut b = sample_tx("hash-b");
        b.recipient_clean = Some("Rewe Markt".into());
        db::insert_transaction(&conn, &b).unwrap();
        let mut c = sample_tx("hash-c");
        c.recipient_clean = None; // recipient_raw still contains "Rewe"-like text is irrelevant here
        db::insert_transaction(&conn, &c).unwrap();

        let filter = TransactionFilter { recipient_exact: Some("Rewe".into()), ..Default::default() };
        let txs = get_transactions_impl(&conn, &filter).unwrap();
        assert_eq!(txs.len(), 1);
        assert_eq!(txs[0].recipient_clean.as_deref(), Some("Rewe"));
    }

    #[test]
    fn get_monthly_category_totals_filters_by_date_range() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let mut in_range = sample_tx("hash-in");
        in_range.booking_day = "2026-08-07".into();
        db::insert_transaction(&conn, &in_range).unwrap();

        let mut out_of_range = sample_tx("hash-out");
        out_of_range.booking_day = "2026-01-01".into();
        db::insert_transaction(&conn, &out_of_range).unwrap();

        let filter = StatsFilter { from_date: Some("2026-08-01".into()), to_date: Some("2026-08-31".into()) };
        let buckets = get_monthly_category_totals_impl(&conn, &filter).unwrap();
        assert_eq!(buckets.len(), 1);
        assert_eq!(buckets[0].year_month, "2026-08");
    }

    #[test]
    fn get_recipient_first_seen_returns_earliest_day_per_recipient() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let mut early = sample_tx("fs-1");
        early.recipient_clean = Some("Rewe".into());
        early.booking_day = "2020-01-05".into();
        db::insert_transaction(&conn, &early).unwrap();
        let mut late = sample_tx("fs-2");
        late.recipient_clean = Some("Rewe".into());
        late.booking_day = "2026-08-01".into();
        db::insert_transaction(&conn, &late).unwrap();
        let mut raw_only = sample_tx("fs-3");
        raw_only.booking_day = "2026-07-01".into();
        db::insert_transaction(&conn, &raw_only).unwrap();

        let first = get_recipient_first_seen_impl(&conn).unwrap();
        assert_eq!(first.get("Rewe").map(String::as_str), Some("2020-01-05"));
        assert_eq!(first.get("Karlshoehe/Olgastr.120/Stuttgart/DE").map(String::as_str), Some("2026-07-01"));
    }

    #[test]
    fn balance_anchor_roundtrips_through_app_metadata() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        assert_eq!(db::get_app_metadata(&conn, "balance_anchor").unwrap(), None);

        let anchor = BalanceAnchor { day: "2026-08-15".into(), cents: 123456 };
        let raw = serde_json::to_string(&anchor).unwrap();
        db::set_app_metadata(&conn, "balance_anchor", &raw).unwrap();

        let stored = db::get_app_metadata(&conn, "balance_anchor").unwrap().unwrap();
        let parsed: BalanceAnchor = serde_json::from_str(&stored).unwrap();
        assert_eq!(parsed.day, "2026-08-15");
        assert_eq!(parsed.cents, 123456);
    }

    #[test]
    fn get_daily_totals_sums_net_amount_per_day_without_sign_flip() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let mut expense = sample_tx("hash-expense");
        expense.booking_day = "2026-08-05".into();
        expense.amount_cents = -3000;
        db::insert_transaction(&conn, &expense).unwrap();

        let mut income_same_day = sample_tx("hash-income");
        income_same_day.booking_day = "2026-08-05".into();
        income_same_day.amount_cents = 5000;
        db::insert_transaction(&conn, &income_same_day).unwrap();

        let mut other_day = sample_tx("hash-other-day");
        other_day.booking_day = "2026-08-06".into();
        other_day.amount_cents = -100;
        db::insert_transaction(&conn, &other_day).unwrap();

        let mut out_of_range = sample_tx("hash-out");
        out_of_range.booking_day = "2026-01-01".into();
        out_of_range.amount_cents = -999;
        db::insert_transaction(&conn, &out_of_range).unwrap();

        let filter = StatsFilter { from_date: Some("2026-08-01".into()), to_date: Some("2026-08-31".into()) };
        let totals = get_daily_totals_impl(&conn, &filter).unwrap();
        assert_eq!(totals.len(), 2);
        let aug5 = totals.iter().find(|t| t.day == "2026-08-05").unwrap();
        assert_eq!(aug5.net_cents, -3000 + 5000);
        assert_eq!(aug5.income_cents, 5000);
        assert_eq!(aug5.expense_cents, 3000);
        let aug6 = totals.iter().find(|t| t.day == "2026-08-06").unwrap();
        assert_eq!(aug6.net_cents, -100);
    }

    #[test]
    fn get_daily_totals_omits_days_with_no_transactions() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        let mut tx = sample_tx("hash-a");
        tx.booking_day = "2026-08-05".into();
        tx.amount_cents = -100;
        db::insert_transaction(&conn, &tx).unwrap();

        let filter = StatsFilter { from_date: Some("2026-08-01".into()), to_date: Some("2026-08-10".into()) };
        let totals = get_daily_totals_impl(&conn, &filter).unwrap();
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].day, "2026-08-05");
    }
}
