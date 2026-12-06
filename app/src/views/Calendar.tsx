import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";
// Tree-shaken echarts build (see SankeyDiagram.tsx): only the calendar
// heatmap pieces are pulled in.
import * as echarts from "echarts/core";
import { HeatmapChart } from "echarts/charts";
import { CalendarComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsType } from "echarts/core";
import { getDailyTotals } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { todayIso } from "../lib/timeframe";
import { colorScaleMax, dailyExpenses, spendingRhythm, weekdayAverages } from "../lib/calendar";

echarts.use([HeatmapChart, CalendarComponent, TooltipComponent, VisualMapComponent, CanvasRenderer]);

function yearBounds(year: number, today: string): { from: string; to: string } {
  const from = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  return { from, to: yearEnd < today ? yearEnd : today };
}

/**
 * Kalender (plan C4): GitHub-style heatmap of daily spending for one year,
 * plus weekday pattern and a few rhythm facts. Click a day to see its bookings.
 */
export function Calendar() {
  const navigate = useNavigate();
  const today = todayIso();
  const { data: allDays, isLoading, error } = useQuery({
    queryKey: ["daily-totals-all"],
    queryFn: () => getDailyTotals({}),
  });

  const years = useMemo(() => {
    const set = new Set((allDays ?? []).map((d) => Number(d.day.slice(0, 4))));
    return [...set].sort((a, b) => b - a);
  }, [allDays]);
  const [year, setYear] = useState<number | null>(null);
  const selectedYear = year ?? years[0] ?? Number(today.slice(0, 4));
  const { from, to } = yearBounds(selectedYear, today);

  const yearTotals = useMemo(() => (allDays ?? []).filter((d) => d.day >= from && d.day <= to), [allDays, from, to]);
  const cells = useMemo(() => dailyExpenses(yearTotals, from, to), [yearTotals, from, to]);
  const weekdays = useMemo(() => weekdayAverages(yearTotals, from, to), [yearTotals, from, to]);
  const rhythm = useMemo(() => spendingRhythm(yearTotals, from, to), [yearTotals, from, to]);
  const scaleMax = useMemo(() => colorScaleMax(cells.map((c) => c.expenseCents)), [cells]);

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    chart.on("click", (params: any) => {
      const day = Array.isArray(params?.value) ? String(params.value[0]) : null;
      if (day) navigate(`/transactions?from=${day}&to=${day}`);
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, [navigate]);

  useEffect(() => {
    chartRef.current?.setOption(
      {
        tooltip: {
          formatter: (p: { value: [string, number, number] }) =>
            `${formatDate(p.value[0])}<br/><b>${formatCents(p.value[2])}</b> Ausgaben`,
        },
        // Color by √amount: spending is heavy-tailed, so a linear scale leaves
        // ordinary days indistinguishable from zero-spend days.
        visualMap: {
          min: 0,
          max: Math.sqrt(scaleMax),
          dimension: 1,
          show: false,
          inRange: { color: ["#1e2128", "#3b2b33", "#7a3343", "#c2444f", "#ff6b6b"] },
        },
        calendar: {
          range: [from, to],
          top: 30,
          left: 40,
          right: 20,
          cellSize: ["auto", 16],
          firstDay: 1,
          dayLabel: { nameMap: ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"], color: "#a8adb8", firstDay: 1 },
          monthLabel: {
            nameMap: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
            color: "#a8adb8",
          },
          yearLabel: { show: false },
          itemStyle: { color: "#16181d", borderColor: "#0f1115", borderWidth: 2 },
          splitLine: { show: false },
        },
        series: [
          {
            type: "heatmap",
            coordinateSystem: "calendar",
            data: cells.map((c) => [c.day, Math.sqrt(c.expenseCents), c.expenseCents]),
            cursor: "pointer",
          },
        ],
      },
      { notMerge: true },
    );
  }, [cells, from, to, scaleMax]);

  const maxWeekday = Math.max(...weekdays.map((w) => w.avgCents));

  if (error) return <div>Fehler: {String(error)}</div>;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: "1rem", marginBottom: "1rem" }}>
        <h2 style={{ margin: 0 }}>Ausgaben-Kalender</h2>
        <select value={selectedYear} onChange={(e) => setYear(Number(e.target.value))} disabled={years.length === 0}>
          {(years.length > 0 ? years : [selectedYear]).map((y) => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
        {isLoading && <span className="hint">Lade...</span>}
      </div>

      <div className="sankey-card" style={{ marginBottom: "1.5rem" }}>
        <div ref={containerRef} style={{ width: "100%", height: 170 }} />
      </div>
      <p className="hint" style={{ marginTop: "-1rem" }}>
        Farbskala bis {formatCents(scaleMax)} (95. Perzentil) — einzelne Großbuchungen überstrahlen sonst alles. Klick auf einen Tag zeigt seine Buchungen.
      </p>

      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="label">Ausgabenfreie Tage</div>
          <div className="value">{rhythm.noSpendDays} / {rhythm.totalDays}</div>
          <div className="hint">{rhythm.totalDays > 0 ? Math.round((rhythm.noSpendDays / rhythm.totalDays) * 100) : 0} % der Tage</div>
        </div>
        <div className="stat-tile">
          <div className="label">Längste Pause</div>
          <div className="value">{rhythm.longestNoSpendStreak.days} Tage</div>
          {rhythm.longestNoSpendStreak.from && (
            <div className="hint">
              {formatDate(rhythm.longestNoSpendStreak.from)} – {formatDate(rhythm.longestNoSpendStreak.to!)}
            </div>
          )}
        </div>
        <div className="stat-tile">
          <div className="label">Teuerster Tag</div>
          <div className="value">{rhythm.peakDay ? formatCents(rhythm.peakDay.expenseCents) : "–"}</div>
          {rhythm.peakDay && (
            <button
              className="link-button hint"
              onClick={() => navigate(`/transactions?from=${rhythm.peakDay!.day}&to=${rhythm.peakDay!.day}`)}
            >
              {formatDate(rhythm.peakDay.day)}
            </button>
          )}
        </div>
        <div className="stat-tile">
          <div className="label">Wochenende vs. Werktag</div>
          <div className="value">{formatCents(rhythm.weekendAvgCents)} / {formatCents(rhythm.weekdayAvgCents)}</div>
          <div className="hint">Ø pro Tag</div>
        </div>
        <div className="stat-tile">
          <div className="label">Monatsanfang</div>
          <div className="value">{rhythm.firstHalfShare === null ? "–" : `${Math.round(rhythm.firstHalfShare * 100)} %`}</div>
          <div className="hint">der Ausgaben fallen auf den 1.–15.</div>
        </div>
      </div>

      <h3>Ø Ausgaben pro Wochentag</h3>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={weekdays} margin={{ left: 12 }}>
          <XAxis dataKey="label" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
          <Tooltip
            formatter={(v) => formatCents(Number(v))}
            labelFormatter={(label, payload) => {
              const share = payload?.[0]?.payload?.activeShare;
              return typeof share === "number" ? `${label} — an ${Math.round(share * 100)} % der Tage Ausgaben` : String(label);
            }}
          />
          <Bar dataKey="avgCents" name="Ø Ausgaben">
            {weekdays.map((w) => (
              <Cell key={w.weekday} fill={w.avgCents === maxWeekday && maxWeekday > 0 ? "#fc8181" : "#5b8def"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
