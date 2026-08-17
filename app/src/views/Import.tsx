import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { importCsvFile, getTransactions, listImportBatches, ImportSummary } from "../lib/api";
import { formatDate } from "../lib/format";
import { CategoryEditor } from "../components/CategoryEditor";

export function Import() {
  const [dragActive, setDragActive] = useState(false);
  const [lastSummary, setLastSummary] = useState<ImportSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [importErrors, setImportErrors] = useState<{ path: string; error: string }[]>([]);
  const queryClient = useQueryClient();

  useEffect(() => {
    const unlisten = getCurrentWindow().onDragDropEvent(async (event) => {
      if (event.payload.type === "over") {
        setDragActive(true);
      } else if (event.payload.type === "drop") {
        setDragActive(false);
        setImporting(true);
        const failures: { path: string; error: string }[] = [];
        try {
          for (const path of event.payload.paths) {
            if (!path.toLowerCase().endsWith(".csv")) continue;
            try {
              const summary = await importCsvFile(path);
              setLastSummary(summary);
            } catch (err) {
              failures.push({ path, error: String(err) });
            }
          }
          setImportErrors(failures);
          queryClient.invalidateQueries({ queryKey: ["transactions"] });
          queryClient.invalidateQueries({ queryKey: ["import-batches"] });
          queryClient.invalidateQueries({ queryKey: ["review-transactions"] });
        } finally {
          setImporting(false);
        }
      } else {
        setDragActive(false);
      }
    });
    return () => { unlisten.then((f) => f()); };
  }, [queryClient]);

  const { data: reviewItems } = useQuery({
    queryKey: ["review-transactions"],
    queryFn: () => getTransactions({ needsReview: true, fromDate: "2000-01-01", toDate: "9999-12-31" }),
  });

  const { data: batches } = useQuery({
    queryKey: ["import-batches"],
    queryFn: listImportBatches,
  });

  return (
    <div>
      <h2>Import</h2>
      <div
        style={{
          border: `2px dashed ${dragActive ? "#5b8def" : "#2a2d34"}`,
          borderRadius: 10,
          padding: "3rem",
          textAlign: "center",
          marginBottom: "1.5rem",
        }}
      >
        {importing ? "Importiere..." : "Kontoauszug-CSV hierher ziehen"}
      </div>

      {lastSummary && (
        <div style={{ marginBottom: "1.5rem" }}>
          Zeilen: {lastSummary.rowCount}, neu: {lastSummary.newCount}, Duplikate: {lastSummary.duplicateCount},
          Review nötig: {lastSummary.needsReviewCount}, übersprungen: {lastSummary.skipped.length}
          {lastSummary.skipped.length > 0 && (
            <ul>
              {lastSummary.skipped.map((s, i) => (
                <li key={i}>Zeile {s.line}: {s.reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {importErrors.length > 0 && (
        <div style={{ marginBottom: "1.5rem", color: "#e05555" }}>
          Fehler beim Import ({importErrors.length}):
          <ul>
            {importErrors.map((e, i) => (
              <li key={i}>{e.path}: {e.error}</li>
            ))}
          </ul>
        </div>
      )}

      {reviewItems && reviewItems.length > 0 && (
        <div style={{ marginBottom: "1.5rem" }}>
          <h3>Review nötig ({reviewItems.length})</h3>
          {reviewItems.map((t) => (
            <div key={t.id} style={{ marginBottom: "0.75rem", borderBottom: "1px solid #2a2d34", paddingBottom: "0.5rem" }}>
              <div>{formatDate(t.bookingDay)} — {t.recipientRaw} — {(t.amountCents / 100).toFixed(2)} €
                {t.categorySource === "fuzzy" && <em> (Vorschlag: {t.recipientClean})</em>}
              </div>
              <CategoryEditor
                tx={t}
                onSaved={() => queryClient.invalidateQueries({ queryKey: ["review-transactions"] })}
              />
            </div>
          ))}
        </div>
      )}

      <h3>Import-Historie</h3>
      <table>
        <thead><tr><th>Datei</th><th>Zeitpunkt</th><th>Neu</th><th>Duplikate</th><th>Review</th></tr></thead>
        <tbody>
          {(batches ?? []).map((b) => (
            <tr key={b.id}>
              <td>{b.filename}</td>
              <td>{formatDate(b.importedAt)}</td>
              <td>{b.newCount}</td>
              <td>{b.duplicateCount}</td>
              <td>{b.needsReviewCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
