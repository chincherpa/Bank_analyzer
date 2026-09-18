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

const MAX_ = 20;
const MAX_CATEGORIES = MAX_;
const MAX_SUBCATEGORIES = MAX_;
const MAX_LEAVES_PER_CATEGORY = MAX_;
const OTHER = "Sonstige";
const ALPHA_STEPS = [1, 0.86, 0.74, 0.64];

interface CatTreeNode {
  key: string;
  display: string;
  amount: number;
  children: Map<string, CatTreeNode>;
}

function newTreeNode(key: string, display: string): CatTreeNode {
  return { key, display, amount: 0, children: new Map() };
}

/**
 * Builds the full category->subcategory->...->recipient tree for one direction,
 * skipping any category level a transaction leaves empty (the chain jumps
 * straight to the next populated level, or the recipient leaf).
 */
function buildTree(transactions: Transaction[], direction: string): CatTreeNode {
  const root = newTreeNode("", "");
  for (const t of transactions) {
    if (t.direction !== direction) continue;
    const amount = Math.abs(t.amountCents) / 100;
    const path = [t.category0 ?? "Unkategorisiert", t.category1, t.category2].filter(
      (s): s is string => !!s && s.trim() !== ""
    );
    const recipient = t.recipientClean ?? t.recipientRaw;
    root.amount += amount;
    let node = root;
    for (const label of path) {
      if (!node.children.has(label)) node.children.set(label, newTreeNode(label, label));
      node = node.children.get(label)!;
      node.amount += amount;
    }
    // Skip the leaf when the recipient name just repeats the last category level
    // (e.g. category "Finanzamt Nachzahlung" -> recipient "Finanzamt Nachzahlung"):
    // the amount is already counted on `node` via the path loop above, so adding
    // a same-named leaf would only duplicate that node visually.
    if (node !== root && node.display.trim().toLowerCase() !== recipient.trim().toLowerCase()) {
      const leafKey = `leaf:${recipient}`;
      if (!node.children.has(leafKey)) node.children.set(leafKey, newTreeNode(leafKey, recipient));
      node.children.get(leafKey)!.amount += amount;
    }
  }
  return root;
}

/** Merges `source`'s totals and its entire subtree into `target`, in place. */
function mergeInto(target: CatTreeNode, source: CatTreeNode) {
  target.amount += source.amount;
  for (const [k, c] of source.children) {
    if (!target.children.has(k)) target.children.set(k, newTreeNode(c.key, c.display));
    mergeInto(target.children.get(k)!, c);
  }
}

/**
 * Real transaction histories have far more distinct categories/recipients than a
 * Sankey column can lay out (echarts spaces nodes with a fixed nodeGap regardless
 * of value, so past a few dozen nodes the gaps alone exceed the plot height and
 * the layout spills outside the canvas). Recursively keeps the top `n` children
 * per parent by value and folds the rest into that parent's own "Sonstige" bucket.
 * Folded entries are merged (not just summed) so "Sonstige" keeps its own
 * subtree — it still fans out into its own subcategories/recipients on the next
 * cap pass instead of dead-ending as a plain total.
 *
 * Recipient leaves and subcategory nodes are capped as separate pools (each with
 * its own "Sonstige" bucket) rather than competing for one shared slot count —
 * otherwise a category with many subcategories crowds out real recipient names,
 * folding them away before they ever get a bar.
 */
function capPool(entries: CatTreeNode[], cap: number, otherKey: string): CatTreeNode[] {
  if (entries.length <= cap) return entries;
  const sorted = [...entries].sort((a, b) => b.amount - a.amount);
  const keep = sorted.slice(0, cap - 1);
  const rest = sorted.slice(cap - 1);
  const other = newTreeNode(otherKey, OTHER);
  for (const c of rest) mergeInto(other, c);
  return [...keep, other];
}

function capTree(node: CatTreeNode, isRoot: boolean): CatTreeNode {
  const leafEntries: CatTreeNode[] = [];
  const catEntries: CatTreeNode[] = [];
  for (const c of node.children.values()) {
    (c.key.startsWith("leaf:") ? leafEntries : catEntries).push(c);
  }
  const catCap = isRoot ? MAX_CATEGORIES : MAX_SUBCATEGORIES;
  const cappedCats = capPool(catEntries, catCap, "other:cat").map((c) => capTree(c, false));
  const cappedLeaves = capPool(leafEntries, MAX_LEAVES_PER_CATEGORY, "other:leaf");
  const children = new Map<string, CatTreeNode>();
  for (const c of cappedCats) children.set(c.key, c);
  for (const c of cappedLeaves) children.set(c.key, c);
  return { ...node, children };
}

/**
 * Walks a capped tree, emitting a Sankey node+link per tree node. `rawLevel`
 * counts hops from the top-level category (0-indexed) and drives both the
 * color fade (deeper = more transparent) and the eventual column depth, which
 * is resolved afterwards relative to the budget hub.
 */
function flattenTree(
  node: CatTreeNode,
  prefix: string,
  path: string[],
  parentName: string | null,
  rawLevel: number,
  baseColor: string,
  isExpense: boolean,
  nodes: SankeyNode[],
  links: SankeyLink[],
  rawLevelByName: Map<string, number>
) {
  const name = `${prefix}:${path.join(">")}`;
  const isLeaf = node.children.size === 0;
  const alpha = ALPHA_STEPS[Math.min(rawLevel, ALPHA_STEPS.length - 1)];
  nodes.push({
    name,
    display: node.display,
    total: node.amount,
    depth: 0, // placeholder, resolved after the whole graph is built
    itemStyle: { color: alpha >= 1 ? baseColor : withAlpha(baseColor, alpha), borderColor: "transparent" },
    ...(isExpense && isLeaf ? { label: { position: "left" as const } } : {}),
  });
  rawLevelByName.set(name, rawLevel);
  if (parentName) {
    links.push(
      isExpense
        ? { source: parentName, target: name, value: node.amount }
        : { source: name, target: parentName, value: node.amount }
    );
  }
  for (const child of node.children.values()) {
    flattenTree(child, prefix, [...path, child.key], name, rawLevel + 1, baseColor, isExpense, nodes, links, rawLevelByName);
  }
}

/**
 * Aggregates transactions into a Sankey rooted on a "Budget" hub: income
 * category chains (category0 -> category1 -> category2 -> recipient, skipping
 * empty levels) flow in from the left, expense chains flow out to the right.
 * Category colors are assigned by first-occurrence order (top-level only) so
 * they stay stable across timeframe changes; deeper nodes inherit their
 * top-level ancestor's hue at decreasing opacity.
 */
export function buildSankey(transactions: Transaction[]): SankeyGraph {
  const catIndex = new Map<string, number>();
  const catColor = (cat: string) => {
    if (!catIndex.has(cat)) catIndex.set(cat, catIndex.size);
    return SERIES_COLORS[catIndex.get(cat)! % SERIES_COLORS.length];
  };

  const inTree = capTree(buildTree(transactions, "Einnahme"), true);
  const outTree = capTree(buildTree(transactions, "Ausgabe"), true);

  const nodes: SankeyNode[] = [];
  const links: SankeyLink[] = [];
  const rawLevelByName = new Map<string, number>();

  for (const cat of inTree.children.values()) {
    flattenTree(cat, "in", [cat.key], "budget", 0, catColor(cat.key), false, nodes, links, rawLevelByName);
  }
  for (const cat of outTree.children.values()) {
    flattenTree(cat, "out", [cat.key], "budget", 0, catColor(cat.key), true, nodes, links, rawLevelByName);
  }

  const totalIn = inTree.amount;
  const totalOut = outTree.amount;
  const hubDepth = Math.max(0, ...[...rawLevelByName.entries()].filter(([n]) => n.startsWith("in:")).map(([, l]) => l + 1));

  nodes.push({
    name: "budget",
    display: "Budget",
    total: Math.max(totalIn, totalOut),
    depth: hubDepth,
    itemStyle: { color: HUB_COLOR, borderColor: "transparent" },
    ...(totalOut === 0 && totalIn > 0 ? { label: { position: "left" as const } } : {}),
  });

  const surplus = totalIn - totalOut;
  if (surplus > 0) {
    nodes.push({
      name: "surplus",
      display: "Überschuss",
      total: surplus,
      depth: hubDepth + 1,
      itemStyle: { color: SURPLUS_COLOR, borderColor: "transparent" },
    });
    links.push({ source: "budget", target: "surplus", value: surplus });
  }

  for (const node of nodes) {
    if (node.name === "budget" || node.name === "surplus") continue;
    const rawLevel = rawLevelByName.get(node.name)!;
    const isExpense = node.name.startsWith("out:");
    node.depth = isExpense ? hubDepth + rawLevel + 1 : hubDepth - rawLevel - 1;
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

export type SankeySide = "all" | "income" | "expense";

/**
 * Restricts the graph to one side of the Budget hub. The hub always stays so
 * the remaining chains still converge on something; surplus counts as the
 * expense side (it is where the money goes). Income-only puts the hub at the
 * right edge, so its label flips to the left to stay inside the canvas.
 */
export function sideGraph(graph: SankeyGraph, side: SankeySide): SankeyGraph {
  if (side === "all") return graph;
  const prefix = side === "income" ? "in:" : "out:";
  const keep = new Set(
    graph.nodes
      .filter((n) => n.name === "budget" || n.name.startsWith(prefix) || (side === "expense" && n.name === "surplus"))
      .map((n) => n.name)
  );
  const sub = subgraph(graph, keep);
  if (side === "income") {
    sub.nodes = sub.nodes.map((n) => (n.name === "budget" ? { ...n, label: { position: "left" } } : n));
  }
  return sub;
}

export interface SankeyChart {
  option: EChartsOption;
  height: number;
}

export function sankeyOption(transactions: Transaction[], mode: SankeyMode = "detailed"): SankeyChart {
  return optionFromGraph(buildSankey(transactions), mode);
}

/**
 * Vertical budget per node in the densest column: one label line (12.5px font
 * plus leading) and the gap to the next node. The canvas grows with the node
 * count rather than squeezing nodes into a fixed height, so every node keeps a
 * readable label row and the page scrolls instead of labels overlapping.
 */
export const ROW_PX = 22;
const MIN_HEIGHT = 560;
/** Compact mode keeps the whole diagram in view: the canvas stops growing here
 * and nodes are squeezed with a smaller gap instead, so dense columns overlap
 * their labels — the trade-off for an at-a-glance overview. */
export const COMPACT_MAX_HEIGHT = 1800;
const COMPACT_ROW_PX = 24;

export type SankeyMode = "compact" | "detailed";

export function chartHeight(maxColumn: number, mode: SankeyMode): number {
  if (mode === "compact") return Math.max(MIN_HEIGHT, Math.min(maxColumn * COMPACT_ROW_PX, COMPACT_MAX_HEIGHT));
  return Math.max(MIN_HEIGHT, maxColumn * ROW_PX);
}

/** Fixed nodeGap eats into the plot height regardless of value: in compact mode
 * a dense column needs a smaller gap or the layout overflows the capped canvas.
 * Detailed mode grows the canvas instead and can afford one steady gap. */
export function nodeGapFor(maxColumn: number, mode: SankeyMode): number {
  if (mode === "detailed") return 8;
  return maxColumn > 30 ? 8 : maxColumn > 18 ? 12 : 18;
}

export function optionFromGraph(graph: SankeyGraph, mode: SankeyMode = "detailed"): SankeyChart {
  const { nodes, links } = graph;
  const maxColumn = maxNodesPerColumn(nodes);
  const height = chartHeight(maxColumn, mode);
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
        nodeGap: nodeGapFor(maxColumn, mode),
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
