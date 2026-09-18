import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, Link } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { getRecipientStats, getTransactions, getCategoryRules, upsertCategoryRule, CategoryRule } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { priceHistory } from "../lib/fixedCosts";

function emptyRule(recipientClean: string): CategoryRule {
  return {
    id: 0,
    recipientClean,
    category0: "",
    category1: null,
    category2: null,
    isFixed: false,
    flowType: null,
  };
}

export function RecipientProfile() {
  const { name } = useParams<{ name: string }>();
  const recipient = name ?? "";
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<CategoryRule | null>(null);

  const { data: stats, isLoading, error } = useQuery({
    queryKey: ["recipient-stats", recipient],
    queryFn: () => getRecipientStats(recipient),
    enabled: !!recipient,
  });

  const { data: txs } = useQuery({
    queryKey: ["recipient-transactions", recipient],
    queryFn: () => getTransactions({ recipientExact: recipient }),
    enabled: !!recipient,
  });

  const { data: rules } = useQuery({ queryKey: ["category-rules"], queryFn: getCategoryRules });
  const rule = useMemo(() => rules?.find((r) => r.recipientClean === recipient) ?? null, [rules, recipient]);
  const isFixed = rule?.isFixed ?? (txs ?? []).some((t) => t.isFixed);

  const { data: fixedTx } = useQuery({
    queryKey: ["recipient-fixed-transactions", recipient],
    queryFn: () => getTransactions({ recipientExact: recipient, isFixed: true }),
    enabled: !!recipient && isFixed,
  });

  const history = useMemo(() => priceHistory(fixedTx ?? []), [fixedTx]);

  // Backend already orders by bookingDay DESC, id DESC.
  const last20 = useMemo(() => (txs ?? []).slice(0, 20), [txs]);

  async function save() {
    if (!editing) return;
    await upsertCategoryRule(editing);
    setEditing(null);
    queryClient.invalidateQueries({ queryKey: ["category-rules"] });
    queryClient.invalidateQueries({ queryKey: ["recipient-stats", recipient] });
    queryClient.invalidateQueries({ queryKey: ["recipient-transactions", recipient] });
    queryClient.invalidateQueries({ queryKey: ["recipient-fixed-transactions", recipient] });
  }

  if (!recipient) return <div>Kein Empfänger angegeben.</div>;
  if (isLoading) return <div>Lade...</div>;
  if (error) return <div>Fehler: {String(error)}</div>;
  if (!stats) return null;

  return (
    <div>
      <h2>{recipient}</h2>

      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="label">Gesamt (Ausgaben)</div>
          <div className="value">{formatCents(stats.totalCents)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Buchungen</div>
          <div className="value">{stats.count}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Ø Betrag</div>
          <div className="value">{formatCents(stats.avgCents)}</div>
        </div>
        <div className="stat-tile">
          <div className="label">Erste / letzte Buchung</div>
          <div className="value">
            {stats.firstDay ? formatDate(stats.firstDay) : "–"} – {stats.lastDay ? formatDate(stats.lastDay) : "–"}
          </div>
        </div>
      </div>

      <h3>Monatsverlauf</h3>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={stats.monthly} margin={{ left: 12 }}>
          <XAxis dataKey="yearMonth" stroke="#a8adb8" />
          <YAxis stroke="#a8adb8" tickFormatter={(v) => formatCents(v)} width={90} />
          <Tooltip formatter={(v) => formatCents(Number(v))} labelFormatter={(l) => `Monat ${l}`} />
          <Bar dataKey="expenseCents" fill="#fc8181" name="Ausgaben" />
          <Bar dataKey="incomeCents" fill="#68d391" name="Einnahmen" />
        </BarChart>
      </ResponsiveContainer>

      {isFixed && history.length > 0 && (
        <>
          <h3>Preishistorie</h3>
          <table>
            <thead>
              <tr>
                <th>Datum</th>
                <th style={{ textAlign: "right" }}>Alt</th>
                <th style={{ textAlign: "right" }}>Neu</th>
                <th style={{ textAlign: "right" }}>Δ</th>
              </tr>
            </thead>
            <tbody>
              {history.map((c) => (
                <tr key={c.changedOn}>
                  <td>{formatDate(c.changedOn)}</td>
                  <td style={{ textAlign: "right" }}>{formatCents(c.fromCents)}</td>
                  <td style={{ textAlign: "right" }}>{formatCents(c.toCents)}</td>
                  <td style={{ textAlign: "right" }}>
                    {c.deltaCents > 0 ? "+" : ""}
                    {formatCents(c.deltaCents)} ({c.deltaPercent > 0 ? "+" : ""}
                    {c.deltaPercent} %)
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3>Kategorie-Regel</h3>
      {editing ? (
        <div className="category-rule-editor">
          <input
            value={editing.category0}
            placeholder="Kategorie 0"
            onChange={(e) => setEditing({ ...editing, category0: e.target.value })}
          />
          <input
            value={editing.category1 ?? ""}
            placeholder="Kategorie 1"
            onChange={(e) => setEditing({ ...editing, category1: e.target.value || null })}
          />
          <input
            value={editing.category2 ?? ""}
            placeholder="Kategorie 2"
            onChange={(e) => setEditing({ ...editing, category2: e.target.value || null })}
          />
          <input
            value={editing.flowType ?? ""}
            placeholder="Flow-Typ"
            onChange={(e) => setEditing({ ...editing, flowType: e.target.value || null })}
          />
          <label>
            <input
              type="checkbox"
              checked={editing.isFixed}
              onChange={(e) => setEditing({ ...editing, isFixed: e.target.checked })}
            />{" "}
            Fix
          </label>
          <button onClick={save}>Speichern</button> <button onClick={() => setEditing(null)}>Abbrechen</button>
        </div>
      ) : (
        <div>
          {rule ? (
            <p>
              {rule.category0}
              {rule.category1 ? ` / ${rule.category1}` : ""}
              {rule.category2 ? ` / ${rule.category2}` : ""} — {rule.isFixed ? "fix" : "variabel"}
            </p>
          ) : (
            <p className="hint">Keine Kategorie-Regel hinterlegt.</p>
          )}
          <button onClick={() => setEditing(rule ?? emptyRule(recipient))}>Bearbeiten</button>
        </div>
      )}

      <h3>Letzte Buchungen</h3>
      <table>
        <thead>
          <tr>
            <th>Datum</th>
            <th>Kategorie</th>
            <th>Betrag</th>
            <th>Bemerkung</th>
          </tr>
        </thead>
        <tbody>
          {last20.map((t) => (
            <tr key={t.id} className={t.direction === "Einnahme" ? "row-income" : undefined}>
              <td>{formatDate(t.bookingDay)}</td>
              <td>{[t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—"}</td>
              <td>{formatCents(t.amountCents)}</td>
              <td>{t.note ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p>
        <Link to={`/transactions?recipient=${encodeURIComponent(recipient)}`}>alle Buchungen anzeigen</Link>
      </p>
    </div>
  );
}
