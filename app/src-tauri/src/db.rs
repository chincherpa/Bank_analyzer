use std::collections::HashMap;
use std::path::Path;
use rusqlite::{Connection, OptionalExtension, Result, params};
use crate::models::CategoryRule;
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
    let conn = Connection::open(path)?;
    if existing_database && needs_migration(&conn)? {
        backup_database(path)?;
    }
    conn.execute_batch(include_str!("schema.sql"))?;
    migrate(&conn)?;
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
    Ok(!has_note || dedup_hash_version.as_deref() != Some("2"))
}

fn backup_database(path: &Path) -> Result<()> {
    let timestamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    let backup_path = path.with_file_name(format!(
        "{}.backup-{}",
        path.file_name().and_then(|name| name.to_str()).unwrap_or("bank_analyzer.sqlite"),
        timestamp
    ));
    std::fs::copy(path, backup_path).map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
