use std::path::Path;
use crate::util::{parse_german_amount, parse_german_date, parse_german_datetime_to_iso, ParseError};
use crate::import::dedup::compute_hash;

#[derive(Debug)]
pub struct ParsedRow {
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
    pub dedup_hash: String,
}

impl ParsedRow {
    /// The fields match rules can inspect.
    pub fn match_fields(&self) -> crate::import::match_rule::TxFields<'_> {
        crate::import::match_rule::TxFields {
            recipient_raw: &self.recipient_raw,
            purpose: &self.purpose,
            iban: self.recipient_iban.as_deref(),
            booking_type: self.booking_type.as_deref(),
            amount_cents: self.amount_cents,
        }
    }
}

#[derive(Debug)]
pub struct ParseOutcome {
    pub rows: Vec<ParsedRow>,
    pub skipped: Vec<(usize, String)>,
}

/// Rows with this recipient name are dropped silently on import.
const IGNORED_RECIPIENT: &str = "Kartenzahlung/-en";

pub fn parse_raw_export(path: &Path) -> Result<ParseOutcome, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Datei konnte nicht gelesen werden: {e}"))?;
    let (decoded, _, _) = encoding_rs::WINDOWS_1252.decode(&bytes);

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(b';')
        .has_headers(false)
        .flexible(true)
        .from_reader(decoded.as_bytes());

    let mut records = rdr.records();
    let header = match records.next() {
        Some(Ok(r)) => r,
        _ => return Err("Datei ist leer oder hat keine Kopfzeile".to_string()),
    };
    let headers: Vec<String> = header.iter().map(|s| s.trim().to_string()).collect();
    let idx = |name: &str| headers.iter().position(|h| h == name);

    for required_header in [
        "Kontonummer",
        "Datum/Zeit",
        "Buchungstag",
        "Wertstellung",
        "Soll/Haben",
        "Buchungsschl\u{fc}ssel",
        "Buchungsart",
        "Empf\u{e4}nger/Auftraggeber Name",
        "Empf\u{e4}nger/Auftraggeber IBAN",
        "Empf\u{e4}nger/Auftraggeber BIC",
        "Glaeubiger-ID",
        "Mandatsreferenz",
        "Mandatsdatum",
    ] {
        let occurrences = headers.iter().filter(|header| header.as_str() == required_header).count();
        match occurrences {
            1 => {}
            0 => return Err(format!("CSV-Pflichtspalte fehlt: {required_header}")),
            _ => return Err(format!("CSV-Pflichtspalte ist mehrfach vorhanden: {required_header}")),
        }
    }

    let i_kontonummer = idx("Kontonummer").unwrap_or(0);
    let i_datum = idx("Datum/Zeit").unwrap_or(1);
    let i_buchungstag = idx("Buchungstag").unwrap_or(2);
    let i_wertstellung = idx("Wertstellung").unwrap_or(3);
    let i_betrag = idx("Soll/Haben").unwrap_or(4);
    let i_schluessel = idx("Buchungsschl\u{fc}ssel").unwrap_or(5);
    let i_art = idx("Buchungsart").unwrap_or(6);
    let i_empfaenger = idx("Empf\u{e4}nger/Auftraggeber Name").unwrap_or(7);
    let i_iban = idx("Empf\u{e4}nger/Auftraggeber IBAN").unwrap_or(8);
    let i_bic = idx("Empf\u{e4}nger/Auftraggeber BIC").unwrap_or(9);
    let i_glaeubiger = idx("Glaeubiger-ID").unwrap_or(10);
    let i_mandatsref = idx("Mandatsreferenz").unwrap_or(11);
    let i_mandatsdatum = idx("Mandatsdatum").unwrap_or(12);
    let vwz_indices: Vec<usize> = headers
        .iter()
        .enumerate()
        .filter(|(_, h)| h.starts_with("Vwz"))
        .map(|(i, _)| i)
        .collect();
    if vwz_indices.is_empty() {
        return Err("CSV-Pflichtspalte fehlt: Vwz.*".to_string());
    }
    let end_to_end_count = headers
        .iter()
        .filter(|header| header.as_str() == "End-to-End-Identifikation")
        .count();
    match end_to_end_count {
        1 => {}
        0 => return Err("CSV-Pflichtspalte fehlt: End-to-End-Identifikation".to_string()),
        _ => return Err("CSV-Pflichtspalte ist mehrfach vorhanden: End-to-End-Identifikation".to_string()),
    }

    let get = |rec: &csv::StringRecord, i: usize| -> String {
        rec.get(i).unwrap_or("").trim().to_string()
    };
    let opt = |s: String| if s.is_empty() { None } else { Some(s) };

    let mut rows = Vec::new();
    let mut skipped = Vec::new();

    for (offset, result) in records.enumerate() {
        let line_no = offset + 2;
        let rec = match result {
            Ok(r) => r,
            Err(e) => {
                skipped.push((line_no, format!("CSV-Fehler: {e}")));
                continue;
            }
        };

        let account_number = get(&rec, i_kontonummer);
        let datum_raw = get(&rec, i_datum);
        let buchungstag_raw = get(&rec, i_buchungstag);
        let betrag_raw = get(&rec, i_betrag);
        let empfaenger = get(&rec, i_empfaenger);

        if empfaenger == IGNORED_RECIPIENT {
            continue;
        }

        if datum_raw.is_empty() || betrag_raw.is_empty() {
            skipped.push((line_no, "Datum oder Betrag fehlt".to_string()));
            continue;
        }

        let amount_cents = match parse_german_amount(&betrag_raw) {
            Ok(v) => v,
            Err(ParseError(msg)) => {
                skipped.push((line_no, msg));
                continue;
            }
        };

        let booking_datetime = match parse_german_datetime_to_iso(&datum_raw) {
            Ok(v) => v,
            Err(ParseError(msg)) => {
                skipped.push((line_no, msg));
                continue;
            }
        };

        let booking_day = if !buchungstag_raw.is_empty() {
            match parse_german_date(&buchungstag_raw) {
                Ok(d) => d.format("%Y-%m-%d").to_string(),
                Err(_) => booking_datetime[..10].to_string(),
            }
        } else {
            booking_datetime[..10].to_string()
        };

        let wertstellung_raw = get(&rec, i_wertstellung);
        let value_date = if wertstellung_raw.is_empty() {
            None
        } else {
            parse_german_date(&wertstellung_raw)
                .ok()
                .map(|d| d.format("%Y-%m-%d").to_string())
        };

        let purpose_parts: Vec<String> = vwz_indices
            .iter()
            .map(|&i| get(&rec, i))
            .filter(|s| !s.is_empty())
            .collect();
        let purpose = purpose_parts.join(" ");

        let dedup_hash = compute_hash(&account_number, &booking_datetime, amount_cents, &empfaenger, &purpose);

        rows.push(ParsedRow {
            account_number,
            booking_datetime,
            booking_day,
            value_date,
            amount_cents,
            booking_key: opt(get(&rec, i_schluessel)),
            booking_type: opt(get(&rec, i_art)),
            recipient_raw: empfaenger,
            recipient_iban: opt(get(&rec, i_iban)),
            recipient_bic: opt(get(&rec, i_bic)),
            creditor_id: opt(get(&rec, i_glaeubiger)),
            mandate_ref: opt(get(&rec, i_mandatsref)),
            mandate_date: opt(get(&rec, i_mandatsdatum)),
            purpose,
            dedup_hash,
        });
    }

    Ok(ParseOutcome { rows, skipped })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Writes a Windows-1252 encoded fixture file so the test doesn't depend
    /// on the source file's own encoding (git/editors can mangle raw bytes).
    fn write_fixture(dir: &std::path::Path) -> std::path::PathBuf {
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0;Vwz.1;Vwz.2;Vwz.3;Vwz.4;Vwz.5;Vwz.6;Vwz.7;Vwz.8;Vwz.9;Vwz.10;Vwz.11;Vwz.12;Vwz.13;Vwz.14;Vwz.15;Vwz.16;Vwz.17;End-to-End-Identifikation\r\n";
        let row1 = "1242348989;31.03.2025 17:02;31.03.2025;;-64,07;;Kartenzahlung;REWE Markt;;;;;;EC 54503729 310325170130P03;;;;;;;;;;;;;;;;;;\r\n";
        let row2 = "1242348989;01.04.2025 01:30;01.04.2025;01.04.2025;-39,42;20200;Lastschrift;STUTTGARTER STRASSENBAHNEN AG;DE12600501010002691008;SOLADEST600;DE98SSB00000246719;31927855-2;21.02.2023;HOKEMA,FLORA;;;;;;;;;;;;;;;;;;\r\n";
        let content = format!("{header}{row1}{row2}");
        let (encoded, _, _) = encoding_rs::WINDOWS_1252.encode(&content);
        let path = dir.join("sample_raw_export.csv");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(&encoded).unwrap();
        path
    }

    #[test]
    fn parses_two_rows_from_windows1252_file() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let path = write_fixture(&tmp);

        let outcome = parse_raw_export(&path).unwrap();
        assert_eq!(outcome.rows.len(), 2);
        assert!(outcome.skipped.is_empty());

        let row1 = &outcome.rows[0];
        assert_eq!(row1.account_number, "1242348989");
        assert_eq!(row1.amount_cents, -6407);
        assert_eq!(row1.recipient_raw, "REWE Markt");
        assert_eq!(row1.booking_day, "2025-03-31");
        assert_eq!(row1.purpose, "EC 54503729 310325170130P03");

        let row2 = &outcome.rows[1];
        assert_eq!(row2.recipient_raw, "STUTTGARTER STRASSENBAHNEN AG");
        assert_eq!(row2.amount_cents, -3942);
        assert_eq!(row2.mandate_ref.as_deref(), Some("31927855-2"));
        assert_eq!(row2.value_date.as_deref(), Some("2025-04-01"));
        assert_eq!(row2.purpose, "HOKEMA,FLORA");

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn ignores_card_payment_rows() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_card_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0;End-to-End-Identifikation\r\n";
        let card_row = "1242348989;31.03.2025 17:02;31.03.2025;;-64,07;;Kartenzahlung/-en;Kartenzahlung/-en;;;;;;EC 54503729;\r\n";
        let other_row = "1242348989;01.04.2025 09:00;01.04.2025;01.04.2025;62,90;22020;Gutschrift;Test2;;;;;;y;\r\n";
        let content = format!("{header}{card_row}{other_row}");
        let (encoded, _, _) = encoding_rs::WINDOWS_1252.encode(&content);
        let path = tmp.join("card.csv");
        std::fs::write(&path, &encoded).unwrap();

        let outcome = parse_raw_export(&path).unwrap();
        assert_eq!(outcome.rows.len(), 1);
        assert!(outcome.skipped.is_empty());
        assert_eq!(outcome.rows[0].recipient_raw, "Test2");

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn skips_row_with_unparseable_amount_but_keeps_others() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_bad_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0;End-to-End-Identifikation\r\n";
        let bad_row = "1242348989;01.04.2025 09:00;01.04.2025;01.04.2025;NOTANUMBER;22020;Gutschrift;Test;;;;;;x;\r\n";
        let good_row = "1242348989;01.04.2025 09:00;01.04.2025;01.04.2025;62,90;22020;Gutschrift;Test2;;;;;;y;\r\n";
        let content = format!("{header}{bad_row}{good_row}");
        let (encoded, _, _) = encoding_rs::WINDOWS_1252.encode(&content);
        let path = tmp.join("bad.csv");
        std::fs::write(&path, &encoded).unwrap();

        let outcome = parse_raw_export(&path).unwrap();
        assert_eq!(outcome.rows.len(), 1);
        assert_eq!(outcome.skipped.len(), 1);
        assert_eq!(outcome.rows[0].recipient_raw, "Test2");

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn rejects_a_csv_without_required_headers() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_headers_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("missing_amount.csv");
        std::fs::write(&path, "Kontonummer;Datum/Zeit;Buchungstag\r\n1234;01.04.2025 09:00;01.04.2025\r\n").unwrap();

        let error = parse_raw_export(&path).unwrap_err();
        assert_eq!(error, "CSV-Pflichtspalte fehlt: Wertstellung");

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn rejects_a_csv_without_purpose_columns() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_purpose_headers_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("missing_purpose.csv");
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;End-to-End-Identifikation\r\n";
        let (encoded, _, _) = encoding_rs::WINDOWS_1252.encode(header);
        std::fs::write(&path, &encoded).unwrap();

        let error = parse_raw_export(&path).unwrap_err();
        assert_eq!(error, "CSV-Pflichtspalte fehlt: Vwz.*");

        std::fs::remove_dir_all(&tmp).ok();
    }
}
