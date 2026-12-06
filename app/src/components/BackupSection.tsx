import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { createBackup, listBackups, BackupInfo } from "../lib/api";

const KIND_LABEL: Record<BackupInfo["kind"], string> = {
  manual: "Manuell",
  "pre-import": "Vor Import",
  "pre-migration": "Vor Update",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Backend timestamps are UTC ("YYYY-MM-DD HH:MM:SS"); show them in local time. */
function formatUtcTimestamp(utc: string): string {
  const d = new Date(utc.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? utc : d.toLocaleString("de-DE");
}

/**
 * Backups (plan C5): manual snapshot button plus a list of every backup next
 * to the database — manual ones, the automatic one taken before each CSV
 * import (newest 10 kept) and the one taken before a schema migration.
 */
export function BackupSection() {
  const queryClient = useQueryClient();
  const { data: backups, error } = useQuery({ queryKey: ["backups"], queryFn: listBackups });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function backupNow() {
    setBusy(true);
    setMessage(null);
    try {
      const path = await createBackup();
      setMessage(`Gesichert: ${path}`);
      await queryClient.invalidateQueries({ queryKey: ["backups"] });
    } catch (e) {
      setMessage(`Sicherung fehlgeschlagen: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section style={{ marginTop: "2rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
        <h3 style={{ margin: 0 }}>Backups</h3>
        <button onClick={backupNow} disabled={busy}>{busy ? "Sichere..." : "Jetzt sichern"}</button>
      </div>
      <p className="hint">Vor jedem Import wird automatisch gesichert (die letzten 10 bleiben erhalten).</p>
      {message && <p className="hint">{message}</p>}
      {error && <p style={{ color: "#e05555" }}>Backups konnten nicht gelesen werden: {String(error)}</p>}
      {backups && backups.length === 0 && <p className="hint">Noch keine Backups vorhanden.</p>}
      {backups && backups.length > 0 && (
        <table>
          <thead><tr><th>Zeitpunkt</th><th>Art</th><th>Größe</th><th /></tr></thead>
          <tbody>
            {backups.map((b) => (
              <tr key={b.path}>
                <td>{formatUtcTimestamp(b.createdAt)}</td>
                <td>{KIND_LABEL[b.kind] ?? b.kind}</td>
                <td>{formatBytes(b.bytes)}</td>
                <td>
                  <button className="link-button" onClick={() => revealItemInDir(b.path)}>Im Ordner zeigen</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
