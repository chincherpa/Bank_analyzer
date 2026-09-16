# Plan A — Regel-Engine + Abo-Tracker

> Erstellt 2026-09-16 aus Brainstorming. Drei Pläne: A (Regel-Engine + Abo-Tracker), B (Analyse-Insights), C (Quick Wins). Reihenfolge A → B → C.
> Jeder Task: Test zuerst (Rust `cargo test` / Vitest), dann Implementierung, dann Commit.

### Architektur-Invarianten (gelten für alle Pläne)

- Kategorie wird **live** über `transactions.recipient_clean → category_rules` aufgelöst ([commands.rs:216](app/src-tauri/src/commands.rs#L216) `TRANSACTION_SELECT`). Identität einer Buchung = `recipient_clean`. Nichts materialisieren.
- Rust = SQL-Aggregation + Matching, kein UI-Logik. TS `lib/*.ts` = pure Funktionen mit Vitest (Muster [fixedCosts.ts](app/src/lib/fixedCosts.ts) + [fixedCosts.test.ts](app/src/lib/fixedCosts.test.ts)). Views dünn.
- Beträge Integer-Cent. Datum ISO-String.
- Neue Tabellen in [schema.sql](app/src-tauri/src/schema.sql) (`CREATE TABLE IF NOT EXISTS`), Spalten-Nachrüstungen in `db::migrate` ([db.rs:49](app/src-tauri/src/db.rs#L49)). Backup vor DDL existiert (`needs_migration` → `backup_database`, [db.rs:36-45](app/src-tauri/src/db.rs#L36-L45)) — bei neuen DDL `needs_migration` erweitern.
- Neue Commands: `commands.rs` + Registrierung in [lib.rs:40](app/src-tauri/src/lib.rs#L40) + Binding in [api.ts](app/src/lib/api.ts).
- DB-Mutex-Invariante ([lib.rs:10-15](app/src-tauri/src/lib.rs#L10-L15)): `unchecked_transaction()` nur bei gehaltenem Guard.

---

## Plan A — Regel-Engine + Abo-Tracker

### A1 Match-Regeln: Modell + DB

- `schema.sql`: Tabelle
  ```sql
  CREATE TABLE IF NOT EXISTS match_rules (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 100,
      active INTEGER NOT NULL DEFAULT 1, recipient_clean TEXT NOT NULL,
      recipient_contains TEXT, purpose_contains TEXT, iban_equals TEXT,
      booking_type_equals TEXT, amount_min_cents INTEGER, amount_max_cents INTEGER,
      created_at TEXT NOT NULL
  );
  ```
- `models.rs`: `MatchRule` (serde camelCase). `db.rs`: `load_match_rules` (aktiv, `ORDER BY priority, id`), `upsert_match_rule`, `delete_match_rule`. `needs_migration`: Tabelle fehlt → Backup.
- Validierung in `upsert`: `recipient_clean` nicht leer, mind. eine Bedingung gesetzt, `amount_min <= amount_max`.
- Tests in `db.rs` (In-Memory, Muster `alias_and_rule_roundtrip`).

### A2 Matching-Logik

- Neues Modul `import/match_rule.rs`: `pub struct TxFields<'a> { recipient_raw, purpose, iban: Option, booking_type: Option, amount_cents }`, `impl MatchRule { pub fn matches(&self, tx: &TxFields) -> bool }`. AND aller gesetzten Bedingungen; `contains` case-insensitiv (`to_lowercase().contains`), `equals` getrimmt case-insensitiv. `pub fn first_match<'a>(rules: &'a [MatchRule], tx) -> Option<&'a MatchRule>`.
- [matcher.rs](app/src-tauri/src/import/matcher.rs) `categorize`: neuer Parameter `match_rules: &[MatchRule]` + `TxFields`; **erste Stufe** vor Alias. Treffer → `recipient_clean` aus Regel, Kategorie aus `rules.get(clean)` wie bei Alias-Pfad, `source = "match_rule"`.
- Call-Sites anpassen: `import_csv_file` ([commands.rs:71](app/src-tauri/src/commands.rs#L71)), `preview_csv_import`, `seed.rs` (leere Regeln übergeben).
- `needs_review_count`: `source != "rule" && source != "match_rule"`. Frontend `needsReview`-Filter in `get_transactions_impl` analog prüfen.
- Tests (Regression aus Review): zwei Zeilen `Kartenzahlung/-en` mit purpose „REWE …" / „SHELL …" → verschiedene `recipient_clean`; Priorität (niedriger gewinnt); inaktive Regel ignoriert; Betragsbereich; Regel ohne category_rule → `recipient_clean` gesetzt, Kategorie None.

### A3 Vorschau + Anwenden

- `commands.rs`:
  - `list_match_rules`, `upsert_match_rule(rule)`, `delete_match_rule(id)`.
  - `preview_match_rule(rule: MatchRule)` → `MatchPreview { affectedCount, manualCount, sample: Vec<Transaction> (max 20) }`. Lädt `id, recipient_raw, purpose, recipient_iban, booking_type, amount_cents, recipient_clean, category_source` aller Buchungen, filtert in Rust mit `matches`, zählt nur Zeilen mit `recipient_clean != rule.recipient_clean`. `manualCount` = davon `category_source = 'manual'`.
  - `apply_match_rule(id, overrideManual: bool)` → `i64` Anzahl. In Transaktion: `UPDATE transactions SET recipient_clean=?, category_source='match_rule' WHERE id IN (...)`, manuelle nur bei `overrideManual`.
  - `bulk_set_recipient(transactionIds: Vec<i64>, recipientClean)` → für Bulk aus Transaktions-Filter ohne Regel. Setzt `category_source='manual'`.
- lib.rs registrieren, api.ts Bindings + Typen `MatchRule`, `MatchPreview`.

### A4 UI Match-Regeln

- [CategoryManagement.tsx](app/src/views/CategoryManagement.tsx): Tabs „Kategorien" | „Match-Regeln" (Muster Sub-Tabs in [Transactions.tsx:429](app/src/views/Transactions.tsx#L429)).
- Neue Komponente `components/MatchRuleEditor.tsx`: Formular (Name, Ziel-Empfänger mit Datalist aus `getCategoryRules`, Bedingungen, Priorität, aktiv). `useQuery(["match-preview", form])` debounced 400 ms → Text „**47** Buchungen betroffen, 3 manuell gesetzt" + Sample-Tabelle. Buttons: „Speichern", „Speichern + auf bestehende anwenden" (Checkbox „manuell gesetzte überschreiben").
- Neue View-Sektion `views/MatchRules.tsx`: Tabelle (Prio, Name, Bedingungen kompakt, Ziel, aktiv-Toggle, Bearbeiten, Löschen, ▲▼ Priorität tauschen), „Neue Regel", „Auf bestehende anwenden" pro Zeile mit Vorschau-Count.
- Import-Vorschau ([Import.tsx](app/src/views/Import.tsx)): Quelle `match_rule` als „Regel" anzeigen.

### A5 Bulk-Rekategorisierung aus Transaktionen

- [Transactions.tsx](app/src/views/Transactions.tsx): Button „Gefilterte umbenennen… (N)" neben „CSV exportieren". Öffnet `MatchRuleEditor` im Modus `bulk`, vorbefüllt: `recipient_contains = search`, `purpose_contains = purposeSearch`, `amount_min/max = amountRange`. Ziel-Empfänger eingeben. Checkbox „Als Regel speichern (gilt für künftige Importe)": an → `upsert_match_rule` + `apply_match_rule`; aus → `bulk_set_recipient(filteredRows.map(id))`. Danach `invalidateQueries(["transactions"])`, `["recipient-counts"]`, `["dashboard-stats"]`.

### A6 Abo-Tracker (fixedCosts.ts ausbauen)

- `priceHistory(txs: FixedTx[]): PriceChange[]` — alle Änderungen chronologisch; `detectPriceChange` = `priceHistory(...).at(-1) ?? null` (refactor, Tests bleiben grün).
- `loadTimeline(groups: FixedCostGroup[], txs): MonthTotal[]` — Monatslast (Summe `monthlyEquivalentCents` der zum Monat gültigen Preise) pro Monat von erstem bis letztem Buchungsmonat; inaktive Gruppen enden mit letzter Buchung.
- `priceChangeImpact(groups, year): { increaseCentsPerYear, decreaseCentsPerYear, changes: (PriceChange & {recipient, intervalDays})[] }` — Δ × (12 / Monate-pro-Intervall).
- `FixedCostGroup` bekommt `priceHistory: PriceChange[]`.
- Tests: `fixedCosts.test.ts` erweitern (History mit 2 Änderungen, Timeline-Sprung bei Preisänderung, Impact jährlich vs. monatlich).

### A7 Abo-Tracker UI

- [FixedCosts.tsx](app/src/views/FixedCosts.tsx):
  - Kachel „Preiserhöhungen {Jahr}: +X €/Jahr" (Jahr-Select, default aktuelles Jahr).
  - Chart „Fixkosten-Monatslast im Zeitverlauf" (Recharts Line, `loadTimeline`).
  - Sektion „Preis-Timeline": chronologische Liste aller Änderungen (Datum, Empfänger→Link Transaktionen, alt→neu, Δ€, Δ%), Jahr-Filter.
  - Tabelle „Alle Fixkosten": Zeile aufklappbar → Preishistorie.

### Verifikation Plan A

- `cd app/src-tauri && cargo test` (Matcher-, DB-, match_rule-Tests grün).
- `cd app && pnpm vitest run` (fixedCosts).
- `pnpm tauri dev`: Regel „Kartenzahlung + purpose REWE → Rewe" anlegen, Vorschau zeigt Count, anwenden, Transaktionen zeigen „Rewe" mit Kategorie aus category_rules; CSV mit Kartenzahlung erneut importieren → Vorschau zeigt Quelle „Regel". Fixkosten: Timeline + Kachel plausibel gegen bekanntes Abo.

---

## Reihenfolge & Abhängigkeiten

A → B → C, außer: C1 (Badge) und C5 (Backup) sind unabhängig und klein — dürfen zwischen A und B eingeschoben werden. B2/C2 und B6/C4 teilen Code (Timeframe, `get_daily_totals`), einmal bauen.
