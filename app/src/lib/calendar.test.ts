import { describe, expect, it } from "vitest";
import { colorScaleMax, dailyExpenses, eachDay, spendingRhythm, weekdayAverages, weekdayIndex } from "./calendar";
import type { DailyTotal } from "./api";

function t(day: string, expenseCents: number, incomeCents = 0): DailyTotal {
  return { day, expenseCents, incomeCents, netCents: incomeCents - expenseCents };
}

describe("eachDay", () => {
  it("is inclusive and crosses month and leap-day boundaries", () => {
    expect(eachDay("2024-02-28", "2024-03-01")).toEqual(["2024-02-28", "2024-02-29", "2024-03-01"]);
  });
  it("is empty for an inverted range", () => {
    expect(eachDay("2024-03-02", "2024-03-01")).toEqual([]);
  });
});

describe("weekdayIndex", () => {
  it("uses a Monday-first week", () => {
    expect(weekdayIndex("2026-12-07")).toBe(0); // Monday
    expect(weekdayIndex("2026-12-06")).toBe(6); // Sunday
  });
});

describe("dailyExpenses", () => {
  it("fills days without bookings with 0", () => {
    expect(dailyExpenses([t("2026-01-02", 500)], "2026-01-01", "2026-01-03")).toEqual([
      { day: "2026-01-01", expenseCents: 0 },
      { day: "2026-01-02", expenseCents: 500 },
      { day: "2026-01-03", expenseCents: 0 },
    ]);
  });
});

describe("weekdayAverages", () => {
  it("averages over every occurrence of a weekday, including zero days", () => {
    // 2026-12-07 and 2026-12-14 are Mondays.
    const stats = weekdayAverages([t("2026-12-07", 1000)], "2026-12-07", "2026-12-20");
    expect(stats[0]).toMatchObject({ label: "Mo", avgCents: 500, activeShare: 0.5 });
    expect(stats[6]).toMatchObject({ label: "So", avgCents: 0, activeShare: 0 });
  });
});

describe("colorScaleMax", () => {
  it("ignores zero days and caps outliers via the quantile", () => {
    const values = [0, 0, ...Array.from({ length: 19 }, () => 100), 100000];
    expect(colorScaleMax(values)).toBe(100);
  });
  it("never returns 0", () => {
    expect(colorScaleMax([0, 0])).toBe(1);
  });
});

describe("spendingRhythm", () => {
  const totals = [t("2026-12-01", 2000), t("2026-12-05", 500), t("2026-12-06", 300), t("2026-12-20", 10000)];
  const r = spendingRhythm(totals, "2026-12-01", "2026-12-21");

  it("finds the longest run of zero-expense days", () => {
    expect(r.longestNoSpendStreak).toEqual({ days: 13, from: "2026-12-07", to: "2026-12-19" });
    expect(r.noSpendDays).toBe(17);
    expect(r.totalDays).toBe(21);
  });
  it("finds the peak day", () => {
    expect(r.peakDay).toEqual({ day: "2026-12-20", expenseCents: 10000 });
  });
  it("computes the first-half-of-month share", () => {
    expect(r.firstHalfShare).toBeCloseTo(2800 / 12800);
  });
  it("splits weekend and weekday averages", () => {
    // Weekend days in range: 5,6,12,13,19,20 → 6 days, sum 10800.
    expect(r.weekendAvgCents).toBe(1800);
    // 15 weekdays, sum 2000.
    expect(r.weekdayAvgCents).toBe(133);
  });
  it("handles an empty range of bookings", () => {
    const empty = spendingRhythm([], "2026-12-01", "2026-12-03");
    expect(empty.peakDay).toBeNull();
    expect(empty.firstHalfShare).toBeNull();
    expect(empty.longestNoSpendStreak.days).toBe(3);
  });
});
