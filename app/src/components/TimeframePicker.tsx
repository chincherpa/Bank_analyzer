import { useTimeframeStore, TimeframePreset } from "../lib/timeframe";

const PRESETS: { value: TimeframePreset; label: string }[] = [
  { value: "lastMonth", label: "Letzten Monat" },
  { value: "thisMonth", label: "Dieser Monat" },
  { value: "thisQuarter", label: "Dieses Quartal" },
  { value: "thisYear", label: "Dieses Jahr" },
  { value: "allTime", label: "Gesamt" },
];

export function TimeframePicker() {
  const { preset, fromDate, toDate, setPreset, setCustomRange } = useTimeframeStore();

  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: "1.5rem" }}>
      {PRESETS.map((p) => (
        <button
          key={p.value}
          onClick={() => setPreset(p.value)}
          style={{ fontWeight: preset === p.value ? 700 : 400 }}
        >
          {p.label}
        </button>
      ))}
      <input type="date" value={fromDate} onChange={(e) => setCustomRange(e.target.value, toDate)} />
      <span>bis</span>
      <input type="date" value={toDate} onChange={(e) => setCustomRange(fromDate, e.target.value)} />
    </div>
  );
}
