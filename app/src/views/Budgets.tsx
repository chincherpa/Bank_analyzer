import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Budget, getBudgets, upsertBudget, deleteBudget, getCategoryRules, getMonthlyCategoryTotals } from "../lib/api";
import { budgetStatus, BudgetStatus } from "../lib/budgets";
import { formatCents } from "../lib/format";
import { parseEuro } from "../lib/matchRule";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Same euro-notation convention as lib/matchRule.ts's (unexported) `euroInput`. */
function euroInput(cents: number): string {
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

interface CategoryOption {
  category0: string;
  category1: string | null;
}

/** Progress bar color per state, matching the delta colors used elsewhere on the Dashboard. */
function stateColor(state: BudgetStatus["state"]): string {
  if (state === "over") return "#fc8181";
  if (state === "warn") return "#f6ad55";
  return "#68d391";
}

export function BudgetProgressBar({ status }: { status: BudgetStatus | undefined }) {
  if (!status) return <span className="hint">–</span>;
  const width = Math.min(100, Math.max(0, status.percent));
  return (
    <div className="budget-progress">
      <div className="budget-progress-track">
        <div className="budget-progress-fill" style={{ width: `${width}%`, background: stateColor(status.state) }} />
      </div>
      <span style={{ color: status.state === "over" ? "#fc8181" : undefined, fontWeight: 600 }}>{status.percent}%</span>
    </div>
  );
}

/** Inline-editable € amount, saved on blur — mirrors NoteCell in views/Transactions.tsx. */
function AmountCell({ budget, onSaved }: { budget: Budget; onSaved: () => void }) {
  const [value, setValue] = useState(euroInput(budget.monthlyCents));
  const [saving, setSaving] = useState(false);

  async function save() {
    const cents = parseEuro(value);
    if (cents === null) {
      setValue(euroInput(budget.monthlyCents));
      return;
    }
    if (cents === budget.monthlyCents) return;
    setSaving(true);
    try {
      await upsertBudget({ ...budget, monthlyCents: cents });
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <input
      value={value}
      disabled={saving}
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      style={{ width: "6rem", textAlign: "right" }}
    />
  );
}

interface DraftBudget {
  category0: string;
  category1: string | null;
  amountText: string;
}

/**
 * Category0/category1 dropdown pair, shared by the existing-budget rows and
 * the draft/"Neu" row so there is a single implementation of the picker.
 */
function CategorySelectPair({
  category0,
  category1,
  category0Options,
  category1OptionsFor,
  onCategory0Change,
  onCategory1Change,
}: {
  category0: string;
  category1: string | null;
  category0Options: string[];
  category1OptionsFor: (category0: string) => string[];
  onCategory0Change: (value: string) => void;
  onCategory1Change: (value: string | null) => void;
}) {
  return (
    <>
      <td>
        <select value={category0} onChange={(e) => onCategory0Change(e.target.value)}>
          {category0Options.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </td>
      <td>
        <select value={category1 ?? ""} onChange={(e) => onCategory1Change(e.target.value || null)}>
          <option value="">Alle</option>
          {category1OptionsFor(category0).map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </td>
    </>
  );
}

export function Budgets() {
  const queryClient = useQueryClient();
  const { fromDate, toDate } = useTimeframeStore();
  const { data: budgets } = useQuery({ queryKey: ["budgets"], queryFn: getBudgets });
  const { data: categoryRules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const { data: monthlyBuckets } = useQuery({
    queryKey: ["monthly-category-totals", fromDate, toDate],
    queryFn: () => getMonthlyCategoryTotals({ fromDate, toDate }),
  });
  const [drafts, setDrafts] = useState<DraftBudget[]>([]);

  // Distinct category0/category1 pairs from the category rules — the same
  // source of truth CategoryManagement.tsx uses, so a budget can only ever
  // target a category that actually exists.
  const categoryOptions = useMemo<CategoryOption[]>(() => {
    const seen = new Set<string>();
    const options: CategoryOption[] = [];
    for (const rule of categoryRules ?? []) {
      const key = `${rule.category0}||${rule.category1 ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({ category0: rule.category0, category1: rule.category1 });
    }
    return options.sort(
      (a, b) => a.category0.localeCompare(b.category0, "de") || (a.category1 ?? "").localeCompare(b.category1 ?? "", "de")
    );
  }, [categoryRules]);

  const category0Options = useMemo(
    () => Array.from(new Set(categoryOptions.map((o) => o.category0))).sort((a, b) => a.localeCompare(b, "de")),
    [categoryOptions]
  );

  function category1OptionsFor(category0: string): string[] {
    return categoryOptions.filter((o) => o.category0 === category0 && o.category1 !== null).map((o) => o.category1 as string);
  }

  const statusById = useMemo(() => {
    const map = new Map<number, BudgetStatus>();
    for (const s of budgetStatus(budgets ?? [], monthlyBuckets ?? [], { fromDate, toDate }, todayIso())) {
      map.set(s.budget.id, s);
    }
    return map;
  }, [budgets, monthlyBuckets, fromDate, toDate]);

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["budgets"] });
  }

  async function toggleActive(budget: Budget) {
    await upsertBudget({ ...budget, active: !budget.active });
    refresh();
  }

  /** Retargets an existing budget row's category via the id-based upsert path. */
  async function updateCategory(budget: Budget, patch: { category0: string; category1: string | null }) {
    try {
      await upsertBudget({ ...budget, ...patch });
      refresh();
    } catch (err) {
      alert(`Kategorie konnte nicht geändert werden (evtl. existiert für diese Kategorie schon ein Budget): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function remove(budget: Budget) {
    const label = budget.category1 ? `${budget.category0} / ${budget.category1}` : budget.category0;
    if (!confirm(`Budget für „${label}“ löschen?`)) return;
    await deleteBudget(budget.id);
    refresh();
  }

  function addDraft() {
    if (category0Options.length === 0) return;
    setDrafts((d) => [...d, { category0: category0Options[0], category1: null, amountText: "0,00" }]);
  }

  function updateDraft(index: number, patch: Partial<DraftBudget>) {
    setDrafts((d) => d.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function saveDraft(index: number) {
    const draft = drafts[index];
    const cents = parseEuro(draft.amountText) ?? 0;
    await upsertBudget({ id: 0, category0: draft.category0, category1: draft.category1, monthlyCents: cents, active: true });
    setDrafts((d) => d.filter((_, i) => i !== index));
    refresh();
  }

  function cancelDraft(index: number) {
    setDrafts((d) => d.filter((_, i) => i !== index));
  }

  return (
    <div>
      <h2>Budgets</h2>
      <TimeframePicker />
      <table>
        <thead>
          <tr>
            <th>Kategorie</th>
            <th>Unterkategorie</th>
            <th>Budget/Monat</th>
            <th>Ausgegeben</th>
            <th>Fortschritt</th>
            <th>Aktiv</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {(budgets ?? []).map((b) => {
            const status = statusById.get(b.id);
            return (
              <tr key={b.id} style={{ opacity: b.active ? 1 : 0.5 }}>
                <CategorySelectPair
                  category0={b.category0}
                  category1={b.category1}
                  category0Options={category0Options}
                  category1OptionsFor={category1OptionsFor}
                  onCategory0Change={(value) => updateCategory(b, { category0: value, category1: null })}
                  onCategory1Change={(value) => updateCategory(b, { category0: b.category0, category1: value })}
                />
                <td><AmountCell budget={b} onSaved={refresh} /></td>
                <td>{status ? formatCents(status.spentCents) : "–"}</td>
                <td><BudgetProgressBar status={status} /></td>
                <td><input type="checkbox" checked={b.active} onChange={() => toggleActive(b)} /></td>
                <td><button onClick={() => remove(b)}>Löschen</button></td>
              </tr>
            );
          })}
          {drafts.map((draft, i) => (
            <tr key={`draft-${i}`}>
              <CategorySelectPair
                category0={draft.category0}
                category1={draft.category1}
                category0Options={category0Options}
                category1OptionsFor={category1OptionsFor}
                onCategory0Change={(value) => updateDraft(i, { category0: value, category1: null })}
                onCategory1Change={(value) => updateDraft(i, { category1: value })}
              />
              <td>
                <input
                  value={draft.amountText}
                  onChange={(e) => updateDraft(i, { amountText: e.target.value })}
                  style={{ width: "6rem", textAlign: "right" }}
                />
              </td>
              <td colSpan={2}></td>
              <td>
                <button onClick={() => saveDraft(i)}>Speichern</button>{" "}
                <button onClick={() => cancelDraft(i)}>Abbrechen</button>
              </td>
            </tr>
          ))}
          {(budgets ?? []).length === 0 && drafts.length === 0 && (
            <tr>
              <td colSpan={7} className="hint">Noch keine Budgets angelegt.</td>
            </tr>
          )}
        </tbody>
      </table>
      <button onClick={addDraft} disabled={category0Options.length === 0} style={{ marginTop: "1rem" }}>
        Neu
      </button>
      {category0Options.length === 0 && (
        <p className="hint">Keine Kategorien vorhanden – zuerst in „Kategorien" Regeln anlegen.</p>
      )}
    </div>
  );
}
