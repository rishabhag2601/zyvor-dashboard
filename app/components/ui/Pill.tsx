// Semantic status pill. Tone names map to the pill table in globals.css.
export type PillTone = "success" | "info" | "indigo" | "violet" | "warning" | "danger" | "neutral";

export default function Pill({ tone, children, title, style }: { tone: PillTone; children: React.ReactNode; title?: string; style?: React.CSSProperties }) {
  return <span className={`ui-pill ui-pill-${tone}`} title={title} style={style}>{children}</span>;
}

// Maps one of the pages' legacy hex colours onto a pill tone, so a badge
// that picked its colour from data keeps the same meaning.
export function toneForColor(color: string | null | undefined): PillTone {
  switch ((color ?? "").toLowerCase()) {
    case "#0f9960": case "#10b981": case "#059669": case "#16a34a": return "success";
    case "#dc2f4a": case "#ef4444": case "#dc2626": return "danger";
    case "#b45309": case "#f59e0b": case "#d97706": return "warning";
    case "#2563eb": case "#3b82f6": return "info";
    case "#4a54e1": case "#6366f1": case "#4f46e5": return "indigo";
    case "#7c3aed": case "#8b5cf6": return "violet";
    default: return "neutral";
  }
}
