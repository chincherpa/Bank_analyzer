import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { getTransactions } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";

export function Recurring() {
  const { data } = useQuery({
    queryKey: ["fixed-transactions"],
    queryFn: () => getTransactions({ fromDate: "2000-01-01", toDate: "9999-12-31", isFixed: true }),
  });

  const grouped = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, typeof data>();
    for (const t of data) {
      const key = t.recipientClean ?? t.recipientRaw;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return Array.from(map.entries())
      .map(([recipient, txs]) => ({
        recipient,
        txs: txs.sort((a, b) => a.bookingDay.localeCompare(b.bookingDay)),
      }))
      .sort((a, b) => b.txs.length - a.txs.length);
  }, [data]);

  return (
    <div>
      <h2>Wiederkehrende Zahlungen</h2>
      {grouped.map(({ recipient, txs }) => {
        const last = txs[txs.length - 1];
        const prev = txs.length > 1 ? txs[txs.length - 2] : null;
        const changed = prev && prev.amountCents !== last.amountCents;
        return (
          <Link
            key={recipient}
            to={`/transactions?recipient=${encodeURIComponent(recipient)}`}
            style={{ display: "block", marginBottom: "1rem", borderBottom: "1px solid #2a2d34", paddingBottom: "0.5rem", color: "inherit", textDecoration: "none" }}
          >
            <strong>{recipient}</strong> — {txs.length}x, zuletzt {formatDate(last.bookingDay)}: {formatCents(last.amountCents)}
            {changed && (
              <span style={{ color: "#f6ad55", marginLeft: "0.5rem" }}>
                (geändert von {formatCents(prev!.amountCents)})
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}
