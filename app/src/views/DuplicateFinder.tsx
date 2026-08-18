import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteTransaction, findDuplicateGroups, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";

const COMPARE_FIELDS: { label: string; get: (t: Transaction) => string }[] = [
  { label: "Datum", get: (t) => formatDate(t.bookingDay) },
  { label: "Zeitpunkt", get: (t) => t.bookingDatetime },
  { label: "Empfänger", get: (t) => t.recipientClean ?? t.recipientRaw },
  { label: "Betrag", get: (t) => formatCents(t.amountCents) },
  { label: "Verwendungszweck", get: (t) => t.purpose },
  { label: "Kategorie", get: (t) => [t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—" },
  { label: "Bemerkung", get: (t) => t.note ?? "" },
  { label: "Quelldatei", get: (t) => t.sourceFile },
];

function CompareModal({
  group,
  onClose,
  onDeleted,
}: {
  group: Transaction[];
  onClose: () => void;
  onDeleted: (id: number) => void;
}) {
  async function handleDelete(id: number) {
    if (!confirm("Diese Transaktion wirklich löschen?")) return;
    await deleteTransaction(id);
    onDeleted(id);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
          <h3>Vergleich</h3>
          <button onClick={onClose}>Schließen</button>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th></th>
                {group.map((t) => (
                  <th key={t.id}>#{t.id}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARE_FIELDS.map((field) => {
                const values = group.map((t) => field.get(t));
                const differs = new Set(values).size > 1;
                return (
                  <tr key={field.label}>
                    <td><strong>{field.label}</strong></td>
                    {values.map((v, i) => (
                      <td key={group[i].id} className={differs ? "diff-cell" : undefined}>
                        {v}
                      </td>
                    ))}
                  </tr>
                );
              })}
              <tr>
                <td><strong>Aktion</strong></td>
                {group.map((t) => (
                  <td key={t.id}>
                    <button onClick={() => handleDelete(t.id)}>Löschen</button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function DuplicateFinder() {
  const [matchDatetime, setMatchDatetime] = useState(true);
  const [matchAmount, setMatchAmount] = useState(true);
  const [matchPurpose, setMatchPurpose] = useState(true);
  const [compareGroup, setCompareGroup] = useState<Transaction[] | null>(null);
  const queryClient = useQueryClient();

  const noCriteria = !matchDatetime && !matchAmount && !matchPurpose;

  const { data, isLoading } = useQuery({
    queryKey: ["duplicate-groups", matchDatetime, matchAmount, matchPurpose],
    queryFn: () => findDuplicateGroups({ matchDatetime, matchAmount, matchPurpose }),
    enabled: !noCriteria,
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["duplicate-groups"] });
  }

  async function handleDelete(id: number) {
    if (!confirm("Diese Transaktion wirklich löschen?")) return;
    await deleteTransaction(id);
    refresh();
  }

  function handleDeletedInModal(id: number) {
    setCompareGroup((g) => (g ? g.filter((t) => t.id !== id) : g));
    refresh();
  }

  return (
    <div>
      <h2>Duplikate finden</h2>
      <div style={{ display: "flex", gap: "1.5rem", marginBottom: "1rem" }}>
        <label>
          <input type="checkbox" checked={matchDatetime} onChange={(e) => setMatchDatetime(e.target.checked)} />
          {" "}Datum/Zeitpunkt
        </label>
        <label>
          <input type="checkbox" checked={matchAmount} onChange={(e) => setMatchAmount(e.target.checked)} />
          {" "}Betrag
        </label>
        <label>
          <input type="checkbox" checked={matchPurpose} onChange={(e) => setMatchPurpose(e.target.checked)} />
          {" "}Verwendungszweck
        </label>
      </div>

      {noCriteria && <div>Mindestens ein Kriterium auswählen.</div>}
      {!noCriteria && isLoading && <div>Lade...</div>}
      {!noCriteria && !isLoading && (data ?? []).length === 0 && <div>Keine Duplikate gefunden.</div>}

      {(data ?? []).map((group, idx) => (
        <div key={idx} style={{ marginBottom: "1.5rem" }}>
          <table>
            <thead>
              <tr>
                <th>Datum</th><th>Empfänger</th><th>Betrag</th><th>Verwendungszweck</th><th>Bemerkung</th><th></th>
              </tr>
            </thead>
            <tbody>
              {group.transactions.map((t) => (
                <tr key={t.id}>
                  <td>{formatDate(t.bookingDay)}</td>
                  <td>{t.recipientClean ?? t.recipientRaw}</td>
                  <td>{formatCents(t.amountCents)}</td>
                  <td>{t.purpose}</td>
                  <td>{t.note ?? ""}</td>
                  <td style={{ display: "flex", gap: "0.5rem" }}>
                    <button onClick={() => setCompareGroup(group.transactions)}>Vergleichen</button>
                    <button onClick={() => handleDelete(t.id)}>Löschen</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {compareGroup && (
        <CompareModal
          group={compareGroup}
          onClose={() => setCompareGroup(null)}
          onDeleted={handleDeletedInModal}
        />
      )}
    </div>
  );
}
