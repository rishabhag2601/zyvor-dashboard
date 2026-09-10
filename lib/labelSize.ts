// Single source of truth for the thermal shipping-label page size (100×150mm
// / 4×6in), shared by print-labels.ts (the labels themselves) and
// pick-list.ts (the pick list appended after them) so the whole combined
// PDF is uniform. Pulled out into its own module — not re-exported from
// either of those — specifically to avoid a circular-import TDZ crash:
// print-labels.ts and pick-list.ts import functions FROM each other, and a
// top-level `const X = otherModule.Y` in either one would race the other
// module's evaluation order (confirmed live 2026-08-30: "Cannot access ...
// before initialization" at build time when this lived in print-labels.ts).
export const THERMAL_PAGE_WIDTH_PT = 288;
export const THERMAL_PAGE_HEIGHT_PT = 432;
