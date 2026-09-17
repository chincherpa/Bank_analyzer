/**
 * Period-over-period comparison helpers (used for the year-over-year
 * deltas on the Dashboard and Kategorie-Trends views).
 *
 * Everything here is pure so the arithmetic can be tested without React or
 * Tauri.
 */

import { formatCents } from "./format";

export interface Delta {
  /** current - previous, in cents. Positive means current is higher. */
  cents: number;
  /** Same change relative to |previous|, one decimal; null when previous is 0. */
  percent: number | null;
}

/**
 * Absolute and relative change from `previous` to `current`. `percent` is
 * `null` when `previous` is zero — there is no base to divide by. Rounded to
 * one decimal, matching `priceHistory`'s `deltaPercent` in `lib/fixedCosts.ts`.
 */
export function delta(current: number, previous: number): Delta {
  const cents = current - previous;
  const percent = previous === 0 ? null : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  return { cents, percent };
}

/**
 * Human-readable delta line, e.g. "+12 % · +340 €". Falls back to just the
 * absolute amount, e.g. "+340 €", when `percent` is null.
 */
export function formatDelta(d: Delta): string {
  const amount = `${d.cents >= 0 ? "+" : ""}${formatCents(d.cents)}`;
  if (d.percent === null) return amount;
  const percent = `${d.percent >= 0 ? "+" : ""}${d.percent} %`;
  return `${percent} · ${amount}`;
}

export type DeltaDirection = "up" | "down";

export const FAVORABLE_COLOR = "#68d391";
export const UNFAVORABLE_COLOR = "#fc8181";
export const NEUTRAL_COLOR = "#a8adb8";

/**
 * Color for a delta given which direction is favorable: "up" when growth is
 * good (Einnahmen, Netto), "down" when shrinking is good (Ausgaben — a
 * negative delta there, i.e. spending less, is favorable even though the
 * number itself is negative).
 */
export function deltaColor(cents: number, favorableDirection: DeltaDirection): string {
  if (cents === 0) return NEUTRAL_COLOR;
  const isUp = cents > 0;
  const favorable = favorableDirection === "up" ? isUp : !isUp;
  return favorable ? FAVORABLE_COLOR : UNFAVORABLE_COLOR;
}
