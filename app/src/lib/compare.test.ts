import { describe, test, expect } from "vitest";
import { delta, formatDelta, deltaColor, FAVORABLE_COLOR, UNFAVORABLE_COLOR, NEUTRAL_COLOR } from "./compare";
import { formatCents } from "./format";

describe("delta", () => {
  test("computes the absolute and percent change", () => {
    expect(delta(1340, 1000)).toEqual({ cents: 340, percent: 34 });
  });

  test("reports a decrease as a negative cents and percent", () => {
    expect(delta(800, 1000)).toEqual({ cents: -200, percent: -20 });
  });

  test("rounds the percent to one decimal", () => {
    expect(delta(1033, 1000).percent).toBe(3.3);
  });

  test("returns a null percent when the previous value is zero", () => {
    expect(delta(500, 0)).toEqual({ cents: 500, percent: null });
  });

  test("is zero when both values match", () => {
    expect(delta(1000, 1000)).toEqual({ cents: 0, percent: 0 });
  });

  test("uses the absolute previous value as the base when it is negative", () => {
    // Netto went from -1000 to -500: an improvement of 500, 50% of the base.
    expect(delta(-500, -1000)).toEqual({ cents: 500, percent: 50 });
  });
});

describe("formatDelta", () => {
  test("formats a positive delta with an explicit plus sign", () => {
    expect(formatDelta({ cents: 34000, percent: 12 })).toBe(`+12 % · +${formatCents(34000)}`);
  });

  test("formats a negative delta without a double minus sign", () => {
    const formatted = formatDelta({ cents: -20000, percent: -20 });
    expect(formatted).toBe(`-20 % · ${formatCents(-20000)}`);
    expect(formatted).not.toContain("--");
  });

  test("omits the percent when it is null", () => {
    expect(formatDelta({ cents: 50000, percent: null })).toBe(`+${formatCents(50000)}`);
  });
});

describe("deltaColor", () => {
  test("an increase is favorable when direction is up", () => {
    expect(deltaColor(100, "up")).toBe(FAVORABLE_COLOR);
    expect(deltaColor(-100, "up")).toBe(UNFAVORABLE_COLOR);
  });

  test("a decrease is favorable when direction is down (expenses)", () => {
    expect(deltaColor(-100, "down")).toBe(FAVORABLE_COLOR);
    expect(deltaColor(100, "down")).toBe(UNFAVORABLE_COLOR);
  });

  test("no change is neutral regardless of direction", () => {
    expect(deltaColor(0, "up")).toBe(NEUTRAL_COLOR);
    expect(deltaColor(0, "down")).toBe(NEUTRAL_COLOR);
  });
});
