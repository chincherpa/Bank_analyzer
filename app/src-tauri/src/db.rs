use std::collections::HashMap;
use std::path::Path;
use rusqlite::{Connection, OptionalExtension, Result, params};
use crate::models::{Budget, CategoryRule, MatchRule};
use crate::import::dedup::compute_hash;

pub struct NewTransaction {
    pub account_number: String,
    pub booking_datetime: String,
    pub booking_day: String,
    pub value_date: Option<String>,
    pub amount_cents: i64,
    pub booking_key: Option<String>,
    pub booking_type: Option<String>,
    pub recipient_raw: String,
    pub recipient_iban: Option<String>,
    pub recipient_bic: Option<String>,
    pub creditor_id: Option<String>,
    pub mandate_ref: Option<String>,
    pub mandate_date: Option<String>,
    pub purpose: String,
    pub recipient_clean: Option<String>,
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
    pub direction: String,
    pub dedup_hash: String,
    pub category_source: Option<String>,
    pub source_file: String,
    pub imported_at: String,
    pub note: Option<String>,
}

pub fn open(path: &Path) -> Result<Connection> {
    let existing_database = path.exists();
    let mut conn = Connection::open(path)?;
    if existing_database && needs_migration(&conn)? {
        backup_database(&conn, path, BackupKind::PreMigration)?;
    }
    // Schema + migrations run atomically: a failure halfway through (e.g. while
    // re-hashing thousands of rows) must not leave a half-migrated database.
    // One transaction is also orders of magnitude faster than per-row autocommit.
    let tx = conn.transaction()?;
    tx.execute_batch(include_str!("schema.sql"))?;
    migrate(&tx)?;
    tx.commit()?;
    Ok(conn)
}

// schema.sql only runs CREATE TABLE IF NOT EXISTS, so columns added after a user's
// database file was first created need an explicit ALTER TABLE here.
fn migrate(conn: &Connection) -> Result<()> {
    let has_note: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('transactions') WHERE name = 'note'")?
        .exists([])?;
    if !has_note {
        conn.execute("ALTER TABLE transactions ADD COLUMN note TEXT", [])?;
    }
    migrate_dedup_hashes(conn)?;
    backfill_category_rules_from_transactions(conn)?;
    Ok(())
}

fn needs_migration(conn: &Connection) -> Result<bool> {
    let has_note: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('transactions') WHERE name = 'note'")?
        .exists([])?;
    let has_metadata: bool = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_metadata'")?
        .exists([])?;
    let dedup_hash_version = if has_metadata {
        conn.query_row("SELECT value FROM app_metadata WHERE key = 'dedup_hash_version'", [], |row| row.get::<_, String>(0))
            .optional()?
    } else {
        None
    };
    let has_match_rules: bool = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'match_rules'")?
        .exists([])?;
    let has_budgets: bool = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'budgets'")?
        .exists([])?;
    let has_filter_presets: bool = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'filter_presets'")?
        .exists([])?;
    Ok(!has_note
        || dedup_hash_version.as_deref() != Some("2")
        || !has_match_rules
        || !has_budgets
        || !has_filter_presets)
}

/// Why a backup was taken — encoded as a filename suffix so `list_backups`
/// can label it and import backups can be pruned without touching others.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupKind {
    Manual,
    PreImport,
    PreMigration,
}

impl BackupKind {
    fn suffix(self) -> &'static str {
        match self {
            BackupKind::Manual => "",
            BackupKind::PreImport => "-pre-import",
            BackupKind::PreMigration => "-pre-migration",
        }
    }

    pub fn from_file_suffix(suffix: &str) -> BackupKind {
        if suffix.contains("pre-import") {
            BackupKind::PreImport
        } else if suffix.contains("pre-migration") {
            BackupKind::PreMigration
        } else {
            BackupKind::Manual
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            BackupKind::Manual => "manual",
            BackupKind::PreImport => "pre-import",
            BackupKind::PreMigration => "pre-migration",
        }
    }
}

/// How many automatic pre-import backups to keep; older ones are deleted.
pub const MAX_PRE_IMPORT_BACKUPS: usize = 10;

/// Writes a consistent snapshot of `conn`'s database next to `db_path`.
///
/// Uses `VACUUM INTO` on the live connection instead of copying the file: a
/// plain file copy can capture a torn state if a write lands mid-copy, and it
/// silently misses anything still sitting in a WAL file. Callers that share
/// the connection must hold the AppState mutex for the duration.
pub fn backup_database(conn: &Connection, db_path: &Path, kind: BackupKind) -> Result<std::path::PathBuf> {
    let timestamp = chrono::Utc::now().format(BACKUP_TIMESTAMP_FORMAT);
    let base_name = db_path.file_name().and_then(|name| name.to_str()).unwrap_or("bank_analyzer.sqlite");
    let make_path = |counter: Option<u32>| {
        let collision = counter.map(|c| format!("-{c}")).unwrap_or_default();
        db_path.with_file_name(format!("{}.backup-{}{}{}", base_name, timestamp, collision, kind.suffix()))
    };
    // Second granularity: a second backup within the same second must not
    // silently overwrite the first (VACUUM INTO also refuses existing files).
    let mut backup_path = make_path(None);
    let mut counter = 1;
    while backup_path.exists() {
        backup_path = make_path(Some(counter));
        counter += 1;
    }
    conn.execute("VACUUM INTO ?1", params![backup_path.to_string_lossy()])?;
    Ok(backup_path)
}

/// Deletes the oldest backups of `kind` so that at most `keep` remain.
/// Returns how many files were removed. Errors deleting individual files are
/// ignored — pruning is housekeeping and must never fail an import.
pub fn prune_backups(db_path: &Path, kind: BackupKind, keep: usize) -> usize {
    let (Some(dir), Some(base_name)) = (db_path.parent(), db_path.file_name()) else { return 0 };
    let prefix = format!("{}.backup-", base_name.to_string_lossy());
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut matching: Vec<(chrono::NaiveDateTime, String, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let suffix = name.strip_prefix(&prefix)?;
            if BackupKind::from_file_suffix(suffix) != kind {
                return None;
            }
            let ts = parse_backup_timestamp(suffix)?;
            Some((ts, name, entry.path()))
        })
        .collect();
    if matching.len() <= keep {
        return 0;
    }
    matching.sort();
    let excess = matching.len() - keep;
    matching
        .into_iter()
        .take(excess)
        .filter(|(_, _, path)| std::fs::remove_file(path).is_ok())
        .count()
}

const BACKUP_TIMESTAMP_FORMAT: &str = "%Y%m%d%H%M%S";

/// Parses the part after `.backup-` in a backup filename (`YYYYMMDDHHMMSS`,
/// optionally followed by `-N` for same-second collisions) into its UTC timestamp.
pub fn parse_backup_timestamp(suffix: &str) -> Option<chrono::NaiveDateTime> {
    let digits = suffix.split('-').next()?;
    chrono::NaiveDateTime::parse_from_str(digits, BACKUP_TIMESTAMP_FORMAT).ok()
}

fn migrate_dedup_hashes(conn: &Connection) -> Result<()> {
    let version: Option<String> = conn
        .query_row("SELECT value FROM app_metadata WHERE key = 'dedup_hash_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some("2") {
        return Ok(());
    }

    let mut stmt = conn.prepare(
        "SELECT id, account_number, booking_datetime, amount_cents, recipient_raw, purpose FROM transactions",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
        ))
    })?;
    let transactions = rows.collect::<Result<Vec<_>>>()?;
    drop(stmt);

    for (id, account_number, booking_datetime, amount_cents, recipient_raw, purpose) in transactions {
        let dedup_hash = compute_hash(&account_number, &booking_datetime, amount_cents, &recipient_raw, &purpose);
        conn.execute("UPDATE transactions SET dedup_hash = ?1 WHERE id = ?2", params![dedup_hash, id])?;
    }
    conn.execute(
        "INSERT INTO app_metadata (key, value) VALUES ('dedup_hash_version', '2')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [],
    )?;
    Ok(())
}

// Categories are now resolved live from category_rules by recipient_clean (see
// get_transactions_impl) instead of being read from the per-transaction category_0/1/2
// snapshot. Older rows may carry a category that was saved without "Regel merken"
// checked, so no rule exists for their recipient yet — without this backfill those
// categories would silently disappear the first time this runs. Idempotent: only
// inserts a rule for a recipient_clean that doesn't already have one, using each
// recipient's most recently categorized transaction as the source.
fn backfill_category_rules_from_transactions(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT INTO category_rules (recipient_clean, category_0, category_1, category_2, is_fixed, flow_type)
         SELECT t.recipient_clean, t.category_0, t.category_1, t.category_2, t.is_fixed, t.flow_type
         FROM transactions t
         JOIN (
             SELECT recipient_clean, MAX(id) AS max_id
             FROM transactions
             WHERE recipient_clean IS NOT NULL AND category_0 IS NOT NULL
             GROUP BY recipient_clean
         ) latest ON latest.recipient_clean = t.recipient_clean AND latest.max_id = t.id
         WHERE NOT EXISTS (SELECT 1 FROM category_rules cr WHERE cr.recipient_clean = t.recipient_clean)",
        [],
    )?;
    Ok(())
}

pub fn transaction_count(conn: &Connection) -> Result<i64> {
    conn.query_row("SELECT COUNT(*) FROM transactions", [], |row| row.get(0))
}

pub fn insert_transaction(conn: &Connection, tx: &NewTransaction) -> Result<Option<i64>> {
    let result = conn.execute(
        "INSERT INTO transactions (
            account_number, booking_datetime, booking_day, value_date, amount_cents,
            booking_key, booking_type, recipient_raw, recipient_iban, recipient_bic,
            creditor_id, mandate_ref, mandate_date, purpose, recipient_clean,
            category_0, category_1, category_2, is_fixed, flow_type, direction,
            dedup_hash, category_source, source_file, imported_at, note
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26
        )",
        params![
            tx.account_number, tx.booking_datetime, tx.booking_day, tx.value_date, tx.amount_cents,
            tx.booking_key, tx.booking_type, tx.recipient_raw, tx.recipient_iban, tx.recipient_bic,
            tx.creditor_id, tx.mandate_ref, tx.mandate_date, tx.purpose, tx.recipient_clean,
            tx.category_0, tx.category_1, tx.category_2, tx.is_fixed as i64, tx.flow_type, tx.direction,
            tx.dedup_hash, tx.category_source, tx.source_file, tx.imported_at, tx.note,
        ],
    );
    match result {
        Ok(_) => Ok(Some(conn.last_insert_rowid())),
        Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::ConstraintViolation => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn load_dedup_hashes(conn: &Connection) -> Result<std::collections::HashSet<String>> {
    let mut stmt = conn.prepare("SELECT dedup_hash FROM transactions")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut set = std::collections::HashSet::new();
    for r in rows {
        set.insert(r?);
    }
    Ok(set)
}

pub fn load_aliases(conn: &Connection) -> Result<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT raw_pattern, recipient_clean FROM recipient_aliases")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
    let mut map = HashMap::new();
    for r in rows {
        let (k, v) = r?;
        map.insert(k, v);
    }
    Ok(map)
}

pub fn load_rules(conn: &Connection) -> Result<HashMap<String, CategoryRule>> {
    let mut stmt = conn.prepare(
        "SELECT id, recipient_clean, category_0, category_1, category_2, is_fixed, flow_type FROM category_rules",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(CategoryRule {
            id: row.get(0)?,
            recipient_clean: row.get(1)?,
            category_0: row.get(2)?,
            category_1: row.get(3)?,
            category_2: row.get(4)?,
            is_fixed: row.get::<_, i64>(5)? != 0,
            flow_type: row.get(6)?,
        })
    })?;
    let mut map = HashMap::new();
    for r in rows {
        let rule = r?;
        map.insert(rule.recipient_clean.clone(), rule);
    }
    Ok(map)
}

pub fn upsert_alias(conn: &Connection, raw_pattern: &str, recipient_clean: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO recipient_aliases (raw_pattern, recipient_clean) VALUES (?1, ?2)
         ON CONFLICT(raw_pattern) DO UPDATE SET recipient_clean = excluded.recipient_clean",
        params![raw_pattern, recipient_clean],
    )?;
    Ok(())
}

pub fn count_transactions_by_recipient(conn: &Connection) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT recipient_clean, COUNT(*) FROM transactions WHERE recipient_clean IS NOT NULL GROUP BY recipient_clean",
    )?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
    let mut map = HashMap::new();
    for r in rows {
        let (k, v) = r?;
        map.insert(k, v);
    }
    Ok(map)
}

pub fn delete_rule(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM category_rules WHERE id = ?1", params![id])?;
    Ok(())
}

fn trim_opt(value: &Option<String>) -> Option<String> {
    value.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

pub fn upsert_rule(conn: &Connection, rule: &CategoryRule) -> Result<()> {
    let recipient_clean = rule.recipient_clean.trim();
    let category_0 = rule.category_0.trim();
    let category_1 = trim_opt(&rule.category_1);
    let category_2 = trim_opt(&rule.category_2);
    conn.execute(
        "INSERT INTO category_rules (recipient_clean, category_0, category_1, category_2, is_fixed, flow_type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(recipient_clean) DO UPDATE SET
            category_0 = excluded.category_0,
            category_1 = excluded.category_1,
            category_2 = excluded.category_2,
            is_fixed = excluded.is_fixed,
            flow_type = excluded.flow_type",
        params![recipient_clean, category_0, category_1, category_2, rule.is_fixed as i64, rule.flow_type],
    )?;
    Ok(())
}

const MATCH_RULE_COLUMNS: &str = "id, name, priority, active, recipient_clean, recipient_contains, purpose_contains, iban_equals, booking_type_equals, amount_min_cents, amount_max_cents";

fn map_match_rule(row: &rusqlite::Row) -> Result<MatchRule> {
    Ok(MatchRule {
        id: row.get(0)?,
        name: row.get(1)?,
        priority: row.get(2)?,
        active: row.get::<_, i64>(3)? != 0,
        recipient_clean: row.get(4)?,
        recipient_contains: row.get(5)?,
        purpose_contains: row.get(6)?,
        iban_equals: row.get(7)?,
        booking_type_equals: row.get(8)?,
        amount_min_cents: row.get(9)?,
        amount_max_cents: row.get(10)?,
    })
}

/// Active rules in evaluation order — the first hit wins during matching.
pub fn load_match_rules(conn: &Connection) -> Result<Vec<MatchRule>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {MATCH_RULE_COLUMNS} FROM match_rules WHERE active = 1 ORDER BY priority, id"
    ))?;
    let rows = stmt.query_map([], map_match_rule)?;
    rows.collect()
}

/// Every rule, inactive ones included, for the management UI.
pub fn load_all_match_rules(conn: &Connection) -> Result<Vec<MatchRule>> {
    let mut stmt = conn.prepare(&format!("SELECT {MATCH_RULE_COLUMNS} FROM match_rules ORDER BY priority, id"))?;
    let rows = stmt.query_map([], map_match_rule)?;
    rows.collect()
}

fn invalid(msg: &str) -> rusqlite::Error {
    rusqlite::Error::InvalidParameterName(msg.to_string())
}

/// Inserts (id <= 0) or updates a rule and returns its id. Rejects rules that
/// could never match anything or would match everything.
pub fn upsert_match_rule(conn: &Connection, rule: &MatchRule) -> Result<i64> {
    let recipient_clean = rule.recipient_clean.trim();
    if recipient_clean.is_empty() {
        return Err(invalid("Ziel-Empfaenger darf nicht leer sein"));
    }
    let recipient_contains = trim_opt(&rule.recipient_contains);
    let purpose_contains = trim_opt(&rule.purpose_contains);
    let iban_equals = trim_opt(&rule.iban_equals);
    let booking_type_equals = trim_opt(&rule.booking_type_equals);
    let has_condition = recipient_contains.is_some()
        || purpose_contains.is_some()
        || iban_equals.is_some()
        || booking_type_equals.is_some()
        || rule.amount_min_cents.is_some()
        || rule.amount_max_cents.is_some();
    if !has_condition {
        return Err(invalid("Mindestens eine Bedingung ist noetig"));
    }
    if let (Some(min), Some(max)) = (rule.amount_min_cents, rule.amount_max_cents) {
        if min > max {
            return Err(invalid("Betrag von muss kleiner als Betrag bis sein"));
        }
    }

    let name = rule.name.trim();
    let name = if name.is_empty() { recipient_clean } else { name };
    if rule.id > 0 {
        conn.execute(
            "UPDATE match_rules SET name = ?1, priority = ?2, active = ?3, recipient_clean = ?4,
                recipient_contains = ?5, purpose_contains = ?6, iban_equals = ?7, booking_type_equals = ?8,
                amount_min_cents = ?9, amount_max_cents = ?10
             WHERE id = ?11",
            params![
                name, rule.priority, rule.active as i64, recipient_clean,
                recipient_contains, purpose_contains, iban_equals, booking_type_equals,
                rule.amount_min_cents, rule.amount_max_cents, rule.id
            ],
        )?;
        Ok(rule.id)
    } else {
        conn.execute(
            "INSERT INTO match_rules (name, priority, active, recipient_clean, recipient_contains, purpose_contains,
                iban_equals, booking_type_equals, amount_min_cents, amount_max_cents, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                name, rule.priority, rule.active as i64, recipient_clean,
                recipient_contains, purpose_contains, iban_equals, booking_type_equals,
                rule.amount_min_cents, rule.amount_max_cents, chrono::Utc::now().to_rfc3339()
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_match_rule(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM match_rules WHERE id = ?1", params![id])?;
    Ok(())
}

/// Every budget, inactive ones included, for the management UI.
pub fn load_budgets(conn: &Connection) -> Result<Vec<Budget>> {
    let mut stmt = conn.prepare("SELECT id, category_0, category_1, monthly_cents, active FROM budgets ORDER BY id")?;
    let rows = stmt.query_map([], |row| {
        Ok(Budget {
            id: row.get(0)?,
            category_0: row.get(1)?,
            category_1: row.get(2)?,
            monthly_cents: row.get(3)?,
            active: row.get::<_, i64>(4)? != 0,
        })
    })?;
    rows.collect()
}

/// Inserts (id <= 0) or updates a budget and returns its id.
pub fn upsert_budget(conn: &Connection, budget: &Budget) -> Result<i64> {
    let category_0 = budget.category_0.trim();
    let category_1 = trim_opt(&budget.category_1);
    if category_0.is_empty() {
        return Err(invalid("Kategorie darf nicht leer sein"));
    }
    if budget.monthly_cents <= 0 {
        return Err(invalid("Budget muss groesser als 0 sein"));
    }
    // UNIQUE(category_0, category_1) does not catch duplicates when category_1
    // is NULL (SQLite treats NULLs as distinct), so check with `IS` explicitly.
    let duplicate: bool = conn
        .prepare("SELECT 1 FROM budgets WHERE category_0 = ?1 AND category_1 IS ?2 AND id != ?3")?
        .exists(params![category_0, category_1, budget.id])?;
    if duplicate {
        return Err(invalid("Fuer diese Kategorie existiert bereits ein Budget"));
    }
    if budget.id > 0 {
        conn.execute(
            "UPDATE budgets SET category_0 = ?1, category_1 = ?2, monthly_cents = ?3, active = ?4 WHERE id = ?5",
            params![category_0, category_1, budget.monthly_cents, budget.active as i64, budget.id],
        )?;
        Ok(budget.id)
    } else {
        conn.execute(
            "INSERT INTO budgets (category_0, category_1, monthly_cents, active) VALUES (?1, ?2, ?3, ?4)",
            params![category_0, category_1, budget.monthly_cents, budget.active as i64],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_budget(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM budgets WHERE id = ?1", params![id])?;
    Ok(())
}

/// Generic single-key lookup into `app_metadata` — reusable beyond the
/// balance anchor (e.g. `dedup_hash_version` above uses the same table by hand).
pub fn get_app_metadata(conn: &Connection, key: &str) -> Result<Option<String>> {
    conn.query_row("SELECT value FROM app_metadata WHERE key = ?1", params![key], |row| row.get(0))
        .optional()
}

/// Generic upsert into `app_metadata`, same pattern as `migrate_dedup_hashes`'s
/// `dedup_hash_version` write above.
pub fn set_app_metadata(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO app_metadata (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_backup_timestamp_with_and_without_collision_suffix() {
        let expected = chrono::NaiveDate::from_ymd_opt(2026, 9, 17)
            .unwrap()
            .and_hms_opt(14, 5, 9)
            .unwrap();
        assert_eq!(parse_backup_timestamp("20260917140509"), Some(expected));
        assert_eq!(parse_backup_timestamp("20260917140509-2"), Some(expected));
        assert_eq!(parse_backup_timestamp("garbage"), None);
    }

    fn sample_tx(hash: &str) -> NewTransaction {
        NewTransaction {
            account_number: "1242348989".into(),
            booking_datetime: "2025-04-01T09:00:00".into(),
            booking_day: "2025-04-01".into(),
            value_date: Some("2025-04-01".into()),
            amount_cents: -3942,
            booking_key: Some("20200".into()),
            booking_type: Some("Lastschrift".into()),
            recipient_raw: "STUTTGARTER STRASSENBAHNEN AG".into(),
            recipient_iban: None,
            recipient_bic: None,
            creditor_id: None,
            mandate_ref: None,
            mandate_date: None,
            purpose: "HOKEMA,FLORA".into(),
            recipient_clean: Some("SSB Flora".into()),
            category_0: Some("Kids".into()),
            category_1: Some("\u{d6}PNV".into()),
            category_2: Some("Flora".into()),
            is_fixed: false,
            flow_type: Some("Offline".into()),
            direction: "Ausgabe".into(),
            dedup_hash: hash.into(),
            category_source: Some("rule".into()),
            source_file: "test.csv".into(),
            imported_at: "2026-08-17T00:00:00".into(),
            note: None,
        }
    }

    #[test]
    fn migrate_backfills_category_rules_from_existing_transactions_without_a_rule() {
        let conn = open(Path::new(":memory:")).unwrap();
        insert_transaction(&conn, &sample_tx("hash-backfill")).unwrap();
        // category_rules is still empty here: sample_tx's category was saved directly
        // on the transaction, as if "Regel merken" had never been checked.
        assert!(load_rules(&conn).unwrap().is_empty());

        migrate(&conn).unwrap();

        let rules = load_rules(&conn).unwrap();
        let rule = rules.get("SSB Flora").expect("backfill should create a rule for SSB Flora");
        assert_eq!(rule.category_0, "Kids");
        assert_eq!(rule.category_1.as_deref(), Some("\u{d6}PNV"));
        assert_eq!(rule.flow_type.as_deref(), Some("Offline"));
    }

    #[test]
    fn migrate_does_not_overwrite_an_existing_rule() {
        let conn = open(Path::new(":memory:")).unwrap();
        insert_transaction(&conn, &sample_tx("hash-existing")).unwrap();
        upsert_rule(&conn, &CategoryRule {
            id: 0,
            recipient_clean: "SSB Flora".into(),
            category_0: "ManuallyChosen".into(),
            category_1: None,
            category_2: None,
            is_fixed: true,
            flow_type: None,
        }).unwrap();

        migrate(&conn).unwrap();

        let rules = load_rules(&conn).unwrap();
        assert_eq!(rules.get("SSB Flora").unwrap().category_0, "ManuallyChosen");
    }

    #[test]
    fn open_creates_schema_and_starts_empty() {
        let conn = open(Path::new(":memory:")).unwrap();
        assert_eq!(transaction_count(&conn).unwrap(), 0);
    }

    #[test]
    fn insert_transaction_then_duplicate_is_rejected() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id1 = insert_transaction(&conn, &sample_tx("hash-a")).unwrap();
        assert!(id1.is_some());
        let id2 = insert_transaction(&conn, &sample_tx("hash-a")).unwrap();
        assert_eq!(id2, None);
        assert_eq!(transaction_count(&conn).unwrap(), 1);
    }

    #[test]
    fn load_dedup_hashes_returns_all_existing_hashes() {
        let conn = open(Path::new(":memory:")).unwrap();
        insert_transaction(&conn, &sample_tx("hash-a")).unwrap();
        insert_transaction(&conn, &sample_tx("hash-b")).unwrap();

        let hashes = load_dedup_hashes(&conn).unwrap();
        assert_eq!(hashes.len(), 2);
        assert!(hashes.contains("hash-a"));
        assert!(hashes.contains("hash-b"));
    }

    #[test]
    fn alias_and_rule_roundtrip() {
        let conn = open(Path::new(":memory:")).unwrap();
        upsert_alias(&conn, "aldi gmbh//stuttgart/de", "Aldi").unwrap();
        let rule = CategoryRule {
            id: 0,
            recipient_clean: "Aldi".into(),
            category_0: "Lebenshaltung".into(),
            category_1: Some("Lebensmittel".into()),
            category_2: None,
            is_fixed: false,
            flow_type: Some("Offline".into()),
        };
        upsert_rule(&conn, &rule).unwrap();

        let aliases = load_aliases(&conn).unwrap();
        assert_eq!(aliases.get("aldi gmbh//stuttgart/de"), Some(&"Aldi".to_string()));

        let rules = load_rules(&conn).unwrap();
        assert_eq!(rules.get("Aldi").unwrap().category_0, "Lebenshaltung");
    }

    fn sample_match_rule(name: &str, priority: i64) -> MatchRule {
        MatchRule {
            id: 0,
            name: name.into(),
            priority,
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
    fn match_rule_roundtrip_orders_by_priority() {
        let conn = open(Path::new(":memory:")).unwrap();
        upsert_match_rule(&conn, &sample_match_rule("second", 200)).unwrap();
        upsert_match_rule(&conn, &sample_match_rule("first", 100)).unwrap();

        let rules = load_match_rules(&conn).unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0].name, "first");
        assert_eq!(rules[1].name, "second");
        assert_eq!(rules[0].purpose_contains.as_deref(), Some("REWE"));
        assert!(rules[0].id > 0);
    }

    #[test]
    fn upsert_match_rule_updates_existing_id() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_match_rule(&conn, &sample_match_rule("orig", 100)).unwrap();
        let mut changed = sample_match_rule("renamed", 50);
        changed.id = id;
        upsert_match_rule(&conn, &changed).unwrap();

        let rules = load_match_rules(&conn).unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].id, id);
        assert_eq!(rules[0].name, "renamed");
        assert_eq!(rules[0].priority, 50);
    }

    #[test]
    fn load_match_rules_skips_inactive() {
        let conn = open(Path::new(":memory:")).unwrap();
        let mut inactive = sample_match_rule("off", 100);
        inactive.active = false;
        upsert_match_rule(&conn, &inactive).unwrap();
        upsert_match_rule(&conn, &sample_match_rule("on", 100)).unwrap();

        let active = load_match_rules(&conn).unwrap();
        assert_eq!(active.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), vec!["on"]);
        let all = load_all_match_rules(&conn).unwrap();
        assert_eq!(all.len(), 2);
    }

    #[test]
    fn upsert_match_rule_rejects_rule_without_condition() {
        let conn = open(Path::new(":memory:")).unwrap();
        let mut empty = sample_match_rule("empty", 100);
        empty.recipient_contains = None;
        empty.purpose_contains = None;
        let err = upsert_match_rule(&conn, &empty).unwrap_err();
        assert!(err.to_string().contains("Bedingung"), "{err}");
    }

    #[test]
    fn upsert_match_rule_rejects_empty_target_and_inverted_amount_range() {
        let conn = open(Path::new(":memory:")).unwrap();
        let mut no_target = sample_match_rule("x", 100);
        no_target.recipient_clean = "  ".into();
        assert!(upsert_match_rule(&conn, &no_target).is_err());

        let mut inverted = sample_match_rule("y", 100);
        inverted.amount_min_cents = Some(100);
        inverted.amount_max_cents = Some(-100);
        assert!(upsert_match_rule(&conn, &inverted).is_err());
    }

    #[test]
    fn delete_match_rule_removes_row() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_match_rule(&conn, &sample_match_rule("gone", 100)).unwrap();
        delete_match_rule(&conn, id).unwrap();
        assert!(load_all_match_rules(&conn).unwrap().is_empty());
    }

    #[test]
    fn needs_migration_when_match_rules_table_is_missing() {
        let conn = open(Path::new(":memory:")).unwrap();
        assert!(!needs_migration(&conn).unwrap());
        conn.execute("DROP TABLE match_rules", []).unwrap();
        assert!(needs_migration(&conn).unwrap());
    }

    #[test]
    fn needs_migration_when_budgets_table_is_missing() {
        let conn = open(Path::new(":memory:")).unwrap();
        assert!(!needs_migration(&conn).unwrap());
        conn.execute("DROP TABLE budgets", []).unwrap();
        assert!(needs_migration(&conn).unwrap());
    }

    fn sample_budget(category_0: &str, category_1: Option<&str>, monthly_cents: i64) -> Budget {
        Budget {
            id: 0,
            category_0: category_0.into(),
            category_1: category_1.map(str::to_string),
            monthly_cents,
            active: true,
        }
    }

    #[test]
    fn budget_roundtrip_insert_and_load() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_budget(&conn, &sample_budget("Lebenshaltung", Some("Lebensmittel"), 40000)).unwrap();
        assert!(id > 0);

        let budgets = load_budgets(&conn).unwrap();
        assert_eq!(budgets.len(), 1);
        assert_eq!(budgets[0].id, id);
        assert_eq!(budgets[0].category_0, "Lebenshaltung");
        assert_eq!(budgets[0].category_1.as_deref(), Some("Lebensmittel"));
        assert_eq!(budgets[0].monthly_cents, 40000);
        assert!(budgets[0].active);
    }

    #[test]
    fn upsert_budget_updates_existing_id() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_budget(&conn, &sample_budget("Wohnen", None, 90000)).unwrap();
        let mut changed = sample_budget("Wohnen", None, 95000);
        changed.id = id;
        changed.active = false;
        upsert_budget(&conn, &changed).unwrap();

        let budgets = load_budgets(&conn).unwrap();
        assert_eq!(budgets.len(), 1);
        assert_eq!(budgets[0].id, id);
        assert_eq!(budgets[0].monthly_cents, 95000);
        assert!(!budgets[0].active);
    }

    #[test]
    fn load_budgets_includes_inactive() {
        let conn = open(Path::new(":memory:")).unwrap();
        let mut inactive = sample_budget("Freizeit", None, 5000);
        inactive.active = false;
        upsert_budget(&conn, &inactive).unwrap();
        upsert_budget(&conn, &sample_budget("Wohnen", None, 90000)).unwrap();

        let budgets = load_budgets(&conn).unwrap();
        assert_eq!(budgets.len(), 2);
    }

    #[test]
    fn delete_budget_removes_row() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_budget(&conn, &sample_budget("Wohnen", None, 90000)).unwrap();
        delete_budget(&conn, id).unwrap();
        assert!(load_budgets(&conn).unwrap().is_empty());
    }

    #[test]
    fn upsert_budget_rejects_duplicate_top_level_budget() {
        let conn = open(Path::new(":memory:")).unwrap();
        upsert_budget(&conn, &sample_budget("Wohnen", None, 90000)).unwrap();
        let err = upsert_budget(&conn, &sample_budget("Wohnen", None, 50000)).unwrap_err();
        assert!(err.to_string().contains("existiert bereits"), "{err}");
        // A sub-category budget under the same top-level category is fine.
        upsert_budget(&conn, &sample_budget("Wohnen", Some("Strom"), 5000)).unwrap();
        assert_eq!(load_budgets(&conn).unwrap().len(), 2);
    }

    #[test]
    fn upsert_budget_allows_updating_itself_and_rejects_non_positive_amounts() {
        let conn = open(Path::new(":memory:")).unwrap();
        let id = upsert_budget(&conn, &sample_budget("Wohnen", None, 90000)).unwrap();
        let mut same = sample_budget("Wohnen", None, 80000);
        same.id = id;
        upsert_budget(&conn, &same).unwrap();
        assert!(upsert_budget(&conn, &sample_budget("Freizeit", None, 0)).is_err());
    }

    fn temp_db_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bank_analyzer_test_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn backup_database_writes_a_readable_snapshot() {
        let dir = temp_db_dir("snapshot");
        let db_path = dir.join("bank_analyzer.sqlite");
        let conn = open(&db_path).unwrap();
        insert_transaction(&conn, &sample_tx("hash-snap")).unwrap();

        let backup = backup_database(&conn, &db_path, BackupKind::PreImport).unwrap();
        assert!(backup.to_string_lossy().ends_with("-pre-import"));
        let restored = Connection::open(&backup).unwrap();
        assert_eq!(transaction_count(&restored).unwrap(), 1);

        // Same second: must not collide with the first file.
        let second = backup_database(&conn, &db_path, BackupKind::PreImport).unwrap();
        assert_ne!(backup, second);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_backups_keeps_newest_of_one_kind_only() {
        let dir = temp_db_dir("prune");
        let db_path = dir.join("bank_analyzer.sqlite");
        for i in 0..5 {
            std::fs::write(dir.join(format!("bank_analyzer.sqlite.backup-2026010112000{i}-pre-import")), b"x").unwrap();
        }
        std::fs::write(dir.join("bank_analyzer.sqlite.backup-20250101120000"), b"manual").unwrap();

        let removed = prune_backups(&db_path, BackupKind::PreImport, 2);
        assert_eq!(removed, 3);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        left.sort();
        assert_eq!(
            left,
            vec![
                "bank_analyzer.sqlite.backup-20250101120000",
                "bank_analyzer.sqlite.backup-20260101120003-pre-import",
                "bank_analyzer.sqlite.backup-20260101120004-pre-import",
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_kind_roundtrips_through_filename_suffix() {
        assert_eq!(BackupKind::from_file_suffix("20260101120000"), BackupKind::Manual);
        assert_eq!(BackupKind::from_file_suffix("20260101120000-2-pre-import"), BackupKind::PreImport);
        assert_eq!(BackupKind::from_file_suffix("20260101120000-pre-migration"), BackupKind::PreMigration);
        assert!(parse_backup_timestamp("20260101120000-2-pre-import").is_some());
    }

    #[test]
    fn needs_migration_when_filter_presets_table_is_missing() {
        let conn = open(Path::new(":memory:")).unwrap();
        conn.execute("DROP TABLE filter_presets", []).unwrap();
        assert!(needs_migration(&conn).unwrap());
    }

    #[test]
    fn get_app_metadata_returns_none_for_unknown_key() {
        let conn = open(Path::new(":memory:")).unwrap();
        assert_eq!(get_app_metadata(&conn, "nope").unwrap(), None);
    }

    #[test]
    fn set_app_metadata_then_get_roundtrips() {
        let conn = open(Path::new(":memory:")).unwrap();
        set_app_metadata(&conn, "balance_anchor", "{\"day\":\"2026-01-01\",\"cents\":100}").unwrap();
        assert_eq!(
            get_app_metadata(&conn, "balance_anchor").unwrap(),
            Some("{\"day\":\"2026-01-01\",\"cents\":100}".to_string())
        );
    }

    #[test]
    fn set_app_metadata_overwrites_existing_value() {
        let conn = open(Path::new(":memory:")).unwrap();
        set_app_metadata(&conn, "k", "first").unwrap();
        set_app_metadata(&conn, "k", "second").unwrap();
        assert_eq!(get_app_metadata(&conn, "k").unwrap(), Some("second".to_string()));
    }
}
