import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
// Tree-shaken echarts build: pulling in all of `echarts` costs ~1 MB, of which
// this view only needs the sankey chart, tooltips and the canvas renderer.
import * as echarts from "echarts/core";
import { SankeyChart } from "echarts/charts";
import { TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsType } from "echarts/core";

echarts.use([SankeyChart, TooltipComponent, CanvasRenderer]);
import { getTransactions } from "../lib/api";
import { buildSankey, descendantNames, optionFromGraph, subgraph, type SankeyGraph, type SankeyMode } from "../lib/sankey";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

const MODE_STORAGE_KEY = "sankey-mode";

function loadMode(): SankeyMode {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === "compact" ? "compact" : "detailed";
  } catch {
    return "detailed";
  }
}

function saveMode(mode: SankeyMode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // storage unavailable (private window etc.) — the toggle still works for this session
  }
}

export function SankeyDiagram() {
  const { fromDate, toDate } = useTimeframeStore();
  const { data, isLoading, error } = useQuery({
    queryKey: ["transactions-for-sankey", fromDate, toDate],
    queryFn: () => getTransactions({ fromDate, toDate }),
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const graphRef = useRef<SankeyGraph | null>(null);
  // Mirrors `focus` so the click handler (registered once, see below) always sees
  // the current value without needing to re-subscribe on every focus change.
  const focusKeyRef = useRef<string | null>(null);
  const [focus, setFocus] = useState<{ key: string; display: string } | null>(null);
  const [mode, setMode] = useState<SankeyMode>(loadMode);
  // Same trick as focusKeyRef: the click handler renders with whatever mode is current.
  const modeRef = useRef<SankeyMode>(mode);
  modeRef.current = mode;
  // The graph currently on screen (full graph or a focused subgraph), so a mode
  // switch can re-render it without losing the drill-down.
  const shownGraphRef = useRef<SankeyGraph | null>(null);

  const renderGraph = (graph: SankeyGraph) => {
    if (!chartRef.current) return;
    shownGraphRef.current = graph;
    const { option, height } = optionFromGraph(graph, modeRef.current);
    if (containerRef.current) containerRef.current.style.height = `${height}px`;
    chartRef.current.resize();
    chartRef.current.setOption(option, { notMerge: true });
  };

  const changeMode = (next: SankeyMode) => {
    setMode(next);
    saveMode(next);
    modeRef.current = next;
    if (shownGraphRef.current) renderGraph(shownGraphRef.current);
  };

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;

    chart.on("click", (params: any) => {
      if (params.dataType !== "node" || !graphRef.current) return;
      const clickedKey = params.data.name as string;
      // Clicking the currently focused node again zooms back out.
      if (focusKeyRef.current === clickedKey) {
        focusKeyRef.current = null;
        setFocus(null);
        renderGraph(graphRef.current);
        return;
      }
      const reachable = descendantNames(graphRef.current.links, clickedKey);
      if (reachable.size <= 1) return; // terminal node, nothing downstream to zoom into
      const sub = subgraph(graphRef.current, reachable);
      focusKeyRef.current = clickedKey;
      setFocus({ key: clickedKey, display: params.data.display as string });
      renderGraph(sub);
    });

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!chartRef.current || !data) return;
    if (data.length === 0) {
      chartRef.current.clear();
      graphRef.current = null;
      shownGraphRef.current = null;
      return;
    }
    const graph = buildSankey(data);
    graphRef.current = graph;
    focusKeyRef.current = null;
    setFocus(null);
    renderGraph(graph);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const resetFocus = () => {
    focusKeyRef.current = null;
    setFocus(null);
    if (graphRef.current) renderGraph(graphRef.current);
  };

  return (
    <div>
      <h2>Sankey-Diagramm</h2>
      <TimeframePicker />
      <div className="sankey-mode" role="group" aria-label="Ansicht">
        <button
          onClick={() => changeMode("compact")}
          aria-pressed={mode === "compact"}
          title="Gesamtansicht mit begrenzter Höhe"
        >
          Kompakt
        </button>
        <button
          onClick={() => changeMode("detailed")}
          aria-pressed={mode === "detailed"}
          title="Höhe wächst mit der Anzahl Einträge, alle Beschriftungen sichtbar"
        >
          Ausführlich
        </button>
      </div>
      {isLoading && <div>Lade...</div>}
      {error && <div>Fehler: {String(error)}</div>}
      {focus && (
        <div className="sankey-breadcrumb">
          <span>Fokus: {focus.display}</span>
          <button onClick={resetFocus}>Zurück zur Gesamtübersicht</button>
        </div>
      )}
      <div className="sankey-card">
        {data && data.length === 0 && (
          <div className="sankey-empty">Keine Buchungen im gewählten Zeitraum.</div>
        )}
        <div ref={containerRef} className="sankey-chart" />
      </div>
    </div>
  );
}
