import { useTimeframeStore, TimeframePreset, shiftMonths } from "../lib/timeframe";

const PRESETS: { value: TimeframePreset; label: string }[] = [
  { value: "lastMonth", label: "Letzten Monat" },
  { value: "thisMonth", label: "Dieser Monat" },
  { value: "thisQuarter", label: "Dieses Quartal" },
  { value: "thisYear", label: "Dieses Jahr" },
  { value: "last12Months", label: "Letzte 12 Monate" },
  { value: "lastYear", label: "Letztes Jahr" },
  { value: "allTime", label: "Gesamt" },
];

const DAY_MS = 86_400_000;

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** True when [fromDate, toDate] is exactly one calendar month (day 1 through the month's last day). */
function isWholeMonth(fromDate: string, toDate: string): boolean {
  const from = parseIso(fromDate);
  if (from.getDate() !== 1) return false;
  const lastDayOfMonth = new Date(from.getFullYear(), from.getMonth() + 1, 0);
  return toDate === isoDate(lastDayOfMonth);
}

/** True when [fromDate, toDate] is exactly one calendar year (Jan 1 through Dec 31). */
function isWholeYear(fromDate: string, toDate: string): boolean {
  const from = parseIso(fromDate);
  const to = parseIso(toDate);
  return (
    from.getMonth() === 0 &&
    from.getDate() === 1 &&
    to.getFullYear() === from.getFullYear() &&
    to.getMonth() === 11 &&
    to.getDate() === 31
  );
}

/**
 * Shifts a whole-month range by `deltaMonths`, keeping it a whole month.
 * `shiftMonths` alone would preserve `toDate`'s day-of-month (clamped), which
 * is wrong here — e.g. Feb 28 shifted by +1 month would land on Mar 28
 * instead of Mar 31. Shifting the (always-safe) day-1 `fromDate` via
 * `shiftMonths` gives the target month, then the target month's own last day
 * is recomputed directly.
 */
function shiftWholeMonth(fromDate: string, deltaMonths: number): { fromDate: string; toDate: string } {
  const shiftedFrom = shiftMonths({ fromDate, toDate: fromDate }, deltaMonths).fromDate;
  const from = parseIso(shiftedFrom);
  const lastDayOfMonth = new Date(from.getFullYear(), from.getMonth() + 1, 0);
  return { fromDate: shiftedFrom, toDate: isoDate(lastDayOfMonth) };
}

/** Shifts a whole-year range by `deltaYears`, keeping it Jan 1 – Dec 31. */
function shiftWholeYear(fromDate: string, deltaYears: number): { fromDate: string; toDate: string } {
  const year = parseIso(fromDate).getFullYear() + deltaYears;
  return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
}

/** Shifts an arbitrary range by its own length in days, applied to both bounds. */
function shiftByRangeLength(fromDate: string, toDate: string, direction: 1 | -1): { fromDate: string; toDate: string } {
  const from = parseIso(fromDate);
  const to = parseIso(toDate);
  const lengthDays = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  const deltaDays = direction * lengthDays;
  const newFrom = new Date(from);
  newFrom.setDate(newFrom.getDate() + deltaDays);
  const newTo = new Date(to);
  newTo.setDate(newTo.getDate() + deltaDays);
  return { fromDate: isoDate(newFrom), toDate: isoDate(newTo) };
}

export function TimeframePicker() {
  const { preset, fromDate, toDate, setPreset, setCustomRange } = useTimeframeStore();

  function shift(direction: 1 | -1) {
    if (isWholeYear(fromDate, toDate)) {
      const next = shiftWholeYear(fromDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    } else if (isWholeMonth(fromDate, toDate)) {
      const next = shiftWholeMonth(fromDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    } else {
      const next = shiftByRangeLength(fromDate, toDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    }
  }

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: "1.5rem" }}>
      {PRESETS.map((p) => (
        <button
          key={p.value}
          onClick={() => setPreset(p.value)}
          style={{ fontWeight: preset === p.value ? 700 : 400 }}
        >
          {p.label}
        </button>
      ))}
      <button onClick={() => shift(-1)} aria-label="Zeitraum zurück" title="Zeitraum zurück">
        ←
      </button>
      <input type="date" value={fromDate} onChange={(e) => setCustomRange(e.target.value, toDate)} />
      <span>bis</span>
      <input type="date" value={toDate} onChange={(e) => setCustomRange(fromDate, e.target.value)} />
      <button onClick={() => shift(1)} aria-label="Zeitraum vor" title="Zeitraum vor">
        →
      </button>
    </div>
  );
}
