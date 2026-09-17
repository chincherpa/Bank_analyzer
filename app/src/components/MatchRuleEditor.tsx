import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  MatchRule,
  applyMatchRule,
  bulkSetRecipient,
  getCategoryRules,
  previewMatchRule,
  upsertMatchRule,
} from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { MatchRuleForm, formFromRule, hasCondition, ruleFromForm } from "../lib/matchRule";

const PREVIEW_DEBOUNCE_MS = 400;

/** Query keys that show recipient names or categories and must refetch after a rename. */
const AFFECTED_QUERIES = ["transactions", "recipient-counts", "dashboard-stats", "fixed-transactions", "match-rules"];

export interface MatchRuleEditorProps {
  initial: MatchRule;
  /**
   * `rule`: edit/create a persistent rule.
   * `bulk`: rename the given transactions now; saving a rule is optional.
   */
  mode: "rule" | "bulk";
  bulkTransactionIds?: number[];
  onClose: () => void;
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

export function MatchRuleEditor({ initial, mode, bulkTransactionIds = [], onClose }: MatchRuleEditorProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<MatchRuleForm>(() => formFromRule(initial));
  const [overrideManual, setOverrideManual] = useState(false);
  const [saveAsRule, setSaveAsRule] = useState(mode === "rule");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: categoryRules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const knownRecipients = useMemo(
    () => Array.from(new Set((categoryRules ?? []).map((r) => r.recipientClean))).sort(),
    [categoryRules]
  );

  const rule = useMemo(() => ruleFromForm(form), [form]);
  const previewable = rule.recipientClean !== "" && hasCondition(rule);
  const debouncedRule = useDebounced(rule, PREVIEW_DEBOUNCE_MS);
  const { data: preview, isFetching: previewLoading } = useQuery({
    queryKey: ["match-preview", debouncedRule],
    queryFn: () => previewMatchRule(debouncedRule),
    enabled: previewable && (mode === "rule" || saveAsRule),
  });

  const set = (patch: Partial<MatchRuleForm>) => setForm((f) => ({ ...f, ...patch }));

  async function finish() {
    await Promise.all(AFFECTED_QUERIES.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    onClose();
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await finish();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const saveRule = () => run(async () => { await upsertMatchRule(rule); });

  const saveAndApply = () =>
    run(async () => {
      const id = await upsertMatchRule(rule);
      await applyMatchRule(id, overrideManual);
    });

  const bulkRename = () =>
    run(async () => {
      if (saveAsRule) {
        const id = await upsertMatchRule(rule);
        await applyMatchRule(id, overrideManual);
      } else {
        await bulkSetRecipient(bulkTransactionIds, rule.recipientClean);
      }
    });

  const targetMissing = rule.recipientClean === "";
  const conditionMissing = saveAsRule && !hasCondition(rule);
  const targetIsNew = !targetMissing && !knownRecipients.includes(rule.recipientClean);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content match-rule-editor" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
          <h3>{mode === "bulk" ? `${bulkTransactionIds.length} Buchungen umbenennen` : form.id > 0 ? "Regel bearbeiten" : "Neue Regel"}</h3>
          <button onClick={onClose}>Schließen</button>
        </div>

        <div className="form-grid">
          <label>
            Ziel-Empfänger
            <input
              list="match-rule-recipients"
              value={form.recipientClean}
              onChange={(e) => set({ recipientClean: e.target.value })}
              placeholder="z. B. Rewe"
              autoFocus
            />
            <datalist id="match-rule-recipients">
              {knownRecipients.map((r) => <option key={r} value={r} />)}
            </datalist>
            {targetIsNew && <span className="hint">Neuer Empfänger — Kategorie danach unter „Kategorien“ zuweisen.</span>}
          </label>

          {mode === "bulk" && (
            <label className="checkbox-row">
              <input type="checkbox" checked={saveAsRule} onChange={(e) => setSaveAsRule(e.target.checked)} />
              Als Regel speichern (gilt auch für künftige Importe)
            </label>
          )}

          {(mode === "rule" || saveAsRule) && (
            <>
              <label>
                Regelname
                <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="optional, sonst Ziel-Empfänger" />
              </label>
              <fieldset>
                <legend>Bedingungen (alle müssen zutreffen)</legend>
                <label>
                  Empfänger (roh) enthält
                  <input value={form.recipientContains} onChange={(e) => set({ recipientContains: e.target.value })} placeholder="z. B. Kartenzahlung" />
                </label>
                <label>
                  Verwendungszweck enthält
                  <input value={form.purposeContains} onChange={(e) => set({ purposeContains: e.target.value })} placeholder="z. B. REWE" />
                </label>
                <label>
                  IBAN ist
                  <input value={form.ibanEquals} onChange={(e) => set({ ibanEquals: e.target.value })} />
                </label>
                <label>
                  Buchungsart ist
                  <input value={form.bookingTypeEquals} onChange={(e) => set({ bookingTypeEquals: e.target.value })} placeholder="z. B. Lastschrift" />
                </label>
                <div className="form-row">
                  <label>
                    Betrag von (€)
                    <input value={form.amountMin} onChange={(e) => set({ amountMin: e.target.value })} placeholder="-50,00" />
                  </label>
                  <label>
                    Betrag bis (€)
                    <input value={form.amountMax} onChange={(e) => set({ amountMax: e.target.value })} placeholder="-10,00" />
                  </label>
                </div>
              </fieldset>
              <div className="form-row">
                <label>
                  Priorität (kleiner = zuerst)
                  <input type="number" value={form.priority} onChange={(e) => set({ priority: e.target.value })} />
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} />
                  Aktiv
                </label>
              </div>
            </>
          )}
        </div>

        {(mode === "rule" || saveAsRule) && (
          <div className="match-preview">
            {!previewable && <p className="hint">Ziel-Empfänger und mindestens eine Bedingung eingeben, um die Vorschau zu sehen.</p>}
            {previewable && preview && (
              <>
                <p>
                  <strong>{preview.affectedCount}</strong> bestehende Buchungen betroffen
                  {preview.manualCount > 0 && <>, davon <strong>{preview.manualCount}</strong> manuell gesetzt</>}
                  {previewLoading && <span className="hint"> … aktualisiere</span>}
                </p>
                {preview.manualCount > 0 && (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={overrideManual} onChange={(e) => setOverrideManual(e.target.checked)} />
                    Manuell gesetzte Empfänger überschreiben
                  </label>
                )}
                {preview.sample.length > 0 && (
                  <table>
                    <thead>
                      <tr><th>Datum</th><th>Empfänger (roh)</th><th>Zweck</th><th>Betrag</th><th>Bisher</th></tr>
                    </thead>
                    <tbody>
                      {preview.sample.map((t) => (
                        <tr key={t.id}>
                          <td>{formatDate(t.bookingDay)}</td>
                          <td>{t.recipientRaw}</td>
                          <td className="truncate">{t.purpose}</td>
                          <td style={{ textAlign: "right" }}>{formatCents(t.amountCents)}</td>
                          <td>{t.recipientClean ?? <em className="hint">—</em>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {preview.affectedCount > preview.sample.length && (
                  <p className="hint">… und {preview.affectedCount - preview.sample.length} weitere</p>
                )}
              </>
            )}
          </div>
        )}

        {error && <p className="form-error">{error}</p>}

        <div className="form-actions">
          {mode === "rule" && (
            <>
              <button onClick={saveRule} disabled={busy || targetMissing || conditionMissing}>Speichern</button>
              <button onClick={saveAndApply} disabled={busy || targetMissing || conditionMissing || !preview}>
                Speichern + auf {preview?.affectedCount ?? 0} bestehende anwenden
              </button>
            </>
          )}
          {mode === "bulk" && (
            <button onClick={bulkRename} disabled={busy || targetMissing || conditionMissing || (saveAsRule && !preview)}>
              {saveAsRule
                ? `Regel speichern + ${preview?.affectedCount ?? 0} Buchungen umbenennen`
                : `${bulkTransactionIds.length} Buchungen umbenennen`}
            </button>
          )}
          <button onClick={onClose} disabled={busy}>Abbrechen</button>
        </div>
      </div>
    </div>
  );
}
