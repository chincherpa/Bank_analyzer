Habe App durchgesehen. Status: Dashboard, Transaktionen, Sankey, Trends, Fixkosten (Intervall-Erkennung), Wiederkehrend, Duplikate, Kategorien, Import. Ein Konto, Sparkasse-CSV, 11 Jahre Daten (2015–2026). Solide Basis. Was fehlt = Insight-Schicht oben drauf. Ideen, nach Wirkung sortiert:

Top-Kandidaten (hoher Nutzen, mittlerer Aufwand)
Budgets pro Kategorie — Monatsziel setzen, Fortschrittsbalken, rot bei Überschreitung. Klassiker, fehlt komplett. Neue Tabelle budgets, ein Widget auf Dashboard.
Jahresvergleich (YoY) — gleicher Monat/Kategorie vs. Vorjahr, Delta in % und €. 11 Jahre Daten = Goldgrube, bisher ungenutzt. Zeitraum A vs B Vergleichsmodus im TimeframePicker.
Anomalie-Feed auf Dashboard — "Lebensmittel +40% vs. Ø 6 Monate", "Fixkosten Netflix seit 2 Monaten nicht gebucht", "Einzelbuchung 850€ ungewöhnlich". Nutzt Fixkosten-Intervalle, die schon da sind. Macht App von Archiv → Berater.
Regel-Engine erweitern — Bedingungen: Verwendungszweck enthält X, Betrag zwischen, IBAN, Buchungsart. Löst "Kartenzahlung/-en"-Problem aus Review dauerhaft. Plus Bulk-Rekategorisierung mit Vorschau ("47 Buchungen betroffen").
Eigene Umbuchungen erkennen — account_number Spalte existiert, Spec sagt ein Konto. Tagesgeld/Kreditkarte/Depot importieren, Transfers zwischen eigenen Konten matchen (gleicher Betrag ±2 Tage, Gegenvorzeichen) und aus Einnahmen/Ausgaben rausrechnen. Sonst Sparquote falsch.
Abo-Tracker — Recurring zeigt schon "geändert von". Ausbauen: Preishistorie pro Abo, Summe "Deine Abos kosten X €/Jahr", Preiserhöhungs-Timeline.
Empfänger-Profil — Klick auf Empfänger → Mini-Dashboard: Summe, Anzahl, Ø, Verlauf-Sparkline, Kategorie. Aktuell nur Link auf gefilterte Tabelle.
Kontostand-Rekonstruktion — Sparkasse-CSV hat kein Saldo. Ein Ankerwert (heute: X €) + alle Buchungen rückwärts = Saldo-Verlauf über 11 Jahre. Cashflow-Prognose Monatsende: Fixkosten offen + Median variabel.
Quick Wins (klein, spürbar)
Badge im Nav: "12 unkategorisiert"
TimeframePicker: ← → Monat vor/zurück, "Letzte 12 Monate", "Vorjahr"
Ctrl+K Command-Palette: Empfänger, Kategorie, >500, Datum
Kalender-Heatmap: Ausgaben pro Tag, Wochentagsmuster
Backup-Button + Auto-Backup vor jedem Import (Migration-Backup existiert schon)
Undo für Löschen/Kategorie-Änderung (audit log)
Saved Filter-Presets in Transaktionen
Größer / später
Jahresrückblick ("Wrapped für Geld"): Top-Händler, teuerster Monat, größte Änderung, als HTML/PDF
Steuer-Export: Spenden, Handwerker §35a, Versicherungen pro Jahr
Split-Buchungen: Amazon 50€ → 30€ Bücher + 20€ Haushalt
CAMT.053 XML / MT940 Import: Sparkasse bietet an, robuster als CSV
LLM-Kategorisierung für Unbekanntes (lokal Ollama oder Claude API), Chat "Wieviel Restaurants 2024?" → SQL
Meine Empfehlung als erstes Paket: 3 + 2 + Quick-Wins Nav-Badge/Timeframe-Pfeile. Anomalie-Feed macht Dashboard sofort interessanter, YoY hebt 11 Jahre Daten.

Frage: welche Richtung zieht dich? Analyse-Insights (1–3, 6–8), Datenqualität (4, 5), oder Workflow (Quick Wins)?