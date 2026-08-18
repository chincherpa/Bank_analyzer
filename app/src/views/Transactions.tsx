import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { getTransactions, updateTransactionNote, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { CategoryEditor } from "../components/CategoryEditor";

function NoteCell({ tx }: { tx: Transaction }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(tx.note ?? "");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (value === (tx.note ?? "")) return;
    setSaving(true);
    try {
      await updateTransactionNote(tx.id, value || null);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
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
      placeholder="Bemerkung..."
      className="note-input"
    />
  );
}

export function Transactions() {
  const { fromDate, toDate } = useTimeframeStore();
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get("recipient") ?? "");
  const [noteSearch, setNoteSearch] = useState("");
  const [category0, setCategory0] = useState("");
  const [category1, setCategory1] = useState("");
  const [category2, setCategory2] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["transactions", fromDate, toDate, search, noteSearch, category0, category1, category2],
    queryFn: () =>
      getTransactions({
        fromDate,
        toDate,
        recipientSearch: search || undefined,
        noteSearch: noteSearch || undefined,
        category0: category0 || undefined,
        category1: category1 || undefined,
        category2: category2 || undefined,
      }),
  });

  const { data: allData } = useQuery({
    queryKey: ["all-transactions-for-categories"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31" }),
  });

  const categories0 = useMemo(
    () => Array.from(new Set((allData ?? []).map((t) => t.category0).filter(Boolean))).sort() as string[],
    [allData]
  );

  const categories1 = useMemo(
    () =>
      Array.from(
        new Set(
          (allData ?? [])
            .filter((t) => !category0 || t.category0 === category0)
            .map((t) => t.category1)
            .filter(Boolean)
        )
      ).sort() as string[],
    [allData, category0]
  );

  const categories2 = useMemo(
    () =>
      Array.from(
        new Set(
          (allData ?? [])
            .filter((t) => (!category0 || t.category0 === category0) && (!category1 || t.category1 === category1))
            .map((t) => t.category2)
            .filter(Boolean)
        )
      ).sort() as string[],
    [allData, category0, category1]
  );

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
        <select
          value={category0}
          onChange={(e) => {
            setCategory0(e.target.value);
            setCategory1("");
            setCategory2("");
          }}
        >
          <option value="">Alle Kategorien</option>
          {categories0.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          value={category1}
          onChange={(e) => {
            setCategory1(e.target.value);
            setCategory2("");
          }}
        >
          <option value="">Alle Kategorien 1</option>
          {categories1.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select value={category2} onChange={(e) => setCategory2(e.target.value)}>
          <option value="">Alle Kategorien 2</option>
          {categories2.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <input placeholder="Bemerkung suchen..." value={noteSearch} onChange={(e) => setNoteSearch(e.target.value)} />
        <button onClick={exportCsv}>CSV exportieren</button>
      </div>
      {isLoading ? (
        <div>Lade...</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Datum</th><th>Empfänger</th><th>Kategorie</th><th>Betrag</th><th>Fix</th><th>Bemerkung</th><th></th>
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
                  <td><NoteCell tx={t} /></td>
                  <td><button onClick={() => setEditingId(editingId === t.id ? null : t.id)}>Bearbeiten</button></td>
                </tr>
                {editingId === t.id && (
                  <tr>
                    <td colSpan={7}>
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
