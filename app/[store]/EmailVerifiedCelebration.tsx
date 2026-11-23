"use client";
import { useEffect, useState } from "react";
import { Note } from "@/app/components/ui";

// Balloons + "Email verified" note on the setup checklist, once, right after
// the store's email is confirmed. Triggers: the /verify-email page's flag in
// localStorage (survives the login redirect in the same browser), or the
// checklist seeing emailVerified flip from false to true while open.
export const JUST_VERIFIED_KEY = (store: string) => `email-just-verified:${store}`;

const COLORS = ["#c4953f", "#2a78d6", "#eb6834", "#22b07d", "#d64a8a", "#7a5af0"];

export function consumeJustVerified(store: string): boolean {
  try {
    if (localStorage.getItem(JUST_VERIFIED_KEY(store)) !== "1") return false;
    localStorage.removeItem(JUST_VERIFIED_KEY(store));
    return true;
  } catch {
    return false;
  }
}

export default function EmailVerifiedCelebration({ connectWhat }: { connectWhat: string }) {
  const [balloons, setBalloons] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setBalloons(false), 6000);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      <Note kind="ok">Email verified. You can now connect {connectWhat}.</Note>
      {balloons && (
        <div className="verified-balloons" aria-hidden>
          {Array.from({ length: 18 }, (_, i) => (
            <span
              key={i}
              className="verified-balloon"
              style={{
                left: `${(i * 37) % 96 + 2}%`,
                background: COLORS[i % COLORS.length],
                animationDelay: `${(i % 6) * 0.25}s`,
                animationDuration: `${3.6 + (i % 4) * 0.5}s`,
                transform: `scale(${0.8 + (i % 3) * 0.2})`,
              }}
            />
          ))}
        </div>
      )}
      <style>{`
        .verified-balloons { position: fixed; inset: 0; pointer-events: none; z-index: 1000; overflow: hidden; }
        .verified-balloon { position: absolute; bottom: -90px; width: 44px; height: 56px; border-radius: 50% 50% 48% 48%; opacity: 0.92; animation-name: verified-rise; animation-timing-function: ease-in; animation-fill-mode: forwards; }
        .verified-balloon::after { content: ""; position: absolute; left: 50%; top: 100%; width: 1px; height: 40px; background: rgba(0,0,0,0.25); }
        @keyframes verified-rise {
          0% { translate: 0 0; }
          50% { translate: 14px -55vh; }
          100% { translate: -10px -120vh; }
        }
        @media (prefers-reduced-motion: reduce) { .verified-balloons { display: none; } }
      `}</style>
    </>
  );
}
