/**
 * Budget status calculator: compares `Budget` targets against actual spend
 * from `MonthlyCategoryBucket` rows (the output of `get_monthly_category_totals`,
 * see ./monthly and ./api).
 *
 * Everything here is pure so the arithmetic can be tested without React or
 * Tauri.
 */

import { Budget, MonthlyCategoryBucket } from "./api";
import { monthsBetween } from "./monthly";

export interface BudgetRange {
  fromDate: string;
  toDate: string;
}

export interface BudgetStatus {
  budget: Budget;
  /** budget.monthlyCents scaled by the number of calendar months in `range`. */
  budgetCents: number;
  spentCents: number;
  /** round(spentCents / budgetCents * 100); 0 when budgetCents is 0. */
  percent: number;
  /** Linear end-of-month projection; only set when `range` is exactly the
   * current calendar month containing `today`. */
  projectedCents: number | null;
  state: "ok" | "warn" | "over";
}

/** A budget with `category1 = null` matches every sub-category under `category0`. */
function matchesBudget(budget: Budget, bucket: MonthlyCategoryBucket): boolean {
  if (bucket.category0 !== budget.category0) return false;
  if (budget.category1 === null) return true;
  return bucket.category1 === budget.category1;
}

function dayOfMonth(iso: string): number {
  return Number(iso.slice(8, 10));
}

/** Number of days in the calendar month of a "YYYY-MM" or "YYYY-MM-DD" string. */
function daysInMonth(yearMonthOrDate: string): number {
  const [y, m] = yearMonthOrDate.slice(0, 7).split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

/** The full current calendar month range: day 1 through the month's last day. */
function currentMonthRange(today: string): BudgetRange {
  const yearMonth = today.slice(0, 7);
  return { fromDate: `${yearMonth}-01`, toDate: `${yearMonth}-${String(daysInMonth(yearMonth)).padStart(2, "0")}` };
}

function isCurrentMonthRange(range: BudgetRange, today: string): boolean {
  const current = currentMonthRange(today);
  return range.fromDate === current.fromDate && range.toDate === current.toDate;
}

/**
 * Per-budget status for `range`: how much of the (range-scaled) target has
 * been spent, and — for the current month only — a linear projection of
 * where spend will land by month's end. Inactive budgets are excluded.
 */
export function budgetStatus(
  budgets: Budget[],
  monthlyBuckets: MonthlyCategoryBucket[],
  range: BudgetRange,
  today: string
): BudgetStatus[] {
  const monthsInRange = monthsBetween(range.fromDate, range.toDate);
  const monthSet = new Set(monthsInRange);
  const isCurrentMonth = isCurrentMonthRange(range, today);

  return budgets
    .filter((budget) => budget.active)
    .map((budget) => {
      const spentCents = monthlyBuckets
        .filter((bucket) => monthSet.has(bucket.yearMonth) && matchesBudget(budget, bucket))
        .reduce((sum, bucket) => sum + bucket.expenseCents, 0);
      const budgetCents = budget.monthlyCents * monthsInRange.length;
      const percent = budgetCents === 0 ? 0 : Math.round((spentCents / budgetCents) * 100);
      const projectedCents = isCurrentMonth
        ? Math.round((spentCents / dayOfMonth(today)) * daysInMonth(range.fromDate))
        : null;
      const state: BudgetStatus["state"] = percent >= 100 ? "over" : percent > 80 ? "warn" : "ok";
      return { budget, budgetCents, spentCents, percent, projectedCents, state };
    });
}
