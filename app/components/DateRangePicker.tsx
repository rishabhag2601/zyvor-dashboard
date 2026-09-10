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

function btn(active: boolean): React.CSSProperties {
  return {
    padding: "5px 12px",
    borderRadius: "7px",
    border: `1px solid ${active ? "rgba(79, 70, 229,0.4)" : "#e7e9ef"}`,
    background: active ? "rgba(79, 70, 229,0.12)" : "transparent",
    color: active ? "#1e293b" : "#52607a",
    fontSize: "12px",
    fontWeight: active ? 600 : 400,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

const inputStyle: React.CSSProperties = {
  background: "#ffffff",
  border: "1px solid #d8dbe3",
  borderRadius: "7px",
  padding: "5px 10px",
  color: "#1e293b",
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
    <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
      {PRESETS.map((p) => (
        <button key={p.id} onClick={() => setPreset(p.id)} style={btn(preset === p.id)}>
          {p.label}
        </button>
      ))}
      {preset === "custom" && (
        <>
          <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} style={inputStyle} />
          <span style={{ color: "#94a0b8", fontSize: "12px" }}>→</span>
          <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} style={inputStyle} />
        </>
      )}
    </div>
  );
}
