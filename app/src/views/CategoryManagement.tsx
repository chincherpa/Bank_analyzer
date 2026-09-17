import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCategoryRules, upsertCategoryRule, deleteCategoryRule, getRecipientTransactionCounts, CategoryRule } from "../lib/api";
import { MatchRules } from "./MatchRules";

type CategoryTab = "rules" | "match";

export function CategoryManagement() {
  const [tab, setTab] = useState<CategoryTab>("rules");

  return (
    <div>
      <h2>Kategorie-Verwaltung</h2>
      <div className="sub-tab-nav">
        <button className={tab === "rules" ? "sub-tab-active" : undefined} onClick={() => setTab("rules")}>Kategorien</button>
        <button className={tab === "match" ? "sub-tab-active" : undefined} onClick={() => setTab("match")}>Match-Regeln</button>
      </div>
      {tab === "rules" ? <CategoryRulesTable /> : <MatchRules />}
    </div>
  );
}

function CategoryRulesTable() {
  const { data } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const { data: counts } = useQuery({ queryKey: ["recipient-counts"], queryFn: getRecipientTransactionCounts });
  const [editing, setEditing] = useState<CategoryRule | null>(null);
  const [recipientFilter, setRecipientFilter] = useState("");
  const [cat0Filter, setCat0Filter] = useState("");
  const [cat1Filter, setCat1Filter] = useState("");
  const [cat2Filter, setCat2Filter] = useState("");
  const queryClient = useQueryClient();

  async function save() {
    if (!editing) return;
    await upsertCategoryRule(editing);
    setEditing(null);
    queryClient.invalidateQueries({ queryKey: ["category-rules"] });
  }

  async function remove(rule: CategoryRule) {
    if (!confirm(`Kategorie für "${rule.recipientClean}" löschen?`)) return;
    await deleteCategoryRule(rule.id);
    queryClient.invalidateQueries({ queryKey: ["category-rules"] });
  }

  const cat0Options = Array.from(new Set((data ?? []).map((r) => r.category0).filter(Boolean))).sort();
  const cat1Options = Array.from(new Set((data ?? []).map((r) => r.category1).filter(Boolean))).sort() as string[];
  const cat2Options = Array.from(new Set((data ?? []).map((r) => r.category2).filter(Boolean))).sort() as string[];

  const filtered = (data ?? []).filter((r) => {
    if (recipientFilter && !r.recipientClean.toLowerCase().includes(recipientFilter.toLowerCase())) return false;
    if (cat0Filter && r.category0 !== cat0Filter) return false;
    if (cat1Filter && r.category1 !== cat1Filter) return false;
    if (cat2Filter && r.category2 !== cat2Filter) return false;
    return true;
  });

  return (
    <div>
      <table>
        <thead>
          <tr><th>Empfänger</th><th>Kat. 0</th><th>Kat. 1</th><th>Kat. 2</th><th>Fix</th><th></th></tr>
          <tr>
            <th>
              <input
                value={recipientFilter}
                onChange={(e) => setRecipientFilter(e.target.value)}
                placeholder="Filter…"
                style={{ width: "100%" }}
              />
            </th>
            <th>
              <select value={cat0Filter} onChange={(e) => setCat0Filter(e.target.value)}>
                <option value="">Alle</option>
                {cat0Options.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </th>
            <th>
              <select value={cat1Filter} onChange={(e) => setCat1Filter(e.target.value)}>
                <option value="">Alle</option>
                {cat1Options.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </th>
            <th>
              <select value={cat2Filter} onChange={(e) => setCat2Filter(e.target.value)}>
                <option value="">Alle</option>
                {cat2Options.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </th>
            <th></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {filtered.map((r) => (
            <tr key={r.id}>
              {editing?.id === r.id ? (
                <>
                  <td>({counts?.[r.recipientClean] ?? 0}) {r.recipientClean}</td>
                  <td><input value={editing.category0} onChange={(e) => setEditing({ ...editing, category0: e.target.value })} /></td>
                  <td><input value={editing.category1 ?? ""} onChange={(e) => setEditing({ ...editing, category1: e.target.value })} /></td>
                  <td><input value={editing.category2 ?? ""} onChange={(e) => setEditing({ ...editing, category2: e.target.value })} /></td>
                  <td><input type="checkbox" checked={editing.isFixed} onChange={(e) => setEditing({ ...editing, isFixed: e.target.checked })} /></td>
                  <td><button onClick={save}>Speichern</button> <button onClick={() => setEditing(null)}>Abbrechen</button></td>
                </>
              ) : (
                <>
                  <td>({counts?.[r.recipientClean] ?? 0}) {r.recipientClean}</td>
                  <td>{r.category0}</td>
                  <td>{r.category1}</td>
                  <td>{r.category2}</td>
                  <td>{r.isFixed ? "ja" : "nein"}</td>
                  <td><button onClick={() => setEditing(r)}>Bearbeiten</button> <button onClick={() => remove(r)}>Löschen</button></td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
