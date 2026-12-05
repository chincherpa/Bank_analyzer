# Gehaltsperioden-Verlauf im Dashboard — Design

Datum: 2026-12-05 · Größe: kleine Änderung (ein Graph, eine reine Lib-Funktion)

## Zweck

Kalendermonate passen schlecht zum echten Geldfluss: Gehalt kommt zwischen 23. und 30. Ein neuer Graph im bestehenden Dashboard zeigt pro **Gehaltsperiode** (Gehaltseingang bis Tag vor nächstem Gehaltseingang), wie das Geld über die Tage abnimmt — mehrere Perioden übereinander, damit man sieht, ob man diesmal schneller oder langsamer ausgibt als in früheren Perioden.

## Ziele

- Neuer Abschnitt im Dashboard (kein neues Dashboard, keine neue Route).
- Mehrere Gehaltsperioden auswählbar; jede als eigene Linie.
- x-Achse: Tage seit Gehaltseingang (Tag 0 = Gehaltstag). y-Achse: laufender Betrag.
- Startwert = Bertrandt-Gehalt. **Alle Buchungen der Periode zählen** (Entscheidung Nutzer, Variante B): Ausgaben senken die Linie, sonstige Einnahmen (Kindergeld, Erstattungen, PV-Einspeisung, private Überweisungen) heben sie. Endpunkt = was am Periodenende real übrig ist.

## Nicht-Ziele

- Keine Kategorie-Aufschlüsselung pro Periode.
- Keine konfigurierbare Gehaltsregel in der UI.
- Keine Herausrechnung eigener Umbuchungen (Sparen etc. zählt als Ausgabe, wie überall in der App).

## Periodenbildung

- Gehaltseingang = Transaktion mit `recipientClean` in `["Bertrandt", "VAIVA GmbH", "ASTech GmbH"]`, `amountCents > 0` **und** `purpose` enthält `"Lohn/Gehalt"`. (Nachtrag nach Review: 2022 kam Gehalt von VAIVA/ASTech; nur Bertrandt ergab eine 183-Tage-Periode. „greenflags“-Kleinbeträge zählen nicht.)
- Gehaltstage höchstens 3 Tage nach dem ersten Gehaltstag einer Periode werden zusammengefasst (Arbeitgeberwechsel VAIVA 27.10.2022 → Bertrandt 28.10.2022).
  - Grund: Bertrandt überweist auch Reisekosten-Erstattungen (z. B. 06.10.2025 73,80 €, 13.03.2026 335,51 €). Die starten keine Periode, sondern zählen als normale Einnahme in der laufenden Periode.
- Regel als exportierte Konstante in `lib/salaryPeriods.ts` (Arbeitgeber-Liste + Vwz-Muster) — bei Jobwechsel eine Zeile.
- Offene Periode endet am letzten importierten Buchungstag, nicht heute (Nachtrag nach Review).
- Periode i = `[Gehaltstag_i, Gehaltstag_{i+1} − 1 Tag]`. Letzte Periode läuft bis heute (unvollständig).
- Vor dem ersten Gehaltseingang: keine Periode.

## Berechnung

- Daten: `getDailyTotals` (Netto pro Tag, alle Buchungen) über gesamten Zeitraum ab erstem Gehalt + `getTransactions({ recipientExact: "Bertrandt" })` für die Gehaltstage. Keine Rust-Änderung.
- Neue reine Funktion in `app/src/lib/salaryPeriods.ts`:
  - `findSalaryPeriods(transactions, today)` → Liste `{ startDay, endDay, salaryCents, isSpecialPayment, isOpen }`.
  - `periodSeries(period, dailyTotals)` → Punkte `{ dayIndex, date, runningCents }` für jeden Kalendertag der Periode (Tage ohne Buchung übernehmen den Vortageswert).
  - Laufender Betrag = kumulierte Netto-Summe aller Buchungen ab Tag 0, inkl. Gehalt selbst. Tag 0 = Gehalt + übrige Buchungen des Gehaltstags.
- Vitest-Tests wie bei `balance.ts` / `compare.ts`: Erstattung startet keine Periode, Lücken-Tage, offene letzte Periode, Sonderzahlungs-Markierung.

## Darstellung (meine Calls, korrigierbar)

```
Gehaltsperioden
[✓ Nov 26 (laufend)] [✓ Okt 26] [✓ Sep 26] [ Aug 26] [ Jul 26] [ Jun 26 ★] …  ← Chips, scrollbar
€ 3.6k ┤●
       │ ╲___                      ── Nov 26 (gestrichelt, bis heute)
       │  ╲  ╲___                  ── Okt 26
       │   ╲___  ╲___  ↑ Kindergeld── Sep 26
     0 ┼────────────────────────── (Nulllinie hervorgehoben)
        0     10     20    30  Tage seit Gehalt
```

- Platzierung: direkt unter „Einnahmen/Ausgaben pro Monat“.
- Unabhängig vom TimeframePicker — Perioden werden explizit gewählt.
- Auswahl: Chip-Leiste, neueste zuerst. Label = Datumsspanne „29.07.–26.08.26“ (Nachtrag: Monatslabel war missverständlich); Tooltip auf Chip zeigt Gehaltsbetrag.
- Standard: laufende Periode + die 3 vorherigen. Maximal 8 gleichzeitig (Palette `COLORS` aus Dashboard), weitere Chips dann deaktiviert.
- Laufende Periode gestrichelt.
- Sonderzahlung (Gehalt > 1,3 × Median aller Gehälter, z. B. Urlaubs-/Weihnachtsgeld) mit ★ am Chip markiert.
- Tooltip im Graph: „Tag n“ + pro Linie Datum und Betrag (`formatCents`).
- Nulllinie sichtbar (`ReferenceLine y={0}`), da Linien unter null fallen können.
- Leerzustand: kein Gehaltseingang gefunden → kurzer Hinweistext statt Graph.
- Auswahl wird nicht persistiert (Reset bei Neustart).

## Ansätze

1. **Frontend-Lib + vorhandene Abfragen** — gewählt. Nutzt `getDailyTotals` und `getTransactions`, Logik testbar in TS, kein Rust.
2. Eigener Rust-Befehl `get_salary_periods` — verworfen: mehr Code an zwei Stellen, ~120 Perioden bringen keinen Performance-Vorteil.
3. Konfigurierbare Gehaltsregel in Einstellungen — verworfen: eigene UI für einen Arbeitgeber, Konstante reicht.

## Dem Builder überlassen

- Komponentenschnitt (eigene Komponente `SalaryPeriodChart` vs. inline im Dashboard — Komponente bevorzugt, Dashboard ist schon 379 Zeilen).
- Genaues Styling der Chips (an bestehende CSS-Klassen anlehnen).
