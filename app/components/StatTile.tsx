// Shared KPI tile (redesign 2026-09-25). Replaces the per-page cards that
// used a 2px coloured top border (Today, Meta, Shipping, WhatsApp). The
// accent shows as a dot beside the label plus a soft glow in the corner.
// `accent` must be a 6-digit hex: alpha suffixes are appended to it.
export default function StatTile({ label, value, sub, accent, trend }: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent: string;
  trend?: string;
}) {
  const up = trend?.startsWith("+");
  return (
    <div className="stat-tile" style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "16px", padding: "18px 20px", position: "relative", overflow: "hidden", boxShadow: "0 1px 2px rgba(16,26,51,0.04), 0 1px 3px rgba(16,26,51,0.06)", minWidth: 0 }}>
      <div aria-hidden className="stat-tile-glow" style={{ position: "absolute", top: "-46px", right: "-46px", width: "130px", height: "130px", borderRadius: "50%", background: `radial-gradient(circle, ${accent}26 0%, transparent 70%)`, pointerEvents: "none" }} />
      <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "10px" }}>
        <span className="stat-tile-dot" style={{ width: "8px", height: "8px", borderRadius: "50%", background: accent, boxShadow: `0 0 0 3px ${accent}22`, flexShrink: 0 }} />
        <span className="stat-tile-label" style={{ fontSize: "11px", letterSpacing: "0.06em", textTransform: "uppercase", color: "#8a94aa", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div className="stat-tile-value" style={{ fontSize: "28px", fontWeight: 800, color: "#101a33", letterSpacing: "-0.03em", lineHeight: 1.05 }}>{value}</div>
        {trend && (
          <span style={{ fontSize: "11px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", color: up ? "#0f9960" : "#dc2f4a", background: up ? "rgba(15,153,96,0.1)" : "rgba(220,47,74,0.1)", whiteSpace: "nowrap" }}>
            {trend}
          </span>
        )}
      </div>
      {sub && <div style={{ fontSize: "12px", color: "#4a5670", marginTop: "8px" }}>{sub}</div>}
    </div>
  );
}
