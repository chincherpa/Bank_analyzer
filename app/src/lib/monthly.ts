/**
 * Analysis helpers for `MonthlyCategoryBucket` rows (the output of the
 * `get_monthly_category_totals` command).
 *
 * Everything here is pure so the arithmetic can be tested without React or
 * Tauri. Inputs are structurally compatible with `MonthlyCategoryBucket` from
 * ./api.
 */

import { MonthlyCategoryBucket } from "./api";

export interface CategoryTotal {
  category: string;
  expenseCents: number;
  incomeCents: number;
}

export interface MonthTotal {
  yearMonth: string;
  expenseCents: number;
  incomeCents: number;
}

/** Totals per top-level category (`category0`), summed across all months. */
export function sumByCategory(buckets: MonthlyCategoryBucket[]): CategoryTotal[] {
  const totals = new Map<string, CategoryTotal>();
  for (const b of buckets) {
    const existing = totals.get(b.category0);
    if (existing) {
      existing.expenseCents += b.expenseCents;
      existing.incomeCents += b.incomeCents;
    } else {
      totals.set(b.category0, { category: b.category0, expenseCents: b.expenseCents, incomeCents: b.incomeCents });
    }
  }
  return Array.from(totals.values());
}

/** Totals per calendar month, summed across all categories. */
export function sumByMonth(buckets: MonthlyCategoryBucket[]): MonthTotal[] {
  const totals = new Map<string, MonthTotal>();
  for (const b of buckets) {
    const existing = totals.get(b.yearMonth);
    if (existing) {
      existing.expenseCents += b.expenseCents;
      existing.incomeCents += b.incomeCents;
    } else {
      totals.set(b.yearMonth, { yearMonth: b.yearMonth, expenseCents: b.expenseCents, incomeCents: b.incomeCents });
    }
  }
  return Array.from(totals.values());
}

/**
 * Category × month matrix of expense cents (outer key `category0`, inner key
 * `yearMonth`) — the shape a heatmap or stacked chart needs. Uses
 * `expenseCents` only: income buckets don't have a meaningful place in a
 * per-category cost pivot.
 */
export function pivot(buckets: MonthlyCategoryBucket[]): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>();
  for (const b of buckets) {
    let byMonth = result.get(b.category0);
    if (!byMonth) {
      byMonth = new Map<string, number>();
      result.set(b.category0, byMonth);
    }
    byMonth.set(b.yearMonth, (byMonth.get(b.yearMonth) ?? 0) + b.expenseCents);
  }
  return result;
}

/** "2025-03" → "2025-04". */
function nextMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Inclusive list of "YYYY-MM" strings from `from` to `to`. Accepts either
 * "YYYY-MM-DD" or "YYYY-MM" for both endpoints.
 */
export function monthsBetween(from: string, to: string): string[] {
  const fromMonth = from.slice(0, 7);
  const toMonth = to.slice(0, 7);
  const months: string[] = [];
  for (let m = fromMonth; m <= toMonth; m = nextMonth(m)) months.push(m);
  return months;
}
