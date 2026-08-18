import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getTransactions, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { CategoryEditor } from "../components/CategoryEditor";

export function Transactions() {
  const { fromDate, toDate } = useTimeframeStore();
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["transactions", fromDate, toDate, search],
    queryFn: () => getTransactions({ fromDate, toDate, recipientSearch: search || undefined }),
  });

  function csvField(value: string): string {
    if (/[;"\n]/.test(value)) {
      return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
  }

  function exportCsv() {
    if (!data) return;
    const header = "Datum;Empfänger;Kategorie;Betrag\n";
    const rows = data.map((t: Transaction) =>
      [
        csvField(t.bookingDay),
        csvField(t.recipientClean ?? t.recipientRaw),
        csvField(t.category0 ?? ""),
        csvField((t.amountCents / 100).toFixed(2)),
      ].join(";")
    );
    const blob = new Blob([header + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "transaktionen.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <TimeframePicker />
      <div style={{ display: "flex", gap: "1rem", marginBottom: "1rem" }}>
        <input placeholder="Empfänger suchen..." value={search} onChange={(e) => setSearch(e.target.value)} />
        <button onClick={exportCsv}>CSV exportieren</button>
      </div>
      {isLoading ? (
        <div>Lade...</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Datum</th><th>Empfänger</th><th>Kategorie</th><th>Betrag</th><th>Fix</th><th></th>
            </tr>
          </thead>
          <tbody>
            {(data ?? []).map((t) => (
              <Fragment key={t.id}>
                <tr>
                  <td>{formatDate(t.bookingDay)}</td>
                  <td>{t.recipientClean ?? t.recipientRaw}</td>
                  <td>{[t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—"}</td>
                  <td>{formatCents(t.amountCents)}</td>
                  <td>{t.isFixed ? "ja" : "nein"}</td>
                  <td><button onClick={() => setEditingId(editingId === t.id ? null : t.id)}>Bearbeiten</button></td>
                </tr>
                {editingId === t.id && (
                  <tr>
                    <td colSpan={6}>
                      <CategoryEditor
                        tx={t}
                        onSaved={() => {
                          setEditingId(null);
                          queryClient.invalidateQueries({ queryKey: ["transactions"] });
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
