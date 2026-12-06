/**
 * "Hinweise" (anomaly/insight) feed: combines monthly category totals, fixed
 * cost groups, recent transactions and budget status into a flat list of
 * synthetic warnings for the dashboard.
 *
 * Everything here is pure so the six rules can be tested without React or
 * Tauri. Inputs are structurally compatible with the types from ./api,
 * ./fixedCosts and ./budgets.
 */

import { MonthlyCategoryBucket, Transaction } from "./api";
import { FixedCostGroup, isOverdue } from "./fixedCosts";
import { BudgetStatus } from "./budgets";
import { formatCents, formatDate } from "./format";

// --- Rule constants (v1) -----------------------------------------------

/** Rule 1: a category's current-month spend must exceed its 6-month average by this factor. */
export const CATEGORY_SPIKE_FACTOR = 1.4;
/** Rule 1: and be worth at least this much to avoid flagging tiny categories. */
export const CATEGORY_SPIKE_MIN_CENTS = 5000;
/** Rule 3: a single booking must exceed the recipient's median by this factor. */
export const RECIPIENT_SPIKE_FACTOR = 3;
/** Rule 3: minimum bookings of a recipient (in the window) needed to trust a median. */
export const RECIPIENT_SPIKE_MIN_TX_FOR_MEDIAN = 4;
/** Rule 3: absolute fallback threshold when a recipient has too few bookings for a median. */
export const RECIPIENT_SPIKE_FALLBACK_CENTS = 50000;
/** Rule 4: only surface price changes from within this many days of `today`. */
export const PRICE_CHANGE_WINDOW_DAYS = 60;
/** Rule 5: a recipient's first-ever booking must be within this many days of `today`. */
export const NEW_RECIPIENT_WINDOW_DAYS = 60;
/** Rule 5: minimum number of bookings of a new recipient to call it a possible subscription. */
export const NEW_RECIPIENT_MIN_TX = 2;
/** Rule 6: budget percent at or above which a warning fires. */
export const BUDGET_WARNING_PERCENT = 90;
/** Dashboard: collapsed view shows at most this many insights. */
export const MAX_INSIGHTS = 8;

/** Days a single-transaction spike (rule 3) looks back from `today`. */
const RECIPIENT_SPIKE_WINDOW_DAYS = 30;

export interface Insight {
  kind: string;
  severity: "info" | "warn" | "alert";
  title: string;
  detail: string;
  link: string;
  /** Positive magnitude of the anomaly in cents — drives the amount tie-break sort. */
  amountCents: number;
}

const DAY_MS = 86_400_000;

function dayNumber(iso: string): number {
  return Date.parse(iso.slice(0, 10) + "T00:00:00Z") / DAY_MS;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function recipientOf(tx: Transaction): string {
  return tx.recipientClean ?? tx.recipientRaw;
}

function groupExpensesByRecipient(txs: Transaction[]): Map<string, Transaction[]> {
  const byRecipient = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.amountCents >= 0) continue;
    const key = recipientOf(t);
    const list = byRecipient.get(key);
    if (list) list.push(t);
    else byRecipient.set(key, [t]);
  }
  return byRecipient;
}

function recipientLink(recipient: string): string {
  return `/transactions?recipient=${encodeURIComponent(recipient)}`;
}

// --- Rule 1: category spike ---------------------------------------------

/**
 * Flags a top-level category whose current month's spend blows past its
 * recent average. "Current month" is derived as the max `yearMonth` present
 * in `monthly` — this is a pure module, so it never reads the clock itself.
 */
function categorySpikeInsights(monthly: MonthlyCategoryBucket[]): Insight[] {
  if (monthly.length === 0) return [];

  const currentMonth = monthly.reduce((max, b) => (b.yearMonth > max ? b.yearMonth : max), monthly[0].yearMonth);

  const byCategory = new Map<string, Map<string, number>>();
  for (const b of monthly) {
    let byMonth = byCategory.get(b.category0);
    if (!byMonth) {
      byMonth = new Map<string, number>();
      byCategory.set(b.category0, byMonth);
    }
    byMonth.set(b.yearMonth, (byMonth.get(b.yearMonth) ?? 0) + b.expenseCents);
  }

  const insights: Insight[] = [];
  for (const [category0, byMonth] of byCategory) {
    const currentExpense = byMonth.get(currentMonth) ?? 0;
    const priorMonths = Array.from(byMonth.keys())
      .filter((m) => m < currentMonth)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 6);
    if (priorMonths.length === 0) continue;

    const avg6 = priorMonths.reduce((sum, m) => sum + (byMonth.get(m) ?? 0), 0) / priorMonths.length;
    if (currentExpense > avg6 * CATEGORY_SPIKE_FACTOR && currentExpense > CATEGORY_SPIKE_MIN_CENTS) {
      insights.push({
        kind: "category_spike",
        severity: "warn",
        title: `Ausgaben-Spitze: ${category0}`,
        detail: `${formatCents(currentExpense)} diesen Monat, Ø ${formatCents(Math.round(avg6))} in den letzten ${priorMonths.length} Monaten`,
        link: `/trends?category=${encodeURIComponent(category0)}`,
        amountCents: currentExpense,
      });
    }
  }
  return insights;
}

// --- Rule 2: overdue fixed cost ------------------------------------------

/** Flags a still-active fixed cost whose next booking is overdue. */
function overdueFixedCostInsights(fixedGroups: FixedCostGroup[], today: string): Insight[] {
  const insights: Insight[] = [];
  for (const g of fixedGroups) {
    if (g.inactive) continue;
    if (!isOverdue(g.lastBookingDay, g.intervalDays, today)) continue;
    insights.push({
      kind: "overdue_fixed_cost",
      severity: "warn",
      title: `Fixkosten überfällig: ${g.recipient}`,
      detail: `Zuletzt gebucht am ${formatDate(g.lastBookingDay)} (${g.interval}), erwartete Buchung steht aus`,
      link: recipientLink(g.recipient),
      amountCents: g.lastAmountCents,
    });
  }
  return insights;
}

// --- Rule 3: single-transaction spike -------------------------------------

/**
 * Flags a single expense booking of the last 30 days that is far above what
 * is typical for that recipient. "Typical" is the median of that recipient's
 * expense bookings in `history` when given (the Dashboard passes ~12 months),
 * else within the 30-day window itself. The longer baseline matters: with
 * only 30 days, a monthly rent payment has a single booking, falls back to
 * the absolute threshold and gets flagged as "unusual" every month.
 */
function recipientSpikeInsights(recentTx: Transaction[], today: string, history?: Transaction[]): Insight[] {
  const windowTx = recentTx.filter((t) => dayNumber(today) - dayNumber(t.bookingDay) <= RECIPIENT_SPIKE_WINDOW_DAYS);

  const byRecipient = groupExpensesByRecipient(windowTx);
  const baselineByRecipient = history ? groupExpensesByRecipient(history) : byRecipient;

  const insights: Insight[] = [];
  for (const [recipient, txs] of byRecipient) {
    const baseline = baselineByRecipient.get(recipient) ?? txs;
    const amounts = baseline.map((t) => Math.abs(t.amountCents));
    const threshold =
      baseline.length >= RECIPIENT_SPIKE_MIN_TX_FOR_MEDIAN ? RECIPIENT_SPIKE_FACTOR * median(amounts) : RECIPIENT_SPIKE_FALLBACK_CENTS;

    for (const t of txs) {
      const amount = Math.abs(t.amountCents);
      if (amount <= threshold) continue;
      insights.push({
        kind: "recipient_spike",
        severity: "alert",
        title: `Ungewöhnlich hohe Buchung: ${recipient}`,
        detail: `${formatCents(amount)} am ${formatDate(t.bookingDay)}, deutlich über dem Üblichen`,
        link: recipientLink(recipient),
        amountCents: amount,
      });
    }
  }
  return insights;
}

// --- Rule 4: price change --------------------------------------------------

/** Flags a fixed cost's price change from within the last `PRICE_CHANGE_WINDOW_DAYS` days. */
function priceChangeInsights(fixedGroups: FixedCostGroup[], today: string): Insight[] {
  const insights: Insight[] = [];
  for (const g of fixedGroups) {
    for (const c of g.priceHistory) {
      if (dayNumber(today) - dayNumber(c.changedOn) > PRICE_CHANGE_WINDOW_DAYS) continue;
      const increase = c.deltaCents > 0;
      insights.push({
        kind: "price_change",
        severity: increase ? "warn" : "info",
        title: `Preisänderung: ${g.recipient}`,
        detail: `${formatCents(c.fromCents)} → ${formatCents(c.toCents)} seit ${formatDate(c.changedOn)} (${c.deltaPercent > 0 ? "+" : ""}${c.deltaPercent} %)`,
        link: recipientLink(g.recipient),
        amountCents: Math.abs(c.deltaCents),
      });
    }
  }
  return insights;
}

// --- Rule 5: new recipient / possible subscription -------------------------

/**
 * Flags a recipient whose first-ever booking is recent and who already has
 * repeated bookings — a possible new subscription. Only expense bookings
 * count: an income source appearing for the first time isn't a subscription.
 *
 * `firstSeen` (recipient → first booking day over the whole history) is what
 * makes "new" mean new: without it, the earliest booking *within recentTx* is
 * used, which turns every regular shop into a "new subscription" whenever
 * recentTx only spans a few weeks.
 */
function newRecipientInsights(recentTx: Transaction[], today: string, firstSeen?: Record<string, string>): Insight[] {
  const byRecipient = groupExpensesByRecipient(recentTx);

  const insights: Insight[] = [];
  for (const [recipient, txs] of byRecipient) {
    if (txs.length < NEW_RECIPIENT_MIN_TX) continue;
    const windowEarliest = txs.reduce((min, t) => (t.bookingDay < min ? t.bookingDay : min), txs[0].bookingDay);
    const known = firstSeen?.[recipient];
    const earliest = known && known < windowEarliest ? known : windowEarliest;
    if (dayNumber(today) - dayNumber(earliest) > NEW_RECIPIENT_WINDOW_DAYS) continue;

    const totalCents = txs.reduce((sum, t) => sum + Math.abs(t.amountCents), 0);
    insights.push({
      kind: "new_recipient",
      severity: "info",
      title: "Mögliches neues Abo",
      detail: `${recipient}: ${txs.length} Buchungen seit ${formatDate(earliest)}`,
      link: recipientLink(recipient),
      amountCents: totalCents,
    });
  }
  return insights;
}

// --- Rule 6: budget nearing/over limit -------------------------------------

/** Flags a budget at or above `BUDGET_WARNING_PERCENT`; already-over budgets are a stronger alert. */
function budgetWarningInsights(budgets: BudgetStatus[]): Insight[] {
  const insights: Insight[] = [];
  for (const b of budgets) {
    if (b.percent < BUDGET_WARNING_PERCENT) continue;
    const label = b.budget.category1 ? `${b.budget.category0} / ${b.budget.category1}` : b.budget.category0;
    insights.push({
      kind: "budget_warning",
      severity: b.state === "over" ? "alert" : "warn",
      title: `Budget ${b.state === "over" ? "überschritten" : "fast ausgeschöpft"}: ${label}`,
      detail: `${formatCents(b.spentCents)} von ${formatCents(b.budgetCents)} (${b.percent} %)`,
      link: "/budgets",
      amountCents: b.spentCents,
    });
  }
  return insights;
}

// --- Aggregation ------------------------------------------------------------

const SEVERITY_RANK: Record<Insight["severity"], number> = { alert: 0, warn: 1, info: 2 };

/**
 * Runs all six anomaly rules and returns the combined list, sorted by
 * severity (alert, warn, info) then by `amountCents` descending. Callers
 * that only want the collapsed view should slice to `MAX_INSIGHTS`
 * themselves — this function returns the full list so an "alle anzeigen"
 * expansion doesn't need a second call.
 */
export function buildInsights(input: {
  monthly: MonthlyCategoryBucket[];
  fixedGroups: FixedCostGroup[];
  recentTx: Transaction[];
  budgets: BudgetStatus[];
  today: string;
  /** Longer expense history (e.g. 12 months) as the per-recipient baseline for rule 3. */
  history?: Transaction[];
  /** Recipient → first booking day over the whole history, for rule 5. */
  firstSeen?: Record<string, string>;
}): Insight[] {
  const insights: Insight[] = [
    ...categorySpikeInsights(input.monthly),
    ...overdueFixedCostInsights(input.fixedGroups, input.today),
    ...recipientSpikeInsights(input.recentTx, input.today, input.history),
    ...priceChangeInsights(input.fixedGroups, input.today),
    ...newRecipientInsights(input.recentTx, input.today, input.firstSeen),
    ...budgetWarningInsights(input.budgets),
  ];

  return insights.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.amountCents - a.amountCents);
}
