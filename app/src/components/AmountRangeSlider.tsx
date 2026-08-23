import { formatCents } from "../lib/format";

interface AmountRangeSliderProps {
  boundMin: number;
  boundMax: number;
  value: [number, number];
  onChange: (value: [number, number]) => void;
}

export function AmountRangeSlider({ boundMin, boundMax, value, onChange }: AmountRangeSliderProps) {
  const [selMin, selMax] = value;
  const disabled = boundMin >= boundMax;
  const range = disabled ? 1 : boundMax - boundMin;
  const minPct = ((selMin - boundMin) / range) * 100;
  const maxPct = ((selMax - boundMin) / range) * 100;

  function handleMinChange(next: number) {
    onChange([Math.min(next, selMax), selMax]);
  }

  function handleMaxChange(next: number) {
    onChange([selMin, Math.max(next, selMin)]);
  }

  return (
    <div className="amount-range-slider">
      <div className="amount-range-slider-labels">
        <span>{formatCents(selMin)}</span>
        <span>{formatCents(selMax)}</span>
      </div>
      <div className="amount-range-slider-track">
        <div
          className="amount-range-slider-fill"
          style={{ left: `${minPct}%`, right: `${100 - maxPct}%` }}
        />
        <input
          type="range"
          min={boundMin}
          max={boundMax}
          value={selMin}
          disabled={disabled}
          onChange={(e) => handleMinChange(Number(e.target.value))}
        />
        <input
          type="range"
          min={boundMin}
          max={boundMax}
          value={selMax}
          disabled={disabled}
          onChange={(e) => handleMaxChange(Number(e.target.value))}
        />
      </div>
    </div>
  );
}
