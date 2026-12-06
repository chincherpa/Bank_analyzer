import { describe, expect, it } from "vitest";
import { availableYears, buildYearReview, formatRate, formatRateDelta, ReviewTx, totalsOf } from "./yearReview";

function tx(
  bookingDay: string,
  amountCents: number,
  recipient: string,
  category0: string | null = "Lebenshaltung",
  isFixed = false,
): ReviewTx {
  return { bookingDay, amountCents, recipientClean: recipient, recipientRaw: recipient.toUpperCase(), category0, isFixed };
}

const history: ReviewTx[] = [
  // 2024
  tx("2024-03-01", -1000, "Altladen"),
  tx("2024-04-01", -1000, "Altladen"),
  tx("2024-05-01", -1000, "Altladen"),
  // 2025
  tx("2025-01-31", 300000, "Arbeitgeber", "Einkommen"),
  tx("2025-02-01", -100000, "Vermieter", "Wohnen", true),
  tx("2025-02-10", -5000, "Rewe"),
  tx("2025-06-10", -2000, "Kino", "Freizeit"),
  tx("2025-06-11", -2000, "Kino", "Freizeit"),
  tx("2025-06-12", -2000, "Kino", "Freizeit"),
  // 2026
  tx("2026-01-31", 320000, "Arbeitgeber", "Einkommen"),
  tx("2026-02-01", -100000, "Vermieter", "Wohnen", true),
  tx("2026-02-10", -20000, "Rewe"),
  tx("2026-02-11", -1500, "Rewe"),
  tx("2026-03-05", -45000, "Möbelhaus", "Wohnen"),
  tx("2026-03-06", -800, "Bäcker", null),
];

describe("totalsOf", () => {
  it("splits income/expense and computes the savings rate", () => {
    expect(totalsOf([tx("2026-01-01", 1000, "a"), tx("2026-01-02", -250, "b")])).toEqual({
      incomeCents: 1000,
      expenseCents: 250,
      netCents: 750,
      savingsRate: 0.75,
      txCount: 2,
    });
  });
  it("has no savings rate without income", () => {
    expect(totalsOf([tx("2026-01-02", -250, "b")]).savingsRate).toBeNull();
  });
});

describe("buildYearReview", () => {
  const r = buildYearReview(history, 2026, "2026-03-31");

  it("compares totals against the previous year", () => {
    expect(r.totals.incomeCents).toBe(320000);
    expect(r.totals.expenseCents).toBe(167300);
    expect(r.previous?.expenseCents).toBe(111000);
  });

  it("ranks months, recipients and the most frequent recipient", () => {
    expect(r.months).toHaveLength(12);
    expect(r.mostExpensiveMonth?.yearMonth).toBe("2026-02");
    expect(r.cheapestMonth?.yearMonth).toBe("2026-03");
    expect(r.topRecipients[0]).toEqual({ recipient: "Vermieter", totalCents: 100000, count: 1 });
    expect(r.mostFrequentRecipient?.recipient).toBe("Rewe");
  });

  it("finds the biggest category increase and decrease", () => {
    expect(r.biggestIncrease).toMatchObject({ category: "Wohnen", deltaCents: 45000 });
    expect(r.biggestDecrease).toMatchObject({ category: "Freizeit", deltaCents: -6000 });
    expect(r.categories.find((c) => c.category === "Unkategorisiert")?.cents).toBe(800);
  });

  it("reports largest single bookings", () => {
    expect(r.largestExpense).toEqual({ day: "2026-02-01", recipient: "Vermieter", cents: 100000 });
    expect(r.largestIncome?.cents).toBe(320000);
  });

  it("detects first-time recipients against the whole history", () => {
    expect(r.newRecipients.count).toBe(2);
    expect(r.newRecipients.top.map((x) => x.recipient)).toEqual(["Möbelhaus", "Bäcker"]);
  });

  it("lists last year's regulars that disappeared", () => {
    expect(r.goneRecipients.map((x) => x.recipient)).toEqual(["Kino"]);
  });

  it("computes the fixed share and daily average up to today", () => {
    expect(r.fixedShare).toBeCloseTo(100000 / 167300);
    expect(r.daysCovered).toBe(31 + 28 + 31);
    expect(r.avgDailyExpenseCents).toBe(Math.round(167300 / 90));
  });

  it("covers the whole year for past years and has no YoY without a previous year", () => {
    const first = buildYearReview(history, 2024, "2026-03-31");
    expect(first.daysCovered).toBe(366);
    expect(first.previous).toBeNull();
    expect(first.biggestIncrease).toBeNull();
    expect(first.goneRecipients).toEqual([]);
  });

  it("ignores transactions after the reviewed year", () => {
    const y2025 = buildYearReview(history, 2025, "2026-03-31");
    expect(y2025.totals.expenseCents).toBe(111000);
    expect(y2025.newRecipients.count).toBe(4);
  });
});

describe("helpers", () => {
  it("lists available years newest first", () => {
    expect(availableYears(history)).toEqual([2026, 2025, 2024]);
  });
  it("formats rates and percentage-point deltas", () => {
    expect(formatRate(0.234)).toBe("23 %");
    expect(formatRate(null)).toBe("–");
    expect(formatRateDelta(0.3, 0.25)).toBe("+5 Pp.");
    expect(formatRateDelta(0.2, 0.25)).toBe("-5 Pp.");
    expect(formatRateDelta(null, 0.25)).toBeNull();
  });
});
