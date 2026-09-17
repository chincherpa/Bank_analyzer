import { describe, test, expect } from "vitest";
import { monthsBetween, pivot, sumByCategory, sumByMonth } from "./monthly";
import { MonthlyCategoryBucket } from "./api";

function bucket(
  yearMonth: string,
  category0: string,
  expenseCents: number,
  incomeCents = 0,
  overrides: Partial<MonthlyCategoryBucket> = {}
): MonthlyCategoryBucket {
  return {
    yearMonth,
    category0,
    category1: null,
    isFixed: false,
    incomeCents,
    expenseCents,
    count: 1,
    ...overrides,
  };
}

describe("sumByCategory", () => {
  test("sums expense and income across months for each category", () => {
    const buckets = [
      bucket("2025-01", "Wohnen", 80000),
      bucket("2025-02", "Wohnen", 80000),
      bucket("2025-01", "Lebensmittel", 30000),
    ];
    const totals = sumByCategory(buckets);
    expect(totals).toHaveLength(2);
    const wohnen = totals.find((t) => t.category === "Wohnen");
    expect(wohnen).toEqual({ category: "Wohnen", expenseCents: 160000, incomeCents: 0 });
    const lebensmittel = totals.find((t) => t.category === "Lebensmittel");
    expect(lebensmittel).toEqual({ category: "Lebensmittel", expenseCents: 30000, incomeCents: 0 });
  });

  test("returns an empty array for no buckets", () => {
    expect(sumByCategory([])).toEqual([]);
  });
});

describe("sumByMonth", () => {
  test("sums expense and income across categories for each month", () => {
    const buckets = [
      bucket("2025-01", "Wohnen", 80000, 0),
      bucket("2025-01", "Lebensmittel", 30000, 0),
      bucket("2025-01", "Unkategorisiert", 0, 250000),
      bucket("2025-02", "Wohnen", 80000, 0),
    ];
    const totals = sumByMonth(buckets);
    expect(totals).toHaveLength(2);
    const jan = totals.find((t) => t.yearMonth === "2025-01");
    expect(jan).toEqual({ yearMonth: "2025-01", expenseCents: 110000, incomeCents: 250000 });
    const feb = totals.find((t) => t.yearMonth === "2025-02");
    expect(feb).toEqual({ yearMonth: "2025-02", expenseCents: 80000, incomeCents: 0 });
  });
});

describe("pivot", () => {
  test("builds a category x month matrix of expense cents", () => {
    const buckets = [
      bucket("2025-01", "Wohnen", 80000),
      bucket("2025-02", "Wohnen", 82000),
      bucket("2025-01", "Lebensmittel", 30000),
    ];
    const table = pivot(buckets);
    expect(table.get("Wohnen")?.get("2025-01")).toBe(80000);
    expect(table.get("Wohnen")?.get("2025-02")).toBe(82000);
    expect(table.get("Lebensmittel")?.get("2025-01")).toBe(30000);
    expect(table.get("Lebensmittel")?.get("2025-02")).toBeUndefined();
  });

  test("sums multiple buckets for the same category and month (e.g. different category1)", () => {
    const buckets = [
      bucket("2025-01", "Wohnen", 80000, 0, { category1: "Miete" }),
      bucket("2025-01", "Wohnen", 5000, 0, { category1: "Nebenkosten" }),
    ];
    const table = pivot(buckets);
    expect(table.get("Wohnen")?.get("2025-01")).toBe(85000);
  });

  test("returns an empty map for no buckets", () => {
    expect(pivot([]).size).toBe(0);
  });
});

describe("monthsBetween", () => {
  test("lists all months inclusive for a range within one year", () => {
    expect(monthsBetween("2025-01-15", "2025-04-03")).toEqual(["2025-01", "2025-02", "2025-03", "2025-04"]);
  });

  test("accepts bare YYYY-MM endpoints", () => {
    expect(monthsBetween("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });

  test("returns a single month when from and to are the same month", () => {
    expect(monthsBetween("2025-06-01", "2025-06-30")).toEqual(["2025-06"]);
  });

  test("spans a year boundary", () => {
    expect(monthsBetween("2024-12-01", "2025-01-31")).toEqual(["2024-12", "2025-01"]);
  });
});
