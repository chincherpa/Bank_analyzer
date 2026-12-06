import { describe, it, expect } from "vitest";
import { parseQuery } from "./palette";

describe("parseQuery", () => {
  it("parses empty input", () => {
    expect(parseQuery("")).toEqual([]);
    expect(parseQuery("  ")).toEqual([]);
  });

  it("parses amount gt", () => {
    const result = parseQuery(">500");
    expect(result).toEqual([{ type: "amount", min: 50000 }]);
  });

  it("parses amount lt", () => {
    const result = parseQuery("<-100");
    expect(result).toEqual([{ type: "amount", max: -10000 }]);
  });

  it("parses amount exact", () => {
    const result = parseQuery("=49.99");
    expect(result).toEqual([{ type: "amount", min: 4999, max: 4999 }]);
  });

  it("handles comma as decimal separator in amount", () => {
    const result = parseQuery(">49,99");
    expect(result).toEqual([{ type: "amount", min: 4999 }]);
  });

  it("parses full date YYYY-MM-DD", () => {
    const result = parseQuery("2025-03-15");
    expect(result).toEqual([{ type: "date", from: "2025-03-15", to: "2025-03-15" }]);
  });

  it("parses month YYYY-MM", () => {
    const result = parseQuery("2025-02");
    expect(result).toEqual([{ type: "date", from: "2025-02-01", to: "2025-02-28" }]);
  });

  it("parses year YYYY", () => {
    const result = parseQuery("2025");
    expect(result).toEqual([{ type: "date", from: "2025-01-01", to: "2025-12-31" }]);
  });

  it("recognizes view keywords case-insensitive", () => {
    const result1 = parseQuery("Fixkosten");
    expect(result1[0]).toEqual({ type: "view", path: "/fixed", label: "fixkosten" });

    const result2 = parseQuery("IMPORT");
    expect(result2[0]).toEqual({ type: "view", path: "/import", label: "import" });
  });

  it("matches view keywords by prefix, not substring", () => {
    expect(parseQuery("fix")[0]).toEqual({ type: "view", path: "/fixed", label: "fixkosten" });
    expect(parseQuery("Import Export GmbH")).toEqual([
      { type: "recipient", name: "Import Export GmbH", exact: false },
    ]);
  });

  it("finds the calendar and year-review views", () => {
    expect(parseQuery("kalender")[0]).toEqual({ type: "view", path: "/calendar", label: "kalender" });
    expect(parseQuery("jahres")[0]).toEqual({ type: "view", path: "/review", label: "jahresrückblick" });
    expect(parseQuery("wrapped")[0]).toEqual({ type: "view", path: "/review", label: "wrapped" });
  });

  it("parses recipient with / prefix", () => {
    const result = parseQuery("/dm");
    expect(result).toEqual([{ type: "recipient", name: "dm", exact: false }]);
  });

  it("parses category with # prefix", () => {
    const result = parseQuery("#groceries");
    expect(result).toEqual([{ type: "category0", value: "groceries" }]);
  });

  it("defaults to recipient search", () => {
    const result = parseQuery("amazon");
    expect(result).toEqual([{ type: "recipient", name: "amazon", exact: false }]);
  });

  it("trims whitespace", () => {
    const result = parseQuery("  >500  ");
    expect(result).toEqual([{ type: "amount", min: 50000 }]);
  });
});
