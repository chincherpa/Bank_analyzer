import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { getTransactions, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore, previousYearRange } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { delta, formatDelta, deltaColor } from "../lib/compare";

const NO_CATEGORY = "Ohne Kategorie";

/** "2024-03" -> "2025-03" — aligns a previous-year bucket under the current year's same month. */
function alignToNextYear(yearMonth: string): string {
  const [y, m] = yearMonth.split("-");
  return `${Number(y) + 1}-${m}`;
}

/** Sum of expense cents (positive) per calendar month, optionally filtered to one category. */
function expensesByMonth(txs: Transaction[], selectedCategory: string): Map<string, number> {
  const buckets = new Map<string, number>();
  for (const t of txs) {
    if (t.amountCents >= 0) continue;
    if (selectedCategory && t.category0 !== selectedCategory) continue;
    const ym = t.bookingDay.slice(0, 7);
    buckets.set(ym, (buckets.get(ym) ?? 0) + -t.amountCents);
  }
  return buckets;
}

/** Sum of expense cents (positive) per top-level category, across the whole set. */
function expensesByCategory(txs: Transaction[]): Map<string, number> {
  const buckets = new Map<string, number>();
  for (const t of txs) {
    if (t.amountCents >= 0) continue;
    const category = t.category0 ?? NO_CATEGORY;
    buckets.set(category, (buckets.get(category) ?? 0) + -t.amountCents);
  }
  return buckets;
}

export function CategoryTrends() {
  const { fromDate, toDate } = useTimeframeStore();
  const [searchParams] = useSearchParams();
  const { data } = useQuery({
    queryKey: ["transactions-for-trends", fromDate, toDate],
    queryFn: () => getTransactions({ fromDate, toDate }),
  });
  const [selectedCategory, setSelectedCategory] = useState<string>(() => searchParams.get("category") ?? "");
  const [showPreviousYear, setShowPreviousYear] = useState(false);

  const previousYear = previousYearRange(fromDate, toDate);
  const { data: previousData } = useQuery({
    queryKey: ["transactions-for-trends", previousYear.fromDate, previousYear.toDate],
    queryFn: () => getTransactions(previousYear),
    enabled: showPreviousYear,
  });

  const categories = useMemo(
    () => (Array.from(new Set((data ?? []).map((t) => t.category0).filter(Boolean))) as string[]).sort((a, b) => a.localeCompare(b, "de")),
    [data]
  );

  const chartData = useMemo(() => {
    if (!data) return [];
    const buckets = expensesByMonth(data, selectedCategory);
    return Array.from(buckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([yearMonth, totalCents]) => ({ yearMonth, totalCents }));
  }, [data, selectedCategory]);

  // Previous year's monthly buckets, shifted one year forward so e.g. March
  // last year lines up under this year's March on the x-axis.
  const previousChartByMonth = useMemo(() => {
    if (!showPreviousYear || !previousData) return new Map<string, number>();
    const buckets = expensesByMonth(previousData, selectedCategory);
    const aligned = new Map<string, number>();
    for (const [ym, cents] of buckets) aligned.set(alignToNextYear(ym), cents);
    return aligned;
  }, [previousData, selectedCategory, showPreviousYear]);

  const mergedChartData = useMemo(() => {
    const yearMonths = new Set(chartData.map((c) => c.yearMonth));
    for (const ym of previousChartByMonth.keys()) yearMonths.add(ym);
    const currentByMonth = new Map(chartData.map((c) => [c.yearMonth, c.totalCents]));
    return Array.from(yearMonths)
      .sort()
      .map((yearMonth) => ({
        yearMonth,
        totalCents: currentByMonth.get(yearMonth),
        prevTotalCents: showPreviousYear ? previousChartByMonth.get(yearMonth) : undefined,
      }));
  }, [chartData, previousChartByMonth, showPreviousYear]);

  const tableRows = useMemo(() => {
    if (!data) return [];
    return data
      .filter((t) => !selectedCategory || t.category0 === selectedCategory)
      .sort((a, b) => b.bookingDay.localeCompare(a.bookingDay));
  }, [data, selectedCategory]);

  const categoryComparisonRows = useMemo(() => {
    if (!showPreviousYear || !data || !previousData) return [];
    const current = expensesByCategory(data);
    const previous = expensesByCategory(previousData);
    const allCategories = new Set([...current.keys(), ...previous.keys()]);
    return Array.from(allCategories)
      .map((category) => {
        const currentCents = current.get(category) ?? 0;
        const previousCents = previous.get(category) ?? 0;
        return { category, currentCents, previousCents, delta: delta(currentCents, previousCents) };
      })
      .sort((a, b) => b.currentCents - a.currentCents);
  }, [data, previousData, showPreviousYear]);

  return (
    <div>
      <h2>Kategorie-Trends</h2>
      <TimeframePicker />
      <div style={{ display: "flex", gap: "1rem", alignItems: "center", marginBottom: "1rem" }}>
        <select value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}>
          <option value="">Alle Kategorien</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={showPreviousYear}
            onChange={(e) => setShowPreviousYear(e.target.checked)}
          />
          Vorjahr einblenden
        </label>
      </div>
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={mergedChartData} margin={{ left: 20 }}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" width={90} tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v) => formatCents(Number(v))} />
          <Legend />
          <Line type="monotone" dataKey="totalCents" stroke="#5b8def" name={selectedCategory || "Alle Ausgaben"} connectNulls />
          {showPreviousYear && (
            <Line
              type="monotone"
              dataKey="prevTotalCents"
              stroke="#f6ad55"
              strokeDasharray="5 5"
              name={`${selectedCategory || "Alle Ausgaben"} (Vorjahr)`}
              connectNulls
            />
          )}
        </LineChart>
      </ResponsiveContainer>

      {showPreviousYear && (
        <>
          <h3 style={{ marginTop: "1.5rem" }}>Vorjahresvergleich nach Kategorie</h3>
          <table>
            <thead>
              <tr>
                <th>Kategorie</th><th>Aktuell</th><th>Vorjahr</th><th>Δ</th>
              </tr>
            </thead>
            <tbody>
              {categoryComparisonRows.map((row) => (
                <tr key={row.category}>
                  <td>{row.category}</td>
                  <td>{formatCents(row.currentCents)}</td>
                  <td>{formatCents(row.previousCents)}</td>
                  <td style={{ color: deltaColor(row.delta.cents, "down"), fontWeight: 600 }}>
                    {formatDelta(row.delta)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3 style={{ marginTop: "1.5rem" }}>Einträge im Zeitraum{selectedCategory ? ` – ${selectedCategory}` : ""}</h3>
      <table>
        <thead>
          <tr>
            <th>Datum</th><th>Empfänger</th><th>Kategorie</th><th>Betrag</th><th>Bemerkung</th>
          </tr>
        </thead>
        <tbody>
          {tableRows.map((t) => (
            <tr key={t.id} className={t.direction === "Einnahme" ? "row-income" : undefined}>
              <td>{formatDate(t.bookingDay)}</td>
              <td>{t.recipientClean ?? t.recipientRaw}</td>
              <td>{[t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—"}</td>
              <td>{formatCents(t.amountCents)}</td>
              <td>{t.note ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
