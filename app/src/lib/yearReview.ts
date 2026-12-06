/**
 * Jahresrückblick ("Wrapped für Geld"): condenses one calendar year of
 * bookings into headline numbers, rankings and year-over-year changes.
 *
 * Pure: the view passes in every transaction up to the end of the year (the
 * earlier history is needed to tell which recipients are genuinely new).
 */

import type { Transaction } from "./api";

export type ReviewTx = Pick<
  Transaction,
  "bookingDay" | "amountCents" | "recipientClean" | "recipientRaw" | "category0" | "isFixed"
>;

export interface Totals {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  /** net / income, null without income. */
  savingsRate: number | null;
  txCount: number;
}

export interface RecipientRank {
  recipient: string;
  totalCents: number;
  count: number;
}

export interface CategoryChange {
  category: string;
  cents: number;
  prevCents: number;
  deltaCents: number;
}

export interface MonthTotals {
  yearMonth: string;
  incomeCents: number;
  expenseCents: number;
}

export interface Booking {
  day: string;
  recipient: string;
  cents: number;
}

export interface YearReview {
  year: number;
  totals: Totals;
  /** Same numbers for the previous year, null when it has no bookings. */
  previous: Totals | null;
  months: MonthTotals[];
  mostExpensiveMonth: MonthTotals | null;
  cheapestMonth: MonthTotals | null;
  topRecipients: RecipientRank[];
  mostFrequentRecipient: RecipientRank | null;
  categories: CategoryChange[];
  biggestIncrease: CategoryChange | null;
  biggestDecrease: CategoryChange | null;
  largestExpense: Booking | null;
  largestIncome: Booking | null;
  /** Recipients whose first-ever booking falls in this year, by spend. */
  newRecipients: { count: number; top: RecipientRank[] };
  /** Regulars of last year (≥ LOST_MIN_PREV_TX bookings) with no booking this year. */
  goneRecipients: RecipientRank[];
  fixedShare: number | null;
  /** Expense / days covered (up to `today` for the running year). */
  avgDailyExpenseCents: number;
  daysCovered: number;
}

export const TOP_RECIPIENTS = 10;
export const TOP_NEW_RECIPIENTS = 5;
export const LOST_MIN_PREV_TX = 3;
const UNCATEGORIZED = "Unkategorisiert";

export function recipientOf(tx: Pick<ReviewTx, "recipientClean" | "recipientRaw">): string {
  return tx.recipientClean ?? tx.recipientRaw;
}

function yearOf(tx: ReviewTx): number {
  return Number(tx.bookingDay.slice(0, 4));
}

export function totalsOf(txs: ReviewTx[]): Totals {
  let incomeCents = 0;
  let expenseCents = 0;
  for (const tx of txs) {
    if (tx.amountCents > 0) incomeCents += tx.amountCents;
    else expenseCents -= tx.amountCents;
  }
  const netCents = incomeCents - expenseCents;
  return {
    incomeCents,
    expenseCents,
    netCents,
    savingsRate: incomeCents === 0 ? null : netCents / incomeCents,
    txCount: txs.length,
  };
}

function rankRecipients(txs: ReviewTx[]): RecipientRank[] {
  const map = new Map<string, RecipientRank>();
  for (const tx of txs) {
    if (tx.amountCents >= 0) continue;
    const recipient = recipientOf(tx);
    const entry = map.get(recipient) ?? { recipient, totalCents: 0, count: 0 };
    entry.totalCents -= tx.amountCents;
    entry.count += 1;
    map.set(recipient, entry);
  }
  return [...map.values()].sort((a, b) => b.totalCents - a.totalCents || a.recipient.localeCompare(b.recipient));
}

function expenseByCategory(txs: ReviewTx[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const tx of txs) {
    if (tx.amountCents >= 0) continue;
    const category = tx.category0 ?? UNCATEGORIZED;
    map.set(category, (map.get(category) ?? 0) - tx.amountCents);
  }
  return map;
}

function months(year: number, txs: ReviewTx[]): MonthTotals[] {
  const result: MonthTotals[] = Array.from({ length: 12 }, (_, i) => ({
    yearMonth: `${year}-${String(i + 1).padStart(2, "0")}`,
    incomeCents: 0,
    expenseCents: 0,
  }));
  for (const tx of txs) {
    const m = result[Number(tx.bookingDay.slice(5, 7)) - 1];
    if (tx.amountCents > 0) m.incomeCents += tx.amountCents;
    else m.expenseCents -= tx.amountCents;
  }
  return result;
}

function extremeBooking(txs: ReviewTx[], sign: 1 | -1): Booking | null {
  let best: ReviewTx | null = null;
  for (const tx of txs) {
    if (Math.sign(tx.amountCents) !== sign) continue;
    if (!best || Math.abs(tx.amountCents) > Math.abs(best.amountCents)) best = tx;
  }
  return best ? { day: best.bookingDay, recipient: recipientOf(best), cents: Math.abs(best.amountCents) } : null;
}

function daysBetweenInclusive(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000) + 1;
}

/**
 * @param allTxs every transaction booked up to the end of `year` (later ones are ignored)
 * @param today  ISO date; caps the running year's "days covered"
 */
export function buildYearReview(allTxs: ReviewTx[], year: number, today: string): YearReview {
  const current = allTxs.filter((tx) => yearOf(tx) === year);
  const prev = allTxs.filter((tx) => yearOf(tx) === year - 1);
  const earlier = allTxs.filter((tx) => yearOf(tx) < year);

  const totals = totalsOf(current);
  const previous = prev.length > 0 ? totalsOf(prev) : null;

  const monthList = months(year, current);
  const monthsWithSpend = monthList.filter((m) => m.expenseCents > 0);
  const byExpense = [...monthsWithSpend].sort((a, b) => b.expenseCents - a.expenseCents);

  const ranked = rankRecipients(current);
  const mostFrequentRecipient =
    ranked.length === 0 ? null : [...ranked].sort((a, b) => b.count - a.count || b.totalCents - a.totalCents)[0];

  const curCats = expenseByCategory(current);
  const prevCats = expenseByCategory(prev);
  const categoryNames = new Set([...curCats.keys(), ...prevCats.keys()]);
  const categories: CategoryChange[] = [...categoryNames]
    .map((category) => {
      const cents = curCats.get(category) ?? 0;
      const prevCents = prevCats.get(category) ?? 0;
      return { category, cents, prevCents, deltaCents: cents - prevCents };
    })
    .filter((c) => c.cents > 0 || c.prevCents > 0)
    .sort((a, b) => b.cents - a.cents || b.prevCents - a.prevCents);
  const withPrev = previous ? categories : [];
  const increases = withPrev.filter((c) => c.deltaCents > 0).sort((a, b) => b.deltaCents - a.deltaCents);
  const decreases = withPrev.filter((c) => c.deltaCents < 0).sort((a, b) => a.deltaCents - b.deltaCents);

  const seenBefore = new Set(earlier.map(recipientOf));
  const newRanked = ranked.filter((r) => !seenBefore.has(r.recipient));
  const newRecipientNames = new Set(current.map(recipientOf).filter((r) => !seenBefore.has(r)));

  const currentNames = new Set(current.map(recipientOf));
  const goneRecipients = rankRecipients(prev).filter(
    (r) => r.count >= LOST_MIN_PREV_TX && !currentNames.has(r.recipient),
  );

  const fixedExpense = current.reduce((sum, tx) => (tx.amountCents < 0 && tx.isFixed ? sum - tx.amountCents : sum), 0);

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const coveredEnd = today < yearEnd ? today : yearEnd;
  const daysCovered = coveredEnd < yearStart ? 0 : daysBetweenInclusive(yearStart, coveredEnd);

  return {
    year,
    totals,
    previous,
    months: monthList,
    mostExpensiveMonth: byExpense[0] ?? null,
    cheapestMonth: byExpense.length > 0 ? byExpense[byExpense.length - 1] : null,
    topRecipients: ranked.slice(0, TOP_RECIPIENTS),
    mostFrequentRecipient,
    categories,
    biggestIncrease: increases[0] ?? null,
    biggestDecrease: decreases[0] ?? null,
    largestExpense: extremeBooking(current, -1),
    largestIncome: extremeBooking(current, 1),
    newRecipients: { count: newRecipientNames.size, top: newRanked.slice(0, TOP_NEW_RECIPIENTS) },
    goneRecipients: goneRecipients.slice(0, TOP_NEW_RECIPIENTS),
    fixedShare: totals.expenseCents === 0 ? null : fixedExpense / totals.expenseCents,
    avgDailyExpenseCents: daysCovered === 0 ? 0 : Math.round(totals.expenseCents / daysCovered),
    daysCovered,
  };
}

/** Years that have at least one booking, newest first. */
export function availableYears(txs: Pick<ReviewTx, "bookingDay">[]): number[] {
  return [...new Set(txs.map((tx) => Number(tx.bookingDay.slice(0, 4))))].sort((a, b) => b - a);
}

/** "Sparquote" as a whole-number percent string, e.g. "23 %", or "–". */
export function formatRate(rate: number | null): string {
  return rate === null ? "–" : `${Math.round(rate * 100)} %`;
}

/** Change of a rate in percentage points, e.g. "+4 Pp.", or null when not comparable. */
export function formatRateDelta(current: number | null, previous: number | null): string | null {
  if (current === null || previous === null) return null;
  const pp = Math.round((current - previous) * 100);
  return `${pp >= 0 ? "+" : ""}${pp} Pp.`;
}
