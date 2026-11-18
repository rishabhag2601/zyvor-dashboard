// Shared KPI tile (reskin 2026-11-18): label 12px muted, value in Archivo
// 24px, optional sub-line, and a 3px top edge in the tile's colour.
// `accent` must be a 6-digit hex (callers keep passing the same colours).
export default function StatTile({ label, value, sub, accent, trend }: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent: string;
  trend?: string;
}) {
  const up = trend?.startsWith("+");
  return (
    <div
      className="stat-tile"
      style={{ ["--tile-accent" as string]: TILE_EDGE[accent.toLowerCase()] ?? accent, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "12px", padding: "16px 18px 15px", position: "relative", overflow: "hidden", minWidth: 0 }}
    >
      <div className="stat-tile-label" style={{ fontSize: "12px", color: "var(--muted)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", marginBottom: "8px" }}>{label}</div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div className="stat-tile-value" style={{ fontFamily: "var(--font-display), var(--font-sans), sans-serif", fontSize: "24px", fontWeight: 800, color: "var(--ink)", letterSpacing: "-0.02em", lineHeight: 1.1, fontVariantNumeric: "tabular-nums" }}>{value}</div>
        {trend && (
          <span className={`ui-pill ui-pill-${up ? "success" : "danger"}`}>{trend}</span>
        )}
      </div>
      {sub && <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "6px" }}>{sub}</div>}
    </div>
  );
}

// Old palette accents → the reskin's tile edges (Total = brass, Delivered =
// green, In Transit = blue, RTO = red, Cost = amber). Unknown colours pass
// through unchanged.
const TILE_EDGE: Record<string, string> = {
  "#4a54e1": "var(--accent)",
  "#6366f1": "var(--accent)",
  "#0f9960": "#1a8a5c",
  "#2563eb": "#2f66d0",
  "#dc2f4a": "#c8372d",
  "#b45309": "#c47a12",
};
