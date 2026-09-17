import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams, Link } from "react-router-dom";
import { getTransactions, updateTransactionNote, Transaction } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";
import { CategoryEditor } from "../components/CategoryEditor";
import { AmountRangeSlider } from "../components/AmountRangeSlider";
import { TransactionDetailModal } from "../components/TransactionDetailModal";
import { MatchRuleEditor } from "../components/MatchRuleEditor";
import { MatchRule } from "../lib/api";
import { CategoryAnalysis } from "./CategoryAnalysis";

type SortKey = "date" | "recipient" | "purpose" | "category" | "amount" | "fixed" | "note";

const SORT_GETTERS: Record<SortKey, (t: Transaction) => string | number> = {
  date: (t) => t.bookingDay,
  recipient: (t) => (t.recipientClean ?? t.recipientRaw).toLowerCase(),
  purpose: (t) => t.purpose.toLowerCase(),
  category: (t) => [t.category0, t.category1, t.category2].filter(Boolean).join(" / ").toLowerCase(),
  amount: (t) => t.amountCents,
  fixed: (t) => (t.isFixed ? 1 : 0),
  note: (t) => (t.note ?? "").toLowerCase(),
};

function SortableHeader({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: "asc" | "desc";
  onSort: (key: SortKey) => void;
}) {
  const active = sortKey === activeKey;
  return (
    <th>
      <button className="link-button" onClick={() => onSort(sortKey)}>
        {label} {active ? (dir === "asc" ? "▲" : "▼") : ""}
      </button>
    </th>
  );
}

function extractOrderNumber(purpose: string): string | null {
  const match = purpose.match(/\d[\d-]{4,}\d/);
  if (!match) return null;
  const digitCount = (match[0].match(/\d/g) ?? []).length;
  if (digitCount < 6) return null;
  return match[0];
}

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

/** Parses a `?min=`/`?max=` euro value into cents; `null` when absent or malformed. */
function paramToCents(value: string | null): number | null {
  if (!value) return null;
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
}

function TransactionsTable() {
  const { fromDate, toDate, setCustomRange } = useTimeframeStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get("recipient") ?? "");
  const [noteSearch, setNoteSearch] = useState("");
  const [purposeSearch, setPurposeSearch] = useState("");
  const [category0, setCategory0] = useState(() => searchParams.get("category0") ?? "");
  const [category1, setCategory1] = useState("");
  const [category2, setCategory2] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  const [bulkRule, setBulkRule] = useState<MatchRule | null>(null);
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

  const minCents = paramToCents(searchParams.get("min"));
  const maxCents = paramToCents(searchParams.get("max"));
  const fromParam = searchParams.get("from");
  const toParam = searchParams.get("to");
  const [amountRange, setAmountRange] = useState<[number, number] | null>(
    minCents !== null || maxCents !== null ? [minCents ?? -Infinity, maxCents ?? Infinity] : null
  );
  const [redThreshold, setRedThreshold] = useState(-10000);

  // The component stays mounted when the URL changes (e.g. command palette
  // while already on /transactions), so the text/category/date filters must
  // follow the search params, not only the initial state.
  useEffect(() => {
    setSearch(searchParams.get("recipient") ?? "");
    setCategory0(searchParams.get("category0") ?? "");
    setCategory1("");
    setCategory2("");
    if (fromParam && toParam) setCustomRange(fromParam, toParam);
  }, [searchParams, fromParam, toParam, setCustomRange]);

  const amountBounds = useMemo<[number, number]>(() => {
    if (!data || data.length === 0) return [0, 0];
    const amounts = data.map((t) => t.amountCents);
    return [Math.min(...amounts), Math.max(...amounts)];
  }, [data]);

  // Re-seed the slider when the data bounds change, keeping a `?min`/`?max`
  // request (clamped to the bounds) instead of resetting to the full range.
  useEffect(() => {
    if (minCents === null && maxCents === null) {
      setAmountRange(amountBounds);
      return;
    }
    setAmountRange([
      Math.max(minCents ?? -Infinity, amountBounds[0]),
      Math.min(maxCents ?? Infinity, amountBounds[1]),
    ]);
  }, [amountBounds[0], amountBounds[1], minCents, maxCents]);

  const filteredRows = useMemo(() => {
    if (!data) return [];
    const [selMin, selMax] = amountRange ?? amountBounds;
    const purposeNeedle = purposeSearch.trim().toLowerCase();
    return data.filter(
      (t) =>
        t.amountCents >= selMin &&
        t.amountCents <= selMax &&
        (!purposeNeedle || t.purpose.toLowerCase().includes(purposeNeedle))
    );
  }, [data, amountRange, amountBounds, purposeSearch]);

  /** Pre-fills a rule from the text/amount filters so the bulk dialog mirrors what is on screen. */
  function bulkRuleFromFilter(): MatchRule {
    const [selMin, selMax] = amountRange ?? amountBounds;
    const amountFiltered = selMin !== amountBounds[0] || selMax !== amountBounds[1];
    return {
      id: 0,
      name: "",
      priority: 100,
      active: true,
      recipientClean: "",
      recipientContains: search.trim() || null,
      purposeContains: purposeSearch.trim() || null,
      ibanEquals: null,
      bookingTypeEquals: null,
      amountMinCents: amountFiltered ? selMin : null,
      amountMaxCents: amountFiltered ? selMax : null,
    };
  }

  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  const visibleRows = useMemo(() => {
    const getValue = SORT_GETTERS[sortKey];
    const sorted = [...filteredRows].sort((a, b) => {
      const va = getValue(a);
      const vb = getValue(b);
      if (typeof va === "number" && typeof vb === "number") return va - vb;
      return String(va).localeCompare(String(vb), "de");
    });
    if (sortDir === "desc") sorted.reverse();
    return sorted;
  }, [filteredRows, sortKey, sortDir]);

  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const t of visibleRows) {
      if (t.amountCents >= 0) income += t.amountCents;
      else expense += t.amountCents;
    }
    return { income, expense, balance: income + expense };
  }, [visibleRows]);

  const { data: allData } = useQuery({
    queryKey: ["all-transactions-for-categories"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31" }),
  });

  const orderMatches = useMemo(() => {
    const groups = new Map<string, Transaction[]>();
    for (const t of allData ?? []) {
      const orderNumber = extractOrderNumber(t.purpose);
      if (!orderNumber) continue;
      const key = `${(t.recipientClean ?? t.recipientRaw).toLowerCase()}|${orderNumber}`;
      const group = groups.get(key);
      if (group) group.push(t);
      else groups.set(key, [t]);
    }
    const matches = new Map<number, { orderNumber: string; siblings: Transaction[] }>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const t of group) {
        matches.set(t.id, {
          orderNumber: extractOrderNumber(t.purpose)!,
          siblings: group.filter((s) => s.id !== t.id),
        });
      }
    }
    return matches;
  }, [allData]);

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
    if (!visibleRows.length) return;
    const header = "Datum;Empfänger;Kategorie;Betrag\n";
    const rows = visibleRows.map((t: Transaction) =>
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
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.75rem" }}>
        <div className="red-threshold-slider">
          <label>Rot-Schwelle: {formatCents(redThreshold)}</label>
          <input
            type="range"
            min={Math.min(amountBounds[0], redThreshold)}
            max={0}
            step={100}
            value={redThreshold}
            onChange={(e) => setRedThreshold(Number(e.target.value))}
          />
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", marginBottom: "1rem" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem" }}>
          <input placeholder="Empfänger suchen..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <input
            placeholder="Verwendungszweck suchen..."
            value={purposeSearch}
            onChange={(e) => setPurposeSearch(e.target.value)}
          />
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
          <button onClick={() => setBulkRule(bulkRuleFromFilter())} disabled={filteredRows.length === 0}>
            Gefilterte umbenennen… ({filteredRows.length})
          </button>
          <button
            onClick={() => {
              setSearch("");
              setNoteSearch("");
              setPurposeSearch("");
              setCategory0("");
              setCategory1("");
              setCategory2("");
              setAmountRange(amountBounds);
              if (searchParams.size > 0) setSearchParams({}, { replace: true });
            }}
          >
            Filter zurücksetzen
          </button>
          <span style={{ color: "#2e7d32", fontWeight: 600 }}>Einnahmen: {formatCents(totals.income)}</span>
          <span style={{ color: "#c62828", fontWeight: 600 }}>Ausgaben: {formatCents(totals.expense)}</span>
          <span style={{ fontWeight: 600 }}>Saldo: {formatCents(totals.balance)}</span>
        </div>
        <AmountRangeSlider
          boundMin={amountBounds[0]}
          boundMax={amountBounds[1]}
          value={amountRange ?? amountBounds}
          onChange={setAmountRange}
        />
      </div>
      {isLoading ? (
        <div>Lade...</div>
      ) : (
        <>
          <table>
          <thead>
            <tr>
              <SortableHeader label="Datum" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Empfänger" sortKey="recipient" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Verwendungszweck" sortKey="purpose" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Kategorie" sortKey="category" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Betrag" sortKey="amount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Fix" sortKey="fixed" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableHeader label="Bemerkung" sortKey="note" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((t) => (
              <Fragment key={t.id}>
                <tr
                  className={t.direction === "Einnahme" ? "row-income" : undefined}
                  onClick={() => setDetailTx(t)}
                  style={{ cursor: "pointer" }}
                >
                  <td>{formatDate(t.bookingDay)}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <Link to={`/recipient/${encodeURIComponent(t.recipientClean ?? t.recipientRaw)}`} style={{ color: "inherit" }}>
                      {t.recipientClean ?? t.recipientRaw}
                    </Link>
                    <button
                      type="button"
                      className="link-button recipient-filter-flag"
                      title="Nach diesem Empfänger filtern"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSearch(t.recipientClean ?? t.recipientRaw);
                      }}
                    >
                      {" "}🔍
                    </button>
                  </td>
                  <td>
                    {t.purpose}
                    {orderMatches.has(t.id) && (
                      <button
                        className="link-button order-match-flag"
                        title={`Mögliche Rückzahlung/Erstattung (Bestellnr. ${orderMatches.get(t.id)!.orderNumber}): ${orderMatches
                          .get(t.id)!
                          .siblings.map((s) => `${formatDate(s.bookingDay)} ${formatCents(s.amountCents)}`)
                          .join(", ")}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPurposeSearch(orderMatches.get(t.id)!.orderNumber);
                        }}
                      >
                        {" "}↩
                      </button>
                    )}
                  </td>
                  <td>{[t.category0, t.category1, t.category2].filter(Boolean).join(" / ") || "—"}</td>
                  <td className={t.amountCents <= redThreshold ? "amount-negative" : undefined}>{formatCents(t.amountCents)}</td>
                  <td>{t.isFixed ? "ja" : "nein"}</td>
                  <td onClick={(e) => e.stopPropagation()}><NoteCell tx={t} /></td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => setEditingId(editingId === t.id ? null : t.id)}>Bearbeiten</button>
                  </td>
                </tr>
                {editingId === t.id && (
                  <tr onClick={(e) => e.stopPropagation()}>
                    <td colSpan={8}>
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
        </>
      )}
      {detailTx && <TransactionDetailModal tx={detailTx} onClose={() => setDetailTx(null)} />}
      {bulkRule && (
        <MatchRuleEditor
          initial={bulkRule}
          mode="bulk"
          bulkTransactionIds={filteredRows.map((t) => t.id)}
          onClose={() => setBulkRule(null)}
        />
      )}
    </div>
  );
}

type TransactionsSubTab = "transactions" | "categories";

export function Transactions() {
  const [subTab, setSubTab] = useState<TransactionsSubTab>("transactions");

  return (
    <div>
      <TimeframePicker />
      <div className="sub-tab-nav">
        <button
          className={subTab === "transactions" ? "sub-tab-active" : undefined}
          onClick={() => setSubTab("transactions")}
        >
          Transaktionen
        </button>
        <button
          className={subTab === "categories" ? "sub-tab-active" : undefined}
          onClick={() => setSubTab("categories")}
        >
          Kategorien
        </button>
      </div>
      {subTab === "transactions" ? <TransactionsTable /> : <CategoryAnalysis />}
    </div>
  );
}
