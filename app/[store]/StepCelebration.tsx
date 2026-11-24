"use client";
import { useEffect, useState } from "react";
import { Button } from "@/app/components/ui";

// Celebration shown when a setup step turns done (SetupChecklist decides
// when). Balloons and confetti behind a card where Todo, the first of the
// four agents, walks in and shakes the client's hand. Steps done while the
// client was away are celebrated on their next visit (seen list in
// localStorage, per store). Reduced motion: no balloons, no movement.

const SEEN_KEY = (store: string) => `setup-seen-done:${store}`;

// Done steps the client hasn't been shown yet. The first call in a browser
// only records what's done (no celebration for old steps).
export function unseenDoneSteps(store: string, done: string[]): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY(store));
    localStorage.setItem(SEEN_KEY(store), JSON.stringify(done));
    if (raw === null) return [];
    const seen = new Set(JSON.parse(raw) as string[]);
    return done.filter((k) => !seen.has(k));
  } catch {
    return [];
  }
}

const AGENTS = [
  { name: "Todo", color: "#c4953f" },
  { name: "Vibo", color: "#2a78d6" },
  { name: "Mega", color: "#eb6834" },
  { name: "Warrior", color: "#22b07d" },
];

const COLORS = ["#c4953f", "#2a78d6", "#eb6834", "#22b07d", "#d64a8a", "#7a5af0"];

// One agent's head, used for the row of four.
function AgentHead({ color }: { color: string }) {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden>
      <line x1="20" y1="3" x2="20" y2="9" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <circle cx="20" cy="3" r="2.5" fill={color} />
      <rect x="5" y="9" width="30" height="26" rx="10" fill={color} />
      <rect x="10" y="15" width="20" height="11" rx="5.5" fill="#15171b" />
      <circle cx="15.5" cy="20.5" r="2.2" fill="#fff" />
      <circle cx="24.5" cy="20.5" r="2.2" fill="#fff" />
    </svg>
  );
}

// Todo, arm out, and the client's hand coming in from the right. The two
// hands meet in the middle and shake (CSS below).
function TodoHandshake() {
  return (
    <svg className="stepc-scene" viewBox="0 0 320 170" aria-hidden>
      <ellipse cx="80" cy="160" rx="46" ry="6" fill="rgba(0,0,0,0.08)" />
      <g className="stepc-todo">
        <line x1="80" y1="14" x2="80" y2="28" stroke="#c4953f" strokeWidth="3" strokeLinecap="round" />
        <circle className="stepc-antenna" cx="80" cy="12" r="5" fill="#c4953f" />
        <rect x="44" y="28" width="72" height="58" rx="22" fill="#c4953f" />
        <rect x="55" y="42" width="50" height="26" rx="13" fill="#15171b" />
        <g className="stepc-eyes">
          <circle cx="68" cy="55" r="5" fill="#fff" />
          <circle cx="92" cy="55" r="5" fill="#fff" />
        </g>
        <path d="M70 76 q10 7 20 0" stroke="#7a520f" strokeWidth="3" fill="none" strokeLinecap="round" />
        <rect x="52" y="90" width="56" height="52" rx="16" fill="#d9ad5c" />
        <circle cx="80" cy="114" r="8" fill="#fbf5e9" />
        <rect x="56" y="140" width="14" height="16" rx="6" fill="#c4953f" />
        <rect x="90" y="140" width="14" height="16" rx="6" fill="#c4953f" />
        <rect x="36" y="98" width="14" height="34" rx="7" fill="#c4953f" />
      </g>
      <g className="stepc-shake">
        <g className="stepc-todo-arm">
          <rect x="104" y="100" width="58" height="14" rx="7" fill="#c4953f" />
          <rect x="150" y="96" width="24" height="22" rx="10" fill="#d9ad5c" />
        </g>
        <g className="stepc-you-arm">
          <rect x="196" y="100" width="130" height="16" rx="8" fill="#3f4550" />
          <rect x="186" y="98" width="16" height="20" rx="4" fill="#fbf5e9" />
          <rect x="160" y="97" width="34" height="22" rx="11" fill="#f1c9a5" />
          <rect x="164" y="93" width="16" height="8" rx="4" fill="#e8b88f" />
        </g>
      </g>
      <g className="stepc-sparkles">
        <path d="M170 74 l3 8 8 3 -8 3 -3 8 -3 -8 -8 -3 8 -3z" fill="#c4953f" />
        <path d="M200 60 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" fill="#2a78d6" />
        <path d="M146 62 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2z" fill="#eb6834" />
      </g>
    </svg>
  );
}

export default function StepCelebration({ stepLabel, live, onClose }: { stepLabel: string; live: boolean; onClose: () => void }) {
  const [balloons, setBalloons] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setBalloons(false), 7000);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { clearTimeout(t); window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  return (
    <div className="stepc-overlay" role="dialog" aria-modal="true" aria-labelledby="stepc-title" onClick={onClose}>
      {balloons && (
        <div className="stepc-balloons" aria-hidden>
          {Array.from({ length: 20 }, (_, i) => (
            <span key={`b${i}`} className="stepc-balloon" style={{ left: `${(i * 37) % 96 + 2}%`, background: COLORS[i % COLORS.length], animationDelay: `${(i % 7) * 0.22}s`, animationDuration: `${3.6 + (i % 4) * 0.5}s`, transform: `scale(${0.8 + (i % 3) * 0.2})` }} />
          ))}
          {Array.from({ length: 36 }, (_, i) => (
            <span key={`c${i}`} className="stepc-confetti" style={{ left: `${(i * 53) % 100}%`, background: COLORS[(i + 2) % COLORS.length], animationDelay: `${(i % 9) * 0.15}s`, animationDuration: `${2.4 + (i % 5) * 0.4}s` }} />
          ))}
        </div>
      )}
      <div className="stepc-card" onClick={(e) => e.stopPropagation()}>
        <div className="stepc-done">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="20 6 9 17 4 12" /></svg>
          {stepLabel}
        </div>
        <TodoHandshake />
        <h2 id="stepc-title" className="stepc-title">{live ? "You made it. Your agents are here!" : "You moved one step closer!"}</h2>
        <p className="stepc-sub">
          {live
            ? "Todo, Vibo, Mega and Warrior are on duty for your store now."
            : <>One step closer to meeting our <b>Todo</b>, <b>Vibo</b>, <b>Mega</b> and <b>Warrior</b> agents. Todo is already here to shake your hand.</>}
        </p>
        <div className="stepc-agents">
          {AGENTS.map((a, i) => (
            <div key={a.name} className={`stepc-agent${i === 0 ? " is-here" : ""}`} style={{ animationDelay: `${0.9 + i * 0.12}s` }}>
              <AgentHead color={a.color} />
              <span>{a.name}</span>
            </div>
          ))}
        </div>
        <Button variant="primary" onClick={onClose}>{live ? "Let's go" : "Keep going"}</Button>
      </div>
      <style>{`
        .stepc-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(21,23,27,0.45); animation: stepc-fade .25s ease-out; }
        .stepc-card { position: relative; z-index: 2; width: 100%; max-width: 440px; background: var(--surface, #fff); color: var(--ink, #15171b); border-radius: 18px; padding: 22px 22px 20px; text-align: center; box-shadow: 0 24px 60px rgba(0,0,0,0.25); border-top: 4px solid #c4953f; animation: stepc-pop .45s cubic-bezier(.2,1.4,.4,1); }
        .stepc-done { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: var(--success, #0f7a4f); background: var(--success-bg, #e6f6ee); border-radius: 999px; padding: 4px 10px; }
        .stepc-scene { display: block; width: 100%; max-width: 320px; height: auto; margin: 6px auto 0; }
        .stepc-title { font-family: var(--font-display, inherit); font-size: 22px; font-weight: 800; margin: 4px 0 6px; }
        .stepc-sub { font-size: 14px; line-height: 1.5; color: var(--ink-2, #3f4550); margin: 0 0 14px; }
        .stepc-agents { display: flex; justify-content: center; gap: 14px; margin-bottom: 16px; }
        .stepc-agent { display: flex; flex-direction: column; align-items: center; gap: 3px; font-size: 11px; font-weight: 700; color: var(--muted, #5b616c); opacity: 0.45; filter: grayscale(0.6); animation: stepc-rise .4s ease-out backwards; }
        .stepc-agent.is-here { opacity: 1; filter: none; color: #7a520f; }
        .stepc-todo { animation: stepc-walk 1s cubic-bezier(.2,.9,.3,1) both; }
        .stepc-antenna { animation: stepc-blink 1.2s ease-in-out 1s infinite; }
        .stepc-todo-arm { transform-box: fill-box; transform-origin: left center; animation: stepc-reach .5s ease-out .8s both; }
        .stepc-you-arm { animation: stepc-you .6s ease-out .9s both; }
        .stepc-shake { transform-box: view-box; animation: stepc-shake .32s ease-in-out 1.5s 6 alternate; }
        .stepc-sparkles { opacity: 0; transform-box: fill-box; transform-origin: center; animation: stepc-spark .9s ease-out 1.6s 3; }
        .stepc-balloons { position: fixed; inset: 0; pointer-events: none; z-index: 1; overflow: hidden; }
        .stepc-balloon { position: absolute; bottom: -90px; width: 44px; height: 56px; border-radius: 50% 50% 48% 48%; opacity: 0.92; animation-name: stepc-float; animation-timing-function: ease-in; animation-fill-mode: forwards; }
        .stepc-balloon::after { content: ""; position: absolute; left: 50%; top: 100%; width: 1px; height: 40px; background: rgba(0,0,0,0.25); }
        .stepc-confetti { position: absolute; top: -20px; width: 8px; height: 14px; border-radius: 2px; animation-name: stepc-fall; animation-timing-function: linear; animation-fill-mode: forwards; }
        @keyframes stepc-fade { from { opacity: 0; } }
        @keyframes stepc-pop { from { opacity: 0; transform: scale(.85) translateY(20px); } }
        @keyframes stepc-rise { from { opacity: 0; transform: translateY(8px); } }
        @keyframes stepc-walk { 0% { transform: translateX(-130px) rotate(-6deg); } 60% { transform: translateX(6px) rotate(3deg); } 100% { transform: none; } }
        @keyframes stepc-blink { 50% { fill: #fbf5e9; } }
        @keyframes stepc-reach { from { transform: scaleX(0.2); opacity: 0; } }
        @keyframes stepc-you { from { transform: translateX(150px); } }
        @keyframes stepc-shake { from { transform: translateY(-5px); } to { transform: translateY(5px); } }
        @keyframes stepc-spark { 0% { opacity: 0; transform: scale(.4); } 40% { opacity: 1; } 100% { opacity: 0; transform: scale(1.3); } }
        @keyframes stepc-float { 0% { translate: 0 0; } 50% { translate: 14px -55vh; } 100% { translate: -10px -120vh; } }
        @keyframes stepc-fall { to { transform: translateY(110vh) rotate(720deg); } }
        @media (prefers-reduced-motion: reduce) {
          .stepc-balloons { display: none; }
          .stepc-overlay, .stepc-card, .stepc-todo, .stepc-todo-arm, .stepc-you-arm, .stepc-shake, .stepc-antenna, .stepc-agent, .stepc-sparkles { animation: none; }
        }
      `}</style>
    </div>
  );
}
