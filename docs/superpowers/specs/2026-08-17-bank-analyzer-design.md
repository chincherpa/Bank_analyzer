# Bank-Analyzer — Design Spec

Datum: 2026-08-17
Status: Approved (brainstorming), bereit für Implementation-Plan

## 1. Ziel

Tauri-Desktop-App (Windows) zur Analyse eines Bankkontos. Ersetzt das
bisherige Excel-basierte Tooling (`old_analyzer.csv`, `werte.csv`,
`mapping.csv`). Der Nutzer zieht Kontoauszug-CSV-Exporte der Sparkasse
per Drag&Drop auf die App; neue Buchungen werden erkannt, automatisch
kategorisiert (mit manueller Review für Unbekanntes) und in eine
lokale SQLite-Datenbank übernommen. Darauf aufbauend: Dashboards für
Einnahmen/Ausgaben, Kategorien-Trends, Zeitraum-Filter, wiederkehrende
Zahlungen.

Einzelnutzer, ein Konto, lokal, kein Server/Cloud-Sync.

## 2. Tech-Stack

- **Shell:** Tauri 2
- **Paketmanager:** pnpm
- **Frontend:** React 18 + TypeScript + Vite
- **Charts:** Recharts
- **State/Data-Fetching:** React Query (Tauri-Commands als Query-Funktionen) + leichter Client-State (Zustand) für Filter/Timeframe
- **Backend:** Rust
  - `rusqlite` — SQLite-Zugriff (sync, kein Server nötig)
  - `csv` — CSV-Parsing
  - `encoding_rs` — ISO-8859-1 → UTF-8 (Bank-Exports sind nicht UTF-8)
  - `strsim` — Jaro-Winkler-Distanz für Fuzzy-Matching
  - `sha2` — Dedup-Hash
  - `serde`/`serde_json` — Tauri-Command-Payloads

### Rust-Modulstruktur (`src-tauri/src/`)

```
db.rs              — Connection, Migrations, Queries
import/
  parser.rs        — rohes Sparkasse-CSV parsen (Encoding, deutsche Zahlen/Datum)
  matcher.rs        — Empfänger normalisieren + kategorisieren (Alias → Rule → Fuzzy → Unbekannt)
  dedup.rs          — SHA256-Hash-Berechnung + Duplikat-Check
  seed.rs           — Erststart-Import aus Umsaetze2.csv + mapping.csv + werte.csv
commands.rs         — Tauri-Commands (Frontend-API)
models.rs           — Rust-Structs für Transaction, CategoryRule, Alias
```

## 3. Datenmodell (SQLite)

Beträge grundsätzlich als **Integer Cent**, nie Float.

```sql
CREATE TABLE transactions (
    id              INTEGER PRIMARY KEY,
    account_number  TEXT NOT NULL,
    booking_datetime TEXT NOT NULL,   -- ISO 8601
    booking_day     TEXT NOT NULL,    -- YYYY-MM-DD
    value_date      TEXT,             -- YYYY-MM-DD
    amount_cents    INTEGER NOT NULL,
    booking_key     TEXT,
    booking_type    TEXT,
    recipient_raw   TEXT NOT NULL,
    recipient_iban  TEXT,
    recipient_bic   TEXT,
    creditor_id     TEXT,
    mandate_ref     TEXT,
    mandate_date    TEXT,
    purpose         TEXT,             -- zusammengefasste Vwz.0-17 Felder
    recipient_clean TEXT,             -- normalisierter Name, NULL wenn unbekannt
    category_0      TEXT,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT,             -- Offline/Online/Gebühr/wiederkehrende Gebühr/wiederkehrende Gutschrift/Gutschrift
    direction       TEXT NOT NULL,    -- 'Einnahme' | 'Ausgabe', aus amount_cents-Vorzeichen abgeleitet
    dedup_hash      TEXT NOT NULL UNIQUE,
    category_source TEXT,             -- 'seed' | 'rule' | 'fuzzy' | 'manual' | NULL (unkategorisiert)
    source_file     TEXT NOT NULL,
    imported_at     TEXT NOT NULL
);
CREATE INDEX idx_tx_booking_day ON transactions(booking_day);
CREATE INDEX idx_tx_category ON transactions(category_0, category_1, category_2);
CREATE INDEX idx_tx_recipient ON transactions(recipient_clean);

CREATE TABLE category_rules (
    id              INTEGER PRIMARY KEY,
    recipient_clean TEXT NOT NULL UNIQUE,
    category_0      TEXT NOT NULL,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT
);

CREATE TABLE recipient_aliases (
    id              INTEGER PRIMARY KEY,
    raw_pattern     TEXT NOT NULL UNIQUE,  -- lowercased/getrimmter Original-Empfänger-String
    recipient_clean TEXT NOT NULL
);

CREATE TABLE import_batches (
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

**Dedup-Hash:** `SHA256(booking_day + '|' + amount_cents + '|' + recipient_raw + '|' + purpose)`,
robust gegen überlappende Export-Zeiträume (siehe `old/`-Dateien, die
sich in ihren Datumsbereichen überschneiden).

## 4. Datenfluss

### 4.1 Erststart (Seed)

Bedingung: `transactions`-Tabelle leer.

1. `mapping.csv` parsen → `recipient_aliases` befüllen (Spalte `old` →
   `raw_pattern`, Spalte `new` → `recipient_clean`).
2. `werte.csv` parsen → `category_rules` befüllen (`Name` →
   `recipient_clean`, `Kategorie 0/1/2` → `category_0/1/2`, `Fix` →
   `is_fixed`, `OnOff` → `flow_type`).
3. `Umsaetze2.csv` (Basis-Datei, bereits kategorisiert von Nutzer)
   zeilenweise parsen → direkt in `transactions` übernehmen, dabei die
   **in der Datei bereits vorhandenen** `Kategorie_0/1/2/fix/OnOff`-
   Werte übernehmen (`category_source = 'seed'`), kein
   Fuzzy-Matching nötig, da schon kategorisiert. Rein rechnerische
   Excel-Spalten (Kontostand, kumuliert *, Monat Kategorie/Empfänger,
   Analyse, Spalte1/3/4, "doppelt?", Amazon Order ID) werden
   ignoriert/nicht übernommen.
4. Dedup-Hash pro Zeile berechnen und speichern, damit künftige
   Drag&Drop-Importe Überschneidungen erkennen.

### 4.2 Laufender Import (Drag&Drop)

Erwartetes Dateiformat: roher Sparkasse-Export wie in `old/umsaetze-*.csv`
(Semikolon-getrennt, ISO-8859-1, deutsches Zahlen-/Datumsformat,
Spalten `Kontonummer;Datum/Zeit;Buchungstag;Wertstellung;Soll/Haben;
Buchungsschlüssel;Buchungsart;Empfänger/Auftraggeber Name;...;Vwz.0..17;
End-to-End-Identifikation`).

1. Datei einlesen (Encoding-Erkennung/-Konvertierung), CSV parsen.
2. Pro Zeile: Dedup-Hash berechnen, gegen DB prüfen → Duplikate zählen
   und überspringen.
3. Für neue Zeilen: Empfänger kategorisieren, Priorität:
   1. Exakter Treffer `raw_pattern` in `recipient_aliases` (nach
      Lowercase+Trim) → `recipient_clean` bekannt → Kategorie aus
      `category_rules` → `category_source='rule'`.
   2. Kein Alias-Treffer, aber Fuzzy-Match (Jaro-Winkler ≥ 0.85) gegen
      bekannte `recipient_clean`-Werte → Vorschlag,
      `category_source='fuzzy'`, im Review als "Vorschlag" markiert.
   3. Kein Treffer → `recipient_clean=NULL`, `category_source=NULL`,
      landet in Review-Inbox als "unbekannt".
4. Ergebnis-Zusammenfassung ans Frontend: neu/dupliziert/
   auto-kategorisiert/review-nötig/übersprungen (defekte Zeilen).
5. **Import-Review-Screen:** Tabelle aller Zeilen mit
   `category_source IN ('fuzzy', NULL)`. Nutzer bestätigt Fuzzy-
   Vorschläge oder wählt/erstellt Kategorie (Autocomplete über
   vorhandene `category_0/1/2`-Werte). Bestätigung schreibt:
   - die Transaktion mit finaler Kategorie, `category_source='manual'`
   - Upsert in `recipient_aliases` (raw_pattern → recipient_clean)
   - Upsert in `category_rules` (recipient_clean → Kategorie), damit
     künftige Importe automatisch matchen.
6. Erst nach Bestätigung (oder wenn keine Reviews nötig) wird der
   gesamte Batch in einer SQLite-Transaction committed; `import_batches`
   protokolliert den Import.

## 5. UI / Views

### Dashboard
- Timeframe-Picker (Monat / Quartal / Jahr / Custom-Range / Gesamt),
  global, beeinflusst alle Widgets darunter.
- Stat-Tiles: Einnahmen, Ausgaben, Netto (Sparquote).
- Einnahme/Ausgabe-Verlauf über Zeit (Bar/Area-Chart, Monatsgranularität).
- Kategorie-Breakdown (Donut/Treemap), Drill-Down `category_0` →
  `category_1` → `category_2` per Klick.
- Fixkosten vs. variable Ausgaben (aus `is_fixed`).
- Top-10-Empfänger nach Ausgabensumme im gewählten Zeitraum.

### Transaktionen
- Tabelle, filterbar (Zeitraum, Kategorie 0/1/2, Empfänger-Suche,
  Betragsbereich, Fix/Variable, Online/Offline), sortierbar.
- Inline-Kategorie-Edit pro Zeile: Auswahl "nur diese Transaktion"
  oder "Regel für diesen Empfänger aktualisieren" (schreibt in
  `category_rules`).
- CSV-Export der aktuell gefilterten Ansicht.

### Kategorie-Trends
- Eine oder mehrere Kategorien als Linien-Chart über Zeit.
- Jahr-über-Jahr-Vergleich (gleicher Zeitraum, verschiedene Jahre
  übereinandergelegt).

### Wiederkehrende Zahlungen
- Liste aller `is_fixed=1`-Posten, gruppiert nach Empfänger,
  Betragsverlauf sichtbar (Erkennung von Preiserhöhungen).

### Import
- Drag&Drop-Zone (akzeptiert `.csv`), Fortschrittsanzeige.
- Review-Screen (siehe 4.2).
- Import-Historie (`import_batches`-Log, chronologisch).

### Kategorie-Verwaltung
- Tabelle `category_rules` + `recipient_aliases`, editierbar.
- Zusammenführen von zwei Aliasen/Regeln (z.B. zwei Empfänger-
  Schreibweisen, die dieselbe Kategorie haben sollen).

## 6. Error Handling

- Defekte CSV-Zeilen (kaputtes Datum/Betrag, Encoding-Fehler) brechen
  den Import nicht ab — werden gesammelt, gezählt, im Review-Screen
  mit Grund aufgelistet, nicht in die DB übernommen.
- SQLite-Datei liegt im Tauri App-Data-Verzeichnis. Vor Schema-
  Migrationen wird eine Kopie der DB-Datei als Backup angelegt.
- Import läuft in einer SQLite-Transaction — Fehler mitten im Batch
  → kompletter Rollback, kein halb-importierter Zustand.

## 7. Testing

- Rust `cargo test` für: Parser (deutsche Zahlen `"-1.234,56 €"` →
  Cent-Integer, deutsches Datum `"31.12.2025"` → ISO, ISO-8859-1-
  Decoding), Matcher (Alias-Priorität, Fuzzy-Threshold-Verhalten),
  Dedup-Hash-Stabilität — mit echten Dateien aus `old/` als Testdaten.
- Kein automatisiertes E2E/Frontend-Testing in v1 (YAGNI) — manuelles
  Durchspielen mit den vorhandenen alten CSV-Dateien.

## 8. Out of Scope (v1)

- Mehrere Konten/Banken gleichzeitig (Schema erlaubt es via
  `account_number`, aber keine Multi-Konto-UI).
- Cloud-Sync, Mehrbenutzer, Mobile.
- Budget-Planung/Soll-Ist-Vergleich (potenzielle spätere Erweiterung).
- Automatisierte E2E-Tests.

## 9. Offene Risiken

- `Umsaetze2.csv`-Spaltenzahl variiert leicht je nach Zeile (manche
  Zeilen z.B. ohne `Amazon Order ID`) — Parser muss tolerant gegenüber
  fehlenden Spalten am Zeilenende sein.
- Fuzzy-Match-Threshold (0.85) ist eine erste Schätzung, ggf. nach
  echten Testläufen mit `old/`-Dateien nachjustieren.
