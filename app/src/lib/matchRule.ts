/**
 * Form <-> MatchRule conversion and display helpers. Pure so the editor's
 * parsing rules can be tested without React or Tauri.
 */
import { MatchRule } from "./api";
import { formatCents } from "./format";

/** Text fields as typed by the user; amounts in euro notation ("12,50"). */
export interface MatchRuleForm {
  id: number;
  name: string;
  priority: string;
  active: boolean;
  recipientClean: string;
  recipientContains: string;
  purposeContains: string;
  ibanEquals: string;
  bookingTypeEquals: string;
  amountMin: string;
  amountMax: string;
}

export const DEFAULT_PRIORITY = 100;

export function emptyForm(): MatchRuleForm {
  return {
    id: 0,
    name: "",
    priority: String(DEFAULT_PRIORITY),
    active: true,
    recipientClean: "",
    recipientContains: "",
    purposeContains: "",
    ibanEquals: "",
    bookingTypeEquals: "",
    amountMin: "",
    amountMax: "",
  };
}

/**
 * Parses "1.234,56", "-12,5" or "7" into cents. A lone dot is treated as the
 * decimal separator so "12.5" works too. Null when blank or not a number.
 */
export function parseEuro(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalised = trimmed.includes(",")
    ? trimmed.replace(/\./g, "").replace(",", ".")
    : trimmed;
  const value = Number(normalised);
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

function euroInput(cents: number | null): string {
  if (cents === null) return "";
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function ruleFromForm(form: MatchRuleForm): MatchRule {
  const priority = Number.parseInt(form.priority, 10);
  return {
    id: form.id,
    name: form.name.trim(),
    priority: Number.isFinite(priority) ? priority : DEFAULT_PRIORITY,
    active: form.active,
    recipientClean: form.recipientClean.trim(),
    recipientContains: textOrNull(form.recipientContains),
    purposeContains: textOrNull(form.purposeContains),
    ibanEquals: textOrNull(form.ibanEquals),
    bookingTypeEquals: textOrNull(form.bookingTypeEquals),
    amountMinCents: parseEuro(form.amountMin),
    amountMaxCents: parseEuro(form.amountMax),
  };
}

export function formFromRule(rule: MatchRule): MatchRuleForm {
  return {
    id: rule.id,
    name: rule.name,
    priority: String(rule.priority),
    active: rule.active,
    recipientClean: rule.recipientClean,
    recipientContains: rule.recipientContains ?? "",
    purposeContains: rule.purposeContains ?? "",
    ibanEquals: rule.ibanEquals ?? "",
    bookingTypeEquals: rule.bookingTypeEquals ?? "",
    amountMin: euroInput(rule.amountMinCents),
    amountMax: euroInput(rule.amountMaxCents),
  };
}

/** Mirrors the backend check: a rule needs at least one condition. */
export function hasCondition(rule: MatchRule): boolean {
  return (
    rule.recipientContains !== null ||
    rule.purposeContains !== null ||
    rule.ibanEquals !== null ||
    rule.bookingTypeEquals !== null ||
    rule.amountMinCents !== null ||
    rule.amountMaxCents !== null
  );
}

/** One-line human summary of the rule's conditions for list views. */
export function describeConditions(rule: MatchRule): string {
  const parts: string[] = [];
  if (rule.recipientContains) parts.push(`Empfänger enthält „${rule.recipientContains}“`);
  if (rule.purposeContains) parts.push(`Zweck enthält „${rule.purposeContains}“`);
  if (rule.ibanEquals) parts.push(`IBAN = ${rule.ibanEquals}`);
  if (rule.bookingTypeEquals) parts.push(`Buchungsart = ${rule.bookingTypeEquals}`);
  const min = rule.amountMinCents;
  const max = rule.amountMaxCents;
  if (min !== null && max !== null) parts.push(`Betrag ${formatCents(min)} bis ${formatCents(max)}`);
  else if (min !== null) parts.push(`Betrag ab ${formatCents(min)}`);
  else if (max !== null) parts.push(`Betrag bis ${formatCents(max)}`);
  return parts.join(" · ");
}
