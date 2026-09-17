import { describe, expect, it } from "vitest";
import { MatchRule } from "./api";
import { formatCents } from "./format";
import { describeConditions, emptyForm, formFromRule, hasCondition, parseEuro, ruleFromForm } from "./matchRule";

const base: MatchRule = {
  id: 0,
  name: "",
  priority: 100,
  active: true,
  recipientClean: "",
  recipientContains: null,
  purposeContains: null,
  ibanEquals: null,
  bookingTypeEquals: null,
  amountMinCents: null,
  amountMaxCents: null,
};

describe("parseEuro", () => {
  it("reads German decimal notation into cents", () => {
    expect(parseEuro("12,50")).toBe(1250);
    expect(parseEuro("-1.234,5")).toBe(-123450);
    expect(parseEuro(" 7 ")).toBe(700);
  });

  it("accepts a dot as decimal separator when no comma is present", () => {
    expect(parseEuro("12.5")).toBe(1250);
  });

  it("returns null for blank or unparseable input", () => {
    expect(parseEuro("")).toBeNull();
    expect(parseEuro("abc")).toBeNull();
  });
});

describe("ruleFromForm", () => {
  it("trims text, drops empty conditions and converts amounts to cents", () => {
    const form = {
      ...emptyForm(),
      name: " Rewe Karte ",
      recipientClean: " Rewe ",
      recipientContains: "Kartenzahlung",
      purposeContains: "  ",
      amountMin: "-50",
      amountMax: "",
    };
    const rule = ruleFromForm(form);
    expect(rule.name).toBe("Rewe Karte");
    expect(rule.recipientClean).toBe("Rewe");
    expect(rule.recipientContains).toBe("Kartenzahlung");
    expect(rule.purposeContains).toBeNull();
    expect(rule.amountMinCents).toBe(-5000);
    expect(rule.amountMaxCents).toBeNull();
    expect(rule.priority).toBe(100);
  });

  it("round-trips through formFromRule", () => {
    const rule: MatchRule = {
      ...base,
      id: 7,
      name: "Shell",
      priority: 20,
      active: false,
      recipientClean: "Shell",
      ibanEquals: "DE123",
      amountMinCents: -9999,
      amountMaxCents: -100,
    };
    expect(ruleFromForm(formFromRule(rule))).toEqual(rule);
  });
});

describe("hasCondition", () => {
  it("is false for a rule with only a target", () => {
    expect(hasCondition({ ...base, recipientClean: "X" })).toBe(false);
  });

  it("is true when any condition is set", () => {
    expect(hasCondition({ ...base, amountMaxCents: 0 })).toBe(true);
    expect(hasCondition({ ...base, bookingTypeEquals: "Lastschrift" })).toBe(true);
  });
});

describe("describeConditions", () => {
  it("joins the set conditions in a readable line", () => {
    const text = describeConditions({
      ...base,
      recipientContains: "Kartenzahlung",
      purposeContains: "REWE",
      amountMinCents: -2000,
      amountMaxCents: -1000,
    });
    expect(text).toBe(`Empfänger enthält „Kartenzahlung“ · Zweck enthält „REWE“ · Betrag ${formatCents(-2000)} bis ${formatCents(-1000)}`);
  });

  it("renders open-ended amount ranges", () => {
    expect(describeConditions({ ...base, amountMinCents: -500 })).toBe(`Betrag ab ${formatCents(-500)}`);
    expect(describeConditions({ ...base, amountMaxCents: -500 })).toBe(`Betrag bis ${formatCents(-500)}`);
  });
});
