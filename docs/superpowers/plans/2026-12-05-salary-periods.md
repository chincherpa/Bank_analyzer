# Gehaltsperioden-Verlauf Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Neuer Graph im bestehenden Dashboard, der ausgewählte Gehaltsperioden (Bertrandt-Gehalt bis Tag vor nächstem) als laufenden Betrag über „Tage seit Gehalt“ übereinanderlegt.

**Architecture:** Reine TS-Lib `app/src/lib/salaryPeriods.ts` bildet Perioden aus Bertrandt-Transaktionen und baut Tagesreihen aus `getDailyTotals`. Eine neue Komponente `app/src/components/SalaryPeriodChart.tsx` holt die Daten per react-query, zeigt Chip-Auswahl + Recharts-`LineChart`, und wird im Dashboard unter „Einnahmen/Ausgaben pro Monat“ eingehängt. Keine Rust-Änderung.

**Tech Stack:** React 18 + TypeScript, @tanstack/react-query, recharts, vitest (`pnpm test`), Tauri-Commands `get_transactions` / `get_daily_totals` (bestehend).

**Spec:** `docs/superpowers/specs/2026-12-05-salary-periods-design.md`

## Global Constraints

- Gehaltseingang = `recipientClean === "Bertrandt"` UND `amountCents > 0` UND `purpose` enthält `"Lohn/Gehalt"`. Regel als exportierte Konstante `SALARY_RULE = { recipient: "Bertrandt", purposeIncludes: "Lohn/Gehalt" }`.
- Alle Buchungen der Periode zählen (Netto aus `getDailyTotals`), inkl. Gehalt selbst; Tag 0 = Gehaltstag.
- Periode i endet am Tag vor Gehaltstag i+1; letzte Periode endet `today` und ist `isOpen: true`.
- Sonderzahlung: `salaryCents > 1.3 × Median` aller Gehälter.
- Standardauswahl: laufende Periode + 3 vorherige. Max. 8 gleichzeitig (Farben = Dashboard-`COLORS`).
- Graph unabhängig vom TimeframePicker. Auswahl nicht persistiert.
- Alle UI-Texte deutsch. Beträge mit `formatCents` aus `lib/format.ts`.
- Datumsrechnung auf ISO-Strings `YYYY-MM-DD`, Tage via `Date.UTC` iterieren (keine lokale-Zeitzonen-Verschiebung).

## Review Focus

1. Zwei „Lohn/Gehalt“-Buchungen am selben Tag (z. B. Nachzahlung) → eine Periode, `salaryCents` summiert, keine 0-Tage-Periode. Test in Task 1.
2. `getTransactions` liefert absteigend sortiert → Perioden trotzdem chronologisch korrekt. Test in Task 1 (Input umgekehrt).
3. Bertrandt-Erstattung (ohne „Lohn/Gehalt“) oder negative Bertrandt-Buchung (Rückbuchung) → startet keine Periode. Test in Task 1.
4. Tage ohne Buchung innerhalb der Periode → Wert vom Vortag übernommen, Punkt existiert trotzdem (lückenlose x-Achse). Test in Task 1.
5. Perioden unterschiedlicher Länge im selben Graph → kürzere Linie endet, längere läuft weiter (Zeilen ohne Wert = `undefined`, nicht 0). Test in Task 1 (`mergeSeries`).

---

### Task 1: Lib `salaryPeriods.ts`

**Files:**
- Create: `app/src/lib/salaryPeriods.ts`
- Test: `app/src/lib/salaryPeriods.test.ts`

**Interfaces:**
- Consumes: `Transaction`, `DailyTotal` aus `app/src/lib/api.ts` (nur Felder `bookingDay`, `amountCents`, `recipientClean`, `purpose` bzw. `day`, `netCents`).
- Produces:
  ```ts
  export const SALARY_RULE: { recipient: string; purposeIncludes: string };
  export interface SalaryPeriod {
    id: string;              // = startDay
    startDay: string;        // YYYY-MM-DD, Gehaltstag
    endDay: string;          // YYYY-MM-DD, inkl.
    salaryCents: number;
    isSpecialPayment: boolean;
    isOpen: boolean;
    label: string;           // "Okt 26" (Monat des startDay, deutsche Kurzform, 2-stelliges Jahr)
  }
  export interface PeriodPoint { dayIndex: number; date: string; runningCents: number; }
  export function findSalaryPeriods(
    txs: Pick<Transaction, "bookingDay" | "amountCents" | "recipientClean" | "purpose">[],
    today: string
  ): SalaryPeriod[];        // neueste zuerst
  export function periodSeries(period: SalaryPeriod, daily: DailyTotal[]): PeriodPoint[];
  export function mergeSeries(
    series: { id: string; points: PeriodPoint[] }[]
  ): Array<{ dayIndex: number } & Record<string, number | undefined>>;
  export function defaultSelection(periods: SalaryPeriod[]): string[]; // ids, max 4 (neueste zuerst)
  export const MAX_SELECTED = 8;
  ```
  Monatskürzel: `["Jan","Feb","Mär","Apr","Mai","Jun","Jul","Aug","Sep","Okt","Nov","Dez"]`.

- [ ] **Step 1: Write failing tests** in `salaryPeriods.test.ts` (Stil wie `balance.test.ts`: `describe`/`test`/`expect`, Helper `tx(day, cents, purpose, recipient = "Bertrandt")`):

  `findSalaryPeriods`:
  - `"splits at each Lohn/Gehalt booking; period ends the day before the next salary"` — Gehälter 2026-07-29 (351027), 2026-08-27 (351027), today `2026-09-10` → 2 Perioden, neueste zuerst: `{ startDay: "2026-08-27", endDay: "2026-09-10", isOpen: true, label: "Aug 26" }`, `{ startDay: "2026-07-29", endDay: "2026-08-26", isOpen: false, label: "Jul 26" }`.
  - `"Bertrandt reimbursement without Lohn/Gehalt does not start a period"` — zusätzlich 2026-08-05 `+7380` purpose `"0530021756/30.9.2025Collum Lutz Sibiu"` → weiterhin 2 Perioden.
  - `"negative Bertrandt booking and other recipients are ignored"` — `-351027` Bertrandt „Lohn/Gehalt“ und `+77700` „Familienkasse“ → keine zusätzliche Periode.
  - `"two salary bookings on the same day form one period with summed salary"` — 2026-08-27 351027 + 2026-08-27 10000 → eine Periode ab 08-27, `salaryCents: 361027`.
  - `"input order does not matter"` — gleiche Daten wie Test 1 umgekehrt → identisches Ergebnis.
  - `"marks salaries above 1.3x median as special payment"` — Gehälter 351027, 351027, 507509, 351027 → nur die 507509-Periode `isSpecialPayment: true`.
  - `"returns empty list without salary bookings"` → `[]`.

  `periodSeries`:
  - `"running sum starts with day-0 net (salary plus same-day bookings) and carries forward on empty days"` — Periode 2026-08-27..2026-08-30; daily `[{2026-08-27, 351027 - 5000}, {2026-08-29, -20000}]`, plus ein Eintrag 2026-08-26 und 2026-08-31 (außerhalb, ignoriert) → `[{0,"2026-08-27",346027},{1,"2026-08-28",346027},{2,"2026-08-29",326027},{3,"2026-08-30",326027}]`.
  - `"income inside the period raises the line"` — +77700 an Tag 2 → Wert steigt um 77700.

  `mergeSeries`:
  - `"rows by dayIndex; shorter series leave undefined, not 0"` — Serie a 3 Punkte, b 2 Punkte → 3 Zeilen, Zeile `dayIndex: 2` hat `a` gesetzt, `"b" in row` ist `false` oder `row.b === undefined`.

  `defaultSelection`:
  - `"picks the 4 newest periods"` — 6 Perioden → ids der ersten 4 in Eingabereihenfolge; bei 2 Perioden → beide.

- [ ] **Step 2: Run tests, verify fail**

  Run: `cd app && pnpm test -- salaryPeriods`
  Expected: FAIL (`Cannot find module './salaryPeriods'` bzw. Exporte fehlen).

- [ ] **Step 3: Implement** `app/src/lib/salaryPeriods.ts` mit den Signaturen oben.
  - `findSalaryPeriods`: filtern nach `SALARY_RULE`, nach `bookingDay` gruppieren (Summe), aufsteigend sortieren, Periodenenden = nächster Start − 1 Tag bzw. `today`, Median über `salaryCents` der gruppierten Tage, Ergebnis umkehren.
  - `periodSeries`: `Map(day → netCents)`, von `startDay` bis `endDay` per `Date.UTC` tageweise iterieren, kumulieren.
  - `mergeSeries`: Zeile pro `dayIndex` von 0 bis max Länge − 1; Schlüssel = Serien-`id`, nur setzen wenn Punkt existiert.

- [ ] **Step 4: Run tests, verify pass**

  Run: `cd app && pnpm test -- salaryPeriods`
  Expected: alle Tests PASS. Danach `pnpm test` gesamt grün.

- [ ] **Step 5: Commit**

  ```bash
  git add app/src/lib/salaryPeriods.ts app/src/lib/salaryPeriods.test.ts
  git commit -m "feat: salary period computation lib"
  ```

---

### Task 2: `SalaryPeriodChart` + Dashboard-Einbindung

**Files:**
- Create: `app/src/components/SalaryPeriodChart.tsx`
- Modify: `app/src/views/Dashboard.tsx` (Import + Einhängen direkt nach dem `</ResponsiveContainer>` des Charts „Einnahmen/Ausgaben pro Monat“, ca. Zeile 338; `COLORS` exportieren oder als Prop übergeben)
- Modify: `app/src/App.css` (Chip-Klassen)

**Interfaces:**
- Consumes: alles aus Task 1; `getTransactions({ recipientExact: SALARY_RULE.recipient })`, `getDailyTotals({ fromDate, toDate })` aus `lib/api.ts`; `formatCents`.
- Produces: `export function SalaryPeriodChart({ colors }: { colors: string[] }): JSX.Element`.

- [ ] **Step 1: Komponente bauen**
  - Query 1 `["salary-transactions"]` → `getTransactions({ recipientExact: "Bertrandt" })` → `findSalaryPeriods(txs, todayIso)`.
  - Query 2 `["daily-totals", "salary-periods", oldestStartDay, today]` → `getDailyTotals({ fromDate: oldestStartDay, toDate: today })`, `enabled` erst wenn Perioden da sind.
  - State `selected: string[]`, initial `defaultSelection(periods)` sobald Perioden geladen (einmalig).
  - Überschrift `<h3>Gehaltsperioden</h3>`.
  - Chip-Leiste: `<div className="period-chips">` mit `<button className="period-chip" aria-pressed>` pro Periode, neueste zuerst; Text `label` + `" ★"` wenn `isSpecialPayment` + `" (laufend)"` wenn `isOpen`; `title` = `"27.08.2026 – 26.09.2026 · Gehalt 3.510,27 €"` (Datum `DD.MM.YYYY`). Nicht gewählte Chips `disabled` wenn `selected.length >= MAX_SELECTED`.
  - `ResponsiveContainer height={300}` + `LineChart data={mergeSeries(...)}`: `XAxis dataKey="dayIndex"` mit Label „Tage seit Gehalt“, `YAxis tickFormatter={formatCents} width={90}`, `ReferenceLine y={0}`, je gewählter Periode `<Line dataKey={id} name={label} stroke={colors[selectedIndex % colors.length]} dot={false} connectNulls={false} strokeDasharray={isOpen ? "5 5" : undefined} />`, `Legend`.
  - Tooltip: `labelFormatter` → `"Tag n"`; `formatter` → `formatCents(value)` plus Datum des Punktes (`startDay + dayIndex`).
  - Leerzustand: keine Perioden → `<p>Kein Gehaltseingang (Bertrandt, „Lohn/Gehalt“) gefunden.</p>` statt Chart.
- [ ] **Step 2: Im Dashboard einhängen** an der genannten Stelle: `<SalaryPeriodChart colors={COLORS} />`.
- [ ] **Step 3: CSS** `.period-chips` (flex, wrap, gap), `.period-chip` + `[aria-pressed="true"]` hervorgehoben + `:disabled` gedimmt; Farben an bestehende Buttons in `App.css` anlehnen.
- [ ] **Step 4: Verify**

  Run: `cd app && pnpm build`
  Expected: `tsc` ohne Fehler, Vite-Build erfolgreich. `pnpm test` grün.

  Run: `cd app && pnpm tauri dev` — Dashboard öffnen.
  Expected: Abschnitt „Gehaltsperioden“ unter Monats-Balken; 4 Chips vorgewählt, laufende Periode gestrichelt; Jun/Nov-Chips mit ★; Klick toggelt Linie; Linien starten bei ~3.510 € (Jun ~5.075 €); Okt-2025-Periode nicht durch 73,80-€-Erstattung geteilt.
- [ ] **Step 5: Commit**

  ```bash
  git add app/src/components/SalaryPeriodChart.tsx app/src/views/Dashboard.tsx app/src/App.css
  git commit -m "feat: salary period chart on dashboard"
  ```
