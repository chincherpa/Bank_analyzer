import { describe, test, expect } from "vitest";
import { shiftMonths, previousYearRange } from "./timeframe";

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
