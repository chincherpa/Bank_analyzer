import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  importCsvFile,
  previewCsvImport,
  listImportBatches,
  getCategoryRules,
  upsertCategoryRule,
  upsertRecipientAlias,
  ImportSummary,
  PreviewRow,
} from "../lib/api";
import { formatDate } from "../lib/format";
import { BackupSection } from "../components/BackupSection";

interface PreviewBatch {
  path: string;
  filename: string;
  rows: PreviewRow[];
}

function PreviewRowEditor({
  row,
  onSaved,
}: {
  row: PreviewRow;
  onSaved: (patch: { recipientClean: string; category0: string; category1: string | null; category2: string | null }) => void;
}) {
  const { data: rules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const queryClient = useQueryClient();
  const [recipientClean, setRecipientClean] = useState(row.recipientClean ?? row.recipientRaw);
  const [category0, setCategory0] = useState(row.category0 ?? "");
  const [category1, setCategory1] = useState(row.category1 ?? "");
  const [category2, setCategory2] = useState(row.category2 ?? "");
  const [isFixed, setIsFixed] = useState(row.isFixed);
  const [saving, setSaving] = useState(false);

  const recipientOptions = Array.from(new Set((rules ?? []).map((r) => r.recipientClean))).sort();
  const category0Options = Array.from(new Set((rules ?? []).map((r) => r.category0))).sort();

  async function save() {
    setSaving(true);
    try {
      const cleanedRecipient = recipientClean.trim();
      // Upserts the rule only — this row isn't in the DB yet, "Importieren" inserts
      // it afterwards and resolves the category fresh from category_rules.
      await upsertCategoryRule({
        id: 0,
        recipientClean: cleanedRecipient,
        category0,
        category1: category1 || null,
        category2: category2 || null,
        isFixed,
        flowType: row.flowType,
      });
      await upsertRecipientAlias(row.recipientRaw, cleanedRecipient);
      queryClient.invalidateQueries({ queryKey: ["category-rules"] });
      onSaved({ recipientClean: cleanedRecipient, category0, category1: category1 || null, category2: category2 || null });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
      <input value={recipientClean} onChange={(e) => setRecipientClean(e.target.value)} placeholder="Empfänger" list="recipient-options" />
      <datalist id="recipient-options">
        {recipientOptions.map((r) => <option key={r} value={r} />)}
      </datalist>
      <input value={category0} onChange={(e) => setCategory0(e.target.value)} placeholder="Kategorie 0" list="cat0-options" />
      <datalist id="cat0-options">
        {category0Options.map((c) => <option key={c} value={c} />)}
      </datalist>
      <input value={category1} onChange={(e) => setCategory1(e.target.value)} placeholder="Kategorie 1" />
      <input value={category2} onChange={(e) => setCategory2(e.target.value)} placeholder="Kategorie 2" />
      <label>
        <input type="checkbox" checked={isFixed} onChange={(e) => setIsFixed(e.target.checked)} /> Fix
      </label>
      <button disabled={saving || !recipientClean.trim() || !category0.trim()} onClick={save}>Speichern</button>
    </div>
  );
}

export function Import() {
  const [dragActive, setDragActive] = useState(false);
  const [previewBatches, setPreviewBatches] = useState<PreviewBatch[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [lastSummary, setLastSummary] = useState<ImportSummary | null>(null);
  const [importErrors, setImportErrors] = useState<{ path: string; error: string }[]>([]);
  const queryClient = useQueryClient();

  useEffect(() => {
    const unlisten = getCurrentWindow().onDragDropEvent(async (event) => {
      if (event.payload.type === "over") {
        setDragActive(true);
      } else if (event.payload.type === "drop") {
        setDragActive(false);
        const csvPaths = event.payload.paths.filter((p) => p.toLowerCase().endsWith(".csv"));
        if (csvPaths.length === 0) return;
        setPreviewLoading(true);
        const failures: { path: string; error: string }[] = [];
        const batches: PreviewBatch[] = [];
        try {
          for (const path of csvPaths) {
            try {
              const rows = await previewCsvImport(path);
              const filename = path.split(/[\\/]/).pop() ?? path;
              batches.push({ path, filename, rows });
            } catch (err) {
              failures.push({ path, error: String(err) });
            }
          }
          setPreviewBatches(batches);
          setImportErrors(failures);
          setLastSummary(null);
        } finally {
          setPreviewLoading(false);
        }
      } else {
        setDragActive(false);
      }
    });
    return () => { unlisten.then((f) => f()); };
  }, []);

  const { data: batches } = useQuery({
    queryKey: ["import-batches"],
    queryFn: listImportBatches,
  });

  function applyRowEdit(recipientRaw: string, patch: { recipientClean: string; category0: string; category1: string | null; category2: string | null }) {
    setPreviewBatches((prev) =>
      prev.map((b) => ({
        ...b,
        rows: b.rows.map((r) =>
          r.recipientRaw === recipientRaw
            ? { ...r, recipientClean: patch.recipientClean, category0: patch.category0, category1: patch.category1, category2: patch.category2, categorySource: "manual" }
            : r,
        ),
      })),
    );
  }

  async function handleImport() {
    setImporting(true);
    const failures: { path: string; error: string }[] = [];
    const aggregate: ImportSummary = { batchId: 0, rowCount: 0, newCount: 0, duplicateCount: 0, needsReviewCount: 0, skipped: [] };
    try {
      for (const batch of previewBatches) {
        try {
          const summary = await importCsvFile(batch.path);
          aggregate.batchId = summary.batchId;
          aggregate.rowCount += summary.rowCount;
          aggregate.newCount += summary.newCount;
          aggregate.duplicateCount += summary.duplicateCount;
          aggregate.needsReviewCount += summary.needsReviewCount;
          aggregate.skipped.push(...summary.skipped);
        } catch (err) {
          failures.push({ path: batch.path, error: String(err) });
        }
      }
      setLastSummary(aggregate);
      setImportErrors(failures);
      setPreviewBatches([]);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["backups"] });
    } finally {
      setImporting(false);
    }
  }

  const previewRowCount = previewBatches.reduce((sum, b) => sum + b.rows.length, 0);

  let boxText = "Kontoauszug-CSV hierher ziehen";
  if (previewLoading) boxText = "Lese CSV...";
  else if (importing) boxText = "Importiere...";
  else if (previewRowCount > 0) boxText = `${previewRowCount} neue Zeile(n) bereit zum Import`;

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
        {boxText}
      </div>

      {previewRowCount > 0 && (
        <div style={{ marginBottom: "1.5rem" }}>
          <h3>Vorschau</h3>
          {previewBatches.map((batch) => (
            <div key={batch.path} style={{ marginBottom: "1rem" }}>
              {previewBatches.length > 1 && <strong>{batch.filename}</strong>}
              {batch.rows.map((row, i) => (
                <div key={i} style={{ marginBottom: "0.75rem", borderBottom: "1px solid #2a2d34", paddingBottom: "0.5rem" }}>
                  <div>{formatDate(row.bookingDay)} — {row.recipientRaw} — {(row.amountCents / 100).toFixed(2)} €
                    {row.categorySource === "fuzzy" && <em> (Vorschlag: {row.recipientClean})</em>}
                    {row.categorySource === "manual" && <em> (angepasst)</em>}
                    {row.categorySource === "match_rule" && <em> (Regel: {row.recipientClean})</em>}
                  </div>
                  <PreviewRowEditor row={row} onSaved={(patch) => applyRowEdit(row.recipientRaw, patch)} />
                </div>
              ))}
            </div>
          ))}
          <button onClick={handleImport} disabled={importing}>IMPORTIEREN</button>
        </div>
      )}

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

      <BackupSection />
    </div>
  );
}
