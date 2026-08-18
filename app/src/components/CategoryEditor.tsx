import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCategoryRules, updateTransactionCategory, Transaction } from "../lib/api";

export function CategoryEditor({ tx, onSaved }: { tx: Transaction; onSaved: () => void }) {
  const { data: rules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const queryClient = useQueryClient();
  const [recipientClean, setRecipientClean] = useState(tx.recipientClean ?? tx.recipientRaw);
  const [category0, setCategory0] = useState(tx.category0 ?? "");
  const [category1, setCategory1] = useState(tx.category1 ?? "");
  const [category2, setCategory2] = useState(tx.category2 ?? "");
  const [isFixed, setIsFixed] = useState(tx.isFixed);
  const [updateRule, setUpdateRule] = useState(true);
  const [saving, setSaving] = useState(false);

  const category0Options = Array.from(new Set((rules ?? []).map((r) => r.category0))).sort();

  async function save() {
    setSaving(true);
    try {
      await updateTransactionCategory({
        transactionId: tx.id,
        recipientClean,
        category0,
        category1: category1 || null,
        category2: category2 || null,
        isFixed,
        flowType: tx.flowType,
        updateRule,
      });
      queryClient.invalidateQueries({ queryKey: ["category-rules"] });
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
      <input value={recipientClean} onChange={(e) => setRecipientClean(e.target.value)} placeholder="Empfänger" list="recipient-options" />
      <input value={category0} onChange={(e) => setCategory0(e.target.value)} placeholder="Kategorie 0" list="cat0-options" />
      <datalist id="cat0-options">
        {category0Options.map((c) => <option key={c} value={c} />)}
      </datalist>
      <input value={category1} onChange={(e) => setCategory1(e.target.value)} placeholder="Kategorie 1" />
      <input value={category2} onChange={(e) => setCategory2(e.target.value)} placeholder="Kategorie 2" />
      <label>
        <input type="checkbox" checked={isFixed} onChange={(e) => setIsFixed(e.target.checked)} /> Fix
      </label>
      <label>
        <input type="checkbox" checked={updateRule} onChange={(e) => setUpdateRule(e.target.checked)} /> Regel merken
      </label>
      <button disabled={saving || !category0} onClick={save}>Speichern</button>
    </div>
  );
}
