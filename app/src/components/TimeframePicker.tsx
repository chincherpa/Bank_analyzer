import {
  useTimeframeStore,
  TimeframePreset,
  isWholeMonth,
  isWholeYear,
  shiftWholeMonth,
  shiftWholeYear,
  shiftByRangeLength,
} from "../lib/timeframe";

const PRESETS: { value: TimeframePreset; label: string }[] = [
  { value: "lastMonth", label: "Letzten Monat" },
  { value: "thisMonth", label: "Dieser Monat" },
  { value: "thisQuarter", label: "Dieses Quartal" },
  { value: "thisYear", label: "Dieses Jahr" },
  { value: "last12Months", label: "Letzte 12 Monate" },
  { value: "lastYear", label: "Letztes Jahr" },
  { value: "allTime", label: "Gesamt" },
];

export function TimeframePicker() {
  const { preset, fromDate, toDate, setPreset, setCustomRange } = useTimeframeStore();

  function shift(direction: 1 | -1) {
    if (isWholeYear(fromDate, toDate)) {
      const next = shiftWholeYear(fromDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    } else if (isWholeMonth(fromDate, toDate)) {
      const next = shiftWholeMonth(fromDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    } else {
      const next = shiftByRangeLength(fromDate, toDate, direction);
      setCustomRange(next.fromDate, next.toDate);
    }
  }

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
      <button onClick={() => shift(-1)} aria-label="Zeitraum zurück" title="Zeitraum zurück">
        ←
      </button>
      <input type="date" value={fromDate} onChange={(e) => setCustomRange(e.target.value, toDate)} />
      <span>bis</span>
      <input type="date" value={toDate} onChange={(e) => setCustomRange(fromDate, e.target.value)} />
      <button onClick={() => shift(1)} aria-label="Zeitraum vor" title="Zeitraum vor">
        →
      </button>
    </div>
  );
}
