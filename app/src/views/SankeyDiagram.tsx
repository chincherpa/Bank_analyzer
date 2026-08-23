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
import { buildSankey, descendantNames, optionFromGraph, subgraph, type SankeyGraph } from "../lib/sankey";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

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

  const renderGraph = (graph: SankeyGraph) => {
    if (!chartRef.current) return;
    const { option, height } = optionFromGraph(graph);
    if (containerRef.current) containerRef.current.style.height = `${height}px`;
    chartRef.current.resize();
    chartRef.current.setOption(option, { notMerge: true });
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
