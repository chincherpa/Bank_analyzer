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
          <Tooltip formatter={(v) => formatCents(Number(v))} />
          <Legend />
          <Line type="monotone" dataKey="totalCents" stroke="#5b8def" name={selectedCategory || "Alle Ausgaben"} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
