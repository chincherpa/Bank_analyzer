import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import * as echarts from "echarts";
import { getTransactions } from "../lib/api";
import { sankeyOption } from "../lib/sankey";
import { useTimeframeStore } from "../lib/timeframe";
import { TimeframePicker } from "../components/TimeframePicker";

export function SankeyDiagram() {
  const { fromDate, toDate } = useTimeframeStore();
  const { data, isLoading, error } = useQuery({
    queryKey: ["transactions-for-sankey", fromDate, toDate],
    queryFn: () => getTransactions({ fromDate, toDate }),
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chartRef.current || !data) return;
    if (data.length === 0) {
      chartRef.current.clear();
      return;
    }
    const { option, height } = sankeyOption(data);
    if (containerRef.current) containerRef.current.style.height = `${height}px`;
    chartRef.current.resize();
    chartRef.current.setOption(option, { notMerge: true });
  }, [data]);

  return (
    <div>
      <h2>Sankey-Diagramm</h2>
      <TimeframePicker />
      {isLoading && <div>Lade...</div>}
      {error && <div>Fehler: {String(error)}</div>}
      <div className="sankey-card">
        {data && data.length === 0 && (
          <div className="sankey-empty">Keine Buchungen im gewählten Zeitraum.</div>
        )}
        <div ref={containerRef} className="sankey-chart" />
      </div>
    </div>
  );
}
