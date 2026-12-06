import { useMemo, useState, FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, Link } from "react-router-dom";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import {
  getDashboardStats,
  DashboardStats,
  getBudgets,
  getMonthlyCategoryTotals,
  getTransactions,
  getBalanceAnchor,
  setBalanceAnchor,
  getDailyTotals,
  getRecipientFirstSeen,
  BalanceAnchor,
} from "../lib/api";
import { formatCents } from "../lib/format";
import { useTimeframeStore, previousYearRange, shiftMonths, todayIso, daysAgoIso } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { delta, formatDelta, deltaColor, DeltaDirection } from "../lib/compare";
import { budgetStatus } from "../lib/budgets";
import { buildFixedCostGroups } from "../lib/fixedCosts";
import { buildInsights, MAX_INSIGHTS } from "../lib/insights";
import { reconstruct, monthEndForecast } from "../lib/balance";
import { parseEuro } from "../lib/matchRule";
import { BudgetProgressBar } from "./Budgets";
import { formatRate, formatRateDelta } from "../lib/yearReview";

function savingsRate(stats: DashboardStats): number | null {
  return stats.totalIncomeCents === 0 ? null : stats.netCents / stats.totalIncomeCents;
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

/** Same euro-notation convention as lib/matchRule.ts's (unexported) `euroInput`
 * (see also views/Budgets.tsx's local copy of the same helper). */
function euroInput(cents: number): string {
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Small collapsible form to record a known balance on a given day — the
 * reference point the balance chart and forecast reconstruct from. */
function BalanceAnchorForm({ anchor }: { anchor: BalanceAnchor | null }) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState(anchor?.day ?? todayIso());
  const [amountText, setAmountText] = useState(anchor ? euroInput(anchor.cents) : "");
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const cents = parseEuro(amountText);
    if (cents === null) return;
    setSaving(true);
    try {
      await setBalanceAnchor({ day, cents });
      queryClient.invalidateQueries({ queryKey: ["balance-anchor"] });
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary>Kontostand-Anker {anchor ? "ändern" : "setzen"}</summary>
      <form onSubmit={submit} style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "0.5rem", flexWrap: "wrap" }}>
        <span>Kontostand am</span>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
        <span>war</span>
        <input
          type="text"
          value={amountText}
          onChange={(e) => setAmountText(e.target.value)}
          placeholder="0,00"
          style={{ width: "6rem" }}
          required
        />
        <button type="submit" disabled={saving}>Speichern</button>
      </form>
    </details>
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

  // Data for the "Hinweise" (insights) feed — independent of the timeframe
  // picker, since anomalies compare against a fixed lookback from today.
  const [showAllInsights, setShowAllInsights] = useState(false);
  const monthly24From = shiftMonths({ fromDate: todayIso(), toDate: todayIso() }, -24).fromDate;
  const { data: monthly24 } = useQuery({
    queryKey: ["monthly-category-totals-insights", monthly24From],
    queryFn: () => getMonthlyCategoryTotals({ fromDate: monthly24From, toDate: todayIso() }),
  });
  // Same query shape as views/Recurring.tsx's fixed-transactions fetch, so the
  // two views share the react-query cache instead of double-fetching.
  const { data: fixedTx } = useQuery({
    queryKey: ["fixed-transactions"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31", isFixed: true }),
  });
  // One year of bookings: the last 30 days are the candidates for rule 3/5,
  // the full year is rule 3's per-recipient baseline (so monthly rent isn't
  // "unusual"). firstSeen tells rule 5 which recipients are genuinely new.
  const recentFrom = daysAgoIso(30);
  const historyFrom = daysAgoIso(365);
  const { data: historyTx } = useQuery({
    queryKey: ["transactions", "insights-history", historyFrom],
    queryFn: () => getTransactions({ fromDate: historyFrom, toDate: todayIso() }),
  });
  const recentTx = useMemo(() => historyTx?.filter((t) => t.bookingDay >= recentFrom), [historyTx, recentFrom]);
  const { data: firstSeen } = useQuery({
    queryKey: ["transactions", "recipient-first-seen"],
    queryFn: getRecipientFirstSeen,
  });
  const fixedGroups = useMemo(() => buildFixedCostGroups(fixedTx ?? [], todayIso()), [fixedTx]);
  const insightBudgets = useMemo(
    () => budgetStatus(budgets ?? [], monthly24 ?? [], monthRange(todayIso().slice(0, 7)), todayIso()),
    [budgets, monthly24]
  );
  // Wait for the baselines: without them rules 3/5 fall back to the 30-day
  // window and would briefly flash false "neues Abo"/"ungewöhnlich" hints.
  const insights = useMemo(
    () =>
      !historyTx || !firstSeen ? [] : buildInsights({
        monthly: monthly24 ?? [],
        fixedGroups,
        recentTx: recentTx ?? [],
        budgets: insightBudgets,
        today: todayIso(),
        history: historyTx,
        firstSeen,
      }),
    [monthly24, fixedGroups, recentTx, insightBudgets, historyTx, firstSeen]
  );
  const visibleInsights = showAllInsights ? insights : insights.slice(0, MAX_INSIGHTS);

  // Kontostand (B6): reconstructs a daily balance series from one user-set
  // anchor point (see BalanceAnchorForm) plus each day's net transaction
  // total. The fetched range has to reach far enough to (a) connect the
  // anchor to the visible timeframe and (b) cover the trailing 90-day window
  // used below for the variable-spend median, so it's the widest of all three.
  const { data: anchor } = useQuery({ queryKey: ["balance-anchor"], queryFn: getBalanceAnchor });
  const today = todayIso();
  const medianWindowFrom = daysAgoIso(90);
  const balanceRangeFrom = anchor ? [anchor.day, fromDate, medianWindowFrom].reduce((min, d) => (d < min ? d : min)) : fromDate;
  const balanceRangeTo = anchor ? [anchor.day, toDate, today].reduce((max, d) => (d > max ? d : max)) : toDate;
  const { data: balanceDailyTotals } = useQuery({
    queryKey: ["daily-totals-balance", balanceRangeFrom, balanceRangeTo],
    queryFn: () => getDailyTotals({ fromDate: balanceRangeFrom, toDate: balanceRangeTo }),
    enabled: !!anchor,
  });
  const reconstructedBalance = useMemo(
    () => (anchor ? reconstruct(anchor, balanceDailyTotals ?? []) : []),
    [anchor, balanceDailyTotals]
  );
  const visibleBalancePoints = useMemo(
    () => reconstructedBalance.filter((p) => p.day >= fromDate && p.day <= toDate),
    [reconstructedBalance, fromDate, toDate]
  );
  const currentBalanceCents = useMemo(() => {
    if (reconstructedBalance.length === 0) return null;
    const todayPoint = reconstructedBalance.find((p) => p.day === today);
    return todayPoint ? todayPoint.balanceCents : reconstructedBalance[reconstructedBalance.length - 1].balanceCents;
  }, [reconstructedBalance, today]);
  // Typical daily variable (non-fixed) spend, estimated as the median
  // absolute net-expense day over the trailing 90 days — a stable "normal
  // day" baseline that isn't skewed by the occasional zero-spend or
  // once-a-month big-ticket day the way a mean would be.
  const variableMedianCentsPerDay = useMemo(() => {
    const negativeDays = (balanceDailyTotals ?? [])
      .filter((d) => d.day >= medianWindowFrom && d.netCents < 0)
      .map((d) => Math.abs(d.netCents));
    return negativeDays.length > 0 ? median(negativeDays) : 0;
  }, [balanceDailyTotals, medianWindowFrom]);
  const monthEndForecastCents = useMemo(
    () => (currentBalanceCents === null ? null : monthEndForecast(currentBalanceCents, fixedGroups, variableMedianCentsPerDay, today)),
    [currentBalanceCents, fixedGroups, variableMedianCentsPerDay, today]
  );

  if (isLoading) return <div>Lade...</div>;
  if (error) return <div>Fehler: {String(error)}</div>;
  if (!data) return null;

  return (
    <div>
      {insights.length > 0 && (
        <div className="insights-section">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3>Hinweise</h3>
            {insights.length > MAX_INSIGHTS && (
              <button className="link-button" onClick={() => setShowAllInsights((v) => !v)}>
                {showAllInsights ? "weniger anzeigen" : "alle anzeigen"}
              </button>
            )}
          </div>
          {visibleInsights.map((insight, i) => (
            <div
              key={`${insight.kind}-${insight.link}-${i}`}
              className={`insight-row insight-${insight.severity}`}
              onClick={() => navigate(insight.link)}
            >
              <div className="insight-row-title">{insight.title}</div>
              <div className="insight-row-detail hint">{insight.detail}</div>
            </div>
          ))}
        </div>
      )}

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
          <div className="label">Sparquote</div>
          <div className="value">{formatRate(savingsRate(data))}</div>
          {previousData && formatRateDelta(savingsRate(data), savingsRate(previousData)) && (
            <div
              className="stat-delta"
              style={{ color: deltaColor((savingsRate(data) ?? 0) - (savingsRate(previousData) ?? 0), "up") }}
            >
              {formatRateDelta(savingsRate(data), savingsRate(previousData))}
            </div>
          )}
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

      <div className="stat-tile" style={{ marginBottom: "1.5rem" }}>
        <div className="label">Kontostand</div>
        <BalanceAnchorForm anchor={anchor ?? null} />
        {!anchor && <p className="hint">Kontostand-Anker setzen, um den Saldo-Verlauf zu sehen</p>}
        {anchor && (
          <>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={visibleBalancePoints} margin={{ left: 12 }}>
                <XAxis dataKey="day" stroke="#a8adb8" />
                <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
                <Tooltip formatter={(v) => formatCents(Number(v))} />
                <Line type="monotone" dataKey="balanceCents" stroke="#5b8def" name="Saldo" dot={false} />
              </LineChart>
            </ResponsiveContainer>
            <div className="stat-tiles">
              <div className="stat-tile">
                <div className="label">Erwartet Monatsende</div>
                <div className="value">{monthEndForecastCents !== null ? formatCents(monthEndForecastCents) : "–"}</div>
              </div>
            </div>
          </>
        )}
      </div>

      <h3>Einnahmen/Ausgaben pro Monat</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart
          data={data.monthly}
          margin={{ left: 12 }}
          onClick={(state) => {
            const yearMonth = state?.activeLabel;
            if (typeof yearMonth === "string") {
              const { fromDate, toDate } = monthRange(yearMonth);
              setCustomRange(fromDate, toDate);
            }
          }}
        >
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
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
                  <td><Link to={`/recipient/${encodeURIComponent(r.recipient)}`}>{r.recipient}</Link></td>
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
