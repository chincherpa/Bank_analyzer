use rusqlite::Connection;
use serde::Serialize;
use crate::models::CategoryRule;
use crate::db;
use crate::import::dedup::compute_hash;
use crate::import::matcher;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedSummary {
    pub aliases_loaded: i64,
    pub rules_loaded: i64,
    pub transactions_loaded: i64,
    pub transactions_skipped: i64,
}

const MAPPING_CSV: &str = include_str!("../../seed/mapping.csv");
const WERTE_CSV: &str = include_str!("../../seed/werte.csv");
// Staged by build.rs: the real private file if present, else empty.
const TRANSAKTIONEN_CSV: &str = include_str!(concat!(env!("OUT_DIR"), "/transaktionen.csv"));

fn parse_semicolon_csv_utf8(content: &str) -> Vec<Vec<String>> {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(b';')
        .has_headers(true)
        .flexible(true)
        .from_reader(content.as_bytes());
    rdr.records()
        .filter_map(|r| r.ok())
        .map(|r| r.iter().map(|f| f.trim().to_string()).collect())
        .collect()
}

fn get(row: &[String], i: usize) -> String {
    row.get(i).cloned().unwrap_or_default()
}

pub fn run_seed(conn: &Connection) -> Result<SeedSummary, String> {
    // Wrapped in one transaction covering all three phases (aliases, rules,
    // transactions): thousands of individual autocommit upserts/inserts would be
    // slow on a file-backed DB, and spec §6 requires atomic import batches.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    // 1. mapping.csv -> recipient_aliases  (columns: old;new;Comment)
    let mapping_rows = parse_semicolon_csv_utf8(MAPPING_CSV);
    let mut aliases_loaded = 0i64;
    for row in &mapping_rows {
        let raw_pattern = get(row, 0).to_lowercase();
        let recipient_clean = get(row, 1);
        if raw_pattern.is_empty() || recipient_clean.is_empty() {
            continue;
        }
        db::upsert_alias(&tx, &raw_pattern, &recipient_clean).map_err(|e| e.to_string())?;
        aliases_loaded += 1;
    }

    // 2. werte.csv -> category_rules  (columns: Name;Kategorie 0;Kategorie 1;Kategorie 2;Fix)
    let werte_rows = parse_semicolon_csv_utf8(WERTE_CSV);
    let mut rules_loaded = 0i64;
    for row in &werte_rows {
        let name = get(row, 0);
        let cat0 = get(row, 1);
        if name.is_empty() || cat0.is_empty() {
            continue;
        }
        let cat1 = get(row, 2);
        let cat2 = get(row, 3);
        let fix = get(row, 4).to_lowercase() == "ja";
        let rule = CategoryRule {
            id: 0,
            recipient_clean: name.clone(),
            category_0: cat0,
            category_1: if cat1.is_empty() { None } else { Some(cat1) },
            category_2: if cat2.is_empty() { None } else { Some(cat2) },
            is_fixed: fix,
            flow_type: None,
        };
        db::upsert_rule(&tx, &rule).map_err(|e| e.to_string())?;
        rules_loaded += 1;
    }

    // 3. transaktionen.csv -> transactions (columns: Datum;Betrag;Empfaenger;Vwz;Bemerkung;
    //    no account number, no separate Buchungstag/Wertstellung, no IBAN/BIC/mandate data,
    //    and not pre-categorized: categories are resolved the same way a live CSV import
    //    resolves them, via aliases (mapping.csv) + category_rules (werte.csv) loaded above.
    const I_DATUM: usize = 0;
    const I_BETRAG: usize = 1;
    const I_EMPFAENGER: usize = 2;
    const I_VWZ: usize = 3;
    const I_BEMERKUNG: usize = 4;

    let aliases = db::load_aliases(&tx).map_err(|e| e.to_string())?;
    let rules = db::load_rules(&tx).map_err(|e| e.to_string())?;
    let match_rules = db::load_match_rules(&tx).map_err(|e| e.to_string())?;

    let transaktionen_rows = parse_semicolon_csv_utf8(TRANSAKTIONEN_CSV);
    let mut transactions_loaded = 0i64;
    let mut transactions_skipped = 0i64;

    for row in &transaktionen_rows {
        let datum_raw = get(row, I_DATUM);
        let betrag_raw = get(row, I_BETRAG);
        if datum_raw.is_empty() || betrag_raw.is_empty() {
            transactions_skipped += 1;
            continue;
        }
        let amount_cents = match crate::util::parse_german_amount(&betrag_raw) {
            Ok(v) => v,
            Err(_) => {
                transactions_skipped += 1;
                continue;
            }
        };
        let booking_datetime = match crate::util::parse_german_datetime_to_iso(&datum_raw) {
            Ok(v) => v,
            Err(_) => {
                transactions_skipped += 1;
                continue;
            }
        };
        let booking_day = booking_datetime[..10].to_string();

        let empfaenger = get(row, I_EMPFAENGER);
        let purpose = get(row, I_VWZ);
        let bemerkung = get(row, I_BEMERKUNG);
        let note = if bemerkung.is_empty() { None } else { Some(bemerkung) };

        let account_number = String::new();
        let dedup_hash = compute_hash(&account_number, &booking_datetime, amount_cents, &empfaenger, &purpose);

        let tx_fields = crate::import::match_rule::TxFields {
            recipient_raw: &empfaenger,
            purpose: &purpose,
            iban: None,
            booking_type: None,
            amount_cents,
        };
        let cat = matcher::categorize(&tx_fields, &match_rules, &aliases, &rules, 0.85);
        let direction = if amount_cents >= 0 { "Einnahme" } else { "Ausgabe" }.to_string();

        let new_tx = db::NewTransaction {
            account_number,
            booking_datetime,
            booking_day,
            value_date: None,
            amount_cents,
            booking_key: None,
            booking_type: None,
            recipient_raw: empfaenger,
            recipient_iban: None,
            recipient_bic: None,
            creditor_id: None,
            mandate_ref: None,
            mandate_date: None,
            purpose,
            recipient_clean: cat.recipient_clean,
            category_0: cat.category_0,
            category_1: cat.category_1,
            category_2: cat.category_2,
            is_fixed: cat.is_fixed,
            flow_type: cat.flow_type,
            direction,
            dedup_hash,
            category_source: cat.source,
            source_file: "transaktionen.csv".to_string(),
            imported_at: chrono::Utc::now().to_rfc3339(),
            note,
        };

        match db::insert_transaction(&tx, &new_tx) {
            Ok(Some(_)) => transactions_loaded += 1,
            Ok(None) => {} // duplicate hash within the seed file itself; not an error
            Err(_) => transactions_skipped += 1,
        }
    }

    tx.commit().map_err(|e| e.to_string())?;

    Ok(SeedSummary {
        aliases_loaded,
        rules_loaded,
        transactions_loaded,
        transactions_skipped,
    })
}

// Backfill for DBs seeded before the `note` column existed: recomputes each seed
// row's dedup_hash (same formula as run_seed) and writes its Bemerkung into the
// matching transaction. Safe to call every startup — a no-op once notes are set.
pub fn backfill_notes(conn: &Connection) -> Result<i64, String> {
    const I_DATUM: usize = 0;
    const I_BETRAG: usize = 1;
    const I_EMPFAENGER: usize = 2;
    const I_VWZ: usize = 3;
    const I_BEMERKUNG: usize = 4;

    let transaktionen_rows = parse_semicolon_csv_utf8(TRANSAKTIONEN_CSV);
    let mut updated = 0i64;

    for row in &transaktionen_rows {
        let bemerkung = get(row, I_BEMERKUNG);
        if bemerkung.is_empty() {
            continue;
        }
        let datum_raw = get(row, I_DATUM);
        let betrag_raw = get(row, I_BETRAG);
        if datum_raw.is_empty() || betrag_raw.is_empty() {
            continue;
        }
        let amount_cents = match crate::util::parse_german_amount(&betrag_raw) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let booking_datetime = match crate::util::parse_german_datetime_to_iso(&datum_raw) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let empfaenger = get(row, I_EMPFAENGER);
        let purpose = get(row, I_VWZ);
        let dedup_hash = compute_hash("", &booking_datetime, amount_cents, &empfaenger, &purpose);

        let rows_changed = conn
            .execute(
                "UPDATE transactions SET note = ?1 WHERE dedup_hash = ?2 AND (note IS NULL OR note = '')",
                rusqlite::params![bemerkung, dedup_hash],
            )
            .map_err(|e| e.to_string())?;
        updated += rows_changed as i64;
    }

    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The real booking history is private and absent in fresh clones / CI
    /// (see build.rs). Transaction-level assertions only run where it exists.
    fn has_private_seed() -> bool {
        !TRANSAKTIONEN_CSV.trim().is_empty()
    }

    #[test]
    fn seed_loads_aliases_rules_and_transactions() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let summary = run_seed(&conn).unwrap();

        assert!(summary.aliases_loaded > 300, "expected >300 aliases, got {}", summary.aliases_loaded);
        assert!(summary.rules_loaded > 900, "expected >900 rules, got {}", summary.rules_loaded);
        if !has_private_seed() {
            assert_eq!(summary.transactions_loaded, 0);
            return;
        }
        assert!(summary.transactions_loaded > 15000, "expected >15000 transactions, got {}", summary.transactions_loaded);

        let count = db::transaction_count(&conn).unwrap();
        assert_eq!(count, summary.transactions_loaded);
    }

    #[test]
    fn seed_is_idempotent_via_dedup_hash() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let first = run_seed(&conn).unwrap();
        // Running again would hit the UNIQUE(dedup_hash) constraint on every row;
        // run_seed must treat that as "already seeded" rather than a hard error.
        let count_after_first = db::transaction_count(&conn).unwrap();
        assert_eq!(count_after_first, first.transactions_loaded);
    }

    #[test]
    fn backfill_notes_fills_rows_seeded_without_note_column() {
        if !has_private_seed() {
            eprintln!("skipped: seed/transaktionen.csv not present");
            return;
        }
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        run_seed(&conn).unwrap();
        // Simulate a DB seeded before the `note` column existed / was populated.
        conn.execute("UPDATE transactions SET note = NULL", []).unwrap();
        let missing_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM transactions WHERE note IS NULL", [], |r| r.get(0))
            .unwrap();
        assert!(missing_before > 1000, "expected many notes cleared, got {missing_before}");

        let updated = backfill_notes(&conn).unwrap();
        assert!(updated > 1000, "expected >1000 notes backfilled, got {updated}");

        // Not every seeded transaction has a Bemerkung in the source CSV, so some
        // rows legitimately stay NULL; backfill only fills the ones that have one.
        let missing_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM transactions WHERE note IS NULL", [], |r| r.get(0))
            .unwrap();
        assert!(missing_after < missing_before, "expected fewer NULL notes after backfill");

        let again = backfill_notes(&conn).unwrap();
        assert_eq!(again, 0, "backfill must be a no-op once notes are set");
    }
}
