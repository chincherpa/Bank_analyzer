import { describe, test, expect } from "vitest";
import {
  buildFixedCostGroups,
  categoryMonthlyTotals,
  detectInterval,
  detectPriceChange,
  isInactive,
  isOverdue,
  monthlyEquivalentCents,
  monthlyTotals,
  totalMonthlyCents,
  priceHistory,
  loadTimeline,
  priceChangeImpact,
  FixedTx,
} from "./fixedCosts";

/** Builds the booking days a payment would produce at a given day spacing. */
function daysSeries(start: string, stepDays: number, count: number): string[] {
  const out: string[] = [];
  const d = new Date(start + "T00:00:00Z");
  for (let i = 0; i < count; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + stepDays);
  }
  return out;
}

function tx(
  bookingDay: string,
  amountCents: number,
  recipient = "Vermieter",
  category0: string | null = "Wohnen"
): FixedTx {
  return {
    bookingDay,
    amountCents,
    recipientClean: recipient,
    recipientRaw: recipient,
    category0,
  };
}

describe("detectInterval", () => {
  test("classifies roughly monthly bookings as monatlich", () => {
    const result = detectInterval(["2025-01-03", "2025-02-03", "2025-03-03", "2025-04-02"].map((d) => tx(d, -50000)));
    expect(result.kind).toBe("monatlich");
    expect(result.days).toBe(30);
  });

  test("classifies quarterly bookings as quartalsweise", () => {
    const result = detectInterval(daysSeries("2024-01-15", 91, 4).map((d) => tx(d, -12000)));
    expect(result.kind).toBe("quartalsweise");
    expect(result.days).toBe(91);
  });

  test("classifies yearly bookings as jaehrlich", () => {
    const result = detectInterval(daysSeries("2022-06-01", 365, 3).map((d) => tx(d, -24000)));
    expect(result.kind).toBe("jährlich");
    expect(result.days).toBe(365);
  });

  test("uses the median gap so one skipped month does not shift the class", () => {
    // Regular monthly except a double gap in the middle.
    const result = detectInterval(
      ["2025-01-05", "2025-02-05", "2025-03-05", "2025-05-05", "2025-06-05"].map((d) => tx(d, -3000))
    );
    expect(result.kind).toBe("monatlich");
  });

  test("reports unbekannt for a single booking", () => {
    const result = detectInterval([tx("2025-03-01", -9900)]);
    expect(result.kind).toBe("unbekannt");
    expect(result.days).toBeNull();
  });
});

describe("monthlyEquivalentCents", () => {
  test("passes a monthly amount through unchanged", () => {
    expect(monthlyEquivalentCents(50000, 30)).toBe(50000);
  });

  test("spreads a yearly amount across twelve months", () => {
    expect(monthlyEquivalentCents(24000, 365)).toBe(2000);
  });

  test("spreads a quarterly amount across three months", () => {
    expect(monthlyEquivalentCents(12000, 91)).toBe(4000);
  });

  test("is zero when the interval is unknown", () => {
    expect(monthlyEquivalentCents(9900, null)).toBe(0);
  });
});

describe("detectPriceChange", () => {
  test("reports the latest amount change with absolute and relative delta", () => {
    const change = detectPriceChange([
      tx("2025-01-01", -50000),
      tx("2025-02-01", -50000),
      tx("2025-03-01", -55000),
    ]);
    expect(change).toEqual({
      fromCents: 50000,
      toCents: 55000,
      deltaCents: 5000,
      deltaPercent: 10,
      changedOn: "2025-03-01",
    });
  });

  test("reports a price drop as a negative delta", () => {
    const change = detectPriceChange([tx("2025-01-01", -20000), tx("2025-02-01", -15000)]);
    expect(change?.deltaCents).toBe(-5000);
    expect(change?.deltaPercent).toBe(-25);
  });

  test("ignores changes below one percent", () => {
    expect(detectPriceChange([tx("2025-01-01", -100000), tx("2025-02-01", -100500)])).toBeNull();
  });

  test("ignores changes below fifty cents", () => {
    expect(detectPriceChange([tx("2025-01-01", -1000), tx("2025-02-01", -1040)])).toBeNull();
  });

  test("returns the most recent change when the price moved twice", () => {
    const change = detectPriceChange([
      tx("2025-01-01", -10000),
      tx("2025-02-01", -12000),
      tx("2025-03-01", -14000),
    ]);
    expect(change?.changedOn).toBe("2025-03-01");
    expect(change?.fromCents).toBe(12000);
  });

  test("returns null for a constant price", () => {
    expect(detectPriceChange([tx("2025-01-01", -5000), tx("2025-02-01", -5000)])).toBeNull();
  });
});

describe("isInactive", () => {
  test("flags a monthly payment missing for over two intervals", () => {
    expect(isInactive("2025-01-10", 30, "2025-04-01")).toBe(true);
  });

  test("does not flag a monthly payment booked last month", () => {
    expect(isInactive("2025-03-10", 30, "2025-04-01")).toBe(false);
  });

  test("gives a grace period so a late booking is not flagged", () => {
    // Two intervals is 2025-03-11; the 15 day grace runs to 2025-03-26.
    expect(isInactive("2025-01-10", 30, "2025-03-20")).toBe(false);
  });

  test("never flags a payment with an unknown interval", () => {
    expect(isInactive("2020-01-01", null, "2025-04-01")).toBe(false);
  });
});

describe("isOverdue", () => {
  // Monthly payment (interval 30) + 15 day grace: threshold is 45 days.
  test("does not flag a payment exactly at the threshold", () => {
    expect(isOverdue("2025-01-01", 30, "2025-02-15")).toBe(false);
  });

  test("flags a payment one day past the threshold", () => {
    expect(isOverdue("2025-01-01", 30, "2025-02-16")).toBe(true);
  });

  test("does not flag a payment booked within its interval", () => {
    expect(isOverdue("2025-03-10", 30, "2025-04-01")).toBe(false);
  });

  test("never flags a payment with an unknown interval", () => {
    expect(isOverdue("2020-01-01", null, "2025-04-01")).toBe(false);
  });
});

describe("buildFixedCostGroups", () => {
  const rent = ["2025-01-01", "2025-02-01", "2025-03-01"].map((d) => tx(d, -80000, "Vermieter"));
  const netflix = ["2025-01-15", "2025-02-15", "2025-03-15"].map((d) => tx(d, -1799, "Netflix", "Freizeit"));

  test("groups bookings per recipient and sums the timeframe", () => {
    const [group] = buildFixedCostGroups(rent, "2025-03-20");
    expect(group.recipient).toBe("Vermieter");
    expect(group.category).toBe("Wohnen");
    expect(group.count).toBe(3);
    expect(group.totalCents).toBe(240000);
    expect(group.lastAmountCents).toBe(80000);
    expect(group.monthlyCents).toBe(80000);
    expect(group.lastBookingDay).toBe("2025-03-01");
  });

  test("averages the booked amounts of a recipient", () => {
    const [group] = buildFixedCostGroups(
      [tx("2025-01-01", -1000, "Strom"), tx("2025-02-01", -1000, "Strom"), tx("2025-03-01", -1600, "Strom")],
      "2025-03-20"
    );
    expect(group.avgAmountCents).toBe(1200);
  });

  test("sorts by monthly load so the biggest fixed cost is first", () => {
    const groups = buildFixedCostGroups([...netflix, ...rent], "2025-03-20");
    expect(groups.map((g) => g.recipient)).toEqual(["Vermieter", "Netflix"]);
  });

  test("ignores income even when it is flagged fix", () => {
    const groups = buildFixedCostGroups([...rent, tx("2025-02-01", 300000, "Arbeitgeber", "Einkommen")], "2025-03-20");
    expect(groups.map((g) => g.recipient)).toEqual(["Vermieter"]);
  });

  test("falls back to the raw recipient when no cleaned name exists", () => {
    const raw: FixedTx[] = [
      { bookingDay: "2025-01-01", amountCents: -1000, recipientClean: null, recipientRaw: "EDEKA SAGT DANKE", category0: null },
      { bookingDay: "2025-02-01", amountCents: -1000, recipientClean: null, recipientRaw: "EDEKA SAGT DANKE", category0: null },
    ];
    const [group] = buildFixedCostGroups(raw, "2025-02-10");
    expect(group.recipient).toBe("EDEKA SAGT DANKE");
    expect(group.category).toBeNull();
  });

  test("carries the price change and the inactive flag per recipient", () => {
    const groups = buildFixedCostGroups(
      [tx("2024-01-10", -1000, "Altes Abo"), tx("2024-02-10", -1200, "Altes Abo")],
      "2025-04-01"
    );
    expect(groups[0].inactive).toBe(true);
    expect(groups[0].priceChange?.toCents).toBe(1200);
  });

  test("uses the yearly amount spread over months for a yearly payment", () => {
    const groups = buildFixedCostGroups(
      [tx("2023-05-02", -24000, "Versicherung"), tx("2024-05-02", -24000, "Versicherung"), tx("2025-05-02", -24000, "Versicherung")],
      "2025-06-01"
    );
    expect(groups[0].interval).toBe("jährlich");
    expect(groups[0].monthlyCents).toBe(2000);
  });
});

describe("totalMonthlyCents", () => {
  test("sums the monthly load but skips payments that stopped", () => {
    const groups = buildFixedCostGroups(
      [
        tx("2025-01-01", -80000, "Vermieter"),
        tx("2025-02-01", -80000, "Vermieter"),
        tx("2025-03-01", -80000, "Vermieter"),
        tx("2024-01-10", -1000, "Altes Abo"),
        tx("2024-02-10", -1000, "Altes Abo"),
      ],
      "2025-04-01"
    );
    expect(totalMonthlyCents(groups)).toBe(80000);
  });
});

describe("monthlyTotals", () => {
  test("sums fixed expenses per calendar month in chronological order", () => {
    const result = monthlyTotals([
      tx("2025-02-01", -80000, "Vermieter"),
      tx("2025-01-01", -80000, "Vermieter"),
      tx("2025-01-15", -1799, "Netflix", "Freizeit"),
    ]);
    expect(result).toEqual([
      { yearMonth: "2025-01", totalCents: 81799 },
      { yearMonth: "2025-02", totalCents: 80000 },
    ]);
  });
});

describe("categoryMonthlyTotals", () => {
  test("aggregates the monthly load per category, largest first", () => {
    const groups = buildFixedCostGroups(
      [
        tx("2025-01-01", -80000, "Vermieter"),
        tx("2025-02-01", -80000, "Vermieter"),
        tx("2025-01-15", -1799, "Netflix", "Freizeit"),
        tx("2025-02-15", -1799, "Netflix", "Freizeit"),
        tx("2025-01-20", -999, "Spotify", "Freizeit"),
        tx("2025-02-20", -999, "Spotify", "Freizeit"),
      ],
      "2025-02-25"
    );
    expect(categoryMonthlyTotals(groups)).toEqual([
      { category: "Wohnen", monthlyCents: 80000 },
      { category: "Freizeit", monthlyCents: 2798 },
    ]);
  });

  test("labels missing categories as Ohne Kategorie", () => {
    const groups = buildFixedCostGroups(
      [tx("2025-01-01", -1000, "Irgendwas", null), tx("2025-02-01", -1000, "Irgendwas", null)],
      "2025-02-10"
    );
    expect(categoryMonthlyTotals(groups)[0].category).toBe("Ohne Kategorie");
  });
});

describe("priceHistory", () => {
  test("lists every significant change in booking order", () => {
    const txs = [
      tx("2025-01-01", -1000),
      tx("2025-02-01", -1000),
      tx("2025-03-01", -1200),
      tx("2025-04-01", -1200),
      tx("2025-05-01", -1100),
    ];
    const history = priceHistory(txs);
    expect(history.map((c) => [c.changedOn, c.fromCents, c.toCents])).toEqual([
      ["2025-03-01", 1000, 1200],
      ["2025-05-01", 1200, 1100],
    ]);
  });

  test("ignores rounding noise and single bookings", () => {
    expect(priceHistory([tx("2025-01-01", -1000), tx("2025-02-01", -1020)])).toEqual([]);
    expect(priceHistory([tx("2025-01-01", -1000)])).toEqual([]);
  });

  test("groups carry the full history and priceChange stays the latest entry", () => {
    const txs = [tx("2025-01-01", -1000), tx("2025-02-01", -1200), tx("2025-03-01", -1500)];
    const [group] = buildFixedCostGroups(txs, "2025-03-15");
    expect(group.priceHistory).toHaveLength(2);
    expect(group.priceChange).toEqual(group.priceHistory[1]);
  });
});

describe("loadTimeline", () => {
  test("sums the monthly-normalised current price of every running payment per month", () => {
    const rent = [tx("2025-01-01", -1000), tx("2025-02-01", -1000), tx("2025-03-01", -1200)];
    // Yearly insurance: 1200/yr = 100/month, booked Feb 2024 and Feb 2025.
    const insurance = daysSeries("2024-02-15", 365, 2).map((d) => tx(d, -1200, "Versicherung", "Versicherung"));
    const timeline = loadTimeline([...rent, ...insurance], "2025-04-10");
    const at = (ym: string) => timeline.find((m) => m.yearMonth === ym)?.totalCents;
    expect(timeline).toHaveLength(15);
    expect(timeline[0].yearMonth).toBe("2024-02");
    expect(at("2024-02")).toBe(100);
    expect(at("2024-12")).toBe(100);
    expect(at("2025-01")).toBe(1000 + 100);
    expect(at("2025-02")).toBe(1000 + 100);
    expect(at("2025-03")).toBe(1200 + 100);
    expect(at("2025-04")).toBe(1200 + 100);
  });

  test("a stopped payment drops out after its last booking", () => {
    const monthly = daysSeries("2025-01-01", 30, 3).map((d) => tx(d, -500, "Netflix", "Medien"));
    // Two intervals plus grace passed by December → inactive.
    const timeline = loadTimeline(monthly, "2025-12-01");
    expect(timeline[0]).toEqual({ yearMonth: "2025-01", totalCents: 500 });
    expect(timeline[2]).toEqual({ yearMonth: "2025-03", totalCents: 500 });
    expect(timeline[3]).toEqual({ yearMonth: "2025-04", totalCents: 0 });
    expect(timeline[timeline.length - 1]).toEqual({ yearMonth: "2025-12", totalCents: 0 });
  });

  test("is empty without expenses", () => {
    expect(loadTimeline([], "2025-01-01")).toEqual([]);
  });
});

describe("priceChangeImpact", () => {
  test("annualises deltas by interval and splits increases from decreases", () => {
    const rent = daysSeries("2025-01-01", 30, 4).map((d, i) => tx(d, i >= 2 ? -1100 : -1000));
    const insurance = [tx("2024-03-01", -1200, "Versicherung", "Versicherung"), tx("2025-03-01", -1000, "Versicherung", "Versicherung")];
    const groups = buildFixedCostGroups([...rent, ...insurance], "2025-06-01");

    const impact = priceChangeImpact(groups, 2025);
    expect(impact.increaseCentsPerYear).toBe(100 * 12);
    expect(impact.decreaseCentsPerYear).toBe(200);
    expect(impact.changes.map((c) => [c.recipient, c.yearlyDeltaCents])).toEqual([
      ["Vermieter", 1200],
      ["Versicherung", -200],
    ]);
  });

  test("only counts changes that happened in the given year", () => {
    const rent = [tx("2024-11-01", -1000), tx("2024-12-01", -1100), tx("2025-01-01", -1100)];
    const groups = buildFixedCostGroups(rent, "2025-02-01");
    expect(priceChangeImpact(groups, 2025).changes).toEqual([]);
    expect(priceChangeImpact(groups, 2024).increaseCentsPerYear).toBe(1200);
  });
});
