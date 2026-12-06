/**
 * Kalender-Heatmap (plan C4): pure helpers that turn per-day totals into
 * heatmap cells, weekday averages and a few "spending rhythm" facts.
 *
 * Days without any booking are absent from the backend's daily totals; every
 * function here treats them as 0 within the requested range.
 */

import type { DailyTotal } from "./api";

export const WEEKDAY_LABELS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

const DAY_MS = 86_400_000;

function utcDay(iso: string): number {
  return Date.parse(iso.slice(0, 10) + "T00:00:00Z") / DAY_MS;
}

function isoFromUtcDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Every ISO date from `from` to `to`, inclusive. */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = utcDay(from), end = utcDay(to); d <= end; d++) days.push(isoFromUtcDay(d));
  return days;
}

/** Monday = 0 … Sunday = 6 (German week). */
export function weekdayIndex(iso: string): number {
  const sundayFirst = new Date(iso.slice(0, 10) + "T00:00:00Z").getUTCDay();
  return (sundayFirst + 6) % 7;
}

/** Expense per day in [from, to], missing days filled with 0. */
export function dailyExpenses(totals: DailyTotal[], from: string, to: string): { day: string; expenseCents: number }[] {
  const byDay = new Map(totals.map((t) => [t.day, t.expenseCents]));
  return eachDay(from, to).map((day) => ({ day, expenseCents: byDay.get(day) ?? 0 }));
}

export interface WeekdayStat {
  weekday: number;
  label: string;
  /** Mean expense over every such weekday in range (0-days included). */
  avgCents: number;
  /** Share of those weekdays on which anything was spent, 0..1. */
  activeShare: number;
}

export function weekdayAverages(totals: DailyTotal[], from: string, to: string): WeekdayStat[] {
  const sums = new Array(7).fill(0);
  const counts = new Array(7).fill(0);
  const active = new Array(7).fill(0);
  for (const { day, expenseCents } of dailyExpenses(totals, from, to)) {
    const w = weekdayIndex(day);
    sums[w] += expenseCents;
    counts[w] += 1;
    if (expenseCents > 0) active[w] += 1;
  }
  return WEEKDAY_LABELS.map((label, w) => ({
    weekday: w,
    label,
    avgCents: counts[w] === 0 ? 0 : Math.round(sums[w] / counts[w]),
    activeShare: counts[w] === 0 ? 0 : active[w] / counts[w],
  }));
}

/**
 * Upper bound for the heatmap's color scale: the given quantile of non-zero
 * spend days. Using the max would let one rent/car payment wash every other
 * day out to the palest color.
 */
export function colorScaleMax(values: number[], quantile = 0.95): number {
  const nonZero = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (nonZero.length === 0) return 1;
  const idx = Math.min(nonZero.length - 1, Math.floor(quantile * (nonZero.length - 1)));
  return Math.max(1, nonZero[idx]);
}

export interface SpendingRhythm {
  /** Longest run of consecutive days without any expense. */
  longestNoSpendStreak: { days: number; from: string | null; to: string | null };
  /** Days in range with zero expense. */
  noSpendDays: number;
  totalDays: number;
  /** Day with the highest expense. */
  peakDay: { day: string; expenseCents: number } | null;
  /** Expense in the first half of each month (1st–15th) vs. the rest. */
  firstHalfShare: number | null;
  /** Mean expense on Saturday + Sunday vs. Monday–Friday, per day. */
  weekendAvgCents: number;
  weekdayAvgCents: number;
}

export function spendingRhythm(totals: DailyTotal[], from: string, to: string): SpendingRhythm {
  const days = dailyExpenses(totals, from, to);
  let best = { days: 0, from: null as string | null, to: null as string | null };
  let runStart: string | null = null;
  let runLength = 0;
  let noSpendDays = 0;
  let peakDay: SpendingRhythm["peakDay"] = null;
  let firstHalf = 0;
  let total = 0;
  let weekendSum = 0;
  let weekendCount = 0;
  let workSum = 0;
  let workCount = 0;

  for (const d of days) {
    if (d.expenseCents === 0) {
      noSpendDays++;
      if (runLength === 0) runStart = d.day;
      runLength++;
      if (runLength > best.days) best = { days: runLength, from: runStart, to: d.day };
    } else {
      runLength = 0;
    }
    if (d.expenseCents > 0 && (!peakDay || d.expenseCents > peakDay.expenseCents)) peakDay = { ...d };
    total += d.expenseCents;
    if (Number(d.day.slice(8, 10)) <= 15) firstHalf += d.expenseCents;
    if (weekdayIndex(d.day) >= 5) {
      weekendSum += d.expenseCents;
      weekendCount++;
    } else {
      workSum += d.expenseCents;
      workCount++;
    }
  }

  return {
    longestNoSpendStreak: best,
    noSpendDays,
    totalDays: days.length,
    peakDay,
    firstHalfShare: total === 0 ? null : firstHalf / total,
    weekendAvgCents: weekendCount === 0 ? 0 : Math.round(weekendSum / weekendCount),
    weekdayAvgCents: workCount === 0 ? 0 : Math.round(workSum / workCount),
  };
}
