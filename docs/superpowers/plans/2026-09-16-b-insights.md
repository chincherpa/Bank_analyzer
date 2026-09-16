# Plan B — Analyse-Insights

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

## Plan B — Analyse-Insights

### B1 Aggregations-Fundament

- Command `get_monthly_category_totals(from, to)` → `Vec<MonthlyCategoryBucket { yearMonth, category0 (COALESCE 'Unkategorisiert'), category1, isFixed, incomeCents, expenseCents, count }>`. SQL analog `by_category_0` in `get_dashboard_stats` ([commands.rs:456](app/src-tauri/src/commands.rs#L456)), GROUP BY `substr(booking_day,1,7), cr.category_0, cr.category_1, COALESCE(cr.is_fixed,0)`.
- `lib/monthly.ts`: `sumByCategory(buckets)`, `sumByMonth(buckets)`, `pivot(buckets): Map<category, Map<yearMonth, cents>>`, `monthsBetween(from,to)`. Tests.

### B2 Jahresvergleich

- [timeframe.ts](app/src/lib/timeframe.ts): Presets `last12Months`, `lastYear`; `shiftMonths(range, ±1)`; `previousYearRange(from,to)` (gleiche Tage, Jahr −1). Tests für Schaltjahr/Monatsende.
- [TimeframePicker.tsx](app/src/components/TimeframePicker.tsx): Presets + ← → Buttons (nur wenn Range = ganzer Monat/Jahr; sonst um Range-Länge verschieben).
- [Dashboard.tsx](app/src/views/Dashboard.tsx): zweite Query `getDashboardStats(previousYearRange)`; Kacheln zeigen Δ (`+12 % · +340 €`, Farbe nach Richtung; für Ausgaben ist grün = weniger). `lib/compare.ts`: `delta(current, previous): {cents, percent|null}`. Tests.
- [CategoryTrends.tsx](app/src/views/CategoryTrends.tsx): Toggle „Vorjahr einblenden" → gestrichelte Linie; Tabelle Kategorie | aktuell | Vorjahr | Δ.

### B3 Budgets

- `schema.sql`: `budgets(id, category_0 TEXT NOT NULL, category_1 TEXT, monthly_cents INTEGER NOT NULL, active INTEGER DEFAULT 1, UNIQUE(category_0, category_1))`. `needs_migration` erweitern.
- Commands `get_budgets`, `upsert_budget`, `delete_budget`. models/api.
- `lib/budgets.ts`: `budgetStatus(budgets, monthlyBuckets, range, today)` → pro Budget `{ budgetCents (monthly × Monate im Range), spentCents, percent, projectedCents (linear nach verstrichenen Tagen, nur wenn Range = laufender Monat), state: ok|warn(>80)|over }`. Tests.
- View `views/Budgets.tsx` (Nav „Budgets"): Liste mit Fortschrittsbalken, Inline-Edit Betrag, Kategorie-Dropdown aus category_rules, „Neu". Dashboard: Widget „Budgets" Top-3 nach `percent` desc, Link zur View.

### B4 Anomalie-Feed

- `lib/insights.ts`: `buildInsights(input: { monthly: MonthlyCategoryBucket[], fixedGroups: FixedCostGroup[], recentTx: Transaction[], budgets: BudgetStatus[], today }): Insight[]`; `Insight { kind, severity: 'info'|'warn'|'alert', title, detail, link }`. Regeln v1 (Konstanten oben in Datei):
  1. Kategorie laufender Monat > Ø letzte 6 volle Monate × 1,4 und > 5 000 Cent.
  2. Fixkosten überfällig: `today − lastBookingDay > intervalDays + 15` und nicht `inactive` → `fixedCosts.ts` neue Funktion `isOverdue`.
  3. Einzelbuchung letzte 30 Tage > 3 × Median dieses Empfängers (≥ 4 Buchungen) oder > 50 000 Cent bei Empfänger mit < 4 Buchungen.
  4. Preisänderung Fixkosten in letzten 60 Tagen (aus `priceHistory`).
  5. Neuer Empfänger (erste Buchung ≤ 60 Tage) mit ≥ 2 Buchungen → „mögliches neues Abo".
  6. Budget `percent ≥ 90` vor Monatsende.
  Sortierung: severity, dann Betrag. Tests pro Regel mit synthetischen Daten.
- Dashboard: Sektion „Hinweise" ganz oben (max 8, „alle anzeigen"), klickbar → `/transactions?recipient=…` bzw. `/budgets`. Queries: monthly (24 Monate), fixed-transactions (bereits in Recurring), recentTx (30 Tage), budgets.

### B5 Empfänger-Profil

- Command `get_recipient_stats(recipientClean)` → `{ totalCents, count, avgCents, firstDay, lastDay, monthly: MonthlyBucket[], byCategory }`. Buchungen via bestehendes `getTransactions({recipientSearch})` — prüfen ob `recipient_search` LIKE oder exakt; für Profil exakten Filter `recipientExact` ergänzen.
- Route `/recipient/:name` → `views/RecipientProfile.tsx`: Kacheln, Monatsverlauf (Bar), Preishistorie (aus A6 wenn is_fixed), Kategorie-Regel inline bearbeiten (`upsertCategoryRule`), letzte 20 Buchungen, Link „alle Buchungen".
- Links umstellen: [Recurring.tsx](app/src/views/Recurring.tsx), FixedCosts-Tabelle, Dashboard Top-10, Transaktionen Empfänger-Zelle.

### B6 Kontostand

- `app_metadata` Key `balance_anchor` = JSON `{ "day": "YYYY-MM-DD", "cents": n }`. Commands `get_balance_anchor`, `set_balance_anchor`, `get_daily_totals(from,to)` → `[{day, netCents}]`.
- `lib/balance.ts`: `reconstruct(anchor, dailyTotals): BalancePoint[]` (vorwärts ab Anker addieren, rückwärts subtrahieren); `monthEndForecast(currentBalance, fixedGroups, variableMedianPerDay, today)`. Tests.
- Dashboard: Formular „Kontostand am [Datum] war [Betrag]" (klein, einklappbar), Line-Chart Saldo im Timeframe, Kachel „Erwartet Monatsende". Ohne Anker: Hinweis statt Chart.

### Verifikation Plan B

- `cargo test`, `pnpm vitest run`.
- Dev-App: Dashboard zeigt Δ zum Vorjahr; Budget anlegen → Balken; Hinweise-Feed zeigt bekannte Abo-Erhöhung; Profil einer Fixkosten-Position öffnet; Anker setzen → Saldo-Kurve endet heute beim Ankerwert (bei Anker = heute).

---

## Reihenfolge & Abhängigkeiten

A → B → C, außer: C1 (Badge) und C5 (Backup) sind unabhängig und klein — dürfen zwischen A und B eingeschoben werden. B2/C2 und B6/C4 teilen Code (Timeframe, `get_daily_totals`), einmal bauen.
