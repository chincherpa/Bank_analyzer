import { describe, test, expect } from "vitest";
import {
  buildInsights,
  CATEGORY_SPIKE_FACTOR,
  CATEGORY_SPIKE_MIN_CENTS,
  RECIPIENT_SPIKE_FALLBACK_CENTS,
  BUDGET_WARNING_PERCENT,
  MAX_INSIGHTS,
} from "./insights";
import { Budget, MonthlyCategoryBucket, Transaction } from "./api";
import { FixedCostGroup } from "./fixedCosts";
import { BudgetStatus } from "./budgets";

const TODAY = "2025-07-15";

function bucket(overrides: Partial<MonthlyCategoryBucket> = {}): MonthlyCategoryBucket {
  return {
    yearMonth: "2025-07",
    category0: "Lebensmittel",
    category1: null,
    isFixed: false,
    incomeCents: 0,
    expenseCents: 0,
    count: 1,
    ...overrides,
  };
}

function fixedGroup(overrides: Partial<FixedCostGroup> = {}): FixedCostGroup {
  return {
    recipient: "Vermieter",
    category: "Wohnen",
    interval: "monatlich",
    intervalDays: 30,
    count: 3,
    lastAmountCents: 80000,
    avgAmountCents: 80000,
    monthlyCents: 80000,
    totalCents: 240000,
    firstBookingDay: "2025-01-01",
    lastBookingDay: "2025-06-15",
    inactive: false,
    priceChange: null,
    priceHistory: [],
    ...overrides,
  };
}

let nextId = 1;
function tx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: nextId++,
    accountNumber: "DE00",
    bookingDatetime: "2025-07-01T00:00:00",
    bookingDay: "2025-07-01",
    valueDate: null,
    amountCents: -1000,
    bookingKey: null,
    bookingType: null,
    recipientRaw: "Test GmbH",
    recipientIban: null,
    recipientBic: null,
    creditorId: null,
    mandateRef: null,
    mandateDate: null,
    purpose: "",
    recipientClean: null,
    category0: null,
    category1: null,
    category2: null,
    isFixed: false,
    flowType: null,
    direction: "Ausgabe",
    dedupHash: `h${nextId}`,
    categorySource: null,
    sourceFile: "f",
    importedAt: "2025-07-01",
    note: null,
    ...overrides,
  };
}

function budgetStatusFixture(overrides: Partial<BudgetStatus> = {}): BudgetStatus {
  const budget: Budget = { id: 1, category0: "Lebensmittel", category1: null, monthlyCents: 30000, active: true };
  return {
    budget,
    budgetCents: 30000,
    spentCents: 27000,
    percent: 90,
    projectedCents: null,
    state: "warn",
    ...overrides,
  };
}

function run(overrides: {
  monthly?: MonthlyCategoryBucket[];
  fixedGroups?: FixedCostGroup[];
  recentTx?: Transaction[];
  budgets?: BudgetStatus[];
  today?: string;
  history?: Transaction[];
  firstSeen?: Record<string, string>;
}) {
  return buildInsights({
    monthly: overrides.monthly ?? [],
    fixedGroups: overrides.fixedGroups ?? [],
    recentTx: overrides.recentTx ?? [],
    budgets: overrides.budgets ?? [],
    today: overrides.today ?? TODAY,
    history: overrides.history,
    firstSeen: overrides.firstSeen,
  });
}

describe("rule 1: category spike", () => {
  test("does not fire at exactly the spike factor", () => {
    const monthly = [
      bucket({ yearMonth: "2025-06", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-07", expenseCents: 10000 * CATEGORY_SPIKE_FACTOR }),
    ];
    expect(run({ monthly }).filter((i) => i.kind === "category_spike")).toHaveLength(0);
  });

  test("fires one cent past the spike factor", () => {
    const monthly = [
      bucket({ yearMonth: "2025-06", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-07", expenseCents: 10000 * CATEGORY_SPIKE_FACTOR + 1 }),
    ];
    const hits = run({ monthly }).filter((i) => i.kind === "category_spike");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("warn");
    expect(hits[0].link).toBe("/trends?category=Lebensmittel");
  });

  test("does not fire below the minimum cents floor even if the ratio is exceeded", () => {
    const monthly = [
      bucket({ yearMonth: "2025-06", expenseCents: 1000 }),
      // 1000 * 1.4 = 1400 < CATEGORY_SPIKE_MIN_CENTS, ratio exceeded but amount too small.
      bucket({ yearMonth: "2025-07", expenseCents: CATEGORY_SPIKE_MIN_CENTS - 1 }),
    ];
    expect(run({ monthly }).filter((i) => i.kind === "category_spike")).toHaveLength(0);
  });

  test("skips a category with no prior month to compare against", () => {
    const monthly = [bucket({ yearMonth: "2025-07", expenseCents: 999999 })];
    expect(run({ monthly }).filter((i) => i.kind === "category_spike")).toHaveLength(0);
  });

  test("averages only the 6 nearest prior months, not the full history", () => {
    // 2024-12 is a 7th, older prior month with a near-zero expense. If it were
    // folded into the average, the average would drop enough for 13000 to
    // exceed 1.4x it and incorrectly fire. Using only the nearest 6 prior
    // months (2025-01..2025-06, avg 10000) keeps the threshold at 14000, so
    // 13000 correctly does not fire.
    const monthly = [
      bucket({ yearMonth: "2024-12", expenseCents: 0 }),
      bucket({ yearMonth: "2025-01", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-02", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-03", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-04", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-05", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-06", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-07", expenseCents: 13000 }),
    ];
    expect(run({ monthly }).filter((i) => i.kind === "category_spike")).toHaveLength(0);
  });

  test("sums across category1 sub-buckets of the same category0 for one month", () => {
    const monthly = [
      bucket({ yearMonth: "2025-06", category1: "a", expenseCents: 5000 }),
      bucket({ yearMonth: "2025-06", category1: "b", expenseCents: 5000 }),
      bucket({ yearMonth: "2025-07", category1: "a", expenseCents: 8000 }),
      bucket({ yearMonth: "2025-07", category1: "b", expenseCents: 8000 }),
    ];
    // avg6 = 10000, current = 16000 > 10000*1.4=14000 and > 5000.
    const hits = run({ monthly }).filter((i) => i.kind === "category_spike");
    expect(hits).toHaveLength(1);
    expect(hits[0].amountCents).toBe(16000);
  });
});

describe("rule 2: overdue fixed cost", () => {
  test("fires for an active group past interval + grace", () => {
    // interval 30 + grace 15 = 45; last booking 2025-06-15, today 2025-07-31 -> diff 46.
    const fixedGroups = [fixedGroup({ lastBookingDay: "2025-06-15" })];
    const hits = run({ fixedGroups, today: "2025-07-31" }).filter((i) => i.kind === "overdue_fixed_cost");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("warn");
    expect(hits[0].link).toBe("/transactions?recipient=Vermieter");
  });

  test("does not fire within the interval + grace window", () => {
    const fixedGroups = [fixedGroup({ lastBookingDay: "2025-06-15" })];
    // diff 45 == interval(30)+grace(15), boundary is strictly-greater so 45 does not fire.
    expect(run({ fixedGroups, today: "2025-07-30" }).filter((i) => i.kind === "overdue_fixed_cost")).toHaveLength(0);
  });

  test("does not fire for an already-inactive group", () => {
    const fixedGroups = [fixedGroup({ lastBookingDay: "2025-01-01", inactive: true })];
    expect(run({ fixedGroups, today: "2025-07-31" }).filter((i) => i.kind === "overdue_fixed_cost")).toHaveLength(0);
  });

  test("never fires for an unknown interval", () => {
    const fixedGroups = [fixedGroup({ lastBookingDay: "2020-01-01", intervalDays: null })];
    expect(run({ fixedGroups, today: "2025-07-31" }).filter((i) => i.kind === "overdue_fixed_cost")).toHaveLength(0);
  });
});

describe("rule 3: single-transaction spike", () => {
  test("does not fire at exactly 3x the recipient's median (>=4 bookings)", () => {
    const recentTx = [
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-01", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-02", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-03", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-04", amountCents: -300 }),
    ];
    // sorted [100,100,100,300], median=(100+100)/2=100, threshold=300; 300 is not > 300.
    expect(run({ recentTx }).filter((i) => i.kind === "recipient_spike")).toHaveLength(0);
  });

  test("fires one cent past 3x the recipient's median (>=4 bookings)", () => {
    const recentTx = [
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-01", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-02", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-03", amountCents: -100 }),
      tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-04", amountCents: -301 }),
    ];
    const hits = run({ recentTx }).filter((i) => i.kind === "recipient_spike");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("alert");
    expect(hits[0].amountCents).toBe(301);
    expect(hits[0].link).toBe("/transactions?recipient=Baumarkt");
  });

  test("uses the absolute fallback threshold under 4 bookings: exactly the fallback does not fire", () => {
    const recentTx = [tx({ recipientClean: "Elektronik", bookingDay: "2025-07-01", amountCents: -RECIPIENT_SPIKE_FALLBACK_CENTS })];
    expect(run({ recentTx }).filter((i) => i.kind === "recipient_spike")).toHaveLength(0);
  });

  test("uses the absolute fallback threshold under 4 bookings: one cent past it fires", () => {
    const recentTx = [tx({ recipientClean: "Elektronik", bookingDay: "2025-07-01", amountCents: -(RECIPIENT_SPIKE_FALLBACK_CENTS + 1) })];
    const hits = run({ recentTx }).filter((i) => i.kind === "recipient_spike");
    expect(hits).toHaveLength(1);
    expect(hits[0].amountCents).toBe(RECIPIENT_SPIKE_FALLBACK_CENTS + 1);
  });

  test("re-filters recentTx to the 30-day window even if the caller passed older bookings", () => {
    // 31 days before TODAY (2025-07-15) is outside the window and must be dropped
    // before counting/median — even though its amount would otherwise fire.
    const recentTx = [tx({ recipientClean: "Alt", bookingDay: "2025-06-14", amountCents: -999999 })];
    expect(run({ recentTx }).filter((i) => i.kind === "recipient_spike")).toHaveLength(0);
  });

  test("ignores income bookings when computing the recipient's spike", () => {
    const recentTx = [
      tx({ recipientClean: "Arbeitgeber", bookingDay: "2025-07-01", amountCents: 300000, direction: "Einnahme" }),
    ];
    expect(run({ recentTx }).filter((i) => i.kind === "recipient_spike")).toHaveLength(0);
  });
});

describe("rule 3 with a longer history baseline", () => {
  const rent = (day: string) => tx({ recipientClean: "Vermieter", bookingDay: day, amountCents: -95000 });

  test("a monthly rent payment is not unusual once its history is known", () => {
    const recentTx = [rent("2025-07-01")];
    // Without history the single booking hits the absolute fallback threshold.
    expect(run({ recentTx }).filter((i) => i.kind === "recipient_spike")).toHaveLength(1);
    const history = ["2025-03-01", "2025-04-01", "2025-05-01", "2025-06-01", "2025-07-01"].map(rent);
    expect(run({ recentTx, history }).filter((i) => i.kind === "recipient_spike")).toHaveLength(0);
  });

  test("still flags a real outlier against the long-term median", () => {
    const history = [
      ...["2025-03-02", "2025-04-02", "2025-05-02", "2025-06-02"].map((d) =>
        tx({ recipientClean: "Baumarkt", bookingDay: d, amountCents: -2000 }),
      ),
    ];
    const outlier = tx({ recipientClean: "Baumarkt", bookingDay: "2025-07-10", amountCents: -40000 });
    const hits = run({ recentTx: [outlier], history: [...history, outlier] }).filter((i) => i.kind === "recipient_spike");
    expect(hits).toHaveLength(1);
    expect(hits[0].amountCents).toBe(40000);
  });
});

describe("rule 4: price change", () => {
  test("fires for a change exactly at the window boundary (inclusive)", () => {
    const changedOn = "2025-05-16"; // 60 days before TODAY (2025-07-15)
    const fixedGroups = [
      fixedGroup({ priceHistory: [{ fromCents: 1000, toCents: 1200, deltaCents: 200, deltaPercent: 20, changedOn }] }),
    ];
    const hits = run({ fixedGroups }).filter((i) => i.kind === "price_change");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("warn"); // increase
  });

  test("does not fire one day past the window", () => {
    const changedOn = "2025-05-15"; // 61 days before TODAY
    const fixedGroups = [
      fixedGroup({ priceHistory: [{ fromCents: 1000, toCents: 1200, deltaCents: 200, deltaPercent: 20, changedOn }] }),
    ];
    expect(run({ fixedGroups }).filter((i) => i.kind === "price_change")).toHaveLength(0);
  });

  test("uses info severity for a price decrease", () => {
    const fixedGroups = [
      fixedGroup({
        priceHistory: [{ fromCents: 1200, toCents: 1000, deltaCents: -200, deltaPercent: -16.7, changedOn: "2025-07-01" }],
      }),
    ];
    const hits = run({ fixedGroups }).filter((i) => i.kind === "price_change");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("info");
    expect(hits[0].amountCents).toBe(200);
  });
});

describe("rule 5: new recipient / possible subscription", () => {
  test("fires for a recipient with >=2 expense bookings whose first booking is recent", () => {
    const recentTx = [
      tx({ recipientClean: "Streaming XYZ", bookingDay: "2025-07-01", amountCents: -999 }),
      tx({ recipientClean: "Streaming XYZ", bookingDay: "2025-06-01", amountCents: -999 }),
    ];
    const hits = run({ recentTx }).filter((i) => i.kind === "new_recipient");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("info");
    expect(hits[0].title).toBe("Mögliches neues Abo");
    expect(hits[0].link).toBe("/transactions?recipient=Streaming%20XYZ");
  });

  test("does not fire with only 1 booking", () => {
    const recentTx = [tx({ recipientClean: "Streaming XYZ", bookingDay: "2025-07-01", amountCents: -999 })];
    expect(run({ recentTx }).filter((i) => i.kind === "new_recipient")).toHaveLength(0);
  });

  test("fires at exactly the window boundary and not one day past it", () => {
    const earliestAtBoundary = "2025-05-16"; // 60 days before TODAY
    const withinBoundary = [
      tx({ recipientClean: "A", bookingDay: earliestAtBoundary, amountCents: -500 }),
      tx({ recipientClean: "A", bookingDay: "2025-07-01", amountCents: -500 }),
    ];
    expect(run({ recentTx: withinBoundary }).filter((i) => i.kind === "new_recipient")).toHaveLength(1);

    const earliestPastBoundary = "2025-05-15"; // 61 days before TODAY
    const pastBoundary = [
      tx({ recipientClean: "B", bookingDay: earliestPastBoundary, amountCents: -500 }),
      tx({ recipientClean: "B", bookingDay: "2025-07-01", amountCents: -500 }),
    ];
    expect(run({ recentTx: pastBoundary }).filter((i) => i.kind === "new_recipient")).toHaveLength(0);
  });

  test("ignores income bookings", () => {
    const recentTx = [
      tx({ recipientClean: "Arbeitgeber", bookingDay: "2025-07-01", amountCents: 300000, direction: "Einnahme" }),
      tx({ recipientClean: "Arbeitgeber", bookingDay: "2025-06-01", amountCents: 300000, direction: "Einnahme" }),
    ];
    expect(run({ recentTx }).filter((i) => i.kind === "new_recipient")).toHaveLength(0);
  });
});

describe("rule 5 with full-history first-seen dates", () => {
  const recentTx = [
    tx({ recipientClean: "Rewe", bookingDay: "2025-07-01", amountCents: -4000 }),
    tx({ recipientClean: "Rewe", bookingDay: "2025-07-08", amountCents: -3500 }),
    tx({ recipientClean: "Neues Abo", bookingDay: "2025-06-20", amountCents: -999 }),
    tx({ recipientClean: "Neues Abo", bookingDay: "2025-07-10", amountCents: -999 }),
  ];

  test("a regular shop is not a new subscription just because recentTx is short", () => {
    const firstSeen = { Rewe: "2016-03-01", "Neues Abo": "2025-06-20" };
    const hits = run({ recentTx, firstSeen }).filter((i) => i.kind === "new_recipient");
    expect(hits.map((h) => h.detail)).toEqual(["Neues Abo: 2 Buchungen seit 20.6.2025"]);
  });

  test("falls back to the window when a recipient is missing from firstSeen", () => {
    const hits = run({ recentTx, firstSeen: {} }).filter((i) => i.kind === "new_recipient");
    expect(hits).toHaveLength(2);
  });
});

describe("rule 6: budget nearing/over limit", () => {
  test("does not fire just under the warning percent", () => {
    const budgets = [budgetStatusFixture({ percent: BUDGET_WARNING_PERCENT - 1, state: "warn" })];
    expect(run({ budgets }).filter((i) => i.kind === "budget_warning")).toHaveLength(0);
  });

  test("fires at exactly the warning percent", () => {
    const budgets = [budgetStatusFixture({ percent: BUDGET_WARNING_PERCENT, state: "warn" })];
    const hits = run({ budgets }).filter((i) => i.kind === "budget_warning");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("warn");
    expect(hits[0].link).toBe("/budgets");
  });

  test("uses alert severity once the budget is over, not just warn", () => {
    const budgets = [budgetStatusFixture({ percent: 110, state: "over", spentCents: 33000 })];
    const hits = run({ budgets }).filter((i) => i.kind === "budget_warning");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("alert");
  });
});

describe("buildInsights aggregation", () => {
  test("sorts by severity (alert, warn, info) then by amountCents descending", () => {
    const monthly = [
      bucket({ yearMonth: "2025-06", expenseCents: 10000 }),
      bucket({ yearMonth: "2025-07", expenseCents: 20000 }), // warn, amount 20000
    ];
    const fixedGroups = [
      fixedGroup({
        recipient: "Info-Abo",
        priceHistory: [{ fromCents: 1000, toCents: 900, deltaCents: -100, deltaPercent: -10, changedOn: "2025-07-01" }],
      }), // info, amount 100
    ];
    const budgets = [budgetStatusFixture({ percent: 110, state: "over", spentCents: 999999 })]; // alert, amount 999999
    const result = run({ monthly, fixedGroups, budgets });

    expect(result[0].severity).toBe("alert");
    expect(result[result.length - 1].severity).toBe("info");
    // warn should sit between alert and info.
    const warnIdx = result.findIndex((i) => i.severity === "warn");
    const alertIdx = result.findIndex((i) => i.severity === "alert");
    const infoIdx = result.findIndex((i) => i.severity === "info");
    expect(alertIdx).toBeLessThan(warnIdx);
    expect(warnIdx).toBeLessThan(infoIdx);
  });

  test("returns the full list uncapped, leaving MAX_INSIGHTS slicing to the caller", () => {
    const budgets = Array.from({ length: MAX_INSIGHTS + 3 }, (_, i) =>
      budgetStatusFixture({
        budget: { id: i, category0: `Kategorie${i}`, category1: null, monthlyCents: 1000, active: true },
        percent: 95,
        state: "warn",
      })
    );
    const result = run({ budgets });
    expect(result.length).toBe(MAX_INSIGHTS + 3);
  });

  test("every insight carries a non-negative amountCents used for the tie-break sort", () => {
    const budgets = [budgetStatusFixture({ percent: 95, state: "warn", spentCents: 12345 })];
    const result = run({ budgets });
    expect(result[0].amountCents).toBe(12345);
    expect(result[0].amountCents).toBeGreaterThanOrEqual(0);
  });
});
