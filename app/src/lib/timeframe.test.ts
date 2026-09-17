import { describe, test, expect } from "vitest";
import {
  shiftMonths,
  previousYearRange,
  isWholeMonth,
  isWholeYear,
  shiftWholeMonth,
  shiftWholeYear,
  shiftByRangeLength,
} from "./timeframe";

describe("shiftMonths", () => {
  test("shifts both bounds by whole months", () => {
    expect(shiftMonths({ fromDate: "2025-03-10", toDate: "2025-03-20" }, 1)).toEqual({
      fromDate: "2025-04-10",
      toDate: "2025-04-20",
    });
  });

  test("shifts backwards for a negative delta", () => {
    expect(shiftMonths({ fromDate: "2025-03-10", toDate: "2025-03-20" }, -2)).toEqual({
      fromDate: "2025-01-10",
      toDate: "2025-01-20",
    });
  });

  test("clamps month-end overflow instead of rolling into the next month", () => {
    // Jan 31 + 1 month must land on Feb 28 (2025 is not a leap year), not March 3.
    expect(shiftMonths({ fromDate: "2025-01-31", toDate: "2025-01-31" }, 1)).toEqual({
      fromDate: "2025-02-28",
      toDate: "2025-02-28",
    });
  });

  test("clamps Jan 31 to Feb 29 in a leap year", () => {
    expect(shiftMonths({ fromDate: "2024-01-31", toDate: "2024-01-31" }, 1)).toEqual({
      fromDate: "2024-02-29",
      toDate: "2024-02-29",
    });
  });

  test("carries a month shift across a year boundary", () => {
    expect(shiftMonths({ fromDate: "2025-12-15", toDate: "2025-12-31" }, 1)).toEqual({
      fromDate: "2026-01-15",
      toDate: "2026-01-31",
    });
    expect(shiftMonths({ fromDate: "2025-01-15", toDate: "2025-01-31" }, -1)).toEqual({
      fromDate: "2024-12-15",
      toDate: "2024-12-31",
    });
  });

  test("shifting Feb 29 by twelve months clamps to Feb 28 in a non-leap year", () => {
    expect(shiftMonths({ fromDate: "2024-02-29", toDate: "2024-02-29" }, 12)).toEqual({
      fromDate: "2025-02-28",
      toDate: "2025-02-28",
    });
  });
});

describe("previousYearRange", () => {
  test("shifts both bounds back one year, same month/day", () => {
    expect(previousYearRange("2025-03-10", "2025-03-20")).toEqual({
      fromDate: "2024-03-10",
      toDate: "2024-03-20",
    });
  });

  test("clamps Feb 29 to Feb 28 when the previous year is not a leap year", () => {
    // 2024 is a leap year, 2023 is not.
    expect(previousYearRange("2024-02-29", "2024-02-29")).toEqual({
      fromDate: "2023-02-28",
      toDate: "2023-02-28",
    });
  });

  test("leaves a leap-year Feb 29 target unclamped", () => {
    // 2028 is a leap year, so the year before it, 2027, is not — but going
    // the other direction (2028 -> the year after, 2029) stays a plain shift.
    expect(previousYearRange("2028-02-29", "2028-02-29")).toEqual({
      fromDate: "2027-02-28",
      toDate: "2027-02-28",
    });
  });

  test("round-trips a whole-year range", () => {
    expect(previousYearRange("2025-01-01", "2025-12-31")).toEqual({
      fromDate: "2024-01-01",
      toDate: "2024-12-31",
    });
  });
});

describe("isWholeMonth", () => {
  test("true for a full calendar month", () => {
    expect(isWholeMonth("2025-02-01", "2025-02-28")).toBe(true);
  });

  test("false when fromDate is not the first of the month", () => {
    expect(isWholeMonth("2025-02-02", "2025-02-28")).toBe(false);
  });

  test("false when toDate is not the month's last day", () => {
    expect(isWholeMonth("2025-02-01", "2025-02-27")).toBe(false);
  });
});

describe("isWholeYear", () => {
  test("true for Jan 1 through Dec 31 of the same year", () => {
    expect(isWholeYear("2025-01-01", "2025-12-31")).toBe(true);
  });

  test("false when fromDate is not Jan 1", () => {
    expect(isWholeYear("2025-02-01", "2025-12-31")).toBe(false);
  });

  test("false when toDate is not Dec 31 of the same year", () => {
    expect(isWholeYear("2025-01-01", "2026-12-31")).toBe(false);
  });
});

describe("shiftWholeMonth", () => {
  test("shifts a whole-month range across a year boundary (Dec -> Jan)", () => {
    expect(shiftWholeMonth("2025-12-01", 1)).toEqual({
      fromDate: "2026-01-01",
      toDate: "2026-01-31",
    });
  });

  test("shifts back across a year boundary (Jan -> Dec)", () => {
    expect(shiftWholeMonth("2026-01-01", -1)).toEqual({
      fromDate: "2025-12-01",
      toDate: "2025-12-31",
    });
  });

  test("Feb -> Mar lands on Mar 31 in a non-leap year, not Mar 28", () => {
    // Regression: naively shifting toDate's day-of-month would carry Feb 28
    // forward as Mar 28 instead of recomputing March's own last day (31).
    expect(shiftWholeMonth("2025-02-01", 1)).toEqual({
      fromDate: "2025-03-01",
      toDate: "2025-03-31",
    });
  });

  test("Feb -> Mar lands on Mar 31 in a leap year too, not Mar 29", () => {
    expect(shiftWholeMonth("2024-02-01", 1)).toEqual({
      fromDate: "2024-03-01",
      toDate: "2024-03-31",
    });
  });
});

describe("shiftWholeYear", () => {
  test("shifts forward a full year", () => {
    expect(shiftWholeYear("2025-01-01", 1)).toEqual({
      fromDate: "2026-01-01",
      toDate: "2026-12-31",
    });
  });

  test("shifts backward a full year", () => {
    expect(shiftWholeYear("2025-01-01", -1)).toEqual({
      fromDate: "2024-01-01",
      toDate: "2024-12-31",
    });
  });
});

describe("shiftByRangeLength", () => {
  test("shifts a non-whole custom range forward by its own length in days", () => {
    // 2025-03-10 to 2025-03-20 is a 10-day range.
    expect(shiftByRangeLength("2025-03-10", "2025-03-20", 1)).toEqual({
      fromDate: "2025-03-20",
      toDate: "2025-03-30",
    });
  });

  test("shifts a non-whole custom range backward across a month boundary", () => {
    expect(shiftByRangeLength("2025-03-10", "2025-03-20", -1)).toEqual({
      fromDate: "2025-02-28",
      toDate: "2025-03-10",
    });
  });
});
