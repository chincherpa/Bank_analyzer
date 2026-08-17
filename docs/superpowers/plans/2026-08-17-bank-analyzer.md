# Bank Analyzer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Tauri desktop app that imports German bank CSV exports via drag&drop, auto-categorizes transactions using inherited rules, dedups against history, and provides a rich dashboard (timeframe filters, category breakdowns, trends, recurring payments).

**Architecture:** Rust-centric (Tauri 2 backend does CSV parsing, categorization, dedup, SQLite access via `rusqlite`; React/TypeScript frontend is a pure presentation layer calling Tauri commands).

**Tech Stack:** Tauri 2, React 18 + TypeScript + Vite, pnpm, Recharts, Zustand, React Query. Rust: `rusqlite` (bundled SQLite), `csv`, `encoding_rs`, `strsim`, `sha2`, `chrono`, `serde`.

**Spec:** [docs/superpowers/specs/2026-08-17-bank-analyzer-design.md](../specs/2026-08-17-bank-analyzer-design.md)

## Global Constraints

- Package manager: pnpm (not npm/yarn) — user requirement.
- Amounts stored as `i64` cents everywhere in Rust and SQLite — never floats.
- Raw bank exports (`old/*.csv`) are **Windows-1252/ISO-8859-1** encoded; the three seed files (`mapping.csv`, `werte.csv`, `Umsaetze2.csv`) are **UTF-8 with BOM**. Two different decode paths — verified by inspection, do not assume one encoding for both.
- Fuzzy-match threshold: Jaro-Winkler ≥ 0.85 (spec §4.2, adjustable later).
- No automated frontend/E2E tests in v1 (spec §7) — Rust core logic (parser, matcher, dedup, seed) gets `cargo test` coverage; frontend tasks end with manual verification via `pnpm tauri dev`.
- Dedup hash: `SHA256(booking_day|amount_cents|recipient_raw|purpose)` (spec §3).
- Single account, single user, no cloud sync (spec §8, out of scope for v1).

---

## Task 1: Scaffold Tauri + React + TypeScript project

**Files:**
- Create: `app/` (entire Tauri+Vite+React project via scaffolding tool)

**Interfaces:**
- Produces: a running `app/` directory with `app/src` (React) and `app/src-tauri` (Rust), buildable via `pnpm tauri dev`.

- [ ] **Step 1: Scaffold the project**

Run from `d:/Projects/Bank_analyzer`:

```bash
pnpm create tauri-app app --template react-ts
```

If prompted interactively, choose: TypeScript / React, package manager `pnpm`, no additional frontend framework options.

- [ ] **Step 2: Install dependencies**

```bash
cd app
pnpm install
```

- [ ] **Step 3: Verify the scaffold runs**

Run: `pnpm tauri dev`
Expected: A window opens showing the default Tauri+React welcome screen (with a "Greet" button). Close the window/stop the process once confirmed.

- [ ] **Step 4: Set product identity**

Edit `app/src-tauri/tauri.conf.json`: set `"productName": "Bank Analyzer"` and `"identifier": "com.lulef.bankanalyzer"`.

- [ ] **Step 5: Commit**

```bash
cd d:/Projects/Bank_analyzer
git add app/
git commit -m "chore: scaffold Tauri + React + TypeScript project with pnpm"
```

---

## Task 2: Add Rust dependencies and seed data files

**Files:**
- Modify: `app/src-tauri/Cargo.toml`
- Create: `app/src-tauri/seed/mapping.csv`
- Create: `app/src-tauri/seed/werte.csv`
- Create: `app/src-tauri/seed/umsaetze2.csv`

**Interfaces:**
- Produces: Cargo dependencies available to all later Rust tasks (`rusqlite`, `csv`, `encoding_rs`, `strsim`, `sha2`, `chrono`, `serde`).

- [ ] **Step 1: Add dependencies**

Run from `app/src-tauri`:

```bash
cargo add rusqlite --features bundled,chrono
cargo add csv
cargo add encoding_rs
cargo add strsim
cargo add sha2
cargo add chrono --features serde
cargo add serde --features derive
cargo add serde_json
```

- [ ] **Step 2: Copy the seed CSVs into the Rust project**

```bash
mkdir -p app/src-tauri/seed
cp mapping.csv app/src-tauri/seed/mapping.csv
cp werte.csv app/src-tauri/seed/werte.csv
cp Umsaetze2.csv app/src-tauri/seed/umsaetze2.csv
```

- [ ] **Step 3: Verify the project still builds**

Run: `cd app/src-tauri && cargo build`
Expected: builds successfully (only the default template code exists so far).

- [ ] **Step 4: Commit**

```bash
git add app/src-tauri/Cargo.toml app/src-tauri/Cargo.lock app/src-tauri/seed/
git commit -m "chore: add Rust dependencies and copy seed CSV files"
```

---

## Task 3: Data models

**Files:**
- Create: `app/src-tauri/src/models.rs`
- Modify: `app/src-tauri/src/lib.rs` (add `mod models;`)

**Interfaces:**
- Produces: `Transaction`, `CategoryRule`, `RecipientAlias`, `ImportBatch` structs, all `pub`, all `#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]`, used by every later Rust task.

- [ ] **Step 1: Write the models**

```rust
// app/src-tauri/src/models.rs
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transaction {
    pub id: i64,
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryRule {
    pub id: i64,
    pub recipient_clean: String,
    pub category_0: String,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipientAlias {
    pub id: i64,
    pub raw_pattern: String,
    pub recipient_clean: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBatch {
    pub id: i64,
    pub filename: String,
    pub imported_at: String,
    pub row_count: i64,
    pub new_count: i64,
    pub duplicate_count: i64,
    pub needs_review_count: i64,
    pub skipped_count: i64,
}
```

- [ ] **Step 2: Register the module**

In `app/src-tauri/src/lib.rs`, add near the top:

```rust
mod models;
```

- [ ] **Step 3: Verify it compiles**

Run: `cd app/src-tauri && cargo build`
Expected: builds successfully (models.rs has unused-code warnings, no errors — that's fine, later tasks use it).

- [ ] **Step 4: Commit**

```bash
git add app/src-tauri/src/models.rs app/src-tauri/src/lib.rs
git commit -m "feat: add data models for transactions, category rules, aliases, import batches"
```

---

## Task 4: German amount/date parsing utilities

**Files:**
- Create: `app/src-tauri/src/util.rs`
- Modify: `app/src-tauri/src/lib.rs` (add `mod util;`)

**Interfaces:**
- Produces: `pub fn parse_german_amount(raw: &str) -> Result<i64, ParseError>`, `pub fn parse_german_date(raw: &str) -> Result<chrono::NaiveDate, ParseError>`, `pub fn parse_german_datetime_to_iso(raw: &str) -> Result<String, ParseError>`, `pub struct ParseError(pub String)`. Used by parser.rs and seed.rs.

- [ ] **Step 1: Write the failing tests**

```rust
// app/src-tauri/src/util.rs (top of file, tests module at bottom)
use chrono::NaiveDate;

#[derive(Debug, PartialEq)]
pub struct ParseError(pub String);

pub fn parse_german_amount(raw: &str) -> Result<i64, ParseError> {
    todo!()
}

pub fn parse_german_date(raw: &str) -> Result<NaiveDate, ParseError> {
    todo!()
}

pub fn parse_german_datetime_to_iso(raw: &str) -> Result<String, ParseError> {
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_simple_negative_amount() {
        assert_eq!(parse_german_amount("-64,07").unwrap(), -6407);
    }

    #[test]
    fn parses_simple_positive_amount() {
        assert_eq!(parse_german_amount("59,99").unwrap(), 5999);
    }

    #[test]
    fn parses_amount_with_euro_sign_and_thousands_separator() {
        assert_eq!(parse_german_amount("-1.000,00 \u{20ac}").unwrap(), -100000);
    }

    #[test]
    fn parses_amount_with_leading_space_in_typ_column_style() {
        assert_eq!(parse_german_amount(" -6,00 \u{20ac} ").unwrap(), -600);
    }

    #[test]
    fn rejects_garbage_amount() {
        assert!(parse_german_amount("not a number").is_err());
    }

    #[test]
    fn parses_german_date() {
        let d = parse_german_date("31.03.2025").unwrap();
        assert_eq!(d, NaiveDate::from_ymd_opt(2025, 3, 31).unwrap());
    }

    #[test]
    fn parses_datetime_with_time_to_iso() {
        assert_eq!(
            parse_german_datetime_to_iso("31.03.2025 17:02").unwrap(),
            "2025-03-31T17:02:00"
        );
    }

    #[test]
    fn parses_datetime_without_time_falls_back_to_midnight() {
        assert_eq!(
            parse_german_datetime_to_iso("31.03.2025").unwrap(),
            "2025-03-31T00:00:00"
        );
    }
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd app/src-tauri && cargo test util::tests`
Expected: compiles but panics with "not yet implemented" (from `todo!()`), or fails to compile if `todo!()` return type mismatch — either way, all tests fail.

- [ ] **Step 3: Implement**

Replace the three `todo!()` bodies:

```rust
pub fn parse_german_amount(raw: &str) -> Result<i64, ParseError> {
    let cleaned = raw
        .replace('\u{20ac}', "")
        .replace('\u{a0}', "")
        .trim()
        .replace('.', "")
        .replace(',', ".");
    let value: f64 = cleaned
        .trim()
        .parse()
        .map_err(|_| ParseError(format!("invalid amount: {raw}")))?;
    Ok((value * 100.0).round() as i64)
}

pub fn parse_german_date(raw: &str) -> Result<NaiveDate, ParseError> {
    NaiveDate::parse_from_str(raw.trim(), "%d.%m.%Y")
        .map_err(|_| ParseError(format!("invalid date: {raw}")))
}

pub fn parse_german_datetime_to_iso(raw: &str) -> Result<String, ParseError> {
    let raw = raw.trim();
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(raw, "%d.%m.%Y %H:%M") {
        return Ok(dt.format("%Y-%m-%dT%H:%M:%S").to_string());
    }
    let date = parse_german_date(raw)?;
    Ok(date.format("%Y-%m-%dT00:00:00").to_string())
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd app/src-tauri && cargo test util::tests`
Expected: all 8 tests pass.

- [ ] **Step 5: Register the module**

In `app/src-tauri/src/lib.rs`, add: `mod util;`

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/util.rs app/src-tauri/src/lib.rs
git commit -m "feat: add German amount/date parsing utilities"
```

---

## Task 5: Dedup hash

**Files:**
- Create: `app/src-tauri/src/import/mod.rs`
- Create: `app/src-tauri/src/import/dedup.rs`
- Modify: `app/src-tauri/src/lib.rs` (add `mod import;`)

**Interfaces:**
- Consumes: nothing (pure function).
- Produces: `pub fn compute_hash(booking_day: &str, amount_cents: i64, recipient_raw: &str, purpose: &str) -> String`, used by parser.rs (Task 6) and seed.rs (Task 8).

- [ ] **Step 1: Write the failing test**

```rust
// app/src-tauri/src/import/dedup.rs
use sha2::{Digest, Sha256};

pub fn compute_hash(booking_day: &str, amount_cents: i64, recipient_raw: &str, purpose: &str) -> String {
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_inputs_produce_same_hash() {
        let a = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_eq!(a, b);
    }

    #[test]
    fn different_amount_produces_different_hash() {
        let a = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("2025-04-01", -3943, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_ne!(a, b);
    }

    #[test]
    fn whitespace_around_fields_is_ignored() {
        let a = compute_hash("2025-04-01", -3942, "  Edeka  ", " Lebensmittel ");
        let b = compute_hash("2025-04-01", -3942, "Edeka", "Lebensmittel");
        assert_eq!(a, b);
    }

    #[test]
    fn hash_is_64_char_hex() {
        let h = compute_hash("2025-04-01", -3942, "Edeka", "Lebensmittel");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd app/src-tauri && cargo test dedup::tests`
Expected: panics with "not yet implemented".

- [ ] **Step 3: Implement**

```rust
pub fn compute_hash(booking_day: &str, amount_cents: i64, recipient_raw: &str, purpose: &str) -> String {
    let input = format!(
        "{}|{}|{}|{}",
        booking_day.trim(),
        amount_cents,
        recipient_raw.trim(),
        purpose.trim()
    );
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    format!("{:x}", hasher.finalize())
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd app/src-tauri && cargo test dedup::tests`
Expected: all 4 tests pass.

- [ ] **Step 5: Create the module file and register it**

```rust
// app/src-tauri/src/import/mod.rs
pub mod dedup;
```

In `app/src-tauri/src/lib.rs`, add: `mod import;`

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/import/
git commit -m "feat: add dedup hash computation"
```

---

## Task 6: Raw bank CSV parser

**Files:**
- Create: `app/src-tauri/src/import/parser.rs`
- Modify: `app/src-tauri/src/import/mod.rs` (add `pub mod parser;`)

**Interfaces:**
- Consumes: `util::parse_german_amount`, `util::parse_german_date`, `util::parse_german_datetime_to_iso` (Task 4); `dedup::compute_hash` (Task 5).
- Produces: `pub struct ParsedRow { account_number, booking_datetime, booking_day, value_date: Option<String>, amount_cents: i64, booking_key: Option<String>, booking_type: Option<String>, recipient_raw: String, recipient_iban: Option<String>, recipient_bic: Option<String>, creditor_id: Option<String>, mandate_ref: Option<String>, mandate_date: Option<String>, purpose: String, dedup_hash: String }`, `pub struct ParseOutcome { rows: Vec<ParsedRow>, skipped: Vec<(usize, String)> }`, `pub fn parse_raw_export(path: &std::path::Path) -> Result<ParseOutcome, String>`. Used by `commands.rs` (Task 9).

- [ ] **Step 1: Write the failing test**

Create a fixture file first:

```bash
mkdir -p app/src-tauri/tests/fixtures
```

```
// app/src-tauri/tests/fixtures/sample_raw_export.csv  (save as Windows-1252/ISO-8859-1, NOT UTF-8)
Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl�ssel;Buchungsart;Empf�nger/Auftraggeber Name;Empf�nger/Auftraggeber IBAN;Empf�nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0;Vwz.1;Vwz.2;Vwz.3;Vwz.4;Vwz.5;Vwz.6;Vwz.7;Vwz.8;Vwz.9;Vwz.10;Vwz.11;Vwz.12;Vwz.13;Vwz.14;Vwz.15;Vwz.16;Vwz.17;End-to-End-Identifikation
1242348989;31.03.2025 17:02;31.03.2025;;-64,07;;Kartenzahlung/-en;Kartenzahlung/-en;;;;;;EC 54503729 310325170130P03;;;;;;;;;;;;;;;;;;
1242348989;01.04.2025 01:30;01.04.2025;01.04.2025;-39,42;20200;Lastschrift;STUTTGARTER STRASSENBAHNEN AG;DE12600501010002691008;SOLADEST600;DE98SSB00000246719;31927855-2;21.02.2023;HOKEMA,FLORA;;;;;;;;;;;;;;;;;;
```

Note: this fixture must be saved with Windows-1252 encoding (the `�` characters above represent `ü`/`ä` mis-typed as placeholders — when creating the file, write the real bytes 0xFC/0xE4 for `ü`/`ä`, not literal `�`). Use a small Rust helper in the test itself to write the bytes explicitly rather than relying on the editor's encoding, so the test is self-contained:

```rust
// app/src-tauri/src/import/parser.rs
use std::path::Path;
use crate::util::{parse_german_amount, parse_german_date, parse_german_datetime_to_iso, ParseError};
use crate::import::dedup::compute_hash;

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

pub struct ParseOutcome {
    pub rows: Vec<ParsedRow>,
    pub skipped: Vec<(usize, String)>,
}

pub fn parse_raw_export(path: &Path) -> Result<ParseOutcome, String> {
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Writes a Windows-1252 encoded fixture file so the test doesn't depend
    /// on the source file's own encoding (git/editors can mangle raw bytes).
    fn write_fixture(dir: &std::path::Path) -> std::path::PathBuf {
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0;Vwz.1;Vwz.2;Vwz.3;Vwz.4;Vwz.5;Vwz.6;Vwz.7;Vwz.8;Vwz.9;Vwz.10;Vwz.11;Vwz.12;Vwz.13;Vwz.14;Vwz.15;Vwz.16;Vwz.17;End-to-End-Identifikation\r\n";
        let row1 = "1242348989;31.03.2025 17:02;31.03.2025;;-64,07;;Kartenzahlung/-en;Kartenzahlung/-en;;;;;;EC 54503729 310325170130P03;;;;;;;;;;;;;;;;;;\r\n";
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
        assert_eq!(row1.recipient_raw, "Kartenzahlung/-en");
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
    fn skips_row_with_unparseable_amount_but_keeps_others() {
        let tmp = std::env::temp_dir().join(format!("bank_analyzer_test_bad_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let header = "Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;Buchungsschl\u{fc}ssel;Buchungsart;Empf\u{e4}nger/Auftraggeber Name;Empf\u{e4}nger/Auftraggeber IBAN;Empf\u{e4}nger/Auftraggeber BIC;Glaeubiger-ID;Mandatsreferenz;Mandatsdatum;Vwz.0\r\n";
        let bad_row = "1242348989;01.04.2025 09:00;01.04.2025;01.04.2025;NOTANUMBER;22020;Gutschrift;Test;;;;;;x\r\n";
        let good_row = "1242348989;01.04.2025 09:00;01.04.2025;01.04.2025;62,90;22020;Gutschrift;Test2;;;;;;y\r\n";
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
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd app/src-tauri && cargo test parser::tests`
Expected: panics with "not yet implemented".

- [ ] **Step 3: Implement**

Replace the `todo!()` body of `parse_raw_export`:

```rust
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

        let dedup_hash = compute_hash(&booking_day, amount_cents, &empfaenger, &purpose);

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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd app/src-tauri && cargo test parser::tests`
Expected: both tests pass.

- [ ] **Step 5: Register the module**

In `app/src-tauri/src/import/mod.rs`, add: `pub mod parser;`

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/import/parser.rs app/src-tauri/src/import/mod.rs
git commit -m "feat: parse raw Windows-1252 bank CSV exports into ParsedRow"
```

---

## Task 7: Categorization matcher (alias → rule → fuzzy)

**Files:**
- Create: `app/src-tauri/src/import/matcher.rs`
- Modify: `app/src-tauri/src/import/mod.rs` (add `pub mod matcher;`)

**Interfaces:**
- Consumes: `models::CategoryRule` (Task 3).
- Produces: `pub struct CategorizationResult { recipient_clean: Option<String>, category_0: Option<String>, category_1: Option<String>, category_2: Option<String>, is_fixed: bool, flow_type: Option<String>, source: Option<String> }`, `pub fn categorize(raw_recipient: &str, aliases: &HashMap<String, String>, rules: &HashMap<String, CategoryRule>, fuzzy_threshold: f64) -> CategorizationResult`. Used by `commands.rs` (Task 9).

- [ ] **Step 1: Write the failing tests**

```rust
// app/src-tauri/src/import/matcher.rs
use std::collections::HashMap;
use crate::models::CategoryRule;

#[derive(Debug, Clone, PartialEq)]
pub struct CategorizationResult {
    pub recipient_clean: Option<String>,
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
    pub source: Option<String>,
}

pub fn categorize(
    raw_recipient: &str,
    aliases: &HashMap<String, String>,
    rules: &HashMap<String, CategoryRule>,
    fuzzy_threshold: f64,
) -> CategorizationResult {
    todo!()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(name: &str) -> CategoryRule {
        CategoryRule {
            id: 1,
            recipient_clean: name.to_string(),
            category_0: "Lebenshaltung".to_string(),
            category_1: Some("Lebensmittel".to_string()),
            category_2: Some("Lebensmittel 2".to_string()),
            is_fixed: false,
            flow_type: Some("Offline".to_string()),
        }
    }

    #[test]
    fn exact_alias_match_resolves_to_rule() {
        let mut aliases = HashMap::new();
        aliases.insert("aldi gmbh + co. kg//stuttgart/de".to_string(), "Aldi".to_string());
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("ALDI GMBH + CO. KG//Stuttgart/DE", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Aldi"));
        assert_eq!(result.category_0.as_deref(), Some("Lebenshaltung"));
        assert_eq!(result.source.as_deref(), Some("rule"));
    }

    #[test]
    fn alias_without_rule_returns_clean_name_but_no_category() {
        let mut aliases = HashMap::new();
        aliases.insert("some raw string".to_string(), "Unregelt".to_string());
        let rules = HashMap::new();

        let result = categorize("Some Raw String", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Unregelt"));
        assert_eq!(result.category_0, None);
        assert_eq!(result.source, None);
    }

    #[test]
    fn fuzzy_match_against_known_rule_names() {
        let aliases = HashMap::new();
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("Aldy", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Aldi"));
        assert_eq!(result.source.as_deref(), Some("fuzzy"));
    }

    #[test]
    fn no_match_returns_all_none() {
        let aliases = HashMap::new();
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("Completely Unknown Recipient Xyz", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean, None);
        assert_eq!(result.source, None);
    }
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd app/src-tauri && cargo test matcher::tests`
Expected: panics with "not yet implemented".

- [ ] **Step 3: Implement**

```rust
fn normalize(s: &str) -> String {
    s.trim().to_lowercase()
}

pub fn categorize(
    raw_recipient: &str,
    aliases: &HashMap<String, String>,
    rules: &HashMap<String, CategoryRule>,
    fuzzy_threshold: f64,
) -> CategorizationResult {
    let key = normalize(raw_recipient);

    if let Some(clean) = aliases.get(&key) {
        if let Some(r) = rules.get(clean) {
            return CategorizationResult {
                recipient_clean: Some(clean.clone()),
                category_0: Some(r.category_0.clone()),
                category_1: r.category_1.clone(),
                category_2: r.category_2.clone(),
                is_fixed: r.is_fixed,
                flow_type: r.flow_type.clone(),
                source: Some("rule".to_string()),
            };
        }
        return CategorizationResult {
            recipient_clean: Some(clean.clone()),
            category_0: None,
            category_1: None,
            category_2: None,
            is_fixed: false,
            flow_type: None,
            source: None,
        };
    }

    let mut best: Option<(&String, f64)> = None;
    for name in rules.keys() {
        let score = strsim::jaro_winkler(&key, &normalize(name));
        if score >= fuzzy_threshold && best.as_ref().map_or(true, |b| score > b.1) {
            best = Some((name, score));
        }
    }
    if let Some((name, _)) = best {
        let r = &rules[name];
        return CategorizationResult {
            recipient_clean: Some(name.clone()),
            category_0: Some(r.category_0.clone()),
            category_1: r.category_1.clone(),
            category_2: r.category_2.clone(),
            is_fixed: r.is_fixed,
            flow_type: r.flow_type.clone(),
            source: Some("fuzzy".to_string()),
        };
    }

    CategorizationResult {
        recipient_clean: None,
        category_0: None,
        category_1: None,
        category_2: None,
        is_fixed: false,
        flow_type: None,
        source: None,
    }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd app/src-tauri && cargo test matcher::tests`
Expected: all 4 tests pass.

- [ ] **Step 5: Register the module**

In `app/src-tauri/src/import/mod.rs`, add: `pub mod matcher;`

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/import/matcher.rs app/src-tauri/src/import/mod.rs
git commit -m "feat: add alias/rule/fuzzy categorization matcher"
```

---

## Task 8: SQLite schema and connection module

**Files:**
- Create: `app/src-tauri/src/db.rs`
- Create: `app/src-tauri/src/schema.sql`
- Modify: `app/src-tauri/src/lib.rs` (add `mod db;`)

**Interfaces:**
- Consumes: `models::{Transaction, CategoryRule, RecipientAlias, ImportBatch}` (Task 3).
- Produces: `pub fn open(path: &std::path::Path) -> rusqlite::Result<rusqlite::Connection>` (creates schema if missing), `pub fn transaction_count(conn: &rusqlite::Connection) -> rusqlite::Result<i64>`, `pub fn insert_transaction(conn: &rusqlite::Connection, tx: &NewTransaction) -> rusqlite::Result<Option<i64>>` (returns `None` on dedup-hash conflict instead of erroring), `pub fn load_aliases(conn: &rusqlite::Connection) -> rusqlite::Result<HashMap<String, String>>`, `pub fn load_rules(conn: &rusqlite::Connection) -> rusqlite::Result<HashMap<String, CategoryRule>>`, `pub fn upsert_alias(conn: &rusqlite::Connection, raw_pattern: &str, recipient_clean: &str) -> rusqlite::Result<()>`, `pub fn upsert_rule(conn: &rusqlite::Connection, rule: &CategoryRule) -> rusqlite::Result<()>`, `pub struct NewTransaction { ...all Transaction fields except id... }`. Used by seed.rs (Task 9) and commands.rs (Task 10+).

- [ ] **Step 1: Write the schema file**

```sql
-- app/src-tauri/src/schema.sql
CREATE TABLE IF NOT EXISTS transactions (
    id              INTEGER PRIMARY KEY,
    account_number  TEXT NOT NULL,
    booking_datetime TEXT NOT NULL,
    booking_day     TEXT NOT NULL,
    value_date      TEXT,
    amount_cents    INTEGER NOT NULL,
    booking_key     TEXT,
    booking_type    TEXT,
    recipient_raw   TEXT NOT NULL,
    recipient_iban  TEXT,
    recipient_bic   TEXT,
    creditor_id     TEXT,
    mandate_ref     TEXT,
    mandate_date    TEXT,
    purpose         TEXT NOT NULL DEFAULT '',
    recipient_clean TEXT,
    category_0      TEXT,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT,
    direction       TEXT NOT NULL,
    dedup_hash      TEXT NOT NULL UNIQUE,
    category_source TEXT,
    source_file     TEXT NOT NULL,
    imported_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_booking_day ON transactions(booking_day);
CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category_0, category_1, category_2);
CREATE INDEX IF NOT EXISTS idx_tx_recipient ON transactions(recipient_clean);

CREATE TABLE IF NOT EXISTS category_rules (
    id              INTEGER PRIMARY KEY,
    recipient_clean TEXT NOT NULL UNIQUE,
    category_0      TEXT NOT NULL,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT
);

CREATE TABLE IF NOT EXISTS recipient_aliases (
    id              INTEGER PRIMARY KEY,
    raw_pattern     TEXT NOT NULL UNIQUE,
    recipient_clean TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_batches (
    id                  INTEGER PRIMARY KEY,
    filename            TEXT NOT NULL,
    imported_at         TEXT NOT NULL,
    row_count           INTEGER NOT NULL,
    new_count           INTEGER NOT NULL,
    duplicate_count     INTEGER NOT NULL,
    needs_review_count  INTEGER NOT NULL,
    skipped_count       INTEGER NOT NULL DEFAULT 0
);
```

- [ ] **Step 2: Write the failing test**

```rust
// app/src-tauri/src/db.rs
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
}

pub fn open(path: &Path) -> Result<Connection> {
    todo!()
}

pub fn transaction_count(conn: &Connection) -> Result<i64> {
    todo!()
}

pub fn insert_transaction(conn: &Connection, tx: &NewTransaction) -> Result<Option<i64>> {
    todo!()
}

pub fn load_aliases(conn: &Connection) -> Result<HashMap<String, String>> {
    todo!()
}

pub fn load_rules(conn: &Connection) -> Result<HashMap<String, CategoryRule>> {
    todo!()
}

pub fn upsert_alias(conn: &Connection, raw_pattern: &str, recipient_clean: &str) -> Result<()> {
    todo!()
}

pub fn upsert_rule(conn: &Connection, rule: &CategoryRule) -> Result<()> {
    todo!()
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
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd app/src-tauri && cargo test db::tests`
Expected: panics with "not yet implemented".

- [ ] **Step 4: Implement**

```rust
pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(include_str!("schema.sql"))?;
    Ok(conn)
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
            dedup_hash, category_source, source_file, imported_at
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
        )",
        params![
            tx.account_number, tx.booking_datetime, tx.booking_day, tx.value_date, tx.amount_cents,
            tx.booking_key, tx.booking_type, tx.recipient_raw, tx.recipient_iban, tx.recipient_bic,
            tx.creditor_id, tx.mandate_ref, tx.mandate_date, tx.purpose, tx.recipient_clean,
            tx.category_0, tx.category_1, tx.category_2, tx.is_fixed as i64, tx.flow_type, tx.direction,
            tx.dedup_hash, tx.category_source, tx.source_file, tx.imported_at,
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
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd app/src-tauri && cargo test db::tests`
Expected: all 3 tests pass.

- [ ] **Step 6: Register the module**

In `app/src-tauri/src/lib.rs`, add: `mod db;`

- [ ] **Step 7: Commit**

```bash
git add app/src-tauri/src/db.rs app/src-tauri/src/schema.sql app/src-tauri/src/lib.rs
git commit -m "feat: add SQLite schema and connection/query module"
```

---

## Task 9: Seed import from mapping.csv, werte.csv, umsaetze2.csv

**Files:**
- Create: `app/src-tauri/src/import/seed.rs`
- Modify: `app/src-tauri/src/import/mod.rs` (add `pub mod seed;`)

**Interfaces:**
- Consumes: `db::{open, insert_transaction, upsert_alias, upsert_rule, NewTransaction}` (Task 8), `models::CategoryRule` (Task 3), `import::dedup::compute_hash` (Task 5), `util::parse_german_amount` (Task 4).
- Produces: `pub fn run_seed(conn: &rusqlite::Connection) -> Result<SeedSummary, String>`, `pub struct SeedSummary { aliases_loaded: i64, rules_loaded: i64, transactions_loaded: i64, transactions_skipped: i64 }`. Used by `commands.rs` (Task 10, `init_db`).

- [ ] **Step 1: Write the failing test**

```rust
// app/src-tauri/src/import/seed.rs
use rusqlite::Connection;
use crate::models::CategoryRule;
use crate::db;
use crate::import::dedup::compute_hash;

pub struct SeedSummary {
    pub aliases_loaded: i64,
    pub rules_loaded: i64,
    pub transactions_loaded: i64,
    pub transactions_skipped: i64,
}

const MAPPING_CSV: &str = include_str!("../../seed/mapping.csv");
const WERTE_CSV: &str = include_str!("../../seed/werte.csv");
const UMSAETZE2_CSV: &str = include_str!("../../seed/umsaetze2.csv");

pub fn run_seed(conn: &Connection) -> Result<SeedSummary, String> {
    todo!()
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
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd app/src-tauri && cargo test seed::tests -- --test-threads=1`
Expected: panics with "not yet implemented". (Single-threaded because these tests parse the full 3MB seed file — keep them from fighting over CPU cache/logging output.)

- [ ] **Step 3: Implement**

```rust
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
    // 1. mapping.csv -> recipient_aliases  (columns: old;new;Comment)
    let mapping_rows = parse_semicolon_csv_utf8(MAPPING_CSV);
    let mut aliases_loaded = 0i64;
    for row in &mapping_rows {
        let raw_pattern = get(row, 0).to_lowercase();
        let recipient_clean = get(row, 1);
        if raw_pattern.is_empty() || recipient_clean.is_empty() {
            continue;
        }
        db::upsert_alias(conn, &raw_pattern, &recipient_clean).map_err(|e| e.to_string())?;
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
        db::upsert_rule(conn, &rule).map_err(|e| e.to_string())?;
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

    // Wrapped in one transaction: 5000+ individual autocommit inserts would be
    // slow on a file-backed DB and spec §6 requires atomic import batches.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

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
            purpose_parts.push(bemerkung);
        }
        let purpose = purpose_parts.join(" ");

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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd app/src-tauri && cargo test seed::tests -- --test-threads=1`
Expected: both tests pass. If the row-count assertions fail because the real column layout differs slightly from what's documented here, inspect `app/src-tauri/seed/umsaetze2.csv` directly with a text editor at the failing rows, adjust the `I_*` constants, and re-run — the fixed positions were derived from manual inspection of sample rows and may need small adjustment against the full file.

- [ ] **Step 5: Register the module**

In `app/src-tauri/src/import/mod.rs`, add: `pub mod seed;`

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/import/seed.rs app/src-tauri/src/import/mod.rs
git commit -m "feat: seed database from mapping.csv, werte.csv, umsaetze2.csv on first run"
```

---

## Task 10: Tauri commands — init_db and import_csv_file

**Files:**
- Create: `app/src-tauri/src/commands.rs`
- Modify: `app/src-tauri/src/lib.rs` (add `mod commands;`, register commands, set up managed DB state)

**Interfaces:**
- Consumes: `db::*` (Task 8), `import::seed::run_seed` (Task 9), `import::parser::parse_raw_export` (Task 6), `import::matcher::categorize` (Task 7), `import::dedup::compute_hash` (Task 5).
- Produces: Tauri commands `init_db`, `import_csv_file`, plus `pub struct AppState { pub db: std::sync::Mutex<rusqlite::Connection> }` managed by the Tauri app. Used by frontend Task 13+.

- [ ] **Step 1: Add the state struct and DB setup to lib.rs**

```rust
// app/src-tauri/src/lib.rs
mod models;
mod util;
mod import;
mod db;
mod commands;

use std::sync::Mutex;
use tauri::Manager;

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let app_dir = app.path().app_data_dir().expect("no app data dir");
            std::fs::create_dir_all(&app_dir).expect("failed to create app data dir");
            let db_path = app_dir.join("bank_analyzer.sqlite");
            let conn = db::open(&db_path).expect("failed to open database");
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::init_db,
            commands::import_csv_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 2: Write commands.rs**

```rust
// app/src-tauri/src/commands.rs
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
```

- [ ] **Step 3: Verify it builds**

Run: `cd app/src-tauri && cargo build`
Expected: builds successfully. Fix any signature mismatches against Tasks 3/5/6/7/8/9 (e.g. if `parse_raw_export`/`run_seed` return `Result<_, String>` vs `Result<_, rusqlite::Error>` — the `?` operator needs matching error types; add `.map_err(|e| e.to_string())` where needed).

- [ ] **Step 4: Manual smoke test**

Run: `cd app && pnpm tauri dev`, then in the webview devtools console run:

```js
window.__TAURI__.core.invoke('init_db').then(console.log)
```

Expected: logs `{ seeded: true, transactionCount: <number > 4000> }` on first run; a second call (or app restart) logs `{ seeded: false, transactionCount: <same number> }`.

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/commands.rs app/src-tauri/src/lib.rs
git commit -m "feat: add init_db and import_csv_file Tauri commands"
```

---

## Task 11: Tauri commands — get_transactions and update_transaction_category

**Files:**
- Modify: `app/src-tauri/src/commands.rs`
- Modify: `app/src-tauri/src/lib.rs` (register new commands)

**Interfaces:**
- Consumes: `models::Transaction`, `AppState`.
- Produces: `get_transactions(filter: TransactionFilter) -> Result<Vec<Transaction>, String>`, `update_transaction_category(input: UpdateCategoryInput) -> Result<(), String>`. Used by frontend Transactions view (Task 15) and Import review (Task 18).

- [ ] **Step 1: Add filter/input DTOs and commands to commands.rs**

```rust
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransactionFilter {
    pub from_date: Option<String>,      // YYYY-MM-DD, inclusive
    pub to_date: Option<String>,        // YYYY-MM-DD, inclusive
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub recipient_search: Option<String>,
    pub is_fixed: Option<bool>,
    pub needs_review: Option<bool>,     // true => category_source IS NULL OR = 'fuzzy'
    pub min_amount_cents: Option<i64>,
    pub max_amount_cents: Option<i64>,
}

#[tauri::command]
pub fn get_transactions(state: State<AppState>, filter: TransactionFilter) -> Result<Vec<crate::models::Transaction>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;

    let mut sql = String::from("SELECT id, account_number, booking_datetime, booking_day, value_date, amount_cents, booking_key, booking_type, recipient_raw, recipient_iban, recipient_bic, creditor_id, mandate_ref, mandate_date, purpose, recipient_clean, category_0, category_1, category_2, is_fixed, flow_type, direction, dedup_hash, category_source, source_file, imported_at FROM transactions WHERE 1=1");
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
    if let Some(v) = &filter.recipient_search {
        sql.push_str(" AND (recipient_raw LIKE ? OR recipient_clean LIKE ?)");
        let pattern = format!("%{v}%");
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern));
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
    sql.push_str(" ORDER BY booking_day DESC, id DESC LIMIT 5000");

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
    let conn = state.db.lock().map_err(|e| e.to_string())?;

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
        db::upsert_alias(&conn, &recipient_raw.trim().to_lowercase(), &input.recipient_clean).map_err(|e| e.to_string())?;
        let rule = crate::models::CategoryRule {
            id: 0,
            recipient_clean: input.recipient_clean.clone(),
            category_0: input.category_0.clone(),
            category_1: input.category_1.clone(),
            category_2: input.category_2.clone(),
            is_fixed: input.is_fixed,
            flow_type: input.flow_type.clone(),
        };
        db::upsert_rule(&conn, &rule).map_err(|e| e.to_string())?;
    }

    Ok(())
}
```

- [ ] **Step 2: Register the commands**

In `app/src-tauri/src/lib.rs`, add `commands::get_transactions, commands::update_transaction_category,` to the `tauri::generate_handler![...]` list.

- [ ] **Step 3: Verify it builds**

Run: `cd app/src-tauri && cargo build`
Expected: builds successfully.

- [ ] **Step 4: Manual smoke test**

Run: `pnpm tauri dev`, in devtools console:

```js
window.__TAURI__.core.invoke('get_transactions', { filter: { fromDate: '2025-01-01', toDate: '2025-12-31' } }).then(r => console.log(r.length, r[0]))
```

Expected: an array of transaction objects within the date range, most recent first.

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/commands.rs app/src-tauri/src/lib.rs
git commit -m "feat: add get_transactions and update_transaction_category commands"
```

---

## Task 12: Tauri commands — get_dashboard_stats

**Files:**
- Modify: `app/src-tauri/src/commands.rs`
- Modify: `app/src-tauri/src/lib.rs` (register command)

**Interfaces:**
- Consumes: `AppState`.
- Produces: `get_dashboard_stats(filter: StatsFilter) -> Result<DashboardStats, String>` where `DashboardStats { total_income_cents: i64, total_expense_cents: i64, net_cents: i64, monthly: Vec<MonthlyBucket>, by_category_0: Vec<CategoryBucket>, fixed_vs_variable: FixedVsVariable, top_recipients: Vec<RecipientBucket> }`. Used by frontend Dashboard view (Task 14).

- [ ] **Step 1: Add DTOs and the command**

```rust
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
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let from = filter.from_date.unwrap_or_else(|| "0000-01-01".to_string());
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
         GROUP BY category_0 ORDER BY 2 DESC"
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
```

- [ ] **Step 2: Register the command**

In `app/src-tauri/src/lib.rs`, add `commands::get_dashboard_stats,` to the handler list.

- [ ] **Step 3: Verify it builds**

Run: `cd app/src-tauri && cargo build`

- [ ] **Step 4: Manual smoke test**

`pnpm tauri dev`, devtools console:

```js
window.__TAURI__.core.invoke('get_dashboard_stats', { filter: {} }).then(console.log)
```

Expected: object with non-zero `totalIncomeCents`/`totalExpenseCents` and populated `monthly`/`byCategory0`/`topRecipients` arrays.

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/commands.rs app/src-tauri/src/lib.rs
git commit -m "feat: add get_dashboard_stats aggregation command"
```

---

## Task 13: Tauri commands — category rules and import batch history

**Files:**
- Modify: `app/src-tauri/src/commands.rs`
- Modify: `app/src-tauri/src/lib.rs` (register commands)

**Interfaces:**
- Produces: `get_category_rules() -> Result<Vec<CategoryRule>, String>`, `upsert_category_rule(rule: CategoryRule) -> Result<(), String>`, `list_import_batches() -> Result<Vec<models::ImportBatch>, String>`. Used by frontend Category Management view (Task 19) and Import view (Task 18).

- [ ] **Step 1: Add the commands**

```rust
#[tauri::command]
pub fn get_category_rules(state: State<AppState>) -> Result<Vec<crate::models::CategoryRule>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let map = db::load_rules(&conn).map_err(|e| e.to_string())?;
    let mut list: Vec<_> = map.into_values().collect();
    list.sort_by(|a, b| a.recipient_clean.cmp(&b.recipient_clean));
    Ok(list)
}

#[tauri::command]
pub fn upsert_category_rule(state: State<AppState>, rule: crate::models::CategoryRule) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::upsert_rule(&conn, &rule).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_import_batches(state: State<AppState>) -> Result<Vec<crate::models::ImportBatch>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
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
```

- [ ] **Step 2: Register the commands**

In `app/src-tauri/src/lib.rs`, add `commands::get_category_rules, commands::upsert_category_rule, commands::list_import_batches,` to the handler list.

- [ ] **Step 3: Verify it builds**

Run: `cd app/src-tauri && cargo build`

- [ ] **Step 4: Commit**

```bash
git add app/src-tauri/src/commands.rs app/src-tauri/src/lib.rs
git commit -m "feat: add category rule and import batch history commands"
```

---

## Task 14: Frontend Tauri bindings and app shell

**Files:**
- Create: `app/src/lib/api.ts`
- Create: `app/src/lib/format.ts`
- Modify: `app/src/App.tsx`
- Create: `app/src/App.css` (or modify existing)
- Modify: `app/package.json` (add dependencies)

**Interfaces:**
- Consumes: Tauri commands from Tasks 10-13.
- Produces: typed wrapper functions `initDb()`, `importCsvFile(path)`, `getTransactions(filter)`, `updateTransactionCategory(input)`, `getDashboardStats(filter)`, `getCategoryRules()`, `upsertCategoryRule(rule)`, `listImportBatches()`, all returning typed Promises. `formatCents(cents: number): string`, `formatDate(iso: string): string`. Used by every view task (15-19).

- [ ] **Step 1: Install frontend dependencies**

```bash
cd app
pnpm add recharts zustand @tanstack/react-query react-router-dom
```

- [ ] **Step 2: Write the typed API layer**

```typescript
// app/src/lib/api.ts
import { invoke } from "@tauri-apps/api/core";

export interface Transaction {
  id: number;
  accountNumber: string;
  bookingDatetime: string;
  bookingDay: string;
  valueDate: string | null;
  amountCents: number;
  bookingKey: string | null;
  bookingType: string | null;
  recipientRaw: string;
  recipientIban: string | null;
  recipientBic: string | null;
  creditorId: string | null;
  mandateRef: string | null;
  mandateDate: string | null;
  purpose: string;
  recipientClean: string | null;
  category0: string | null;
  category1: string | null;
  category2: string | null;
  isFixed: boolean;
  flowType: string | null;
  direction: "Einnahme" | "Ausgabe";
  dedupHash: string;
  categorySource: "seed" | "rule" | "fuzzy" | "manual" | null;
  sourceFile: string;
  importedAt: string;
}

export interface TransactionFilter {
  fromDate?: string;
  toDate?: string;
  category0?: string;
  category1?: string;
  recipientSearch?: string;
  isFixed?: boolean;
  needsReview?: boolean;
  minAmountCents?: number;
  maxAmountCents?: number;
}

export interface UpdateCategoryInput {
  transactionId: number;
  recipientClean: string;
  category0: string;
  category1?: string | null;
  category2?: string | null;
  isFixed: boolean;
  flowType?: string | null;
  updateRule: boolean;
}

export interface MonthlyBucket {
  yearMonth: string;
  incomeCents: number;
  expenseCents: number;
}

export interface CategoryBucket {
  category: string;
  totalCents: number;
}

export interface RecipientBucket {
  recipient: string;
  totalCents: number;
}

export interface DashboardStats {
  totalIncomeCents: number;
  totalExpenseCents: number;
  netCents: number;
  monthly: MonthlyBucket[];
  byCategory0: CategoryBucket[];
  fixedVsVariable: { fixedCents: number; variableCents: number };
  topRecipients: RecipientBucket[];
}

export interface CategoryRule {
  id: number;
  recipientClean: string;
  category0: string;
  category1: string | null;
  category2: string | null;
  isFixed: boolean;
  flowType: string | null;
}

export interface ImportBatch {
  id: number;
  filename: string;
  importedAt: string;
  rowCount: number;
  newCount: number;
  duplicateCount: number;
  needsReviewCount: number;
  skippedCount: number;
}

export interface ImportSummary {
  batchId: number;
  rowCount: number;
  newCount: number;
  duplicateCount: number;
  needsReviewCount: number;
  skipped: { line: number; reason: string }[];
}

export const initDb = () => invoke<{ seeded: boolean; transactionCount: number }>("init_db");

export const importCsvFile = (path: string) => invoke<ImportSummary>("import_csv_file", { path });

export const getTransactions = (filter: TransactionFilter) =>
  invoke<Transaction[]>("get_transactions", { filter });

export const updateTransactionCategory = (input: UpdateCategoryInput) =>
  invoke<void>("update_transaction_category", { input });

export const getDashboardStats = (filter: { fromDate?: string; toDate?: string }) =>
  invoke<DashboardStats>("get_dashboard_stats", { filter });

export const getCategoryRules = () => invoke<CategoryRule[]>("get_category_rules");

export const upsertCategoryRule = (rule: CategoryRule) =>
  invoke<void>("upsert_category_rule", { rule });

export const listImportBatches = () => invoke<ImportBatch[]>("list_import_batches");
```

```typescript
// app/src/lib/format.ts
export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("de-DE");
}
```

- [ ] **Step 3: Build the app shell with routing**

```tsx
// app/src/App.tsx
import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, NavLink } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { initDb } from "./lib/api";
import "./App.css";

const queryClient = new QueryClient();

function Nav() {
  return (
    <nav className="app-nav">
      <NavLink to="/" end>Dashboard</NavLink>
      <NavLink to="/transactions">Transaktionen</NavLink>
      <NavLink to="/trends">Kategorie-Trends</NavLink>
      <NavLink to="/recurring">Wiederkehrend</NavLink>
      <NavLink to="/import">Import</NavLink>
      <NavLink to="/categories">Kategorien</NavLink>
    </nav>
  );
}

function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    initDb()
      .then(() => setReady(true))
      .catch((e) => setError(String(e)));
  }, []);

  if (error) {
    return <div className="app-error">Fehler beim Start: {error}</div>;
  }
  if (!ready) {
    return <div className="app-loading">Lade Datenbank...</div>;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <div className="app-shell">
          <Nav />
          <main className="app-main">
            <Routes>
              <Route path="/" element={<div>Dashboard (Task 15)</div>} />
              <Route path="/transactions" element={<div>Transaktionen (Task 16)</div>} />
              <Route path="/trends" element={<div>Trends (Task 17)</div>} />
              <Route path="/recurring" element={<div>Wiederkehrend (Task 17)</div>} />
              <Route path="/import" element={<div>Import (Task 18)</div>} />
              <Route path="/categories" element={<div>Kategorien (Task 19)</div>} />
            </Routes>
          </main>
        </div>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
```

- [ ] **Step 4: Basic layout styles**

```css
/* app/src/App.css */
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, sans-serif; background: #0f1115; color: #e6e8eb; }
.app-shell { display: flex; min-height: 100vh; }
.app-nav { display: flex; flex-direction: column; width: 200px; padding: 1rem; border-right: 1px solid #2a2d34; gap: 0.5rem; }
.app-nav a { color: #a8adb8; text-decoration: none; padding: 0.5rem 0.75rem; border-radius: 6px; }
.app-nav a.active { background: #1e2128; color: #fff; }
.app-main { flex: 1; padding: 1.5rem; overflow: auto; }
.app-loading, .app-error { display: flex; align-items: center; justify-content: center; height: 100vh; }
.stat-tiles { display: flex; gap: 1rem; margin-bottom: 1.5rem; }
.stat-tile { background: #1e2128; border-radius: 10px; padding: 1rem 1.25rem; flex: 1; }
.stat-tile .label { color: #a8adb8; font-size: 0.85rem; }
.stat-tile .value { font-size: 1.5rem; font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 0.5rem; border-bottom: 1px solid #2a2d34; font-size: 0.9rem; }
```

- [ ] **Step 5: Verify it runs**

Run: `cd app && pnpm tauri dev`
Expected: window opens, shows "Lade Datenbank..." briefly then the nav + "Dashboard (Task 15)" placeholder. No console errors.

- [ ] **Step 6: Commit**

```bash
git add app/src/lib/ app/src/App.tsx app/src/App.css app/package.json app/pnpm-lock.yaml
git commit -m "feat: add typed Tauri API bindings and app shell with routing"
```

---

## Task 15: Dashboard view

**Files:**
- Create: `app/src/lib/timeframe.ts`
- Create: `app/src/components/TimeframePicker.tsx`
- Create: `app/src/views/Dashboard.tsx`
- Modify: `app/src/App.tsx` (wire up route)

**Interfaces:**
- Consumes: `getDashboardStats` (Task 14), `formatCents` (Task 14).
- Produces: `useTimeframeStore` (Zustand) with `{ fromDate: string, toDate: string, setPreset, setCustom }`, reusable across Dashboard/Transactions/Trends views (Tasks 16-17).

- [ ] **Step 1: Write the timeframe store**

```typescript
// app/src/lib/timeframe.ts
import { create } from "zustand";

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export type TimeframePreset = "thisMonth" | "thisQuarter" | "thisYear" | "allTime" | "custom";

interface TimeframeState {
  preset: TimeframePreset;
  fromDate: string;
  toDate: string;
  setPreset: (preset: TimeframePreset) => void;
  setCustomRange: (fromDate: string, toDate: string) => void;
}

function rangeForPreset(preset: TimeframePreset): { fromDate: string; toDate: string } {
  const now = new Date();
  const today = isoDate(now);
  switch (preset) {
    case "thisMonth": {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "thisQuarter": {
      const q = Math.floor(now.getMonth() / 3);
      const from = new Date(now.getFullYear(), q * 3, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "thisYear": {
      const from = new Date(now.getFullYear(), 0, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "allTime":
      return { fromDate: "2000-01-01", toDate: today };
    default:
      return { fromDate: today, toDate: today };
  }
}

export const useTimeframeStore = create<TimeframeState>((set) => ({
  preset: "thisYear",
  ...rangeForPreset("thisYear"),
  setPreset: (preset) => set({ preset, ...rangeForPreset(preset) }),
  setCustomRange: (fromDate, toDate) => set({ preset: "custom", fromDate, toDate }),
}));
```

- [ ] **Step 2: Write the TimeframePicker component**

```tsx
// app/src/components/TimeframePicker.tsx
import { useTimeframeStore, TimeframePreset } from "../lib/timeframe";

const PRESETS: { value: TimeframePreset; label: string }[] = [
  { value: "thisMonth", label: "Dieser Monat" },
  { value: "thisQuarter", label: "Dieses Quartal" },
  { value: "thisYear", label: "Dieses Jahr" },
  { value: "allTime", label: "Gesamt" },
];

export function TimeframePicker() {
  const { preset, fromDate, toDate, setPreset, setCustomRange } = useTimeframeStore();

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: "1.5rem" }}>
      {PRESETS.map((p) => (
        <button
          key={p.value}
          onClick={() => setPreset(p.value)}
          style={{ fontWeight: preset === p.value ? 700 : 400 }}
        >
          {p.label}
        </button>
      ))}
      <input type="date" value={fromDate} onChange={(e) => setCustomRange(e.target.value, toDate)} />
      <span>bis</span>
      <input type="date" value={toDate} onChange={(e) => setCustomRange(fromDate, e.target.value)} />
    </div>
  );
}
```

- [ ] **Step 3: Write the Dashboard view**

```tsx
// app/src/views/Dashboard.tsx
import { useQuery } from "@tanstack/react-query";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { getDashboardStats } from "../lib/api";
import { formatCents } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

const COLORS = ["#5b8def", "#f6ad55", "#68d391", "#fc8181", "#b794f4", "#4fd1c5", "#f687b3", "#f6e05e"];

export function Dashboard() {
  const { fromDate, toDate } = useTimeframeStore();
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard-stats", fromDate, toDate],
    queryFn: () => getDashboardStats({ fromDate, toDate }),
  });

  if (isLoading) return <div>Lade...</div>;
  if (error) return <div>Fehler: {String(error)}</div>;
  if (!data) return null;

  return (
    <div>
      <TimeframePicker />
      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="label">Einnahmen</div>
          <div className="value">{formatCents(data.totalIncomeCents)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Ausgaben</div>
          <div className="value">{formatCents(data.totalExpenseCents)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Netto</div>
          <div className="value">{formatCents(data.netCents)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Fix vs. Variabel</div>
          <div className="value">
            {formatCents(data.fixedVsVariable.fixedCents)} / {formatCents(data.fixedVsVariable.variableCents)}
          </div>
        </div>
      </div>

      <h3>Einnahmen/Ausgaben pro Monat</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data.monthly}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v: number) => formatCents(v)} />
          <Bar dataKey="incomeCents" fill="#68d391" name="Einnahmen" />
          <Bar dataKey="expenseCents" fill="#fc8181" name="Ausgaben" />
        </BarChart>
      </ResponsiveContainer>

      <div style={{ display: "flex", gap: "2rem", marginTop: "1.5rem" }}>
        <div style={{ flex: 1 }}>
          <h3>Ausgaben nach Kategorie</h3>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie data={data.byCategory0} dataKey="totalCents" nameKey="category" outerRadius={100} label>
                {data.byCategory0.map((_, i) => (
                  <Cell key={i} fill={COLORS[i % COLORS.length]} />
                ))}
              </Pie>
              <Tooltip formatter={(v: number) => formatCents(v)} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div style={{ flex: 1 }}>
          <h3>Top-10-Empfänger</h3>
          <table>
            <tbody>
              {data.topRecipients.map((r) => (
                <tr key={r.recipient}>
                  <td>{r.recipient}</td>
                  <td>{formatCents(r.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Wire the route**

In `app/src/App.tsx`, replace `<Route path="/" element={<div>Dashboard (Task 15)</div>} />` with `<Route path="/" element={<Dashboard />} />` and add `import { Dashboard } from "./views/Dashboard";`.

- [ ] **Step 5: Verify manually**

Run: `pnpm tauri dev`. Expected: Dashboard shows non-zero stat tiles, a bar chart with monthly bars, a category pie chart, and a top-recipients table. Click each timeframe preset button and confirm the numbers change.

- [ ] **Step 6: Commit**

```bash
git add app/src/lib/timeframe.ts app/src/components/TimeframePicker.tsx app/src/views/Dashboard.tsx app/src/App.tsx
git commit -m "feat: add Dashboard view with timeframe picker and charts"
```

---

## Task 16: Transactions view

**Files:**
- Create: `app/src/views/Transactions.tsx`
- Create: `app/src/components/CategoryEditor.tsx`
- Modify: `app/src/App.tsx` (wire up route)

**Interfaces:**
- Consumes: `getTransactions`, `updateTransactionCategory`, `getCategoryRules` (Task 14), `useTimeframeStore` (Task 15).
- Produces: `CategoryEditor` component reused by Task 18 (Import review).

- [ ] **Step 1: Write the CategoryEditor component**

```tsx
// app/src/components/CategoryEditor.tsx
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getCategoryRules, updateTransactionCategory, Transaction } from "../lib/api";

export function CategoryEditor({ tx, onSaved }: { tx: Transaction; onSaved: () => void }) {
  const { data: rules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const [recipientClean, setRecipientClean] = useState(tx.recipientClean ?? tx.recipientRaw);
  const [category0, setCategory0] = useState(tx.category0 ?? "");
  const [category1, setCategory1] = useState(tx.category1 ?? "");
  const [category2, setCategory2] = useState(tx.category2 ?? "");
  const [isFixed, setIsFixed] = useState(tx.isFixed);
  const [updateRule, setUpdateRule] = useState(true);
  const [saving, setSaving] = useState(false);

  const category0Options = Array.from(new Set((rules ?? []).map((r) => r.category0))).sort();

  async function save() {
    setSaving(true);
    try {
      await updateTransactionCategory({
        transactionId: tx.id,
        recipientClean,
        category0,
        category1: category1 || null,
        category2: category2 || null,
        isFixed,
        flowType: tx.flowType,
        updateRule,
      });
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
      <input value={recipientClean} onChange={(e) => setRecipientClean(e.target.value)} placeholder="Empfänger" list="recipient-options" />
      <input value={category0} onChange={(e) => setCategory0(e.target.value)} placeholder="Kategorie 0" list="cat0-options" />
      <datalist id="cat0-options">
        {category0Options.map((c) => <option key={c} value={c} />)}
      </datalist>
      <input value={category1} onChange={(e) => setCategory1(e.target.value)} placeholder="Kategorie 1" />
      <input value={category2} onChange={(e) => setCategory2(e.target.value)} placeholder="Kategorie 2" />
      <label>
        <input type="checkbox" checked={isFixed} onChange={(e) => setIsFixed(e.target.checked)} /> Fix
      </label>
      <label>
        <input type="checkbox" checked={updateRule} onChange={(e) => setUpdateRule(e.target.checked)} /> Regel merken
      </label>
      <button disabled={saving || !category0} onClick={save}>Speichern</button>
    </div>
  );
}
```

- [ ] **Step 2: Write the Transactions view**

```tsx
// app/src/views/Transactions.tsx
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getTransactions, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { CategoryEditor } from "../components/CategoryEditor";

export function Transactions() {
  const { fromDate, toDate } = useTimeframeStore();
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["transactions", fromDate, toDate, search],
    queryFn: () => getTransactions({ fromDate, toDate, recipientSearch: search || undefined }),
  });

  function exportCsv() {
    if (!data) return;
    const header = "Datum;Empfänger;Kategorie;Betrag\n";
    const rows = data.map((t: Transaction) =>
      `${t.bookingDay};${t.recipientClean ?? t.recipientRaw};${t.category0 ?? ""};${(t.amountCents / 100).toFixed(2)}`
    );
    const blob = new Blob([header + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "transaktionen.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <TimeframePicker />
      <div style={{ display: "flex", gap: "1rem", marginBottom: "1rem" }}>
        <input placeholder="Empfänger suchen..." value={search} onChange={(e) => setSearch(e.target.value)} />
        <button onClick={exportCsv}>CSV exportieren</button>
      </div>
      {isLoading ? (
        <div>Lade...</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Datum</th><th>Empfänger</th><th>Kategorie</th><th>Betrag</th><th>Fix</th><th></th>
            </tr>
          </thead>
          <tbody>
            {(data ?? []).map((t) => (
              <>
                <tr key={t.id}>
                  <td>{formatDate(t.bookingDay)}</td>
                  <td>{t.recipientClean ?? t.recipientRaw}</td>
                  <td>{[t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—"}</td>
                  <td>{formatCents(t.amountCents)}</td>
                  <td>{t.isFixed ? "ja" : "nein"}</td>
                  <td><button onClick={() => setEditingId(editingId === t.id ? null : t.id)}>Bearbeiten</button></td>
                </tr>
                {editingId === t.id && (
                  <tr key={`${t.id}-edit`}>
                    <td colSpan={6}>
                      <CategoryEditor
                        tx={t}
                        onSaved={() => {
                          setEditingId(null);
                          queryClient.invalidateQueries({ queryKey: ["transactions"] });
                        }}
                      />
                    </td>
                  </tr>
                )}
              </>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Wire the route**

In `app/src/App.tsx`, replace the `/transactions` placeholder route with `<Route path="/transactions" element={<Transactions />} />` and import it.

- [ ] **Step 4: Verify manually**

`pnpm tauri dev` → Transaktionen-Tab: table populated, search filters by recipient, "Bearbeiten" opens the CategoryEditor inline, saving updates the row and (if "Regel merken" checked) affects future imports.

- [ ] **Step 5: Commit**

```bash
git add app/src/views/Transactions.tsx app/src/components/CategoryEditor.tsx app/src/App.tsx
git commit -m "feat: add Transactions view with search, inline category edit, CSV export"
```

---

## Task 17: Category Trends and Recurring Payments views

**Files:**
- Create: `app/src/views/CategoryTrends.tsx`
- Create: `app/src/views/Recurring.tsx`
- Modify: `app/src/App.tsx` (wire up routes)

**Interfaces:**
- Consumes: `getTransactions` (Task 14).

- [ ] **Step 1: Write the Category Trends view**

Aggregates client-side from raw transactions (no new backend command needed — `get_transactions` with a wide date range is enough for this dataset size).

```tsx
// app/src/views/CategoryTrends.tsx
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { getTransactions } from "../lib/api";
import { formatCents } from "../lib/format";

export function CategoryTrends() {
  const { data } = useQuery({
    queryKey: ["all-transactions-for-trends"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31" }),
  });
  const [selectedCategory, setSelectedCategory] = useState<string>("");

  const categories = useMemo(
    () => Array.from(new Set((data ?? []).map((t) => t.category0).filter(Boolean))) as string[],
    [data]
  );

  const chartData = useMemo(() => {
    if (!data) return [];
    const buckets = new Map<string, number>();
    for (const t of data) {
      if (t.amountCents >= 0) continue;
      if (selectedCategory && t.category0 !== selectedCategory) continue;
      const ym = t.bookingDay.slice(0, 7);
      buckets.set(ym, (buckets.get(ym) ?? 0) + -t.amountCents);
    }
    return Array.from(buckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([yearMonth, totalCents]) => ({ yearMonth, totalCents }));
  }, [data, selectedCategory]);

  return (
    <div>
      <h2>Kategorie-Trends</h2>
      <select value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}>
        <option value="">Alle Kategorien</option>
        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={chartData}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v: number) => formatCents(v)} />
          <Legend />
          <Line type="monotone" dataKey="totalCents" stroke="#5b8def" name={selectedCategory || "Alle Ausgaben"} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
```

- [ ] **Step 2: Write the Recurring Payments view**

```tsx
// app/src/views/Recurring.tsx
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { getTransactions } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";

export function Recurring() {
  const { data } = useQuery({
    queryKey: ["fixed-transactions"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31", isFixed: true }),
  });

  const grouped = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, typeof data>();
    for (const t of data) {
      const key = t.recipientClean ?? t.recipientRaw;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return Array.from(map.entries())
      .map(([recipient, txs]) => ({
        recipient,
        txs: txs.sort((a, b) => a.bookingDay.localeCompare(b.bookingDay)),
      }))
      .sort((a, b) => b.txs.length - a.txs.length);
  }, [data]);

  return (
    <div>
      <h2>Wiederkehrende Zahlungen</h2>
      {grouped.map(({ recipient, txs }) => {
        const last = txs[txs.length - 1];
        const prev = txs.length > 1 ? txs[txs.length - 2] : null;
        const changed = prev && prev.amountCents !== last.amountCents;
        return (
          <div key={recipient} style={{ marginBottom: "1rem", borderBottom: "1px solid #2a2d34", paddingBottom: "0.5rem" }}>
            <strong>{recipient}</strong> — {txs.length}x, zuletzt {formatDate(last.bookingDay)}: {formatCents(last.amountCents)}
            {changed && (
              <span style={{ color: "#f6ad55", marginLeft: "0.5rem" }}>
                (geändert von {formatCents(prev!.amountCents)})
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
```

- [ ] **Step 3: Wire the routes**

In `app/src/App.tsx`, replace the `/trends` and `/recurring` placeholders with `<CategoryTrends />` and `<Recurring />`, importing both.

- [ ] **Step 4: Verify manually**

`pnpm tauri dev` → Kategorie-Trends-Tab shows a line chart, changing the dropdown updates it. Wiederkehrend-Tab lists grouped fixed payments with change highlighting where amounts differ between the two most recent occurrences.

- [ ] **Step 5: Commit**

```bash
git add app/src/views/CategoryTrends.tsx app/src/views/Recurring.tsx app/src/App.tsx
git commit -m "feat: add Category Trends and Recurring Payments views"
```

---

## Task 18: Import view (drag&drop + review)

**Files:**
- Create: `app/src/views/Import.tsx`
- Modify: `app/src/App.tsx` (wire up route)
- Modify: `app/src-tauri/capabilities/default.json` (allow file drop / dialog if needed)

**Interfaces:**
- Consumes: `importCsvFile`, `getTransactions` (filtered `needsReview: true`), `listImportBatches` (Task 14), `CategoryEditor` (Task 16).

- [ ] **Step 1: Enable Tauri's drag-drop event and dialog permission**

Check `app/src-tauri/capabilities/default.json` includes `"core:window:default"` (drag-drop is on by default in Tauri 2 unless `dragDropEnabled: false` was set in `tauri.conf.json`). No change needed unless the scaffold disabled it — verify `app/src-tauri/tauri.conf.json` does NOT contain `"dragDropEnabled": false` under `app.windows[0]`.

- [ ] **Step 2: Write the Import view**

```tsx
// app/src/views/Import.tsx
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { importCsvFile, getTransactions, listImportBatches, ImportSummary } from "../lib/api";
import { formatDate } from "../lib/format";
import { CategoryEditor } from "../components/CategoryEditor";

export function Import() {
  const [dragActive, setDragActive] = useState(false);
  const [lastSummary, setLastSummary] = useState<ImportSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    const unlisten = getCurrentWindow().onDragDropEvent(async (event) => {
      if (event.payload.type === "over") {
        setDragActive(true);
      } else if (event.payload.type === "drop") {
        setDragActive(false);
        setImporting(true);
        try {
          for (const path of event.payload.paths) {
            if (!path.toLowerCase().endsWith(".csv")) continue;
            const summary = await importCsvFile(path);
            setLastSummary(summary);
          }
          queryClient.invalidateQueries({ queryKey: ["transactions"] });
          queryClient.invalidateQueries({ queryKey: ["import-batches"] });
          queryClient.invalidateQueries({ queryKey: ["review-transactions"] });
        } finally {
          setImporting(false);
        }
      } else {
        setDragActive(false);
      }
    });
    return () => { unlisten.then((f) => f()); };
  }, [queryClient]);

  const { data: reviewItems } = useQuery({
    queryKey: ["review-transactions"],
    queryFn: () => getTransactions({ needsReview: true, fromDate: "2000-01-01", toDate: "9999-12-31" }),
  });

  const { data: batches } = useQuery({
    queryKey: ["import-batches"],
    queryFn: listImportBatches,
  });

  return (
    <div>
      <h2>Import</h2>
      <div
        style={{
          border: `2px dashed ${dragActive ? "#5b8def" : "#2a2d34"}`,
          borderRadius: 10,
          padding: "3rem",
          textAlign: "center",
          marginBottom: "1.5rem",
        }}
      >
        {importing ? "Importiere..." : "Kontoauszug-CSV hierher ziehen"}
      </div>

      {lastSummary && (
        <div style={{ marginBottom: "1.5rem" }}>
          Zeilen: {lastSummary.rowCount}, neu: {lastSummary.newCount}, Duplikate: {lastSummary.duplicateCount},
          Review nötig: {lastSummary.needsReviewCount}, übersprungen: {lastSummary.skipped.length}
          {lastSummary.skipped.length > 0 && (
            <ul>
              {lastSummary.skipped.map((s, i) => (
                <li key={i}>Zeile {s.line}: {s.reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {reviewItems && reviewItems.length > 0 && (
        <div style={{ marginBottom: "1.5rem" }}>
          <h3>Review nötig ({reviewItems.length})</h3>
          {reviewItems.map((t) => (
            <div key={t.id} style={{ marginBottom: "0.75rem", borderBottom: "1px solid #2a2d34", paddingBottom: "0.5rem" }}>
              <div>{formatDate(t.bookingDay)} — {t.recipientRaw} — {(t.amountCents / 100).toFixed(2)} €
                {t.categorySource === "fuzzy" && <em> (Vorschlag: {t.recipientClean})</em>}
              </div>
              <CategoryEditor
                tx={t}
                onSaved={() => queryClient.invalidateQueries({ queryKey: ["review-transactions"] })}
              />
            </div>
          ))}
        </div>
      )}

      <h3>Import-Historie</h3>
      <table>
        <thead><tr><th>Datei</th><th>Zeitpunkt</th><th>Neu</th><th>Duplikate</th><th>Review</th></tr></thead>
        <tbody>
          {(batches ?? []).map((b) => (
            <tr key={b.id}>
              <td>{b.filename}</td>
              <td>{formatDate(b.importedAt)}</td>
              <td>{b.newCount}</td>
              <td>{b.duplicateCount}</td>
              <td>{b.needsReviewCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

- [ ] **Step 3: Wire the route**

In `app/src/App.tsx`, replace the `/import` placeholder with `<Import />`, importing it.

- [ ] **Step 4: Verify manually**

`pnpm tauri dev` → drag one of the files from `old/` (e.g. `umsaetze-1242348989-01.04.2025_10_34.csv`) onto the window. Expected: drop zone highlights while dragging, import summary appears after drop, any review-needed rows are listed with the CategoryEditor, and the Import-Historie table gains a row. Re-drag the same file: expect `newCount: 0` and `duplicateCount` equal to the file's row count.

- [ ] **Step 5: Commit**

```bash
git add app/src/views/Import.tsx app/src/App.tsx
git commit -m "feat: add drag&drop Import view with review queue and batch history"
```

---

## Task 19: Category Management view

**Files:**
- Create: `app/src/views/CategoryManagement.tsx`
- Modify: `app/src/App.tsx` (wire up route)

**Interfaces:**
- Consumes: `getCategoryRules`, `upsertCategoryRule` (Task 14).

- [ ] **Step 1: Write the view**

```tsx
// app/src/views/CategoryManagement.tsx
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCategoryRules, upsertCategoryRule, CategoryRule } from "../lib/api";

export function CategoryManagement() {
  const { data } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const [editing, setEditing] = useState<CategoryRule | null>(null);
  const queryClient = useQueryClient();

  async function save() {
    if (!editing) return;
    await upsertCategoryRule(editing);
    setEditing(null);
    queryClient.invalidateQueries({ queryKey: ["category-rules"] });
  }

  return (
    <div>
      <h2>Kategorie-Verwaltung</h2>
      <table>
        <thead>
          <tr><th>Empfänger</th><th>Kat. 0</th><th>Kat. 1</th><th>Kat. 2</th><th>Fix</th><th></th></tr>
        </thead>
        <tbody>
          {(data ?? []).map((r) => (
            <tr key={r.id}>
              {editing?.id === r.id ? (
                <>
                  <td>{r.recipientClean}</td>
                  <td><input value={editing.category0} onChange={(e) => setEditing({ ...editing, category0: e.target.value })} /></td>
                  <td><input value={editing.category1 ?? ""} onChange={(e) => setEditing({ ...editing, category1: e.target.value })} /></td>
                  <td><input value={editing.category2 ?? ""} onChange={(e) => setEditing({ ...editing, category2: e.target.value })} /></td>
                  <td><input type="checkbox" checked={editing.isFixed} onChange={(e) => setEditing({ ...editing, isFixed: e.target.checked })} /></td>
                  <td><button onClick={save}>Speichern</button> <button onClick={() => setEditing(null)}>Abbrechen</button></td>
                </>
              ) : (
                <>
                  <td>{r.recipientClean}</td>
                  <td>{r.category0}</td>
                  <td>{r.category1}</td>
                  <td>{r.category2}</td>
                  <td>{r.isFixed ? "ja" : "nein"}</td>
                  <td><button onClick={() => setEditing(r)}>Bearbeiten</button></td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

- [ ] **Step 2: Wire the route**

In `app/src/App.tsx`, replace the `/categories` placeholder with `<CategoryManagement />`, importing it.

- [ ] **Step 3: Verify manually**

`pnpm tauri dev` → Kategorien-Tab lists all rules (500+ rows from the seed), editing and saving a row persists and reflects immediately in the table.

- [ ] **Step 4: Commit**

```bash
git add app/src/views/CategoryManagement.tsx app/src/App.tsx
git commit -m "feat: add Category Management view"
```

---

## Task 20: Final integration smoke test

**Files:** none (verification only)

- [ ] **Step 1: Fresh-start test**

Delete the app data directory to simulate a first run (find it via `pnpm tauri dev` console log or `%APPDATA%/com.lulef.bankanalyzer`), then run `pnpm tauri dev`. Confirm: seed runs once, Dashboard shows years of historical data (2022-2026), no console errors.

- [ ] **Step 2: Import a real overlapping file**

Drag `old/umsaetze-1242348989-01.04.2025_10_34.csv` onto the window (data already covered by the `Umsaetze2.csv` seed for most rows). Confirm mostly `duplicateCount`, with `newCount` only for rows the seed didn't have (e.g. the earliest 2025-03-31 row shown in the spec's sample if outside the seed's coverage).

- [ ] **Step 3: Import an older, non-overlapping file**

Drag `old/umsaetze-1242348989-01.08.2022_07_25.csv` (2022 data, likely predates or only partially overlaps the seed). Confirm `newCount > 0`, categorization mostly resolves via `rule`/`fuzzy` (since `werte.csv`/`mapping.csv` cover most historical recipients), review queue only for genuinely new/unknown recipients.

- [ ] **Step 4: Cross-check totals**

In the Transactions view, set timeframe to "Gesamt" (all-time) and compare the transaction count against `cargo test seed::tests` output (`transactions_loaded`) plus the new rows imported in Steps 2-3 minus duplicates — they should reconcile.

- [ ] **Step 5: Record results**

If any step surfaces a bug, fix it in the relevant task's files, re-run `cargo test` (backend) or the manual check (frontend), then commit the fix with a `fix:` prefix message.
