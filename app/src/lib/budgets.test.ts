import { describe, expect, it } from "vitest";
import { budgetStatus } from "./budgets";
import { Budget, MonthlyCategoryBucket } from "./api";

function budget(overrides: Partial<Budget> = {}): Budget {
  return { id: 1, category0: "Lebenshaltung", category1: null, monthlyCents: 10000, active: true, ...overrides };
}

function bucket(overrides: Partial<MonthlyCategoryBucket> = {}): MonthlyCategoryBucket {
  return {
    yearMonth: "2026-08",
    category0: "Lebenshaltung",
    category1: null,
    isFixed: false,
    incomeCents: 0,
    expenseCents: 0,
    count: 1,
    ...overrides,
  };
}

const AUGUST: { fromDate: string; toDate: string } = { fromDate: "2026-08-01", toDate: "2026-08-31" };

describe("budgetStatus", () => {
  it("a category1=null budget matches every sub-category under category0", () => {
    const b = budget({ category1: null, monthlyCents: 10000 });
    const buckets = [
      bucket({ category1: "Lebensmittel", expenseCents: 3000 }),
      bucket({ category1: "Restaurant", expenseCents: 2000 }),
      bucket({ category0: "Wohnen", category1: null, expenseCents: 99999 }), // different category0, excluded
    ];

    const [status] = budgetStatus([b], buckets, AUGUST, "2026-08-15");
    expect(status.spentCents).toBe(5000);
  });

  it("a budget with category1 set matches only that exact pair", () => {
    const b = budget({ category1: "Lebensmittel", monthlyCents: 10000 });
    const buckets = [
      bucket({ category1: "Lebensmittel", expenseCents: 3000 }),
      bucket({ category1: "Restaurant", expenseCents: 2000 }), // different sub-category, excluded
      bucket({ category1: null, expenseCents: 500 }), // no sub-category at all, excluded
    ];

    const [status] = budgetStatus([b], buckets, AUGUST, "2026-08-15");
    expect(status.spentCents).toBe(3000);
  });

  it("scales budgetCents by the number of calendar months in a multi-month range", () => {
    const b = budget({ monthlyCents: 10000 });
    const range = { fromDate: "2026-06-01", toDate: "2026-08-31" }; // June, July, August = 3 months
    const buckets = [
      bucket({ yearMonth: "2026-06", expenseCents: 1000 }),
      bucket({ yearMonth: "2026-07", expenseCents: 2000 }),
      bucket({ yearMonth: "2026-08", expenseCents: 3000 }),
      bucket({ yearMonth: "2026-05", expenseCents: 99999 }), // outside range, excluded
    ];

    const [status] = budgetStatus([b], buckets, range, "2026-08-15");
    expect(status.budgetCents).toBe(30000);
    expect(status.spentCents).toBe(6000);
  });

  it("projects only when the range is exactly the current calendar month", () => {
    const b = budget({ monthlyCents: 10000 });
    const buckets = [bucket({ yearMonth: "2026-08", expenseCents: 8000 })];

    // Range is August, but "today" is not in August -> not the current-month range.
    const [notCurrent] = budgetStatus([b], buckets, AUGUST, "2026-09-17");
    expect(notCurrent.projectedCents).toBeNull();

    // Range is a partial slice of August, not the whole month -> still excluded.
    const partial = { fromDate: "2026-08-01", toDate: "2026-08-20" };
    const [partialRange] = budgetStatus([b], buckets, partial, "2026-08-15");
    expect(partialRange.projectedCents).toBeNull();

    // Range is exactly August and "today" falls inside it -> projected fires.
    // August has 31 days; today is day 15 with 8000 spent so far.
    const [current] = budgetStatus([b], buckets, AUGUST, "2026-08-15");
    expect(current.projectedCents).toBe(Math.round((8000 / 15) * 31));
  });

  it("state is ok at exactly 80%, warn just above 80%, and over at exactly 100%", () => {
    const b = budget({ monthlyCents: 10000 }); // budgetCents = 10000 for a one-month range

    const at80 = budgetStatus([b], [bucket({ expenseCents: 8000 })], AUGUST, "2026-08-15")[0];
    expect(at80.percent).toBe(80);
    expect(at80.state).toBe("ok");

    const at81 = budgetStatus([b], [bucket({ expenseCents: 8100 })], AUGUST, "2026-08-15")[0];
    expect(at81.percent).toBe(81);
    expect(at81.state).toBe("warn");

    const at100 = budgetStatus([b], [bucket({ expenseCents: 10000 })], AUGUST, "2026-08-15")[0];
    expect(at100.percent).toBe(100);
    expect(at100.state).toBe("over");

    const at99 = budgetStatus([b], [bucket({ expenseCents: 9900 })], AUGUST, "2026-08-15")[0];
    expect(at99.percent).toBe(99);
    expect(at99.state).toBe("warn");
  });

  it("excludes inactive budgets", () => {
    const active = budget({ id: 1, active: true });
    const inactive = budget({ id: 2, active: false });
    const result = budgetStatus([active, inactive], [], AUGUST, "2026-08-15");
    expect(result.map((s) => s.budget.id)).toEqual([1]);
  });

  it("percent is 0 when budgetCents is 0, not a division error", () => {
    const b = budget({ monthlyCents: 0 });
    const [status] = budgetStatus([b], [bucket({ expenseCents: 500 })], AUGUST, "2026-08-15");
    expect(status.budgetCents).toBe(0);
    expect(status.percent).toBe(0);
    expect(status.state).toBe("ok");
  });
});
