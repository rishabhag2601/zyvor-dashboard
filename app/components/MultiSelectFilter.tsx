"use client";
import { useEffect, useRef, useState } from "react";

// Dropdown with checkboxes. An empty selection means "All" (no filter).
export interface MultiSelectOption<T extends string | number> {
  value: T;
  label: string;
  count: number;
}

export default function MultiSelectFilter<T extends string | number>({ label, options, value, onChange, disabled }: {
  label: string;
  options: MultiSelectOption<T>[];
  value: T[];
  onChange: (v: T[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const total = options.reduce((n, o) => n + o.count, 0);
  const selected = options.filter((o) => value.includes(o.value));
  const summary = selected.length === 0
    ? `All (${total})`
    : selected.length <= 2
      ? selected.map((o) => o.label).join(", ")
      : `${selected.length} selected (${selected.reduce((n, o) => n + o.count, 0)})`;

  const toggle = (v: T) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#4a5670" }}>
      {label}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        style={{
          padding: "6px 26px 6px 8px", borderRadius: "6px", fontSize: "12px",
          border: `1px solid ${value.length ? "#4a54e1" : "#d6dbe6"}`, background: value.length ? "rgba(74, 84, 225,0.08)" : "#fff",
          color: value.length ? "#4a54e1" : "#101a33", cursor: disabled ? "default" : "pointer", maxWidth: "240px", overflow: "hidden", textOverflow: "ellipsis",
          whiteSpace: "nowrap", position: "relative", textAlign: "left",
        }}
      >
        {summary}
        <span style={{ position: "absolute", right: "8px", top: "50%", transform: "translateY(-50%)", fontSize: "9px", color: "#8a94aa" }}>▼</span>
      </button>
      {open && (
        <div style={{
          position: "absolute", top: "calc(100% + 4px)", right: 0, zIndex: 50, minWidth: "220px", background: "#fff",
          border: "1px solid #e6e9f1", borderRadius: "8px", boxShadow: "0 8px 24px rgba(16,26,51,0.12)", padding: "6px 0",
        }}>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px", cursor: "pointer", color: "#101a33", borderBottom: "1px solid #e6e9f1" }}>
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
            All <span style={{ marginLeft: "auto", color: "#8a94aa" }}>{total}</span>
          </label>
          {options.map((o) => (
            <label key={String(o.value)} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px", cursor: "pointer", color: "#101a33", whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label} <span style={{ marginLeft: "auto", paddingLeft: "12px", color: "#8a94aa" }}>{o.count}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
