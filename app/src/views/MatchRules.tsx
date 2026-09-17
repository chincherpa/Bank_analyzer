import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MatchRule, applyMatchRule, deleteMatchRule, listMatchRules, upsertMatchRule } from "../lib/api";
import { describeConditions, emptyForm, ruleFromForm } from "../lib/matchRule";
import { MatchRuleEditor } from "../components/MatchRuleEditor";

const AFFECTED_QUERIES = ["transactions", "recipient-counts", "dashboard-stats", "fixed-transactions"];

export function MatchRules() {
  const queryClient = useQueryClient();
  const { data: rules, isLoading } = useQuery({ queryKey: ["match-rules"], queryFn: listMatchRules });
  const [editing, setEditing] = useState<MatchRule | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["match-rules"] });

  async function toggleActive(rule: MatchRule) {
    await upsertMatchRule({ ...rule, active: !rule.active });
    refresh();
  }

  async function remove(rule: MatchRule) {
    if (!confirm(`Regel „${rule.name}“ löschen? Bereits umbenannte Buchungen bleiben unverändert.`)) return;
    await deleteMatchRule(rule.id);
    refresh();
  }

  async function applyExisting(rule: MatchRule) {
    const override = confirm(
      `Regel „${rule.name}“ auf bestehende Buchungen anwenden?\n\nOK = auch manuell gesetzte Empfänger überschreiben\nAbbrechen = manuell gesetzte behalten`
    );
    try {
      const changed = await applyMatchRule(rule.id, override);
      setMessage(`${changed} Buchungen auf „${rule.recipientClean}“ gesetzt.`);
      await Promise.all(AFFECTED_QUERIES.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    } catch (e) {
      setMessage(String(e));
    }
  }

  /** Swaps priorities with the neighbour so the list order changes by one step. */
  async function move(index: number, direction: -1 | 1) {
    if (!rules) return;
    const other = index + direction;
    if (other < 0 || other >= rules.length) return;
    const a = rules[index];
    const b = rules[other];
    // Equal priorities would not reorder — nudge so the moved rule lands strictly on the other side.
    const aPriority = a.priority === b.priority ? b.priority + direction : b.priority;
    await upsertMatchRule({ ...a, priority: aPriority });
    await upsertMatchRule({ ...b, priority: a.priority });
    refresh();
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
        <p className="hint" style={{ margin: 0 }}>
          Regeln setzen den Empfänger anhand von Rohdaten (z. B. Verwendungszweck) — vor Alias und Fuzzy-Matching. Erste passende Regel gewinnt.
        </p>
        <button onClick={() => setEditing(ruleFromForm(emptyForm()))}>Neue Regel</button>
      </div>
      {message && <p className="hint">{message}</p>}
      {isLoading && <div>Lade...</div>}
      {rules && rules.length === 0 && <p className="hint">Noch keine Regeln. Tipp: in „Transaktionen“ filtern und „Gefilterte umbenennen…“ nutzen.</p>}
      {rules && rules.length > 0 && (
        <table>
          <thead>
            <tr><th>Prio</th><th>Name</th><th>Bedingungen</th><th>→ Empfänger</th><th>Aktiv</th><th></th></tr>
          </thead>
          <tbody>
            {rules.map((r, i) => (
              <tr key={r.id} style={{ opacity: r.active ? 1 : 0.5 }}>
                <td style={{ whiteSpace: "nowrap" }}>
                  {r.priority}{" "}
                  <button className="link-button" onClick={() => move(i, -1)} disabled={i === 0} title="Höher">▲</button>
                  <button className="link-button" onClick={() => move(i, 1)} disabled={i === rules.length - 1} title="Tiefer">▼</button>
                </td>
                <td>{r.name}</td>
                <td className="hint">{describeConditions(r)}</td>
                <td><strong>{r.recipientClean}</strong></td>
                <td><input type="checkbox" checked={r.active} onChange={() => toggleActive(r)} /></td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button onClick={() => setEditing(r)}>Bearbeiten</button>{" "}
                  <button onClick={() => applyExisting(r)} disabled={!r.active}>Anwenden</button>{" "}
                  <button onClick={() => remove(r)}>Löschen</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && <MatchRuleEditor initial={editing} mode="rule" onClose={() => setEditing(null)} />}
    </div>
  );
}
