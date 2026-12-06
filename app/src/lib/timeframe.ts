import { create } from "zustand";

export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Today's date in the user's local time zone. Deliberately not
 * `new Date().toISOString()`, which is UTC: between midnight and 01:00/02:00
 * in Germany that still returns yesterday.
 */
export function todayIso(now: Date = new Date()): string {
  return isoDate(now);
}

/** Local calendar date `days` days before `now` (DST-safe: steps calendar days, not 24h blocks). */
export function daysAgoIso(days: number, now: Date = new Date()): string {
  return isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
}

function parseIsoDate(iso: string): { year: number; month: number; day: number } {
  const [year, month, day] = iso.split("-").map(Number);
  return { year, month, day };
}

/** Number of days in `month` (1-indexed) of `year`. */
function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function isoToDate(iso: string): Date {
  const { year, month, day } = parseIsoDate(iso);
  return new Date(year, month - 1, day);
}

const DAY_MS = 86_400_000;

export type TimeframePreset =
  | "thisMonth"
  | "lastMonth"
  | "thisQuarter"
  | "thisYear"
  | "allTime"
  | "last12Months"
  | "lastYear"
  | "custom";

interface TimeframeState {
  preset: TimeframePreset;
  fromDate: string;
  toDate: string;
  setPreset: (preset: TimeframePreset) => void;
  setCustomRange: (fromDate: string, toDate: string) => void;
}

function rangeForPreset(preset: TimeframePreset): { fromDate: string; toDate: string } {
  const now = new Date();
  const today = isoDate(now);
  switch (preset) {
    case "thisMonth": {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "lastMonth": {
      const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), 0);
      return { fromDate: isoDate(from), toDate: isoDate(to) };
    }
    case "thisQuarter": {
      const q = Math.floor(now.getMonth() / 3);
      const from = new Date(now.getFullYear(), q * 3, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "thisYear": {
      const from = new Date(now.getFullYear(), 0, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "last12Months": {
      // Rolling window: day 1 of the month eleven months back through today.
      const from = new Date(now.getFullYear(), now.getMonth() - 11, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "lastYear": {
      // The full previous calendar year, not a rolling window.
      const from = new Date(now.getFullYear() - 1, 0, 1);
      const to = new Date(now.getFullYear() - 1, 11, 31);
      return { fromDate: isoDate(from), toDate: isoDate(to) };
    }
    case "allTime":
      return { fromDate: "2000-01-01", toDate: today };
    default:
      return { fromDate: today, toDate: today };
  }
}

/** Shifts a single ISO date by `deltaMonths` calendar months, clamping the
 * day-of-month to the target month's length so e.g. Jan 31 shifted by +1
 * month lands on Feb 28/29 instead of overflowing into March. */
function shiftDateByMonths(iso: string, deltaMonths: number): string {
  const { year, month, day } = parseIsoDate(iso);
  const totalMonths = year * 12 + (month - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths - targetYear * 12 + 1; // 1-indexed
  const clampedDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return isoDate(new Date(targetYear, targetMonth - 1, clampedDay));
}

/**
 * Shifts both bounds of a range by `deltaMonths` calendar months (see
 * `shiftDateByMonths` for the month-end clamping rule). Pure and
 * deterministic — takes explicit date strings, never reads `Date.now()` —
 * so it is unit-testable without mocking the clock.
 */
export function shiftMonths(
  range: { fromDate: string; toDate: string },
  deltaMonths: number
): { fromDate: string; toDate: string } {
  return {
    fromDate: shiftDateByMonths(range.fromDate, deltaMonths),
    toDate: shiftDateByMonths(range.toDate, deltaMonths),
  };
}

/**
 * Same month/day, one year earlier — the year-over-year comparison range.
 * Feb 29 clamps to Feb 28 when the target year is not a leap year.
 */
export function previousYearRange(fromDate: string, toDate: string): { fromDate: string; toDate: string } {
  return shiftMonths({ fromDate, toDate }, -12);
}

/** True when [fromDate, toDate] is exactly one calendar month (day 1 through the month's last day). */
export function isWholeMonth(fromDate: string, toDate: string): boolean {
  const { year, month, day } = parseIsoDate(fromDate);
  if (day !== 1) return false;
  return toDate === isoDate(new Date(year, month, 0));
}

/** True when [fromDate, toDate] is exactly one calendar year (Jan 1 through Dec 31). */
export function isWholeYear(fromDate: string, toDate: string): boolean {
  const from = parseIsoDate(fromDate);
  const to = parseIsoDate(toDate);
  return (
    from.month === 1 &&
    from.day === 1 &&
    to.year === from.year &&
    to.month === 12 &&
    to.day === 31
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
export function shiftWholeMonth(fromDate: string, deltaMonths: number): { fromDate: string; toDate: string } {
  const shiftedFrom = shiftMonths({ fromDate, toDate: fromDate }, deltaMonths).fromDate;
  const { year, month } = parseIsoDate(shiftedFrom);
  return { fromDate: shiftedFrom, toDate: isoDate(new Date(year, month, 0)) };
}

/** Shifts a whole-year range by `deltaYears`, keeping it Jan 1 – Dec 31. */
export function shiftWholeYear(fromDate: string, deltaYears: number): { fromDate: string; toDate: string } {
  const year = parseIsoDate(fromDate).year + deltaYears;
  return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
}

/** Shifts an arbitrary range by its own length in days, applied to both bounds. */
export function shiftByRangeLength(
  fromDate: string,
  toDate: string,
  direction: 1 | -1
): { fromDate: string; toDate: string } {
  const from = isoToDate(fromDate);
  const to = isoToDate(toDate);
  const lengthDays = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  const deltaDays = direction * lengthDays;
  const newFrom = new Date(from);
  newFrom.setDate(newFrom.getDate() + deltaDays);
  const newTo = new Date(to);
  newTo.setDate(newTo.getDate() + deltaDays);
  return { fromDate: isoDate(newFrom), toDate: isoDate(newTo) };
}

export const useTimeframeStore = create<TimeframeState>((set) => ({
  preset: "thisYear",
  ...rangeForPreset("thisYear"),
  setPreset: (preset) => set({ preset, ...rangeForPreset(preset) }),
  setCustomRange: (fromDate, toDate) => set({ preset: "custom", fromDate, toDate }),
}));
