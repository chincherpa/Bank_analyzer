/**
 * Analysis helpers for fixed costs (transactions flagged `isFixed`).
 *
 * Everything here is pure so the arithmetic can be tested without React or
 * Tauri. Inputs are structurally compatible with `Transaction` from ./api.
 */

/** The fields of a transaction this module needs. */
export interface FixedTx {
  bookingDay: string;
  amountCents: number;
  recipientClean: string | null;
  recipientRaw: string;
  category0: string | null;
}

export type IntervalKind =
  | "monatlich"
  | "2-monatlich"
  | "quartalsweise"
  | "halbjährlich"
  | "jährlich"
  | "unbekannt";

export interface Interval {
  kind: IntervalKind;
  /** Canonical length of the interval in days, null when unknown. */
  days: number | null;
}

const DAY_MS = 86_400_000;
/** Mean Gregorian month length — used to turn an interval into whole months. */
const DAYS_PER_MONTH = 30.44;

function dayNumber(iso: string): number {
  return Date.parse(iso + "T00:00:00Z") / DAY_MS;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Derives the billing rhythm from the median gap between bookings. The median
 * keeps a single skipped or doubled month from shifting the classification.
 */
export function detectInterval(txs: FixedTx[]): Interval {
  if (txs.length < 2) return { kind: "unbekannt", days: null };

  const days = txs.map((t) => dayNumber(t.bookingDay)).sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < days.length; i++) gaps.push(days[i] - days[i - 1]);

  const gap = median(gaps);
  if (gap <= 45) return { kind: "monatlich", days: 30 };
  if (gap <= 75) return { kind: "2-monatlich", days: 60 };
  if (gap <= 135) return { kind: "quartalsweise", days: 91 };
  if (gap <= 200) return { kind: "halbjährlich", days: 182 };
  return { kind: "jährlich", days: 365 };
}

/**
 * Normalises a per-booking amount to a monthly load, so a yearly insurance and
 * a monthly rent can be summed and compared.
 */
export function monthlyEquivalentCents(amountCents: number, intervalDays: number | null): number {
  if (intervalDays === null) return 0;
  const months = Math.max(1, Math.round(intervalDays / DAYS_PER_MONTH));
  return Math.round(amountCents / months);
}

export interface PriceChange {
  /** Previous cost per booking, positive cents. */
  fromCents: number;
  /** New cost per booking, positive cents. */
  toCents: number;
  /** Positive when the payment got more expensive. */
  deltaCents: number;
  /** Same delta relative to the old price, one decimal. */
  deltaPercent: number;
  /** Booking day the new price first appeared on. */
  changedOn: string;
}

/** Below these a change is rounding noise, not a price change. */
const MIN_CHANGE_CENTS = 50;
const MIN_CHANGE_PERCENT = 1;

/** Costs are stored as negative amounts; analysis works with positive ones. */
function costCents(tx: FixedTx): number {
  return -tx.amountCents;
}

function byDay(a: FixedTx, b: FixedTx): number {
  return a.bookingDay.localeCompare(b.bookingDay);
}

/**
 * Every significant amount change between two consecutive bookings, oldest
 * first — the price history of a rent or subscription.
 */
export function priceHistory(txs: FixedTx[]): PriceChange[] {
  const sorted = [...txs].sort(byDay);
  const changes: PriceChange[] = [];

  for (let i = 1; i < sorted.length; i++) {
    const from = costCents(sorted[i - 1]);
    const to = costCents(sorted[i]);
    const deltaCents = to - from;
    if (Math.abs(deltaCents) < MIN_CHANGE_CENTS) continue;

    const deltaPercent = from === 0 ? 100 : (deltaCents / Math.abs(from)) * 100;
    if (Math.abs(deltaPercent) < MIN_CHANGE_PERCENT) continue;

    changes.push({
      fromCents: from,
      toCents: to,
      deltaCents,
      deltaPercent: Math.round(deltaPercent * 10) / 10,
      changedOn: sorted[i].bookingDay,
    });
  }

  return changes;
}

/**
 * The most recent significant amount change, so a raised rent or a silently
 * more expensive subscription shows up.
 */
export function detectPriceChange(txs: FixedTx[]): PriceChange | null {
  const history = priceHistory(txs);
  return history.length > 0 ? history[history.length - 1] : null;
}

/** Extra days a booking may be late before the payment counts as stopped. */
const INACTIVE_GRACE_DAYS = 15;

/**
 * True when two full intervals plus a grace period passed without a booking —
 * the payment likely ended (cancelled subscription) or the rhythm broke.
 */
export function isInactive(lastBookingDay: string, intervalDays: number | null, today: string): boolean {
  if (intervalDays === null) return false;
  return dayNumber(today) - dayNumber(lastBookingDay) > 2 * intervalDays + INACTIVE_GRACE_DAYS;
}

/**
 * True when a single interval plus the grace period passed without a
 * booking — the payment is late but not yet counted as stopped
 * (`isInactive` needs two missed intervals). Used to surface a "this bill
 * hasn't come in yet" warning earlier than the inactive flag would.
 */
export function isOverdue(lastBookingDay: string, intervalDays: number | null, today: string): boolean {
  if (intervalDays === null) return false;
  return dayNumber(today) - dayNumber(lastBookingDay) > intervalDays + INACTIVE_GRACE_DAYS;
}

export interface FixedCostGroup {
  /** Cleaned recipient name, falling back to the raw one. */
  recipient: string;
  category: string | null;
  interval: IntervalKind;
  intervalDays: number | null;
  count: number;
  /** Cost of the most recent booking — the current price. */
  lastAmountCents: number;
  avgAmountCents: number;
  /** Current price normalised to a month; 0 when the interval is unknown. */
  monthlyCents: number;
  /** Everything booked for this recipient in the analysed set. */
  totalCents: number;
  firstBookingDay: string;
  lastBookingDay: string;
  inactive: boolean;
  /** Latest entry of `priceHistory`, kept for callers that only need one. */
  priceChange: PriceChange | null;
  priceHistory: PriceChange[];
}

export interface MonthTotal {
  yearMonth: string;
  totalCents: number;
}

export interface CategoryMonthTotal {
  category: string;
  monthlyCents: number;
}

const NO_CATEGORY = "Ohne Kategorie";

function recipientOf(tx: FixedTx): string {
  return tx.recipientClean ?? tx.recipientRaw;
}

/** Keeps expenses only — income can carry the fix flag too but is not a cost. */
function expensesOnly(txs: FixedTx[]): FixedTx[] {
  return txs.filter((t) => t.amountCents < 0);
}

/**
 * Turns flat fixed-cost transactions into one analysed group per recipient,
 * sorted by monthly load so the heaviest fixed cost comes first.
 */
export function buildFixedCostGroups(txs: FixedTx[], today: string): FixedCostGroup[] {
  const byRecipient = new Map<string, FixedTx[]>();
  for (const t of expensesOnly(txs)) {
    const key = recipientOf(t);
    const list = byRecipient.get(key);
    if (list) list.push(t);
    else byRecipient.set(key, [t]);
  }

  const groups: FixedCostGroup[] = [];
  for (const [recipient, list] of byRecipient) {
    const sorted = [...list].sort(byDay);
    const last = sorted[sorted.length - 1];
    const interval = detectInterval(sorted);
    const totalCents = sorted.reduce((sum, t) => sum + costCents(t), 0);
    const history = priceHistory(sorted);

    groups.push({
      recipient,
      category: last.category0,
      interval: interval.kind,
      intervalDays: interval.days,
      count: sorted.length,
      lastAmountCents: costCents(last),
      avgAmountCents: Math.round(totalCents / sorted.length),
      monthlyCents: monthlyEquivalentCents(costCents(last), interval.days),
      totalCents,
      firstBookingDay: sorted[0].bookingDay,
      lastBookingDay: last.bookingDay,
      inactive: isInactive(last.bookingDay, interval.days, today),
      priceChange: history.length > 0 ? history[history.length - 1] : null,
      priceHistory: history,
    });
  }

  return groups.sort((a, b) => b.monthlyCents - a.monthlyCents || b.totalCents - a.totalCents);
}

/** Monthly load of everything still running — the forecast base. */
export function totalMonthlyCents(groups: FixedCostGroup[]): number {
  return groups.reduce((sum, g) => (g.inactive ? sum : sum + g.monthlyCents), 0);
}

/** Actually booked fixed costs per calendar month, oldest first. */
export function monthlyTotals(txs: FixedTx[]): MonthTotal[] {
  const buckets = new Map<string, number>();
  for (const t of expensesOnly(txs)) {
    const ym = t.bookingDay.slice(0, 7);
    buckets.set(ym, (buckets.get(ym) ?? 0) + costCents(t));
  }
  return Array.from(buckets, ([yearMonth, totalCents]) => ({ yearMonth, totalCents })).sort((a, b) =>
    a.yearMonth.localeCompare(b.yearMonth)
  );
}

/** Monthly load per top-level category, largest first. */
export function categoryMonthlyTotals(groups: FixedCostGroup[]): CategoryMonthTotal[] {
  const buckets = new Map<string, number>();
  for (const g of groups) {
    if (g.inactive) continue;
    const key = g.category ?? NO_CATEGORY;
    buckets.set(key, (buckets.get(key) ?? 0) + g.monthlyCents);
  }
  return Array.from(buckets, ([category, monthlyCents]) => ({ category, monthlyCents })).sort(
    (a, b) => b.monthlyCents - a.monthlyCents
  );
}

function monthOf(iso: string): string {
  return iso.slice(0, 7);
}

/** "2025-03" → "2025-04". */
function nextMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Monthly load of all fixed costs over time: for every month from the first
 * booking to `today`, the sum of each still-running payment's current price
 * normalised to a month. A payment contributes from its first booking until
 * it goes inactive (then it stops after its last booking month).
 */
export function loadTimeline(txs: FixedTx[], today: string): MonthTotal[] {
  const expenses = expensesOnly(txs);
  if (expenses.length === 0) return [];

  const byRecipient = new Map<string, FixedTx[]>();
  for (const t of expenses) {
    const key = recipientOf(t);
    const list = byRecipient.get(key);
    if (list) list.push(t);
    else byRecipient.set(key, [t]);
  }

  const firstMonth = monthOf(expenses.reduce((min, t) => (t.bookingDay < min ? t.bookingDay : min), expenses[0].bookingDay));
  const lastMonth = monthOf(today);
  const totals = new Map<string, number>();
  for (let m = firstMonth; m <= lastMonth; m = nextMonth(m)) totals.set(m, 0);

  for (const list of byRecipient.values()) {
    const sorted = [...list].sort(byDay);
    const interval = detectInterval(sorted);
    const last = sorted[sorted.length - 1];
    const endMonth = isInactive(last.bookingDay, interval.days, today) ? monthOf(last.bookingDay) : lastMonth;

    let idx = 0;
    for (let m = monthOf(sorted[0].bookingDay); m <= endMonth; m = nextMonth(m)) {
      // Advance to the latest booking on or before this month — that is the price in force.
      while (idx + 1 < sorted.length && monthOf(sorted[idx + 1].bookingDay) <= m) idx++;
      const load = monthlyEquivalentCents(costCents(sorted[idx]), interval.days);
      totals.set(m, (totals.get(m) ?? 0) + load);
    }
  }

  return Array.from(totals, ([yearMonth, totalCents]) => ({ yearMonth, totalCents })).sort((a, b) =>
    a.yearMonth.localeCompare(b.yearMonth)
  );
}

export interface ImpactChange extends PriceChange {
  recipient: string;
  /** Per-booking delta scaled to twelve months, so a yearly and a monthly change compare. */
  yearlyDeltaCents: number;
}

export interface PriceChangeImpact {
  increaseCentsPerYear: number;
  decreaseCentsPerYear: number;
  /** Changes in the year, largest absolute yearly impact first. */
  changes: ImpactChange[];
}

/** What the price changes of one calendar year add to (or take off) the yearly bill. */
export function priceChangeImpact(groups: FixedCostGroup[], year: number): PriceChangeImpact {
  const prefix = `${year}-`;
  const changes: ImpactChange[] = [];
  for (const g of groups) {
    const bookingsPerYear = g.intervalDays === null ? 1 : 12 / Math.max(1, Math.round(g.intervalDays / DAYS_PER_MONTH));
    for (const c of g.priceHistory) {
      if (!c.changedOn.startsWith(prefix)) continue;
      changes.push({ ...c, recipient: g.recipient, yearlyDeltaCents: Math.round(c.deltaCents * bookingsPerYear) });
    }
  }
  changes.sort((a, b) => Math.abs(b.yearlyDeltaCents) - Math.abs(a.yearlyDeltaCents));
  return {
    increaseCentsPerYear: changes.reduce((s, c) => (c.yearlyDeltaCents > 0 ? s + c.yearlyDeltaCents : s), 0),
    decreaseCentsPerYear: changes.reduce((s, c) => (c.yearlyDeltaCents < 0 ? s - c.yearlyDeltaCents : s), 0),
    changes,
  };
}
