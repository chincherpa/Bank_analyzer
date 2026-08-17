import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCategoryRules, upsertCategoryRule, CategoryRule } from "../lib/api";

export function CategoryManagement() {
  const { data } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const [editing, setEditing] = useState<CategoryRule | null>(null);
  const queryClient = useQueryClient();

  async function save() {
    if (!editing) return;
    await upsertCategoryRule(editing);
    setEditing(null);
    queryClient.invalidateQueries({ queryKey: ["category-rules"] });
  }

  return (
    <div>
      <h2>Kategorie-Verwaltung</h2>
      <table>
        <thead>
          <tr><th>Empfänger</th><th>Kat. 0</th><th>Kat. 1</th><th>Kat. 2</th><th>Fix</th><th></th></tr>
        </thead>
        <tbody>
          {(data ?? []).map((r) => (
            <tr key={r.id}>
              {editing?.id === r.id ? (
                <>
                  <td>{r.recipientClean}</td>
                  <td><input value={editing.category0} onChange={(e) => setEditing({ ...editing, category0: e.target.value })} /></td>
                  <td><input value={editing.category1 ?? ""} onChange={(e) => setEditing({ ...editing, category1: e.target.value })} /></td>
                  <td><input value={editing.category2 ?? ""} onChange={(e) => setEditing({ ...editing, category2: e.target.value })} /></td>
                  <td><input type="checkbox" checked={editing.isFixed} onChange={(e) => setEditing({ ...editing, isFixed: e.target.checked })} /></td>
                  <td><button onClick={save}>Speichern</button> <button onClick={() => setEditing(null)}>Abbrechen</button></td>
                </>
              ) : (
                <>
                  <td>{r.recipientClean}</td>
                  <td>{r.category0}</td>
                  <td>{r.category1}</td>
                  <td>{r.category2}</td>
                  <td>{r.isFixed ? "ja" : "nein"}</td>
                  <td><button onClick={() => setEditing(r)}>Bearbeiten</button></td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
