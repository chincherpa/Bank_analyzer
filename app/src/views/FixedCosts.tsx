import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { getDashboardStats, getTransactions } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import {
  buildFixedCostGroups,
  categoryMonthlyTotals,
  monthlyTotals,
  totalMonthlyCents,
  FixedCostGroup,
} from "../lib/fixedCosts";

const COLORS = ["#5b8def", "#f6ad55", "#68d391", "#fc8181", "#b794f4", "#4fd1c5", "#f687b3", "#f6e05e"];

type SortKey = "recipient" | "category" | "interval" | "count" | "lastAmountCents" | "avgAmountCents" | "monthlyCents" | "periodCents";

const COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: "recipient", label: "Empfänger", numeric: false },
  { key: "category", label: "Kategorie", numeric: false },
  { key: "interval", label: "Intervall", numeric: false },
  { key: "count", label: "Anzahl", numeric: true },
  { key: "lastAmountCents", label: "Letzter Betrag", numeric: true },
  { key: "avgAmountCents", label: "Ø Betrag", numeric: true },
  { key: "monthlyCents", label: "€/Monat", numeric: true },
  { key: "periodCents", label: "Summe Zeitraum", numeric: true },
];

/** A group plus what it actually cost inside the selected timeframe. */
interface Row extends FixedCostGroup {
  periodCents: number;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function percent(part: number, whole: number): string {
  if (whole <= 0) return "–";
  return `${((part / whole) * 100).toFixed(1)} %`;
}

export function FixedCosts() {
  const { fromDate, toDate } = useTimeframeStore();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "monthlyCents", desc: true });
  const [showInactive, setShowInactive] = useState(true);

  // Rhythm, price changes and the inactive flag need the full history — a short
  // timeframe would leave every yearly payment unclassified.
  const { data: allFixed, isLoading, error } = useQuery({
    queryKey: ["fixed-costs-all"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31", isFixed: true }),
  });
  const { data: stats } = useQuery({
    queryKey: ["dashboard-stats", fromDate, toDate],
    queryFn: () => getDashboardStats({ fromDate, toDate }),
  });

  const groups = useMemo(() => buildFixedCostGroups(allFixed ?? [], todayIso()), [allFixed]);

  const inTimeframe = useMemo(
    () => (allFixed ?? []).filter((t) => t.bookingDay >= fromDate && t.bookingDay <= toDate),
    [allFixed, fromDate, toDate]
  );

  const rows = useMemo<Row[]>(() => {
    const periodByRecipient = new Map<string, number>();
    for (const t of inTimeframe) {
      if (t.amountCents >= 0) continue;
      const key = t.recipientClean ?? t.recipientRaw;
      periodByRecipient.set(key, (periodByRecipient.get(key) ?? 0) + -t.amountCents);
    }
    return groups.map((g) => ({ ...g, periodCents: periodByRecipient.get(g.recipient) ?? 0 }));
  }, [groups, inTimeframe]);

  const visibleRows = useMemo(() => {
    const filtered = showInactive ? rows : rows.filter((r) => !r.inactive);
    const dir = sort.desc ? -1 : 1;
    return [...filtered].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
    });
  }, [rows, sort, showInactive]);

  const monthlyLoad = useMemo(() => totalMonthlyCents(groups), [groups]);
  const chartData = useMemo(() => monthlyTotals(inTimeframe), [inTimeframe]);
  const categoryData = useMemo(() => categoryMonthlyTotals(groups), [groups]);
  const categoryTotal = categoryData.reduce((s, c) => s + c.monthlyCents, 0);

  const periodFixedCents = useMemo(
    () => inTimeframe.reduce((sum, t) => (t.amountCents < 0 ? sum + -t.amountCents : sum), 0),
    [inTimeframe]
  );

  const priceChanges = useMemo(
    () =>
      groups
        .filter((g) => g.priceChange !== null)
        .sort((a, b) => Math.abs(b.priceChange!.deltaCents) - Math.abs(a.priceChange!.deltaCents)),
    [groups]
  );
  const inactiveGroups = useMemo(() => groups.filter((g) => g.inactive), [groups]);

  if (isLoading) return <div>Lade...</div>;
  if (error) return <div>Fehler: {String(error)}</div>;

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }));

  return (
    <div>
      <h2>Fixkosten</h2>
      <TimeframePicker />

      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="label">Fixkosten pro Monat</div>
          <div className="value">{formatCents(monthlyLoad)}</div>
          <div className="hint">normalisiert, ohne inaktive</div>
        </div>
        <div className="stat-tile">
          <div className="label">Hochrechnung pro Jahr</div>
          <div className="value">{formatCents(monthlyLoad * 12)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Anteil an Ausgaben</div>
          <div className="value">{percent(periodFixedCents, stats?.totalExpenseCents ?? 0)}</div>
          <div className="hint">{formatCents(periodFixedCents)} im Zeitraum</div>
        </div>
        <div className="stat-tile">
          <div className="label">Anteil an Einnahmen</div>
          <div className="value">{percent(periodFixedCents, stats?.totalIncomeCents ?? 0)}</div>
          <div className="hint">{formatCents(stats?.totalIncomeCents ?? 0)} Einnahmen</div>
        </div>
      </div>

      <h3>Gebuchte Fixkosten pro Monat</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={chartData}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v) => formatCents(Number(v))} labelFormatter={(l) => `Monat ${l}`} />
          <Bar dataKey="totalCents" fill="#5b8def" name="Fixkosten" />
        </BarChart>
      </ResponsiveContainer>

      <h3>Monatslast nach Kategorie</h3>
      <ResponsiveContainer width="100%" height={Math.max(160, categoryData.length * 34 + 40)}>
        <BarChart data={categoryData} layout="vertical" margin={{ left: 40 }}>
          <XAxis type="number" stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} />
          <YAxis type="category" dataKey="category" stroke="#a8adb8" width={140} />
          <Tooltip
            formatter={(v) => [`${formatCents(Number(v))} (${percent(Number(v), categoryTotal)})`, "Monatslast"]}
          />
          <Bar dataKey="monthlyCents" name="Monatslast">
            {categoryData.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>

      <div className="fixed-warnings">
        <section className="fixed-warning-card">
          <h3>Preisänderungen</h3>
          {priceChanges.length === 0 && <p className="hint">Keine nennenswerten Änderungen gefunden.</p>}
          {priceChanges.map((g) => {
            const c = g.priceChange!;
            const up = c.deltaCents > 0;
            return (
              <div key={g.recipient} className="fixed-warning-row">
                <Link to={`/transactions?recipient=${encodeURIComponent(g.recipient)}`}>{g.recipient}</Link>
                <span>
                  {formatCents(c.fromCents)} → {formatCents(c.toCents)}{" "}
                  <strong style={{ color: up ? "#fc8181" : "#68d391" }}>
                    {up ? "+" : ""}
                    {formatCents(c.deltaCents)} ({up ? "+" : ""}
                    {c.deltaPercent} %)
                  </strong>{" "}
                  <span className="hint">seit {formatDate(c.changedOn)}</span>
                </span>
              </div>
            );
          })}
        </section>

        <section className="fixed-warning-card">
          <h3>Inaktiv / gestoppt</h3>
          {inactiveGroups.length === 0 && <p className="hint">Alle Fixkosten laufen im erwarteten Rhythmus.</p>}
          {inactiveGroups.map((g) => (
            <div key={g.recipient} className="fixed-warning-row">
              <Link to={`/transactions?recipient=${encodeURIComponent(g.recipient)}`}>{g.recipient}</Link>
              <span className="hint">
                {g.interval}, zuletzt {formatDate(g.lastBookingDay)} ({formatCents(g.lastAmountCents)})
              </span>
            </div>
          ))}
        </section>
      </div>

      <h3>Alle Fixkosten</h3>
      <label className="hint" style={{ display: "block", marginBottom: "0.5rem" }}>
        <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Inaktive
        anzeigen
      </label>
      <table>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th
                key={c.key}
                onClick={() => toggleSort(c.key)}
                style={{ cursor: "pointer", textAlign: c.numeric ? "right" : "left" }}
              >
                {c.label}
                {sort.key === c.key ? (sort.desc ? " ▼" : " ▲") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((r) => (
            <tr key={r.recipient} style={{ opacity: r.inactive ? 0.5 : 1 }}>
              <td>
                <Link to={`/transactions?recipient=${encodeURIComponent(r.recipient)}`} style={{ color: "inherit" }}>
                  {r.recipient}
                </Link>
                {r.inactive && <span className="hint"> (inaktiv)</span>}
              </td>
              <td>{r.category ?? "–"}</td>
              <td>{r.interval}</td>
              <td style={{ textAlign: "right" }}>{r.count}</td>
              <td style={{ textAlign: "right" }}>{formatCents(r.lastAmountCents)}</td>
              <td style={{ textAlign: "right" }}>{formatCents(r.avgAmountCents)}</td>
              <td style={{ textAlign: "right" }}>{r.monthlyCents ? formatCents(r.monthlyCents) : "–"}</td>
              <td style={{ textAlign: "right" }}>{formatCents(r.periodCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
