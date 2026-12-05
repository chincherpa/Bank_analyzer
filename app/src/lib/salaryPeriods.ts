/**
 * Salary periods: from one salary payment to the day before the next one.
 * Used by the Dashboard's "Gehaltsperioden" chart to overlay how the money
 * runs down over the days after each payday.
 *
 * Everything here is pure so the arithmetic can be tested without React or
 * Tauri. Dates are ISO "YYYY-MM-DD" strings, stepped via UTC so local time
 * zones never shift a day.
 */

import type { DailyTotal, Transaction } from "./api";

/**
 * What counts as a salary payment: a "Lohn/Gehalt" booking from one of the
 * employers. Bertrandt also transfers travel-expense reimbursements; those
 * stay ordinary income inside the running period. Small "Lohn/Gehalt"
 * payments from others (e.g. greenflags) are not salary periods either.
 */
export const SALARY_RULE = {
  recipients: ["Bertrandt", "VAIVA GmbH", "ASTech GmbH"],
  purposeIncludes: "Lohn/Gehalt",
};

/**
 * Salary days this close together form one period (e.g. the last VAIVA and
 * the first Bertrandt salary at a job change), so no 1-day periods appear.
 */
const MERGE_WITHIN_DAYS = 3;

/** Salaries above this multiple of the median are flagged (Urlaubs-/Weihnachtsgeld). */
const SPECIAL_PAYMENT_FACTOR = 1.3;

export const MAX_SELECTED = 8;
const DEFAULT_SELECTED = 4;

export interface SalaryPeriod {
  /** Same as `startDay`. */
  id: string;
  /** Payday, YYYY-MM-DD. */
  startDay: string;
  /** Last day of the period, inclusive. */
  endDay: string;
  salaryCents: number;
  isSpecialPayment: boolean;
  /** The newest period, still running until `today`. */
  isOpen: boolean;
  /** Date span, e.g. "29.07.–26.08.26". */
  label: string;
}

export interface PeriodPoint {
  dayIndex: number;
  date: string;
  runningCents: number;
}

type SalaryTx = Pick<Transaction, "bookingDay" | "amountCents" | "recipientClean" | "purpose">;

function isoToUtc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDays(iso: string, days: number): string {
  return new Date(isoToUtc(iso) + days * 86_400_000).toISOString().slice(0, 10);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** "29.07.–26.08.26"; both years shown when the period crosses New Year ("23.12.25–27.01.26"). */
function labelFor(startDay: string, endDay: string): string {
  const [sy, sm, sd] = startDay.split("-");
  const [ey, em, ed] = endDay.split("-");
  const start = sy === ey ? `${sd}.${sm}.` : `${sd}.${sm}.${sy.slice(2)}`;
  return `${start}–${ed}.${em}.${ey.slice(2)}`;
}

/**
 * Salary periods, newest first. Salary bookings on the same day, or at most
 * `MERGE_WITHIN_DAYS` after the period's first payday, merge into one period.
 */
export function findSalaryPeriods(txs: SalaryTx[], today: string): SalaryPeriod[] {
  const salaries = txs
    .filter(
      (t) =>
        t.recipientClean !== null &&
        SALARY_RULE.recipients.includes(t.recipientClean) &&
        t.amountCents > 0 &&
        t.purpose.includes(SALARY_RULE.purposeIncludes)
    )
    .sort((a, b) => (a.bookingDay < b.bookingDay ? -1 : a.bookingDay > b.bookingDay ? 1 : 0));

  const byDay = new Map<string, number>();
  let currentStart: string | null = null;
  for (const t of salaries) {
    if (currentStart === null || t.bookingDay > addDays(currentStart, MERGE_WITHIN_DAYS)) {
      currentStart = t.bookingDay;
    }
    byDay.set(currentStart, (byDay.get(currentStart) ?? 0) + t.amountCents);
  }
  const days = [...byDay.keys()];
  if (days.length === 0) return [];

  const threshold = median([...byDay.values()]) * SPECIAL_PAYMENT_FACTOR;
  const periods = days.map((startDay, i): SalaryPeriod => {
    const isOpen = i === days.length - 1;
    const salaryCents = byDay.get(startDay)!;
    const endDay = isOpen ? today : addDays(days[i + 1], -1);
    return {
      id: startDay,
      startDay,
      endDay,
      salaryCents,
      isSpecialPayment: salaryCents > threshold,
      isOpen,
      label: labelFor(startDay, endDay),
    };
  });
  return periods.reverse();
}

/**
 * One point per calendar day of the period: cumulative net of all bookings
 * from the payday on (salary included). Days without bookings carry the
 * previous value.
 */
export function periodSeries(period: SalaryPeriod, daily: DailyTotal[]): PeriodPoint[] {
  const netByDay = new Map(daily.map((d) => [d.day, d.netCents]));
  const points: PeriodPoint[] = [];
  let running = 0;
  for (let i = 0, date = period.startDay; date <= period.endDay; i++, date = addDays(date, 1)) {
    running += netByDay.get(date) ?? 0;
    points.push({ dayIndex: i, date, runningCents: running });
  }
  return points;
}

/** Recharts rows keyed by `dayIndex`, one column per series id. Missing days stay unset. */
export function mergeSeries(
  series: { id: string; points: PeriodPoint[] }[]
): Array<{ dayIndex: number } & Record<string, number | undefined>> {
  const length = Math.max(0, ...series.map((s) => s.points.length));
  const rows: Array<{ dayIndex: number } & Record<string, number | undefined>> = [];
  for (let i = 0; i < length; i++) {
    const row: { dayIndex: number } & Record<string, number | undefined> = { dayIndex: i };
    for (const s of series) {
      const point = s.points[i];
      if (point) row[s.id] = point.runningCents;
    }
    rows.push(row);
  }
  return rows;
}

/** The running period plus the three before it (input is newest first). */
export function defaultSelection(periods: SalaryPeriod[]): string[] {
  return periods.slice(0, DEFAULT_SELECTED).map((p) => p.id);
}

/**
 * Latest day with any booking, or `fallback` when there are none. The open
 * period ends here rather than at today, so days not yet imported don't show
 * up as a flat "no spending" tail.
 */
export function lastBookingDay(daily: DailyTotal[], fallback: string): string {
  return daily.reduce<string | null>((max, d) => (max === null || d.day > max ? d.day : max), null) ?? fallback;
}
