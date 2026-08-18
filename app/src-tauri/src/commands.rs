use serde::{Deserialize, Serialize};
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
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let count_before = db::transaction_count(&conn).map_err(|e| e.to_string())?;
    if count_before == 0 {
        import::seed::run_seed(&conn)?;
    }
    import::seed::backfill_notes(&conn)?;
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
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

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
            note: None,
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

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransactionFilter {
    pub from_date: Option<String>,      // YYYY-MM-DD, inclusive
    pub to_date: Option<String>,        // YYYY-MM-DD, inclusive
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub recipient_search: Option<String>,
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

fn get_transactions_impl(conn: &rusqlite::Connection, filter: &TransactionFilter) -> Result<Vec<crate::models::Transaction>, String> {
    let mut sql = String::from("SELECT id, account_number, booking_datetime, booking_day, value_date, amount_cents, booking_key, booking_type, recipient_raw, recipient_iban, recipient_bic, creditor_id, mandate_ref, mandate_date, purpose, recipient_clean, category_0, category_1, category_2, is_fixed, flow_type, direction, dedup_hash, category_source, source_file, imported_at, note FROM transactions WHERE 1=1");
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(v) = &filter.from_date {
        sql.push_str(" AND booking_day >= ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.to_date {
        sql.push_str(" AND booking_day <= ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_0 {
        sql.push_str(" AND category_0 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_1 {
        sql.push_str(" AND category_1 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.category_2 {
        sql.push_str(" AND category_2 = ?");
        params.push(Box::new(v.clone()));
    }
    if let Some(v) = &filter.recipient_search {
        sql.push_str(" AND (recipient_raw LIKE ? OR recipient_clean LIKE ?)");
        let pattern = format!("%{v}%");
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern));
    }
    if let Some(v) = &filter.note_search {
        sql.push_str(" AND note LIKE ?");
        params.push(Box::new(format!("%{v}%")));
    }
    if let Some(v) = filter.is_fixed {
        sql.push_str(" AND is_fixed = ?");
        params.push(Box::new(v as i64));
    }
    if let Some(true) = filter.needs_review {
        sql.push_str(" AND (category_source IS NULL OR category_source = 'fuzzy')");
    }
    if let Some(v) = filter.min_amount_cents {
        sql.push_str(" AND amount_cents >= ?");
        params.push(Box::new(v));
    }
    if let Some(v) = filter.max_amount_cents {
        sql.push_str(" AND amount_cents <= ?");
        params.push(Box::new(v));
    }
    sql.push_str(" ORDER BY booking_day DESC, id DESC LIMIT 100000");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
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
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCategoryInput {
    pub transaction_id: i64,
    pub recipient_clean: String,
    pub category_0: String,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
    pub update_rule: bool, // if true, also upsert category_rules + recipient_aliases
}

#[tauri::command]
pub fn update_transaction_category(state: State<AppState>, input: UpdateCategoryInput) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    update_transaction_category_impl(&conn, &input)
}

fn update_transaction_category_impl(conn: &rusqlite::Connection, input: &UpdateCategoryInput) -> Result<(), String> {
    conn.execute(
        "UPDATE transactions SET recipient_clean = ?1, category_0 = ?2, category_1 = ?3, category_2 = ?4, is_fixed = ?5, flow_type = ?6, category_source = 'manual' WHERE id = ?7",
        rusqlite::params![
            input.recipient_clean, input.category_0, input.category_1, input.category_2,
            input.is_fixed as i64, input.flow_type, input.transaction_id
        ],
    ).map_err(|e| e.to_string())?;

    if input.update_rule {
        let recipient_raw: String = conn
            .query_row("SELECT recipient_raw FROM transactions WHERE id = ?1", [input.transaction_id], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        db::upsert_alias(conn, &recipient_raw.trim().to_lowercase(), &input.recipient_clean).map_err(|e| e.to_string())?;
        let rule = crate::models::CategoryRule {
            id: 0,
            recipient_clean: input.recipient_clean.clone(),
            category_0: input.category_0.clone(),
            category_1: input.category_1.clone(),
            category_2: input.category_2.clone(),
            is_fixed: input.is_fixed,
            flow_type: input.flow_type.clone(),
        };
        db::upsert_rule(conn, &rule).map_err(|e| e.to_string())?;

        // Retroactively apply the newly learned rule to every OTHER still-unreviewed
        // transaction from the same recipient, so the user doesn't have to repeat the
        // same edit for every sibling transaction (e.g. multiple Aldi purchases).
        conn.execute(
            "UPDATE transactions
             SET recipient_clean = ?1, category_0 = ?2, category_1 = ?3, category_2 = ?4, is_fixed = ?5, flow_type = ?6, category_source = 'rule'
             WHERE lower(trim(recipient_raw)) = lower(trim(?7))
               AND id != ?8
               AND (category_source IS NULL OR category_source = 'fuzzy')",
            rusqlite::params![
                input.recipient_clean, input.category_0, input.category_1, input.category_2,
                input.is_fixed as i64, input.flow_type, recipient_raw, input.transaction_id
            ],
        ).map_err(|e| e.to_string())?;
    }

    Ok(())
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
        "SELECT COALESCE(category_0, 'Unkategorisiert'), SUM(-amount_cents)
         FROM transactions WHERE booking_day BETWEEN ?1 AND ?2 AND amount_cents < 0
         GROUP BY 1 ORDER BY 2 DESC"
    ).map_err(|e| e.to_string())?;
    let by_category_0 = cat_stmt.query_map(rusqlite::params![from, to], |row| {
        Ok(CategoryBucket { category: row.get(0)?, total_cents: row.get(1)? })
    }).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;

    let (fixed_cents, variable_cents): (i64, i64) = conn.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN is_fixed = 1 AND amount_cents < 0 THEN -amount_cents ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN is_fixed = 0 AND amount_cents < 0 THEN -amount_cents ELSE 0 END), 0)
         FROM transactions WHERE booking_day BETWEEN ?1 AND ?2",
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
        .map(|(i, c)| format!("{c} = ?{}", i + 1))
        .collect::<Vec<_>>()
        .join(" AND ");
    let member_sql = format!(
        "SELECT id, account_number, booking_datetime, booking_day, value_date, amount_cents, booking_key, booking_type, recipient_raw, recipient_iban, recipient_bic, creditor_id, mandate_ref, mandate_date, purpose, recipient_clean, category_0, category_1, category_2, is_fixed, flow_type, direction, dedup_hash, category_source, source_file, imported_at, note
         FROM transactions WHERE {where_clause} ORDER BY id DESC"
    );
    let mut member_stmt = conn.prepare(&member_sql).map_err(|e| e.to_string())?;

    let mut groups = Vec::with_capacity(group_keys.len());
    for key in &group_keys {
        let params: Vec<&dyn rusqlite::ToSql> = key.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        let rows = member_stmt
            .query_map(params.as_slice(), |row| {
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
            })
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
