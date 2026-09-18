import { describe, expect, it } from "vitest";
import { buildSankey, chartHeight, COMPACT_MAX_HEIGHT, nodeGapFor, ROW_PX, sideGraph } from "./sankey";
import type { Transaction } from "./api";

describe("chartHeight", () => {
  it("never goes below the minimum for sparse graphs", () => {
    expect(chartHeight(3, "detailed")).toBe(560);
    expect(chartHeight(3, "compact")).toBe(560);
  });

  it("scales with the densest column in detailed mode, uncapped", () => {
    expect(chartHeight(50, "detailed")).toBe(50 * ROW_PX);
    expect(chartHeight(400, "detailed")).toBe(400 * ROW_PX);
  });

  it("is capped in compact mode", () => {
    expect(chartHeight(50, "compact")).toBe(50 * 24);
    expect(chartHeight(400, "compact")).toBe(COMPACT_MAX_HEIGHT);
  });
});

describe("nodeGapFor", () => {
  it("uses one steady gap in detailed mode", () => {
    expect(nodeGapFor(5, "detailed")).toBe(8);
    expect(nodeGapFor(200, "detailed")).toBe(8);
  });

  it("shrinks the gap with column density in compact mode", () => {
    expect(nodeGapFor(10, "compact")).toBe(18);
    expect(nodeGapFor(25, "compact")).toBe(12);
    expect(nodeGapFor(40, "compact")).toBe(8);
  });
});

function tx(direction: "Einnahme" | "Ausgabe", amountCents: number, category0: string, recipient: string): Transaction {
  return {
    id: 0, accountNumber: "", bookingDatetime: "", bookingDay: "", valueDate: null, amountCents,
    bookingKey: null, bookingType: null, recipientRaw: recipient, recipientIban: null, recipientBic: null,
    creditorId: null, mandateRef: null, mandateDate: null, purpose: "", recipientClean: recipient,
    category0, category1: null, category2: null, isFixed: false, flowType: null, direction,
    dedupHash: "", categorySource: null, sourceFile: "", importedAt: "", note: null,
  };
}

describe("sideGraph", () => {
  const full = buildSankey([
    tx("Einnahme", 300000, "Gehalt", "Firma"),
    tx("Ausgabe", 100000, "Haus", "Vermieter"),
  ]);

  it("returns the graph untouched for 'all'", () => {
    expect(sideGraph(full, "all")).toBe(full);
  });

  it("keeps only income chains plus the hub, hub label on the left", () => {
    const g = sideGraph(full, "income");
    const names = g.nodes.map((n) => n.name);
    expect(names.every((n) => n.startsWith("in:") || n === "budget")).toBe(true);
    expect(names).toContain("budget");
    expect(g.nodes.find((n) => n.name === "budget")?.label?.position).toBe("left");
    expect(g.links.every((l) => names.includes(l.source) && names.includes(l.target))).toBe(true);
    expect(Math.max(...g.nodes.map((n) => n.depth))).toBe(2); // Firma -> Gehalt -> Budget
  });

  it("keeps expense chains, the hub and the surplus for 'expense'", () => {
    const g = sideGraph(full, "expense");
    const names = g.nodes.map((n) => n.name);
    expect(names.every((n) => n.startsWith("out:") || n === "budget" || n === "surplus")).toBe(true);
    expect(names).toContain("surplus");
    expect(g.nodes.find((n) => n.name === "budget")?.depth).toBe(0);
  });
});
