import { describe, expect, it } from "vitest";
import { chartHeight, COMPACT_MAX_HEIGHT, nodeGapFor, ROW_PX } from "./sankey";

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
    expect(nodeGapFor(10, "compact")).toBe(16);
    expect(nodeGapFor(25, "compact")).toBe(10);
    expect(nodeGapFor(40, "compact")).toBe(6);
  });
});
