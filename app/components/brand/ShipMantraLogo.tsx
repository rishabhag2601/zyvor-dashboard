import { LOCKUP, MARK_ARROW_D, MARK_BOX, MARK_INK_D, STACKED } from "./logoPaths";

// ShipMantra brand logo ("Rising M"), drawn inline so it stays crisp and can
// follow the theme. Geometry and wordmark outlines come from logoPaths.ts,
// generated with the files in public/brand (npm run brand:export).
export const SHIPMANTRA_COLORS = {
  graphite: "#17191D",
  brass: "#C4953F",
  brassLight: "#E7C27A",
  white: "#FFFFFF",
} as const;

type Props = {
  variant?: "mark" | "lockup" | "stacked" | "app-icon";
  theme?: "light" | "dark";
  /** Height of the mark in px (the tile size for "app-icon"). */
  size?: number;
  /** Accessible name. Pass "" when visible text next to it already says ShipMantra. */
  title?: string;
  className?: string;
};

function Mark({ ink, width = 7 }: { ink: string; width?: number }) {
  const common = { fill: "none", strokeWidth: width, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  return (
    <>
      <path d={MARK_INK_D} stroke={ink} {...common} />
      <path d={MARK_ARROW_D} stroke={SHIPMANTRA_COLORS.brass} {...common} />
    </>
  );
}

export default function ShipMantraLogo({ variant = "lockup", theme = "light", size = 32, title = "ShipMantra", className }: Props) {
  const dark = theme === "dark";
  const ink = dark ? SHIPMANTRA_COLORS.white : SHIPMANTRA_COLORS.graphite;
  const mantra = dark ? SHIPMANTRA_COLORS.brassLight : SHIPMANTRA_COLORS.brass;
  const a11y = title ? { role: "img", "aria-label": title } : { "aria-hidden": true };

  if (variant === "app-icon") {
    // Thicker strokes below 40px, as in shipmantra-app-icon-small.svg.
    const small = size < 40;
    const scale = small ? 0.78 : 0.72;
    return (
      <svg viewBox="0 0 64 64" width={size} height={size} className={className} {...a11y}>
        <rect width="64" height="64" rx="15" fill={SHIPMANTRA_COLORS.graphite} />
        <g transform={`translate(32 32) scale(${scale}) translate(-32 -32)`}>
          <Mark ink={SHIPMANTRA_COLORS.white} width={small ? 8.5 : 7} />
        </g>
      </svg>
    );
  }

  if (variant === "mark") {
    const vb = `${MARK_BOX.x} ${MARK_BOX.y} ${MARK_BOX.w} ${MARK_BOX.h}`;
    return (
      <svg viewBox={vb} height={size} width={(size * MARK_BOX.w) / MARK_BOX.h} className={className} {...a11y}>
        <Mark ink={ink} />
      </svg>
    );
  }

  const art = variant === "stacked" ? STACKED : LOCKUP;
  const [, , vbW, vbH] = art.viewBox.split(" ").map(Number);
  // `size` is the mark's height, so scale the whole lockup from it.
  const height = (size * art.height) / MARK_BOX.h;
  return (
    <svg viewBox={art.viewBox} height={height} width={(height * vbW) / vbH} className={className} {...a11y}>
      <Mark ink={ink} />
      <path d={art.ship} fill={ink} />
      <path d={art.mantra} fill={mantra} />
    </svg>
  );
}
