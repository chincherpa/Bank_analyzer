import type { EChartsOption } from "echarts";
import type { Transaction } from "./api";

/* Validated dark categorical palette (dataviz skill), fixed order — never cycled. */
const SERIES_COLORS = [
  "#3987e5", // blue
  "#d95926", // orange
  "#199e70", // aqua
  "#c98500", // yellow
  "#d55181", // magenta
  "#008300", // green
  "#9085e9", // violet
  "#e66767", // red
];
const HUB_COLOR = "#c3c2b7"; // secondary ink (dark)
const SURPLUS_COLOR = "#0ca30c"; // delta-good (dark)
const INK = "#ffffff";
const MUTED = "#898781";

const fmtEUR = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const fmtEURShort = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export interface SankeyNode {
  name: string;
  display: string;
  total: number;
  depth: number;
  itemStyle: { color: string; borderColor: string };
  label?: { position: "left" | "right" };
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface SankeyGraph {
  nodes: SankeyNode[];
  links: SankeyLink[];
}

function add(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) ?? 0) + value);
}

const MAX_CATEGORIES = 7;
const MAX_LEAVES_PER_CATEGORY = 6;
const OTHER = "Sonstige";

/**
 * Real transaction histories have far more distinct categories/recipients than a
 * Sankey column can lay out (echarts spaces nodes with a fixed nodeGap regardless
 * of value, so past a few dozen nodes the gaps alone exceed the plot height and
 * the layout spills outside the canvas). Keeps the top `n` entries by value and
 * folds the rest into one "Sonstige" bucket — exact totals, just regrouped.
 */
function capWithOther(map: Map<string, number>, n: number): { result: Map<string, number>; keyMap: Map<string, string> } {
  const keyMap = new Map<string, string>();
  if (map.size <= n) {
    for (const k of map.keys()) keyMap.set(k, k);
    return { result: new Map(map), keyMap };
  }
  const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]);
  const keepKeys = new Set(sorted.slice(0, n - 1).map(([k]) => k));
  const result = new Map<string, number>();
  for (const [k, v] of sorted) {
    const finalKey = keepKeys.has(k) ? k : OTHER;
    keyMap.set(k, finalKey);
    result.set(finalKey, (result.get(finalKey) ?? 0) + v);
  }
  return { result, keyMap };
}

/**
 * Aggregates transactions into a 5-tier Sankey: income-recipient -> income-category
 * -> "Budget" hub -> expense-category -> expense-recipient, mirroring sankey-maker's
 * buildSankey(). Category colors are assigned by first-occurrence order so they stay
 * stable across timeframe changes.
 */
export function buildSankey(transactions: Transaction[]): SankeyGraph {
  const catIndex = new Map<string, number>();
  const catColor = (cat: string) => {
    if (!catIndex.has(cat)) catIndex.set(cat, catIndex.size);
    return SERIES_COLORS[catIndex.get(cat)! % SERIES_COLORS.length];
  };

  // Pass 1: raw category totals per direction, then cap to MAX_CATEGORIES (+ "Sonstige").
  const inCatRaw = new Map<string, number>();
  const outCatRaw = new Map<string, number>();
  for (const t of transactions) {
    const cat = t.category0 ?? "Unkategorisiert";
    const amount = Math.abs(t.amountCents) / 100;
    if (t.direction === "Einnahme") add(inCatRaw, cat, amount);
    else add(outCatRaw, cat, amount);
  }
  const { result: inCat, keyMap: inCatMap } = capWithOther(inCatRaw, MAX_CATEGORIES);
  const { result: outCat, keyMap: outCatMap } = capWithOther(outCatRaw, MAX_CATEGORIES);

  // Pass 2: leaf (recipient) totals grouped under the final (post-cap) category,
  // then cap each category's leaves to MAX_LEAVES_PER_CATEGORY (+ "Sonstige").
  const inLeafByCat = new Map<string, Map<string, number>>();
  const outLeafByCat = new Map<string, Map<string, number>>();
  for (const t of transactions) {
    const cat = t.category0 ?? "Unkategorisiert";
    const recipient = t.recipientClean ?? t.recipientRaw;
    const amount = Math.abs(t.amountCents) / 100;
    if (t.direction === "Einnahme") {
      const finalCat = inCatMap.get(cat)!;
      if (!inLeafByCat.has(finalCat)) inLeafByCat.set(finalCat, new Map());
      add(inLeafByCat.get(finalCat)!, recipient, amount);
    } else {
      const finalCat = outCatMap.get(cat)!;
      if (!outLeafByCat.has(finalCat)) outLeafByCat.set(finalCat, new Map());
      add(outLeafByCat.get(finalCat)!, recipient, amount);
    }
  }

  const inLeaf = new Map<string, number>();
  for (const [finalCat, recipients] of inLeafByCat) {
    const { result } = capWithOther(recipients, MAX_LEAVES_PER_CATEGORY);
    for (const [recipient, sum] of result) inLeaf.set(`${recipient}|${finalCat}`, sum);
  }
  const outLeaf = new Map<string, number>();
  for (const [finalCat, recipients] of outLeafByCat) {
    const { result } = capWithOther(recipients, MAX_LEAVES_PER_CATEGORY);
    for (const [recipient, sum] of result) outLeaf.set(`${recipient}|${finalCat}`, sum);
  }

  const nodes: SankeyNode[] = [];
  const links: SankeyLink[] = [];

  const totalIn = [...inCat.values()].reduce((a, b) => a + b, 0);
  const totalOut = [...outCat.values()].reduce((a, b) => a + b, 0);

  nodes.push({
    name: "budget",
    display: "Budget",
    total: Math.max(totalIn, totalOut),
    depth: 2,
    itemStyle: { color: HUB_COLOR, borderColor: "transparent" },
  });

  for (const [cat, sum] of inCat) {
    nodes.push({
      name: `ik:${cat}`,
      display: cat,
      total: sum,
      depth: 1,
      itemStyle: { color: catColor(cat), borderColor: "transparent" },
    });
    links.push({ source: `ik:${cat}`, target: "budget", value: sum });
  }
  for (const [key, sum] of inLeaf) {
    const [recipient, cat] = key.split("|");
    nodes.push({
      name: `iq:${key}`,
      display: recipient,
      total: sum,
      depth: 0,
      itemStyle: { color: withAlpha(catColor(cat), 0.72), borderColor: "transparent" },
    });
    links.push({ source: `iq:${key}`, target: `ik:${cat}`, value: sum });
  }
  for (const [cat, sum] of outCat) {
    nodes.push({
      name: `ok:${cat}`,
      display: cat,
      total: sum,
      depth: 3,
      itemStyle: { color: catColor(cat), borderColor: "transparent" },
    });
    links.push({ source: "budget", target: `ok:${cat}`, value: sum });
  }

  const surplus = totalIn - totalOut;
  if (surplus > 0) {
    nodes.push({
      name: "surplus",
      display: "Überschuss",
      total: surplus,
      depth: 3,
      itemStyle: { color: SURPLUS_COLOR, borderColor: "transparent" },
    });
    links.push({ source: "budget", target: "surplus", value: surplus });
  }
  for (const [key, sum] of outLeaf) {
    const [recipient, cat] = key.split("|");
    nodes.push({
      name: `oz:${key}`,
      display: recipient,
      total: sum,
      depth: 4,
      itemStyle: { color: withAlpha(catColor(cat), 0.72), borderColor: "transparent" },
      label: { position: "left" },
    });
    links.push({ source: `ok:${cat}`, target: `oz:${key}`, value: sum });
  }

  // Only-income or only-expense data: collapse unused depths so the diagram
  // still uses the full chart width instead of clustering on one side.
  if (inCat.size === 0) for (const node of nodes) node.depth = Math.max(0, node.depth - 2);
  if (outCat.size === 0 && inCat.size > 0) {
    for (const node of nodes) if (node.name === "budget") node.label = { position: "left" };
  }

  return { nodes, links };
}

function maxNodesPerColumn(nodes: { depth: number }[]): number {
  const counts = new Map<number, number>();
  for (const n of nodes) counts.set(n.depth, (counts.get(n.depth) ?? 0) + 1);
  return Math.max(1, ...counts.values());
}

/**
 * Node names reachable from `rootName` by following links forward (source -> target),
 * including the root itself. Powers click-to-drill: the clicked node plus everything
 * downstream of it in the money flow.
 */
export function descendantNames(links: SankeyLink[], rootName: string): Set<string> {
  const forward = new Map<string, string[]>();
  for (const link of links) {
    if (!forward.has(link.source)) forward.set(link.source, []);
    forward.get(link.source)!.push(link.target);
  }
  const seen = new Set<string>([rootName]);
  const queue = [rootName];
  while (queue.length) {
    const current = queue.shift()!;
    for (const next of forward.get(current) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** Subgraph induced by `names`, with depths compacted to a contiguous 0..k range
 * so the filtered diagram still uses the chart's full width instead of leaving
 * blank columns where excluded depths used to be. */
export function subgraph(graph: SankeyGraph, names: Set<string>): SankeyGraph {
  const nodes = graph.nodes.filter((n) => names.has(n.name));
  const links = graph.links.filter((l) => names.has(l.source) && names.has(l.target));
  const depths = [...new Set(nodes.map((n) => n.depth))].sort((a, b) => a - b);
  const depthMap = new Map(depths.map((d, i) => [d, i]));
  return {
    nodes: nodes.map((n) => ({ ...n, depth: depthMap.get(n.depth)! })),
    links,
  };
}

export interface SankeyChart {
  option: EChartsOption;
  height: number;
}

export function sankeyOption(transactions: Transaction[]): SankeyChart {
  return optionFromGraph(buildSankey(transactions));
}

export function optionFromGraph(graph: SankeyGraph): SankeyChart {
  const { nodes, links } = graph;
  const maxColumn = maxNodesPerColumn(nodes);
  // Fixed nodeGap eats into the plot height regardless of value, so a dense
  // column needs a smaller gap and a taller canvas or the layout overflows it.
  const nodeGap = maxColumn > 30 ? 6 : maxColumn > 18 ? 10 : 16;
  const height = Math.max(560, Math.min(maxColumn * 24, 1600));
  const option: EChartsOption = {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      backgroundColor: "#1a1a19",
      borderColor: "rgba(255,255,255,0.10)",
      textStyle: { color: INK, fontSize: 13 },
      formatter: (params: any) => {
        if (params.dataType === "edge") {
          const src = nodes.find((n) => n.name === params.data.source);
          const dst = nodes.find((n) => n.name === params.data.target);
          return `${src?.display ?? ""} → ${dst?.display ?? ""}<br/><strong>${fmtEUR.format(params.value)}</strong>`;
        }
        return `${params.data.display}<br/><strong>${fmtEUR.format(params.data.total)}</strong>`;
      },
    },
    series: [
      {
        type: "sankey",
        left: 10,
        right: 10,
        top: 16,
        bottom: 16,
        nodeWidth: 14,
        nodeGap,
        // 0 keeps nodes in data order (already category-grouped, value-sorted
        // within category) — echarts' default iterative crossing-minimizer
        // reorders columns freely, which scrambles that grouping on real data.
        layoutIterations: 0,
        emphasis: { focus: "adjacency" },
        lineStyle: { color: "gradient", curveness: 0.5, opacity: 0.32 },
        label: {
          color: INK,
          fontSize: 12.5,
          formatter: (params: any) => `{n|${params.data.display}}  {v|${fmtEURShort.format(params.data.total)}}`,
          rich: {
            n: { color: INK, fontSize: 12.5 },
            v: { color: MUTED, fontSize: 11.5 },
          },
        },
        data: nodes,
        links,
      } as any,
    ],
  };
  return { option, height };
}
