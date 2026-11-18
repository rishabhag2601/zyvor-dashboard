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
    <div ref={ref} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--ink-2)", fontWeight: 500 }}>
      {label}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          height: "32px", padding: "0 26px 0 10px", borderRadius: "7px", fontSize: "12px",
          border: `1px solid ${value.length ? "var(--accent)" : "var(--border-strong)"}`, background: value.length ? "var(--accent-soft)" : "var(--surface)",
          color: value.length ? "var(--accent-text)" : "var(--ink)", fontWeight: value.length ? 600 : 500, cursor: disabled ? "default" : "pointer", maxWidth: "240px", overflow: "hidden", textOverflow: "ellipsis",
          whiteSpace: "nowrap", position: "relative", textAlign: "left",
        }}
      >
        {summary}
        <span aria-hidden style={{ position: "absolute", right: "9px", top: "50%", transform: "translateY(-50%)", fontSize: "9px", color: "var(--faint)" }}>▼</span>
      </button>
      {open && (
        <div className="ui-pop" style={{ position: "absolute", top: "calc(100% + 4px)", right: 0, zIndex: 50, minWidth: "220px", padding: "4px 0" }}>
          <label className="ui-check-row" style={{ borderBottom: "1px solid var(--divider)" }}>
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
            All <span style={{ marginLeft: "auto", color: "var(--faint)" }}>{total}</span>
          </label>
          {options.map((o) => (
            <label key={String(o.value)} className="ui-check-row" style={{ whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label} <span style={{ marginLeft: "auto", paddingLeft: "12px", color: "var(--faint)" }}>{o.count}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
