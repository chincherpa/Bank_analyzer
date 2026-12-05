import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ReferenceLine, ResponsiveContainer } from "recharts";
import { getTransactions, getDailyTotals } from "../lib/api";
import { formatCents } from "../lib/format";
import {
  SALARY_RULE,
  MAX_SELECTED,
  SalaryPeriod,
  findSalaryPeriods,
  periodSeries,
  mergeSeries,
  defaultSelection,
  addDays,
  lastBookingDay,
} from "../lib/salaryPeriods";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "2026-08-27" → "27.08.2026" */
function germanDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

interface TooltipItem {
  dataKey?: unknown;
  value?: unknown;
  color?: string;
  payload?: { dayIndex?: number };
}

/** Dark tooltip: "Tag n", then per line the calendar date, amount and period span. */
function PeriodTooltip({
  active,
  payload,
  label,
  byId,
}: {
  active?: boolean;
  payload?: readonly TooltipItem[];
  label?: unknown;
  byId: Map<string, SalaryPeriod>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="period-tooltip">
      <div className="period-tooltip-day">Tag {String(label)}</div>
      {payload.map((item) => {
        const period = byId.get(String(item.dataKey));
        if (!period) return null;
        const date = germanDate(addDays(period.startDay, Number(item.payload?.dayIndex ?? label)));
        return (
          <div key={period.id} className="period-tooltip-row">
            <span className="period-tooltip-swatch" style={{ background: item.color }} />
            <strong>{date}</strong>
            <span className="period-tooltip-amount">{formatCents(Number(item.value))}</span>
            <span className="period-tooltip-span">{period.label}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Selected period id → index into `colors`; a new selection takes the first free color. */
type Selection = Record<string, number>;

function initialSelection(periods: SalaryPeriod[]): Selection {
  return Object.fromEntries(defaultSelection(periods).map((id, i) => [id, i]));
}

/**
 * Overlays the selected salary periods (payday to the day before the next
 * one, see SALARY_RULE) as running totals over "days since payday".
 */
export function SalaryPeriodChart({ colors }: { colors: string[] }) {
  const today = todayIso();

  // Keys start with "transactions" so the chart refreshes whenever a view
  // invalidates transaction data (import, edits, deletes).
  const { data: salaryTx } = useQuery({
    queryKey: ["transactions", "salary-periods"],
    queryFn: async () =>
      (await Promise.all(SALARY_RULE.recipients.map((r) => getTransactions({ recipientExact: r })))).flat(),
  });
  const { data: daily } = useQuery({
    queryKey: ["transactions", "salary-daily", today],
    queryFn: () => getDailyTotals({ fromDate: "2000-01-01", toDate: today }),
  });
  // The open period ends at the last imported booking, not at today. Periods
  // wait for both queries so lines never render as a flat 0 while loading.
  const periods = useMemo(
    () => (salaryTx && daily ? findSalaryPeriods(salaryTx, lastBookingDay(daily, today)) : []),
    [salaryTx, daily, today]
  );

  const [userSelection, setUserSelection] = useState<Selection | null>(null);
  const selection = userSelection ?? initialSelection(periods);
  const selectedPeriods = periods.filter((p) => p.id in selection);
  const selectedCount = selectedPeriods.length;

  // At most 8 periods × ~35 days: cheap enough to rebuild every render.
  const rows = mergeSeries(selectedPeriods.map((p) => ({ id: p.id, points: periodSeries(p, daily ?? []) })));

  const toggle = (id: string) => {
    const next = { ...selection };
    if (id in next) {
      delete next[id];
    } else {
      const used = new Set(Object.values(next));
      let color = 0;
      while (used.has(color)) color++;
      next[id] = color;
    }
    setUserSelection(next);
  };

  if (salaryTx && daily && periods.length === 0) {
    return (
      <>
        <h3>Gehaltsperioden</h3>
        <p>Kein Gehaltseingang ({SALARY_RULE.recipients.join(", ")}, „{SALARY_RULE.purposeIncludes}“) gefunden.</p>
      </>
    );
  }

  const byId = new Map(periods.map((p) => [p.id, p]));

  return (
    <>
      <h3>Gehaltsperioden</h3>
      <div className="period-chips">
        {periods.map((p) => {
          const pressed = p.id in selection;
          return (
            <button
              key={p.id}
              className="period-chip"
              aria-pressed={pressed}
              disabled={!pressed && selectedCount >= MAX_SELECTED}
              title={`Gehalt ${formatCents(p.salaryCents)}`}
              style={pressed ? { borderColor: colors[selection[p.id] % colors.length] } : undefined}
              onClick={() => toggle(p.id)}
            >
              {p.label}
              {p.isSpecialPayment && " ★"}
              {p.isOpen && " (laufend)"}
            </button>
          );
        })}
      </div>
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={rows} margin={{ left: 12, bottom: 16 }}>
          <XAxis
            dataKey="dayIndex"
            stroke="#a8adb8"
            label={{ value: "Tage seit Gehalt", position: "insideBottom", offset: -8, fill: "#a8adb8" }}
          />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
          <ReferenceLine y={0} stroke="#a8adb8" strokeWidth={1.5} />
          <Tooltip
            content={(props) => (
              <PeriodTooltip active={props.active} payload={props.payload} label={props.label} byId={byId} />
            )}
          />
          <Legend verticalAlign="top" />
          {selectedPeriods.map((p) => (
            <Line
              key={p.id}
              dataKey={p.id}
              name={p.label}
              stroke={colors[selection[p.id] % colors.length]}
              strokeDasharray={p.isOpen ? "5 5" : undefined}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </>
  );
}
