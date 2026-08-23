import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { getTransactions } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

export function CategoryTrends() {
  const { fromDate, toDate } = useTimeframeStore();
  const [searchParams] = useSearchParams();
  const { data } = useQuery({
    queryKey: ["transactions-for-trends", fromDate, toDate],
    queryFn: () => getTransactions({ fromDate, toDate }),
  });
  const [selectedCategory, setSelectedCategory] = useState<string>(() => searchParams.get("category") ?? "");

  const categories = useMemo(
    () => (Array.from(new Set((data ?? []).map((t) => t.category0).filter(Boolean))) as string[]).sort((a, b) => a.localeCompare(b, "de")),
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

  const tableRows = useMemo(() => {
    if (!data) return [];
    return data
      .filter((t) => !selectedCategory || t.category0 === selectedCategory)
      .sort((a, b) => b.bookingDay.localeCompare(a.bookingDay));
  }, [data, selectedCategory]);

  return (
    <div>
      <h2>Kategorie-Trends</h2>
      <TimeframePicker />
      <select value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}>
        <option value="">Alle Kategorien</option>
        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={chartData} margin={{ left: 20 }}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" width={90} tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v) => formatCents(Number(v))} />
          <Legend />
          <Line type="monotone" dataKey="totalCents" stroke="#5b8def" name={selectedCategory || "Alle Ausgaben"} />
        </LineChart>
      </ResponsiveContainer>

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
