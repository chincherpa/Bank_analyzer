import { Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";

const DETAIL_FIELDS: { label: string; get: (t: Transaction) => string }[] = [
  { label: "ID", get: (t) => String(t.id) },
  { label: "Konto", get: (t) => t.accountNumber },
  { label: "Buchungsdatum", get: (t) => formatDate(t.bookingDay) },
  { label: "Buchungszeitpunkt", get: (t) => t.bookingDatetime },
  { label: "Wertstellung", get: (t) => t.valueDate ?? "" },
  { label: "Betrag", get: (t) => formatCents(t.amountCents) },
  { label: "Richtung", get: (t) => t.direction },
  { label: "Buchungsschlüssel", get: (t) => t.bookingKey ?? "" },
  { label: "Buchungsart", get: (t) => t.bookingType ?? "" },
  { label: "Empfänger (roh)", get: (t) => t.recipientRaw },
  { label: "Empfänger (bereinigt)", get: (t) => t.recipientClean ?? "" },
  { label: "IBAN", get: (t) => t.recipientIban ?? "" },
  { label: "BIC", get: (t) => t.recipientBic ?? "" },
  { label: "Gläubiger-ID", get: (t) => t.creditorId ?? "" },
  { label: "Mandatsreferenz", get: (t) => t.mandateRef ?? "" },
  { label: "Mandatsdatum", get: (t) => t.mandateDate ?? "" },
  { label: "Verwendungszweck", get: (t) => t.purpose },
  { label: "Kategorie", get: (t) => [t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—" },
  { label: "Fix", get: (t) => (t.isFixed ? "ja" : "nein") },
  { label: "Flow-Typ", get: (t) => t.flowType ?? "" },
  { label: "Kategoriequelle", get: (t) => t.categorySource ?? "" },
  { label: "Bemerkung", get: (t) => t.note ?? "" },
  { label: "Quelldatei", get: (t) => t.sourceFile },
  { label: "Importiert am", get: (t) => t.importedAt },
  { label: "Dedup-Hash", get: (t) => t.dedupHash },
];

export function TransactionDetailModal({ tx, onClose }: { tx: Transaction; onClose: () => void }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
          <h3>Transaktionsdetails</h3>
          <button onClick={onClose}>Schließen</button>
        </div>
        <table>
          <tbody>
            {DETAIL_FIELDS.map((field) => (
              <tr key={field.label}>
                <td><strong>{field.label}</strong></td>
                <td>{field.get(tx)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
