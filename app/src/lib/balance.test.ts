import { describe, test, expect } from "vitest";
import { reconstruct, monthEndForecast } from "./balance";
import type { FixedCostGroup } from "./fixedCosts";

function fixedGroup(monthlyCents: number, inactive = false): FixedCostGroup {
  return {
    recipient: "Vermieter",
    category: "Wohnen",
    interval: "monatlich",
    intervalDays: 30,
    count: 3,
    lastAmountCents: monthlyCents,
    avgAmountCents: monthlyCents,
    monthlyCents,
    totalCents: monthlyCents * 3,
    firstBookingDay: "2026-01-01",
    lastBookingDay: "2026-08-01",
    inactive,
    priceChange: null,
    priceHistory: [],
  };
}

describe("reconstruct", () => {
  test("anchor at the range start: walks forward only, adding each day's net on top of the previous balance", () => {
    const points = reconstruct(
      { day: "2026-08-01", cents: 10000 },
      [
        { day: "2026-08-01", netCents: -500 }, // anchor day's own net is ignored — anchor.cents already reflects it
        { day: "2026-08-02", netCents: 2000 },
        { day: "2026-08-03", netCents: -300 },
      ]
    );
    expect(points).toEqual([
      { day: "2026-08-01", balanceCents: 10000 },
      { day: "2026-08-02", balanceCents: 12000 },
      { day: "2026-08-03", balanceCents: 11700 },
    ]);
  });

  test("anchor at the range end: walks backward only, subtracting the following day's net", () => {
    const points = reconstruct(
      { day: "2026-08-03", cents: 11700 },
      [
        { day: "2026-08-01", netCents: -500 },
        { day: "2026-08-02", netCents: 2000 },
        { day: "2026-08-03", netCents: -300 },
      ]
    );
    expect(points).toEqual([
      { day: "2026-08-01", balanceCents: 10000 },
      { day: "2026-08-02", balanceCents: 12000 },
      { day: "2026-08-03", balanceCents: 11700 },
    ]);
  });

  test("anchor in the middle: walks both forward and backward from it", () => {
    const points = reconstruct(
      { day: "2026-08-02", cents: 12000 },
      [
        { day: "2026-08-01", netCents: -500 },
        { day: "2026-08-02", netCents: 2000 },
        { day: "2026-08-03", netCents: -300 },
      ]
    );
    expect(points).toEqual([
      { day: "2026-08-01", balanceCents: 10000 },
      { day: "2026-08-02", balanceCents: 12000 },
      { day: "2026-08-03", balanceCents: 11700 },
    ]);
  });

  test("fills gap days that have no transactions with 0 net", () => {
    const points = reconstruct(
      { day: "2026-08-01", cents: 1000 },
      [
        { day: "2026-08-01", netCents: 100 },
        { day: "2026-08-05", netCents: -400 }, // 08-02..08-04 have no rows at all
      ]
    );
    expect(points.map((p) => p.day)).toEqual([
      "2026-08-01",
      "2026-08-02",
      "2026-08-03",
      "2026-08-04",
      "2026-08-05",
    ]);
    expect(points.map((p) => p.balanceCents)).toEqual([1000, 1000, 1000, 1000, 600]);
  });

  test("empty dailyTotals returns just the anchor point", () => {
    expect(reconstruct({ day: "2026-08-01", cents: 4200 }, [])).toEqual([
      { day: "2026-08-01", balanceCents: 4200 },
    ]);
  });

  test("anchor after the last transacted day extends the range forward (backward walk from the anchor)", () => {
    const points = reconstruct(
      { day: "2026-08-10", cents: 5000 },
      [
        { day: "2026-08-08", netCents: 200 },
        { day: "2026-08-09", netCents: -50 },
      ]
    );
    expect(points).toEqual([
      { day: "2026-08-08", balanceCents: 5050 },
      { day: "2026-08-09", balanceCents: 5000 },
      { day: "2026-08-10", balanceCents: 5000 },
    ]);
  });

  test("anchor before the first transacted day extends the range backward (forward walk from the anchor)", () => {
    const points = reconstruct(
      { day: "2026-08-01", cents: 1000 },
      [
        { day: "2026-08-02", netCents: 300 },
        { day: "2026-08-03", netCents: -100 },
      ]
    );
    expect(points).toEqual([
      { day: "2026-08-01", balanceCents: 1000 },
      { day: "2026-08-02", balanceCents: 1300 },
      { day: "2026-08-03", balanceCents: 1200 },
    ]);
  });
});

describe("monthEndForecast", () => {
  test("start of month: subtracts the full remaining days of fixed + variable spend", () => {
    // August 2026 has 31 days; today = Aug 1 -> 30 remaining days.
    const forecast = monthEndForecast(100000, [fixedGroup(30000)], 500, "2026-08-01");
    // remainingFixedCents = 30000 * 30 / 31 ≈ 29032.26 -> rounds with the rest
    const expected = Math.round(100000 - 30 * 500 - (30000 * 30) / 31);
    expect(forecast).toBe(expected);
  });

  test("end of month: remainingDays = 0, forecast equals the current balance", () => {
    // February 2026 (not a leap year) has 28 days; today = Feb 28 -> 0 remaining days.
    const forecast = monthEndForecast(50000, [fixedGroup(20000)], 300, "2026-02-28");
    expect(forecast).toBe(50000);
  });

  test("inactive fixed-cost groups are excluded from the remaining fixed load", () => {
    const forecastWithInactive = monthEndForecast(
      100000,
      [fixedGroup(30000), fixedGroup(99999, true)],
      0,
      "2026-08-15"
    );
    const forecastWithoutInactive = monthEndForecast(100000, [fixedGroup(30000)], 0, "2026-08-15");
    expect(forecastWithInactive).toBe(forecastWithoutInactive);
  });
});
