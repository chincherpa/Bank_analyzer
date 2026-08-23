import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getTransactions, Transaction } from "../lib/api";
import { formatCents } from "../lib/format";
import { useTimeframeStore } from "../lib/timeframe";

const NO_CATEGORY = "Ohne Kategorie";

interface CatNode {
  name: string;
  totalCents: number;
  count: number;
  children: Map<string, CatNode>;
}

function newNode(name: string): CatNode {
  return { name, totalCents: 0, count: 0, children: new Map() };
}

function buildTree(txs: Transaction[]): CatNode[] {
  const roots = new Map<string, CatNode>();
  for (const t of txs) {
    const amount = Math.abs(t.amountCents);
    const path = [t.category0 ?? NO_CATEGORY, t.category1, t.category2].filter(Boolean) as string[];

    let level = roots;
    for (const name of path) {
      let node = level.get(name);
      if (!node) {
        node = newNode(name);
        level.set(name, node);
      }
      node.totalCents += amount;
      node.count += 1;
      level = node.children;
    }
  }
  return Array.from(roots.values()).sort((a, b) => a.name.localeCompare(b.name, "de"));
}

function CategoryRow({ node, depth, grandTotalCents }: { node: CatNode; depth: number; grandTotalCents: number }) {
  const [open, setOpen] = useState(depth === 0);
  const hasChildren = node.children.size > 0;
  const children = useMemo(
    () => Array.from(node.children.values()).sort((a, b) => a.name.localeCompare(b.name, "de")),
    [node]
  );
  const percent = grandTotalCents > 0 ? (node.totalCents / grandTotalCents) * 100 : 0;

  return (
    <>
      <tr className={depth === 0 ? "category-row-root" : undefined}>
        <td style={{ paddingLeft: `${depth * 1.5}rem` }}>
          {hasChildren ? (
            <button className="category-tree-toggle" onClick={() => setOpen((o) => !o)}>
              {open ? "▾" : "▸"} {node.name}
            </button>
          ) : (
            node.name
          )}
        </td>
        <td>{node.count}</td>
        <td>{formatCents(node.totalCents)}</td>
        <td>{percent.toFixed(1)}%</td>
      </tr>
      {open && children.map((child) => (
        <CategoryRow key={child.name} node={child} depth={depth + 1} grandTotalCents={grandTotalCents} />
      ))}
    </>
  );
}

function CategoryTree({ txs }: { txs: Transaction[] }) {
  const tree = useMemo(() => buildTree(txs), [txs]);
  const grandTotalCents = useMemo(() => tree.reduce((sum, n) => sum + n.totalCents, 0), [tree]);

  if (tree.length === 0) {
    return <div>Keine Buchungen im Zeitraum.</div>;
  }

  return (
    <table>
      <thead>
        <tr>
          <th>Kategorie</th><th>Anzahl</th><th>Betrag</th><th>Anteil</th>
        </tr>
      </thead>
      <tbody>
        {tree.map((node) => (
          <CategoryRow key={node.name} node={node} depth={0} grandTotalCents={grandTotalCents} />
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td>Summe</td><td></td><td>{formatCents(grandTotalCents)}</td><td>100%</td>
        </tr>
      </tfoot>
    </table>
  );
}

export function CategoryAnalysis() {
  const { fromDate, toDate } = useTimeframeStore();
  const { data, isLoading } = useQuery({
    queryKey: ["transactions-for-category-analysis", fromDate, toDate],
    queryFn: () => getTransactions({ fromDate, toDate }),
  });

  const { expenses, income } = useMemo(() => {
    const expenses: Transaction[] = [];
    const income: Transaction[] = [];
    for (const t of data ?? []) {
      (t.amountCents < 0 ? expenses : income).push(t);
    }
    return { expenses, income };
  }, [data]);

  if (isLoading) return <div>Lade...</div>;

  return (
    <div>
      <h3>Ausgaben nach Kategorie</h3>
      <CategoryTree txs={expenses} />
      <h3 style={{ marginTop: "1.5rem" }}>Einnahmen nach Kategorie</h3>
      <CategoryTree txs={income} />
    </div>
  );
}
