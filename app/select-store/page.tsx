"use client";
import { useEffect, useState } from "react";
import { STORES, STORE_IDS, type StoreId } from "@/lib/stores";

type PickerStore = { id: string; name: string; domain: string; tagline: string; color: string; initial: string };

export default function SelectStorePage() {
  const [selecting, setSelecting] = useState<StoreId | null>(null);
  const [error, setError] = useState("");
  // Which stores to offer comes from /api/store/mine: a signup store's user
  // sees only their own stores. Until it answers, nothing is listed (so a
  // client never sees the other stores flash by); if it fails, the three
  // original stores, as before.
  const [stores, setStores] = useState<PickerStore[] | null>(null);
  useEffect(() => {
    fetch("/api/store/mine")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { stores: PickerStore[] }) => setStores(d.stores))
      .catch(() => setStores(STORE_IDS.map((id) => STORES[id])));
  }, []);

  async function choose(id: StoreId) {
    setSelecting(id);
    setError("");
    try {
      const res = await fetch("/api/store", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store: id }),
      });
      if (!res.ok) throw new Error();
      window.location.href = `/${id}`;
    } catch {
      setError("Could not select store. Try again.");
      setSelecting(null);
    }
  }

  return (
    <div className="ss-root">
      <style>{`
        .ss-root {
          min-height: 100vh;
          background: #f8f9fb;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
          position: relative;
          overflow: hidden;
          font-family: inherit;
        }
        /* ambient brand-colored glows */
        .ss-root::before, .ss-root::after {
          content: "";
          position: absolute;
          border-radius: 50%;
          filter: blur(110px);
          pointer-events: none;
        }
        .ss-root::before {
          width: 520px; height: 520px;
          left: -140px; top: -160px;
          background: radial-gradient(circle, rgba(79, 70, 229,0.16), transparent 70%);
        }
        .ss-root::after {
          width: 520px; height: 520px;
          right: -140px; bottom: -160px;
          background: radial-gradient(circle, rgba(16,185,129,0.10), transparent 70%);
        }
        .ss-grain {
          position: absolute; inset: 0; pointer-events: none;
          background-image: radial-gradient(rgba(79, 70, 229,0.025) 1px, transparent 1px);
          background-size: 26px 26px;
          mask-image: radial-gradient(ellipse at center, black 30%, transparent 75%);
        }
        .ss-wrap {
          width: 100%;
          max-width: 860px;
          position: relative;
          z-index: 1;
        }
        .ss-head {
          text-align: center;
          margin-bottom: 44px;
          animation: ss-up 0.5s ease both;
        }
        .ss-badge {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          color: #52607a;
          border: 1px solid #f3f4f8;
          background: rgba(79, 70, 229,0.02);
          border-radius: 999px;
          padding: 6px 14px;
          margin-bottom: 18px;
        }
        .ss-badge-dot {
          width: 6px; height: 6px; border-radius: 50%;
          background: #4f46e5;
          box-shadow: 0 0 8px #4f46e5;
        }
        .ss-title {
          font-size: 34px;
          font-weight: 800;
          letter-spacing: -0.03em;
          background: linear-gradient(180deg, #1e293b 20%, #52607a 100%);
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          margin: 0 0 10px;
        }
        .ss-sub {
          font-size: 14px;
          color: #52607a;
          max-width: 460px;
          margin: 0 auto;
          line-height: 1.55;
        }
        .ss-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 18px;
          align-items: stretch;
        }
        @media (max-width: 720px) {
          .ss-grid { grid-template-columns: 1fr; max-width: 380px; margin: 0 auto; }
        }
        .ss-card {
          --accent: #4f46e5;
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          gap: 0;
          background: linear-gradient(180deg, rgba(79, 70, 229,0.035), rgba(79, 70, 229,0.012) 60%);
          border: 1px solid #f3f4f8;
          border-radius: 18px;
          padding: 34px 24px 26px;
          cursor: pointer;
          overflow: hidden;
          transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.3, 1), border-color 0.22s, box-shadow 0.22s;
          animation: ss-up 0.5s ease both;
          font-family: inherit;
        }
        .ss-card:nth-child(1) { animation-delay: 0.06s; }
        .ss-card:nth-child(2) { animation-delay: 0.14s; }
        .ss-card:nth-child(3) { animation-delay: 0.22s; }
        /* top accent line */
        .ss-card::before {
          content: "";
          position: absolute;
          top: 0; left: 18%; right: 18%;
          height: 2px;
          border-radius: 999px;
          background: linear-gradient(90deg, transparent, var(--accent), transparent);
          opacity: 0.7;
          transition: opacity 0.22s, left 0.3s, right 0.3s;
        }
        /* soft interior glow behind the logo */
        .ss-card::after {
          content: "";
          position: absolute;
          top: -70px; left: 50%;
          width: 240px; height: 170px;
          transform: translateX(-50%);
          background: radial-gradient(ellipse at center, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%);
          opacity: 0.55;
          pointer-events: none;
          transition: opacity 0.25s;
        }
        .ss-card:hover:not(:disabled) {
          transform: translateY(-5px);
          border-color: color-mix(in srgb, var(--accent) 55%, #f3f4f8);
          box-shadow:
            0 18px 40px -18px color-mix(in srgb, var(--accent) 45%, transparent),
            0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent) inset;
        }
        .ss-card:hover:not(:disabled)::before { opacity: 1; left: 8%; right: 8%; }
        .ss-card:hover:not(:disabled)::after { opacity: 0.9; }
        .ss-card:disabled { cursor: wait; }
        .ss-card.ss-dim { opacity: 0.38; filter: saturate(0.4); }
        .ss-logo {
          width: 58px; height: 58px;
          border-radius: 16px;
          display: flex; align-items: center; justify-content: center;
          font-weight: 800; font-size: 26px; color: #ffffff;
          background: linear-gradient(145deg, color-mix(in srgb, var(--accent) 100%, white 12%), color-mix(in srgb, var(--accent) 80%, black 25%));
          box-shadow:
            0 10px 24px -8px color-mix(in srgb, var(--accent) 65%, transparent),
            0 0 0 1px rgba(79, 70, 229,0.14) inset;
          margin-bottom: 18px;
          transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.3, 1);
        }
        .ss-card:hover:not(:disabled) .ss-logo { transform: scale(1.07) rotate(-3deg); }
        .ss-name {
          font-size: 19px;
          font-weight: 750;
          color: #1e293b;
          letter-spacing: -0.01em;
        }
        .ss-domain {
          display: inline-block;
          font-size: 11.5px;
          font-weight: 600;
          color: var(--accent);
          background: color-mix(in srgb, var(--accent) 12%, transparent);
          border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
          border-radius: 999px;
          padding: 3px 11px;
          margin-top: 9px;
        }
        .ss-tag {
          font-size: 12.5px;
          color: #52607a;
          line-height: 1.5;
          margin-top: 12px;
          flex: 1;
        }
        .ss-enter {
          margin-top: 18px;
          font-size: 12px;
          font-weight: 650;
          letter-spacing: 0.04em;
          color: #52607a;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          transition: color 0.2s;
        }
        .ss-enter .ss-arrow { transition: transform 0.2s; }
        .ss-card:hover:not(:disabled) .ss-enter { color: var(--accent); }
        .ss-card:hover:not(:disabled) .ss-arrow { transform: translateX(3px); }
        .ss-spin {
          width: 13px; height: 13px;
          border: 2px solid color-mix(in srgb, var(--accent) 30%, transparent);
          border-top-color: var(--accent);
          border-radius: 50%;
          animation: ss-rot 0.7s linear infinite;
        }
        .ss-error {
          text-align: center;
          margin-top: 22px;
          font-size: 13px;
          color: #dc2626;
          animation: ss-up 0.3s ease both;
        }
        .ss-foot {
          text-align: center;
          margin-top: 34px;
          font-size: 11.5px;
          color: #94a0b8;
          letter-spacing: 0.02em;
          animation: ss-up 0.5s ease 0.3s both;
        }
        @keyframes ss-up {
          from { opacity: 0; transform: translateY(14px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes ss-rot { to { transform: rotate(360deg); } }
      `}</style>

      <div className="ss-grain" />

      <div className="ss-wrap">
        <div className="ss-head">
          <div className="ss-badge"><span className="ss-badge-dot" />Store Dashboard</div>
          <h1 className="ss-title">Choose your store</h1>
          <p className="ss-sub">
            Orders, ads, P&amp;L and content tools — everything is scoped to the store you pick.
            You can switch anytime from the sidebar.
          </p>
        </div>

        <div className="ss-grid">
          {(stores ?? []).map((s) => {
            const id = s.id;
            const busy = selecting === id;
            const dim = selecting !== null && !busy;
            return (
              <button
                key={id}
                onClick={() => choose(id)}
                disabled={selecting !== null}
                className={`ss-card${dim ? " ss-dim" : ""}`}
                style={{ ["--accent" as string]: s.color }}
              >
                <div className="ss-logo">{s.initial}</div>
                <div className="ss-name">{s.name}</div>
                <div className="ss-domain">{s.domain}</div>
                <div className="ss-tag">{s.tagline}</div>
                <div className="ss-enter">
                  {busy ? (
                    <>
                      <span className="ss-spin" />
                      Opening…
                    </>
                  ) : (
                    <>
                      Enter store <span className="ss-arrow">→</span>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {error && <div className="ss-error">{error}</div>}

        <div className="ss-foot">{stores ? `${stores.length} ${stores.length === 1 ? "store" : "stores"} · ` : ""}Towish Platform</div>
      </div>
    </div>
  );
}
