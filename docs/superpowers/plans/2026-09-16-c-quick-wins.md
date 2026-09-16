# Plan C — Quick Wins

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

## Plan C — Quick Wins

### C1 Nav-Badge „unkategorisiert"

- Command `get_review_count()` → `i64` (`category_source IS NULL OR = 'fuzzy'`, gleiche Bedingung wie `needs_review` in `get_transactions_impl`).
- [App.tsx](app/src/App.tsx) Nav: `useQuery(["review-count"])`, Badge neben „Transaktionen" wenn > 0, Klick → `/transactions?needsReview=1`. Transactions liest Param, setzt Filter `needsReview`. Nach Import/Bulk/Edit `invalidateQueries(["review-count"])`.

### C2 TimeframePicker-Erweiterung

- Deckungsgleich mit B2 (Presets `last12Months`, `lastYear`, `shiftMonths`). Wer zuerst kommt implementiert; anderer Plan verweist.

### C3 Ctrl+K Command-Palette

- `components/CommandPalette.tsx`, global in `App.tsx`, `keydown` Ctrl/Cmd+K, Esc schließt. Ein Input, Ergebnisse gruppiert:
  - Empfänger (aus `getCategoryRules` + `getRecipientTransactionCounts`, Prefix/Contains) → `/recipient/:name` (nach B5) bzw. `/transactions?recipient=`.
  - Kategorie → `/transactions?category0=`.
  - Betrag `>500`, `<-100`, `=49.99` → `/transactions?min=…&max=…`.
  - Datum `2025-03` / `2025` → setzt Timeframe-Store.
  - Views („Fixkosten", „Import" …).
- `lib/palette.ts`: `parseQuery(input): PaletteIntent[]` pure, Tests. Transactions liest neue Query-Params (`category0`, `min`, `max`, `needsReview`).

### C4 Kalender-Heatmap

- Command `get_daily_totals(from,to)` (= B6, geteilt).
- `views/Heatmap.tsx` (Nav „Kalender") mit ECharts `calendar` + `heatmap` (echarts bereits Dependency, Muster [SankeyDiagram.tsx](app/src/views/SankeyDiagram.tsx)). Jahr-Select. Darunter Balken „Ø Ausgaben pro Wochentag" (`lib/weekday.ts`, Tests). Klick auf Tag → `/transactions?from=…&to=…`.

### C5 Backup

- `db.rs`: `backup_database` `pub` machen, Rückgabe `PathBuf`. Command `create_backup()` → Pfad-String (Guard halten; SQLite-Datei kopieren ist bei WAL nur nach `PRAGMA wal_checkpoint(TRUNCATE)` konsistent — vorher ausführen). Command `list_backups()` → `[{path, createdAt, bytes}]` (Verzeichnis-Scan `*.backup-*`).
- `import_csv_file`: vor `unchecked_transaction` `backup_database` aufrufen; Backups mit Präfix `pre-import-`. Aufräumen: max 10 `pre-import-*` behalten (älteste löschen).
- UI: [Import.tsx](app/src/views/Import.tsx) Sektion „Backups": Button „Jetzt sichern", Liste mit Pfad + „Ordner öffnen" (`tauri-plugin-opener` `revealItemInDir`).

### C6 Saved Filter-Presets

- Tabelle `filter_presets(id, name TEXT UNIQUE, filter_json TEXT, created_at)`. Commands `list_filter_presets`, `save_filter_preset(name, filterJson)`, `delete_filter_preset(id)`.
- Transactions: Filter-State in ein Objekt `TransactionsFilterState` bündeln (search, purposeSearch, noteSearch, cat0/1/2, amountRange, sortKey/Dir, optional Timeframe). Dropdown „Preset ▾": laden, „Aktuellen Filter speichern…", löschen. `lib/filterPreset.ts`: serialize/deserialize mit Versionsfeld, Tests.

### Verifikation Plan C

- `cargo test`, `pnpm vitest run` (palette, weekday, filterPreset).
- Dev-App: Badge-Zahl = Anzahl in Review-Filter; Ctrl+K `>500` filtert; Heatmap Jahr wechselt; Backup-Datei erscheint im App-Data-Ordner und nach CSV-Import `pre-import-*`; Preset speichern/laden stellt Filter wieder her.

---

## Reihenfolge & Abhängigkeiten

A → B → C, außer: C1 (Badge) und C5 (Backup) sind unabhängig und klein — dürfen zwischen A und B eingeschoben werden. B2/C2 und B6/C4 teilen Code (Timeframe, `get_daily_totals`), einmal bauen.
