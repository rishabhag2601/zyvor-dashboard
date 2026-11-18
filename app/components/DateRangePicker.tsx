"use client";
import { useState, useEffect } from "react";
import { todayIST } from "@/lib/format";

export type DatePreset = "today" | "yesterday" | "7d" | "14d" | "30d" | "month" | "lastmonth" | "custom" | "all";

interface Props {
  defaultPreset?: DatePreset;
  onChange: (startDate: string, endDate: string) => void;
}

export function computeRange(preset: DatePreset, customStart: string, customEnd: string, today: string): [string, string] {
  const IST = 5.5 * 60 * 60 * 1000;
  const ago = (n: number) => new Date(Date.now() + IST - n * 86400000).toISOString().slice(0, 10);
  switch (preset) {
    case "today": return [today, today];
    case "yesterday": { const y = ago(1); return [y, y]; }
    case "7d": return [ago(6), today];
    case "14d": return [ago(13), today];
    case "30d": return [ago(29), today];
    case "all": return ["2000-01-01", today]; // predates any real data — simpler than special-casing "no filter" everywhere
    case "month": return [today.slice(0, 7) + "-01", today];
    case "lastmonth": {
      const [y, m] = today.split("-").map(Number);
      const lm = m === 1 ? 12 : m - 1;
      const ly = m === 1 ? y - 1 : y;
      const lastDay = new Date(y, m - 1, 0).getDate();
      return [
        `${ly}-${String(lm).padStart(2, "0")}-01`,
        `${ly}-${String(lm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
      ];
    }
    default: return [customStart || today, customEnd || today];
  }
}

const PRESETS: { id: DatePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "7d", label: "Last 7D" },
  { id: "14d", label: "Last 14D" },
  { id: "30d", label: "Last 30D" },
  { id: "month", label: "This Month" },
  { id: "lastmonth", label: "Last Month" },
  { id: "custom", label: "Custom" },
  { id: "all", label: "All-time" },
];

// Segmented control (reskin 2026-11-18): presets sit on one soft track,
// the active one is a raised white pill.
function btn(active: boolean): React.CSSProperties {
  return {
    height: "28px",
    padding: "0 11px",
    borderRadius: "7px",
    border: "none",
    background: active ? "var(--surface)" : "transparent",
    color: active ? "var(--ink)" : "var(--ink-tab)",
    boxShadow: active ? "0 1px 2px rgba(21,23,27,0.10), 0 0 0 1px rgba(21,23,27,0.05)" : "none",
    fontSize: "12px",
    fontWeight: active ? 650 : 500,
    cursor: "pointer",
    whiteSpace: "nowrap",
    transition: "background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease",
  };
}

const trackStyle: React.CSSProperties = {
  display: "inline-flex",
  gap: "2px",
  padding: "3px",
  background: "#f1f2f4",
  borderRadius: "10px",
  flexWrap: "wrap",
};

const inputStyle: React.CSSProperties = {
  background: "var(--surface)",
  border: "1px solid var(--border-strong)",
  borderRadius: "9px",
  height: "32px",
  padding: "0 10px",
  color: "var(--ink)",
  fontSize: "12px",
};

export default function DateRangePicker({ defaultPreset = "today", onChange }: Props) {
  const today = todayIST();
  const [preset, setPreset] = useState<DatePreset>(defaultPreset);
  const [customStart, setCustomStart] = useState(today);
  const [customEnd, setCustomEnd] = useState(today);

  useEffect(() => {
    const [s, e] = computeRange(preset, customStart, customEnd, today);
    onChange(s, e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, customStart, customEnd]);

  return (
    <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
      <div style={trackStyle}>
        {PRESETS.map((p) => (
          <button key={p.id} aria-pressed={preset === p.id} onClick={() => setPreset(p.id)} style={btn(preset === p.id)}>
            {p.label}
          </button>
        ))}
      </div>
      {preset === "custom" && (
        <>
          <input type="date" aria-label="Start date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} style={inputStyle} />
          <span style={{ color: "var(--faint)", fontSize: "12px" }}>→</span>
          <input type="date" aria-label="End date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} style={inputStyle} />
        </>
      )}
    </div>
  );
}
