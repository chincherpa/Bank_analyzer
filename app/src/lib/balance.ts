/**
 * Account balance reconstruction and month-end forecasting.
 *
 * Pure functions, tested without React or Tauri — same convention as
 * ./fixedCosts.ts. Money is integer cents throughout; dates are ISO strings.
 */

import { totalMonthlyCents, type FixedCostGroup } from "./fixedCosts";

export interface BalancePoint {
  day: string;
  balanceCents: number;
}

/** "2026-08-05" -> "2026-08-06". Same `Date.UTC` construction as fixedCosts.ts's
 * `nextMonth`, but stepping a single calendar day instead of a month. */
function nextDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** "2026-08-05" -> "2026-08-04". */
function prevDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * Rebuilds a daily balance series from one known anchor point plus each
 * day's net transaction total, filling every calendar day between the
 * earliest and latest day covered (anchor included) — gaps in `dailyTotals`
 * (days with no bookings) count as 0 net.
 */
export function reconstruct(
  anchor: { day: string; cents: number },
  dailyTotals: { day: string; netCents: number }[]
): BalancePoint[] {
  if (dailyTotals.length === 0) {
    return [{ day: anchor.day, balanceCents: anchor.cents }];
  }

  const netByDay = new Map<string, number>();
  for (const t of dailyTotals) netByDay.set(t.day, t.netCents);

  let rangeStart = dailyTotals.reduce((min, t) => (t.day < min ? t.day : min), dailyTotals[0].day);
  let rangeEnd = dailyTotals.reduce((max, t) => (t.day > max ? t.day : max), dailyTotals[0].day);
  // The anchor itself must always land inside the covered range, even when it
  // falls on a day (or outside every day) that has no booking of its own.
  if (anchor.day < rangeStart) rangeStart = anchor.day;
  if (anchor.day > rangeEnd) rangeEnd = anchor.day;

  const balanceByDay = new Map<string, number>();
  // The anchor's stated balance is the balance AS OF (i.e. already inclusive
  // of) that day's own bookings — so the anchor day itself is seeded directly
  // with anchor.cents, not anchor.cents + netCents(anchor.day). The day after
  // the anchor is the first day that adds its own net on top.
  balanceByDay.set(anchor.day, anchor.cents);

  for (let day = nextDay(anchor.day); day <= rangeEnd; day = nextDay(day)) {
    const previousBalance = balanceByDay.get(prevDay(day))!;
    balanceByDay.set(day, previousBalance + (netByDay.get(day) ?? 0));
  }

  for (let day = prevDay(anchor.day); day >= rangeStart; day = prevDay(day)) {
    // balance[day] = balance[day+1] - netCents(day+1): day+1's net is what
    // carried the balance from `day` forward to `day+1`.
    const followingDay = nextDay(day);
    const followingBalance = balanceByDay.get(followingDay)!;
    balanceByDay.set(day, followingBalance - (netByDay.get(followingDay) ?? 0));
  }

  const points: BalancePoint[] = [];
  for (let day = rangeStart; day <= rangeEnd; day = nextDay(day)) {
    points.push({ day, balanceCents: balanceByDay.get(day)! });
  }
  return points;
}

/** Last day-of-month number for the month `today` falls in (e.g. 28-31). */
function daysInMonth(today: string): number {
  const [y, m] = today.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

function dayOfMonth(today: string): number {
  return Number(today.split("-")[2]);
}

/**
 * Linearly projects the current balance to the end of `today`'s calendar
 * month: subtracts the remaining days' typical variable spend and the
 * remaining share of still-running fixed costs. `variableMedianCentsPerDay`
 * is the caller's estimate of typical daily variable spend, as a positive
 * number (subtracted here, since spending reduces the balance).
 */
export function monthEndForecast(
  currentBalanceCents: number,
  fixedGroups: FixedCostGroup[],
  variableMedianCentsPerDay: number,
  today: string
): number {
  const totalDays = daysInMonth(today);
  const remainingDays = totalDays - dayOfMonth(today);
  const remainingFixedCents = (totalMonthlyCents(fixedGroups) * remainingDays) / totalDays;
  const forecast = currentBalanceCents - remainingDays * variableMedianCentsPerDay - remainingFixedCents;
  return Math.round(forecast);
}
