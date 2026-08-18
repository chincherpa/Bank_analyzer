import { create } from "zustand";

function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export type TimeframePreset = "thisMonth" | "lastMonth" | "thisQuarter" | "thisYear" | "allTime" | "custom";

interface TimeframeState {
  preset: TimeframePreset;
  fromDate: string;
  toDate: string;
  setPreset: (preset: TimeframePreset) => void;
  setCustomRange: (fromDate: string, toDate: string) => void;
}

function rangeForPreset(preset: TimeframePreset): { fromDate: string; toDate: string } {
  const now = new Date();
  const today = isoDate(now);
  switch (preset) {
    case "thisMonth": {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "lastMonth": {
      const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), 0);
      return { fromDate: isoDate(from), toDate: isoDate(to) };
    }
    case "thisQuarter": {
      const q = Math.floor(now.getMonth() / 3);
      const from = new Date(now.getFullYear(), q * 3, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "thisYear": {
      const from = new Date(now.getFullYear(), 0, 1);
      return { fromDate: isoDate(from), toDate: today };
    }
    case "allTime":
      return { fromDate: "2000-01-01", toDate: today };
    default:
      return { fromDate: today, toDate: today };
  }
}

export const useTimeframeStore = create<TimeframeState>((set) => ({
  preset: "thisYear",
  ...rangeForPreset("thisYear"),
  setPreset: (preset) => set({ preset, ...rangeForPreset(preset) }),
  setCustomRange: (fromDate, toDate) => set({ preset: "custom", fromDate, toDate }),
}));
