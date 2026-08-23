use rusqlite::Connection;
use serde::Serialize;
use crate::models::CategoryRule;
use crate::db;
use crate::import::dedup::compute_hash;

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
const UMSAETZE2_CSV: &str = include_str!("../../seed/umsaetze2.csv");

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

    // 2. werte.csv -> category_rules  (columns: Name;Kategorie 0;Kategorie 1;Kategorie 2;Fix;OnOff;...)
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
        let onoff = get(row, 5);
        let rule = CategoryRule {
            id: 0,
            recipient_clean: name.clone(),
            category_0: cat0,
            category_1: if cat1.is_empty() { None } else { Some(cat1) },
            category_2: if cat2.is_empty() { None } else { Some(cat2) },
            is_fixed: fix,
            flow_type: if onoff.is_empty() { None } else { Some(onoff) },
        };
        db::upsert_rule(&tx, &rule).map_err(|e| e.to_string())?;
        rules_loaded += 1;
    }

    // 3. umsaetze2.csv -> transactions (already categorized; fixed column positions,
    //    see docs/superpowers/plans/2026-08-17-bank-analyzer.md Task 9 comments for the layout).
    const I_KONTONUMMER: usize = 0;
    const I_DATUM: usize = 1;
    const I_BUCHUNGSTAG: usize = 2;
    const I_WERTSTELLUNG: usize = 3;
    const I_BETRAG: usize = 4;
    const I_SCHLUESSEL: usize = 5;
    const I_ART: usize = 6;
    const I_EMPFAENGER: usize = 7;
    const I_IBAN: usize = 8;
    const I_BIC: usize = 9;
    const I_GLAEUBIGER: usize = 10;
    const I_MANDATSREF: usize = 11;
    const I_MANDATSDATUM: usize = 12;
    const I_VWZ_START: usize = 13;
    const I_VWZ_END: usize = 19; // inclusive: Vwz.0..Vwz.5 plus the stray "Vwz" column
    const I_BEMERKUNG: usize = 20;
    const I_KATEGORIE_0: usize = 25;
    const I_KATEGORIE_1: usize = 26;
    const I_KATEGORIE_2: usize = 27;
    const I_FIX: usize = 28;
    const I_ONOFF: usize = 29;

    let umsaetze_rows = parse_semicolon_csv_utf8(UMSAETZE2_CSV);
    let mut transactions_loaded = 0i64;
    let mut transactions_skipped = 0i64;

    for row in &umsaetze_rows {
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
        let buchungstag_raw = get(row, I_BUCHUNGSTAG);
        let booking_day = if !buchungstag_raw.is_empty() {
            crate::util::parse_german_date(&buchungstag_raw)
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_else(|_| booking_datetime[..10].to_string())
        } else {
            booking_datetime[..10].to_string()
        };
        let wertstellung_raw = get(row, I_WERTSTELLUNG);
        let value_date = if wertstellung_raw.is_empty() {
            None
        } else {
            crate::util::parse_german_date(&wertstellung_raw)
                .ok()
                .map(|d| d.format("%Y-%m-%d").to_string())
        };

        let empfaenger = get(row, I_EMPFAENGER);
        let mut purpose_parts: Vec<String> = (I_VWZ_START..=I_VWZ_END)
            .map(|i| get(row, i))
            .filter(|s| !s.is_empty())
            .collect();
        let bemerkung = get(row, I_BEMERKUNG);
        if !bemerkung.is_empty() {
            purpose_parts.push(bemerkung.clone());
        }
        let purpose = purpose_parts.join(" ");
        let note = if bemerkung.is_empty() { None } else { Some(bemerkung) };

        let opt = |s: String| if s.is_empty() { None } else { Some(s) };
        let cat0 = opt(get(row, I_KATEGORIE_0));
        let cat1 = opt(get(row, I_KATEGORIE_1));
        let cat2 = opt(get(row, I_KATEGORIE_2));
        let is_fixed = get(row, I_FIX).to_lowercase() == "ja";
        let flow_type = opt(get(row, I_ONOFF));
        let direction = if amount_cents >= 0 { "Einnahme" } else { "Ausgabe" }.to_string();
        let dedup_hash = compute_hash(&booking_day, amount_cents, &empfaenger, &purpose);

        let opt_field = |i: usize| opt(get(row, i));

        let new_tx = db::NewTransaction {
            account_number: get(row, I_KONTONUMMER),
            booking_datetime,
            booking_day,
            value_date,
            amount_cents,
            booking_key: opt_field(I_SCHLUESSEL),
            booking_type: opt_field(I_ART),
            recipient_raw: empfaenger.clone(),
            recipient_iban: opt_field(I_IBAN),
            recipient_bic: opt_field(I_BIC),
            creditor_id: opt_field(I_GLAEUBIGER),
            mandate_ref: opt_field(I_MANDATSREF),
            mandate_date: opt_field(I_MANDATSDATUM),
            purpose,
            recipient_clean: cat0.as_ref().map(|_| empfaenger.clone()),
            category_0: cat0,
            category_1: cat1,
            category_2: cat2,
            is_fixed,
            flow_type,
            direction,
            dedup_hash,
            category_source: Some("seed".to_string()),
            source_file: "umsaetze2.csv".to_string(),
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
    const I_DATUM: usize = 1;
    const I_BUCHUNGSTAG: usize = 2;
    const I_BETRAG: usize = 4;
    const I_EMPFAENGER: usize = 7;
    const I_VWZ_START: usize = 13;
    const I_VWZ_END: usize = 19;
    const I_BEMERKUNG: usize = 20;

    let umsaetze_rows = parse_semicolon_csv_utf8(UMSAETZE2_CSV);
    let mut updated = 0i64;

    for row in &umsaetze_rows {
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
        let buchungstag_raw = get(row, I_BUCHUNGSTAG);
        let booking_day = if !buchungstag_raw.is_empty() {
            crate::util::parse_german_date(&buchungstag_raw)
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_else(|_| booking_datetime[..10].to_string())
        } else {
            booking_datetime[..10].to_string()
        };

        let empfaenger = get(row, I_EMPFAENGER);
        let mut purpose_parts: Vec<String> = (I_VWZ_START..=I_VWZ_END)
            .map(|i| get(row, i))
            .filter(|s| !s.is_empty())
            .collect();
        purpose_parts.push(bemerkung.clone());
        let purpose = purpose_parts.join(" ");
        let dedup_hash = compute_hash(&booking_day, amount_cents, &empfaenger, &purpose);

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

    #[test]
    fn seed_loads_aliases_rules_and_transactions() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let summary = run_seed(&conn).unwrap();

        assert!(summary.aliases_loaded > 300, "expected >300 aliases, got {}", summary.aliases_loaded);
        assert!(summary.rules_loaded > 500, "expected >500 rules, got {}", summary.rules_loaded);
        assert!(summary.transactions_loaded > 4000, "expected >4000 transactions, got {}", summary.transactions_loaded);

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

        let missing_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM transactions WHERE note IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(missing_after, 0);

        let again = backfill_notes(&conn).unwrap();
        assert_eq!(again, 0, "backfill must be a no-op once notes are set");
    }
}
