"use client";
import { useLayoutEffect, useState } from "react";

// Positions a popover with position:fixed under its anchor, so a table's
// overflow:auto wrapper can't clip it. The popover stays in the same DOM
// spot (outside-click checks and mouse-leave keep working); only its
// coordinates change. Follows the anchor on scroll and resize.
export function useAnchoredPosition(open: boolean, anchor: React.RefObject<HTMLElement | null>, align: "left" | "right" = "left", gap = 4): React.CSSProperties | undefined {
  const [pos, setPos] = useState<React.CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) { setPos(undefined); return; }
    const update = () => {
      const el = anchor.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      const flip = below < 240 && r.top > below;
      setPos({
        position: "fixed",
        ...(flip ? { bottom: window.innerHeight - r.top + gap, top: "auto" } : { top: r.bottom + gap, bottom: "auto" }),
        ...(align === "right" ? { right: Math.max(8, window.innerWidth - r.right), left: "auto" } : { left: Math.max(8, r.left), right: "auto" }),
        marginTop: 0,
      });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, anchor, align, gap]);
  return pos;
}
