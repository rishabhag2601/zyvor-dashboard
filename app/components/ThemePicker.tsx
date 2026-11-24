"use client";

import { useState } from "react";
import { THEMES, THEME_COOKIE, type ThemeId } from "@/lib/themes";

// Row of colour circles in the sidebar. Clicking one sets data-theme-palette
// on <html> (every token in globals.css follows it) and remembers the choice
// in a cookie for a year, so the server renders it on the next load.
export default function ThemePicker({ initial }: { initial: ThemeId }) {
  const [current, setCurrent] = useState<ThemeId>(initial);

  const pick = (id: ThemeId) => {
    setCurrent(id);
    document.documentElement.dataset.themePalette = id;
    document.cookie = `${THEME_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <div className="theme-picker" role="radiogroup" aria-label="Dashboard theme">
      {THEMES.map((t) => (
        <button
          key={t.id}
          type="button"
          role="radio"
          aria-checked={current === t.id}
          aria-label={t.name}
          title={t.name}
          className="theme-swatch"
          onClick={() => pick(t.id)}
          style={{
            background: "ring" in t ? `linear-gradient(135deg, ${t.ring} 50%, ${t.swatch} 50%)` : t.swatch,
          }}
        />
      ))}
    </div>
  );
}
