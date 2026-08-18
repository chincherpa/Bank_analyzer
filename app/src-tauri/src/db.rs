use std::collections::HashMap;
use std::path::Path;
use rusqlite::{Connection, Result, params};
use crate::models::CategoryRule;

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
    let conn = Connection::open(path)?;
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

pub fn upsert_rule(conn: &Connection, rule: &CategoryRule) -> Result<()> {
    conn.execute(
        "INSERT INTO category_rules (recipient_clean, category_0, category_1, category_2, is_fixed, flow_type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(recipient_clean) DO UPDATE SET
            category_0 = excluded.category_0,
            category_1 = excluded.category_1,
            category_2 = excluded.category_2,
            is_fixed = excluded.is_fixed,
            flow_type = excluded.flow_type",
        params![rule.recipient_clean, rule.category_0, rule.category_1, rule.category_2, rule.is_fixed as i64, rule.flow_type],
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
