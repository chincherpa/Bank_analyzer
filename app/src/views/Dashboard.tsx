import { useQuery } from "@tanstack/react-query";
import { useNavigate, Link } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { getDashboardStats, DashboardStats, getBudgets, getMonthlyCategoryTotals } from "../lib/api";
import { formatCents } from "../lib/format";
import { useTimeframeStore, previousYearRange } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { delta, formatDelta, deltaColor, DeltaDirection } from "../lib/compare";
import { budgetStatus } from "../lib/budgets";
import { BudgetProgressBar } from "./Budgets";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const COLORS = ["#5b8def", "#f6ad55", "#68d391", "#fc8181", "#b794f4", "#4fd1c5", "#f687b3", "#f6e05e"];

function monthRange(yearMonth: string): { fromDate: string; toDate: string } {
  const [y, m] = yearMonth.split("-").map(Number);
  const from = new Date(y, m - 1, 1);
  const to = new Date(y, m, 0);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { fromDate: iso(from), toDate: iso(to) };
}

/** Delta line under a stat tile, comparing against the same range one year earlier. */
function StatDelta({
  current,
  previous,
  favorableDirection,
}: {
  current: number;
  previous: number;
  favorableDirection: DeltaDirection;
}) {
  const d = delta(current, previous);
  return (
    <div className="stat-delta" style={{ color: deltaColor(d.cents, favorableDirection) }}>
      {formatDelta(d)}
    </div>
  );
}

export function Dashboard() {
  const navigate = useNavigate();
  const { fromDate, toDate, setCustomRange } = useTimeframeStore();
  const { data, isLoading, error } = useQuery({
    queryKey: ["dashboard-stats", fromDate, toDate],
    queryFn: () => getDashboardStats({ fromDate, toDate }),
  });

  const previousYear = previousYearRange(fromDate, toDate);
  const { data: previousData } = useQuery<DashboardStats>({
    queryKey: ["dashboard-stats", previousYear.fromDate, previousYear.toDate],
    queryFn: () => getDashboardStats(previousYear),
  });

  const { data: budgets } = useQuery({ queryKey: ["budgets"], queryFn: getBudgets });
  const { data: monthlyBuckets } = useQuery({
    queryKey: ["monthly-category-totals", fromDate, toDate],
    queryFn: () => getMonthlyCategoryTotals({ fromDate, toDate }),
  });
  const topBudgets = [...budgetStatus(budgets ?? [], monthlyBuckets ?? [], { fromDate, toDate }, todayIso())]
    .sort((a, b) => b.percent - a.percent)
    .slice(0, 3);

  if (isLoading) return <div>Lade...</div>;
  if (error) return <div>Fehler: {String(error)}</div>;
  if (!data) return null;

  return (
    <div>
      <TimeframePicker />
      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="label">Einnahmen</div>
          <div className="value">{formatCents(data.totalIncomeCents)}</div>
          {previousData && (
            <StatDelta current={data.totalIncomeCents} previous={previousData.totalIncomeCents} favorableDirection="up" />
          )}
        </div>
        <div className="stat-tile">
          <div className="label">Ausgaben</div>
          <div className="value">{formatCents(data.totalExpenseCents)}</div>
          {previousData && (
            <StatDelta current={data.totalExpenseCents} previous={previousData.totalExpenseCents} favorableDirection="down" />
          )}
        </div>
        <div className="stat-tile">
          <div className="label">Netto</div>
          <div className="value">{formatCents(data.netCents)}</div>
          {previousData && <StatDelta current={data.netCents} previous={previousData.netCents} favorableDirection="up" />}
        </div>
        <div className="stat-tile">
          <div className="label">Fix vs. Variabel</div>
          <div className="value">
            {formatCents(data.fixedVsVariable.fixedCents)} / {formatCents(data.fixedVsVariable.variableCents)}
          </div>
        </div>
      </div>

      {topBudgets.length > 0 && (
        <div className="stat-tile" style={{ marginBottom: "1.5rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div className="label">Budgets</div>
            <Link to="/budgets">alle anzeigen</Link>
          </div>
          {topBudgets.map((status) => (
            <div className="budget-widget-row" key={status.budget.id}>
              <div className="budget-widget-row-label">
                <span>{status.budget.category1 ? `${status.budget.category0} / ${status.budget.category1}` : status.budget.category0}</span>
                <span>{formatCents(status.spentCents)} / {formatCents(status.budgetCents)}</span>
              </div>
              <BudgetProgressBar status={status} />
            </div>
          ))}
        </div>
      )}

      <h3>Einnahmen/Ausgaben pro Monat</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart
          data={data.monthly}
          onClick={(state) => {
            const yearMonth = state?.activeLabel;
            if (typeof yearMonth === "string") {
              const { fromDate, toDate } = monthRange(yearMonth);
              setCustomRange(fromDate, toDate);
            }
          }}
        >
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} />
          <Tooltip formatter={(v) => formatCents(Number(v))} />
          <Bar dataKey="incomeCents" fill="#68d391" name="Einnahmen" cursor="pointer" />
          <Bar dataKey="expenseCents" fill="#fc8181" name="Ausgaben" cursor="pointer" />
        </BarChart>
      </ResponsiveContainer>

      <div style={{ display: "flex", gap: "2rem", marginTop: "1.5rem" }}>
        <div style={{ flex: 1 }}>
          <h3>Ausgaben nach Kategorie</h3>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie
                data={data.byCategory0}
                dataKey="totalCents"
                nameKey="category"
                outerRadius={100}
                label={({ value }) => formatCents(Number(value))}
                cursor="pointer"
                onClick={(entry) => navigate(`/trends?category=${encodeURIComponent(String(entry.name))}`)}
              >
                {data.byCategory0.map((_, i) => (
                  <Cell key={i} fill={COLORS[i % COLORS.length]} />
                ))}
              </Pie>
              <Tooltip formatter={(v) => formatCents(Number(v))} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div style={{ flex: 1 }}>
          <h3>Top-10-Empfänger</h3>
          <table>
            <tbody>
              {data.topRecipients.map((r) => (
                <tr key={r.recipient}>
                  <td>{r.recipient}</td>
                  <td>{formatCents(r.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
