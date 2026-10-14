"use client";

// Content → Video Generation → Studio (Zyvor only). Photos + brief → Claude
// writes a storyboard → Veo animates each scene → Remotion renders the reel.
// All steps run on the server (lib/videoStudio/reels.ts); this page polls.
import { useEffect, useRef, useState } from "react";
import { ASPECT_RATIOS, DEFAULT_MODEL, DURATIONS, VEO_MODELS, estimateCostInr, type VeoModel } from "@/lib/videoGen/config";

const API = "/content-automation/api/video/reels";

interface Scene { photoIndex: number; motionPrompt: string; durationSec: 4 | 6 | 8; caption: string; captionPosition: "top" | "bottom" }
interface Storyboard { title: string; scenes: Scene[]; offer: { show: boolean; headline: string; price: string; compareAt: string }; cta: string }
interface Reel {
  id: number; brief: string; aspectRatio: string; model: string; clipAudio: boolean; photoCount: number; hasMusic: boolean;
  storyboard: Storyboard | null; estClipsInr: number; planCostInr: number;
  scenes: { jobId: number; status: string; hasVideo: boolean }[];
  status: "planning" | "planned" | "generating" | "rendering" | "done" | "failed";
  renderProgress: number; hasVideo: boolean; error: string; createdAt: string; finishedAt: string | null;
}

const card: React.CSSProperties = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: 12, padding: 20, marginBottom: 20 };
const label: React.CSSProperties = { fontSize: 12, color: "#4a5670", marginBottom: 6, display: "block", fontWeight: 600 };
const inp: React.CSSProperties = {
  width: "100%", padding: "9px 11px", borderRadius: 8, border: "1px solid #d6dbe6",
  background: "#f7f8fc", color: "#101a33", fontSize: 13, fontFamily: "inherit",
};
const primaryBtn: React.CSSProperties = { padding: "10px 18px", borderRadius: 8, border: "none", cursor: "pointer", background: "#4a54e1", color: "#ffffff", fontWeight: 600, fontSize: 13 };
const smallBtn: React.CSSProperties = { fontSize: 12, color: "#4a5670", background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: 6, padding: "6px 10px", cursor: "pointer", textDecoration: "none" };
const inr = (n: number) => `₹${n.toFixed(2)}`;

const STATUS: Record<Reel["status"], { text: string; color: string }> = {
  planning: { text: "Claude is planning", color: "#b45309" },
  planned: { text: "Storyboard ready", color: "#4a54e1" },
  generating: { text: "Generating clips", color: "#b45309" },
  rendering: { text: "Rendering", color: "#b45309" },
  done: { text: "Done", color: "#0f9960" },
  failed: { text: "Failed", color: "#dc2f4a" },
};

function Segmented<T extends string | number>({ value, options, onChange, render }: { value: T; options: readonly T[]; onChange: (v: T) => void; render?: (v: T) => string }) {
  return (
    <div style={{ display: "flex", gap: 6 }}>
      {options.map((o) => (
        <button
          key={String(o)} type="button" onClick={() => onChange(o)}
          style={{
            flex: 1, padding: "7px 10px", borderRadius: 8, cursor: "pointer", fontSize: 12, fontWeight: 600,
            border: `1.5px solid ${value === o ? "#4a54e1" : "#d6dbe6"}`,
            background: value === o ? "#4a54e118" : "#f7f8fc", color: value === o ? "#4a54e1" : "#101a33",
          }}
        >
          {render ? render(o) : String(o)}
        </button>
      ))}
    </div>
  );
}

function ReelCard({ reel, spent, limit, onChanged }: { reel: Reel; spent: number; limit: number; onChanged: () => void }) {
  const [draft, setDraft] = useState<Storyboard | null>(reel.storyboard);
  const [model, setModel] = useState<VeoModel>((reel.model in VEO_MODELS ? reel.model : DEFAULT_MODEL) as VeoModel);
  const [clipAudio, setClipAudio] = useState(reel.clipAudio);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Take the server's storyboard when it changes (e.g. after Re-plan), unless the user is editing.
  const serverSb = JSON.stringify(reel.storyboard);
  const lastServerSb = useRef(serverSb);
  useEffect(() => {
    if (serverSb !== lastServerSb.current && !dirty) setDraft(reel.storyboard);
    lastServerSb.current = serverSb;
  }, [serverSb, dirty, reel.storyboard]);

  const editable = ["planned", "failed", "done"].includes(reel.status) && !!draft;
  const est = draft ? draft.scenes.reduce((s, sc) => s + estimateCostInr(model, sc.durationSec, clipAudio), 0) : 0;
  const totalSec = draft ? draft.scenes.reduce((s, sc) => s + sc.durationSec, 0) + 2.5 : 0;

  function edit(fn: (d: Storyboard) => Storyboard) {
    if (!draft) return;
    setDraft(fn(structuredClone(draft)));
    setDirty(true);
  }

  async function save(): Promise<boolean> {
    const r = await fetch(`${API}/${reel.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ storyboard: draft, model, clipAudio }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setErr(d.error || `HTTP ${r.status}`);
      return false;
    }
    setDirty(false);
    return true;
  }

  async function act(action: "produce" | "replan" | "rerender") {
    setBusy(action);
    setErr(null);
    try {
      if (action !== "replan" && dirty && !(await save())) return;
      const r = await fetch(`${API}/${reel.id}/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.error || `HTTP ${r.status}`);
      if (action === "replan") setDirty(false);
    } finally {
      setBusy(null);
      onChanged();
    }
  }

  const st = STATUS[reel.status];
  const sceneStatus = (i: number) => reel.scenes[i]?.status;

  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <b style={{ fontSize: 15, color: "#101a33" }}>{reel.storyboard?.title || `Reel #${reel.id}`}</b>
            <span style={{ fontSize: 11, fontWeight: 700, color: st.color, border: `1px solid ${st.color}55`, background: `${st.color}11`, borderRadius: 999, padding: "2px 8px" }}>{st.text}</span>
            <span style={{ fontSize: 11, color: "#8a94aa" }}>#{reel.id} · {reel.aspectRatio} · {new Date(reel.createdAt).toLocaleString("en-IN")}</span>
          </div>
          <div style={{ fontSize: 12, color: "#4a5670", marginTop: 4, whiteSpace: "pre-wrap" }}>{reel.brief}</div>
          <div style={{ fontSize: 11, color: "#8a94aa", marginTop: 4 }}>
            Claude plan {inr(reel.planCostInr)}{reel.hasMusic ? " · music track added" : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {Array.from({ length: reel.photoCount }, (_, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={`${API}/${reel.id}/photo/${i}`} alt={`Photo ${i + 1}`} title={`Photo ${i + 1}`} style={{ width: 44, height: 44, objectFit: "cover", borderRadius: 6, border: "1px solid #e6e9f1" }} />
          ))}
        </div>
      </div>

      {reel.error && <div style={{ fontSize: 12, color: "#dc2f4a", marginTop: 10, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{reel.error}</div>}
      {err && <div style={{ fontSize: 12, color: "#dc2f4a", marginTop: 10, whiteSpace: "pre-wrap" }}>{err}</div>}

      {reel.status === "planning" && <div style={{ fontSize: 13, color: "#4a5670", marginTop: 12 }}>Claude is looking at the photos and writing the storyboard (usually under a minute)…</div>}

      {reel.status === "rendering" && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, color: "#4a5670", marginBottom: 4 }}>Rendering with Remotion… {Math.round(reel.renderProgress * 100)}%</div>
          <div style={{ height: 6, background: "#e6e9f1", borderRadius: 3 }}>
            <div style={{ height: 6, width: `${Math.round(reel.renderProgress * 100)}%`, background: "#4a54e1", borderRadius: 3 }} />
          </div>
        </div>
      )}

      {reel.hasVideo && reel.status === "done" && (
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginTop: 14, flexWrap: "wrap" }}>
          <video
            src={`${API}/${reel.id}/file?v=${encodeURIComponent(reel.finishedAt ?? "")}`} controls preload="metadata"
            style={{ width: reel.aspectRatio === "9:16" ? 220 : 400, aspectRatio: reel.aspectRatio.replace(":", "/"), borderRadius: 8, background: "#101a33" }}
          />
          <a href={`${API}/${reel.id}/file?download=1`} style={smallBtn}>Download MP4</a>
        </div>
      )}

      {draft && (
        <details open={reel.status === "planned" || reel.status === "failed"} style={{ marginTop: 14 }}>
          <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600, color: "#101a33" }}>
            Storyboard · {draft.scenes.length} scenes · {totalSec.toFixed(1)} sec
          </summary>
          <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
            {draft.scenes.map((sc, i) => (
              <div key={i} style={{ border: "1px solid #e6e9f1", borderRadius: 10, padding: 12, background: "#f7f8fc" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <b style={{ fontSize: 12, color: "#4a54e1" }}>Scene {i + 1}</b>
                  <span style={{ fontSize: 11, color: "#8a94aa" }}>{sceneStatus(i) ? `clip: ${sceneStatus(i)}` : ""}</span>
                </div>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                  <div>
                    <span style={label}>Photo</span>
                    <div style={{ display: "flex", gap: 4 }}>
                      {Array.from({ length: reel.photoCount }, (_, p) => (
                        <button
                          key={p} type="button" disabled={!editable}
                          onClick={() => edit((d) => { d.scenes[i].photoIndex = p; return d; })}
                          style={{ padding: 0, width: 40, height: 40, borderRadius: 6, overflow: "hidden", cursor: editable ? "pointer" : "default", border: `3px solid ${sc.photoIndex === p ? "#4a54e1" : "#d6dbe6"}` }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`${API}/${reel.id}/photo/${p}`} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ minWidth: 170 }}>
                    <span style={label}>Length</span>
                    <Segmented value={sc.durationSec} options={DURATIONS} onChange={(v) => editable && edit((d) => { d.scenes[i].durationSec = v; return d; })} render={(v) => `${v}s`} />
                  </div>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <span style={label}>Caption</span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input style={inp} value={sc.caption} disabled={!editable} onChange={(e) => edit((d) => { d.scenes[i].caption = e.target.value; return d; })} placeholder="No caption" />
                      <select style={{ ...inp, width: 96 }} value={sc.captionPosition} disabled={!editable} onChange={(e) => edit((d) => { d.scenes[i].captionPosition = e.target.value as "top" | "bottom"; return d; })}>
                        <option value="top">Top</option>
                        <option value="bottom">Bottom</option>
                      </select>
                    </div>
                  </div>
                </div>
                <div style={{ marginTop: 8 }}>
                  <span style={label}>Motion prompt (for Veo)</span>
                  <textarea style={{ ...inp, minHeight: 64, resize: "vertical", fontSize: 12 }} value={sc.motionPrompt} disabled={!editable} onChange={(e) => edit((d) => { d.scenes[i].motionPrompt = e.target.value; return d; })} />
                </div>
                {editable && draft.scenes.length > 1 && (
                  <button type="button" style={{ ...smallBtn, marginTop: 6 }} onClick={() => edit((d) => { d.scenes.splice(i, 1); return d; })}>Remove scene</button>
                )}
              </div>
            ))}

            <div style={{ border: "1px solid #e6e9f1", borderRadius: 10, padding: 12 }}>
              <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, fontWeight: 600, color: "#101a33" }}>
                <input type="checkbox" checked={draft.offer.show} disabled={!editable} onChange={(e) => edit((d) => { d.offer.show = e.target.checked; return d; })} />
                Show offer on the last scene
              </label>
              {draft.offer.show && (
                <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 8, marginTop: 8 }}>
                  <div><span style={label}>Headline</span><input style={inp} value={draft.offer.headline} disabled={!editable} onChange={(e) => edit((d) => { d.offer.headline = e.target.value; return d; })} /></div>
                  <div><span style={label}>Price</span><input style={inp} value={draft.offer.price} disabled={!editable} onChange={(e) => edit((d) => { d.offer.price = e.target.value; return d; })} placeholder="₹999" /></div>
                  <div><span style={label}>Was</span><input style={inp} value={draft.offer.compareAt} disabled={!editable} onChange={(e) => edit((d) => { d.offer.compareAt = e.target.value; return d; })} placeholder="₹1,999" /></div>
                </div>
              )}
              <div style={{ marginTop: 8 }}>
                <span style={label}>End card line (under the logo)</span>
                <input style={inp} value={draft.cta} disabled={!editable} onChange={(e) => edit((d) => { d.cta = e.target.value; return d; })} />
              </div>
            </div>

            {editable && (
              <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                <div>
                  <span style={label}>Veo model</span>
                  <select style={inp} value={model} onChange={(e) => { setModel(e.target.value as VeoModel); setDirty(true); }}>
                    {(Object.keys(VEO_MODELS) as VeoModel[]).map((m) => <option key={m} value={m}>{VEO_MODELS[m].label}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Clip audio (Veo)</span>
                  <Segmented value={clipAudio ? "on" : "off"} options={["off", "on"] as const} onChange={(v) => { setClipAudio(v === "on"); setDirty(true); }} render={(v) => (v === "on" ? "On" : "Off")} />
                </div>
              </div>
            )}
          </div>
        </details>
      )}

      {editable && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 14, flexWrap: "wrap" }}>
          <button
            type="button" className="ca-btn" style={primaryBtn} disabled={!!busy || !limit || spent + est > limit}
            onClick={() => act("produce")}
            title="Clips that did not change are reused and not paid for again"
          >
            {busy === "produce" ? "Starting…" : reel.status === "done" ? `Regenerate changed clips & render (up to ${inr(est)})` : `Generate clips & render (${inr(est)})`}
          </button>
          {reel.status !== "planned" && reel.scenes.length > 0 && reel.scenes.every((s) => s.status === "done") && (
            <button type="button" style={smallBtn} disabled={!!busy} onClick={() => act("rerender")}>
              {busy === "rerender" ? "Starting…" : "Re-render text only (free)"}
            </button>
          )}
          {reel.status === "planned" && (
            <button type="button" style={smallBtn} disabled={!!busy} onClick={() => act("replan")}>{busy === "replan" ? "Asking Claude…" : "Re-plan with Claude"}</button>
          )}
          {dirty && <button type="button" style={smallBtn} disabled={!!busy} onClick={save}>Save edits</button>}
          {limit > 0 && spent + est > limit && <span style={{ fontSize: 12, color: "#dc2f4a" }}>Over today&apos;s limit ({inr(spent)} of {inr(limit)} spent).</span>}
        </div>
      )}
    </div>
  );
}

export default function VideoStudio({ spent, limit, onSpendChanged }: { spent: number; limit: number; onSpendChanged: () => void }) {
  const [photos, setPhotos] = useState<{ file: File; preview: string }[]>([]);
  const [brief, setBrief] = useState("");
  const [ratio, setRatio] = useState<(typeof ASPECT_RATIOS)[number]>("9:16");
  const [model, setModel] = useState<VeoModel>(DEFAULT_MODEL);
  const [clipAudio, setClipAudio] = useState(false);
  const [music, setMusic] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reels, setReels] = useState<Reel[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const musicRef = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      const r = await fetch(API);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setReels(d.reels);
      setListError(null);
    } catch (e) {
      setListError((e as Error).message);
    }
    onSpendChanged();
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = reels.some((r) => ["planning", "generating", "rendering"].includes(r.status));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 8_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  function addPhotos(list: FileList | File[]) {
    const next = [...photos];
    for (const f of Array.from(list)) {
      if (next.length >= 6) break;
      if (/^image\/(jpeg|png|webp)$/.test(f.type)) next.push({ file: f, preview: URL.createObjectURL(f) });
    }
    setPhotos(next);
  }

  async function plan() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const fd = new FormData();
      photos.forEach((p) => fd.append("photos", p.file));
      fd.set("brief", brief);
      fd.set("aspectRatio", ratio);
      fd.set("model", model);
      fd.set("clipAudio", String(clipAudio));
      if (music) fd.set("music", music);
      const r = await fetch(API, { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setSubmitError(d.error || `HTTP ${r.status}`);
      else {
        setPhotos([]);
        setBrief("");
        setMusic(null);
      }
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(false);
      load();
    }
  }

  return (
    <div>
      <div style={card}>
        <h2 style={{ fontSize: 14, margin: "0 0 4px" }}>New reel</h2>
        <p style={{ fontSize: 12, color: "#8a94aa", margin: "0 0 14px" }}>
          Claude reads your photos and brief and writes a storyboard you can edit. Then Veo animates each scene and Remotion adds captions, the offer and the Zyvor end card.
        </p>
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
          <div>
            <span style={label}>Product photos (1-6)</span>
            <div
              onClick={() => photoRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); addPhotos(e.dataTransfer.files); }}
              style={{ border: "2px dashed #d6dbe6", borderRadius: 10, padding: 12, textAlign: "center", cursor: "pointer", background: "#f7f8fc", minHeight: 110 }}
            >
              {photos.length ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {photos.map((p, i) => (
                    <div key={p.preview} style={{ position: "relative" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.preview} alt="" style={{ width: 80, height: 80, objectFit: "cover", borderRadius: 8 }} />
                      <button
                        type="button" aria-label="Remove photo"
                        onClick={(e) => { e.stopPropagation(); setPhotos(photos.filter((_, j) => j !== i)); }}
                        style={{ position: "absolute", top: 2, right: 2, width: 20, height: 20, borderRadius: 10, border: "none", background: "#101a33cc", color: "#ffffff", cursor: "pointer", fontSize: 12, lineHeight: "20px", padding: 0 }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ color: "#4a5670", fontSize: 13, paddingTop: 30 }}>Drag &amp; drop or click to add JPG, PNG or WebP photos</div>
              )}
              <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => { if (e.target.files) addPhotos(e.target.files); e.target.value = ""; }} />
            </div>
            <div style={{ marginTop: 12 }}>
              <span style={label}>Background music (optional, your own royalty-free track)</span>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button type="button" style={smallBtn} onClick={() => musicRef.current?.click()}>{music ? "Change track" : "Add MP3 / WAV / M4A"}</button>
                {music && <span style={{ fontSize: 12, color: "#4a5670" }}>{music.name} <button type="button" style={{ ...smallBtn, padding: "2px 6px" }} onClick={() => setMusic(null)}>Remove</button></span>}
              </div>
              <input ref={musicRef} type="file" accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/aac" hidden onChange={(e) => { setMusic(e.target.files?.[0] ?? null); e.target.value = ""; }} />
            </div>
          </div>
          <div style={{ display: "grid", gap: 12, alignContent: "start" }}>
            <div>
              <span style={label}>Brief</span>
              <textarea
                style={{ ...inp, minHeight: 110, resize: "vertical" }} value={brief} onChange={(e) => setBrief(e.target.value)}
                placeholder={"e.g. 15 sec reel for the new steel cuban bracelet. Diwali offer ₹999 (was ₹1,999). Premium, confident, for men."}
              />
              <div style={{ fontSize: 11, color: "#8a94aa", marginTop: 4 }}>Prices and offers appear only if you write them here; Claude never makes them up.</div>
            </div>
            <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div><span style={label}>Format</span><Segmented value={ratio} options={ASPECT_RATIOS} onChange={setRatio} /></div>
              <div><span style={label}>Clip audio (Veo)</span><Segmented value={clipAudio ? "on" : "off"} options={["off", "on"] as const} onChange={(v) => setClipAudio(v === "on")} render={(v) => (v === "on" ? "On" : "Off")} /></div>
            </div>
            <div>
              <span style={label}>Veo model</span>
              <select style={inp} value={model} onChange={(e) => setModel(e.target.value as VeoModel)}>
                {(Object.keys(VEO_MODELS) as VeoModel[]).map((m) => <option key={m} value={m}>{VEO_MODELS[m].label}</option>)}
              </select>
            </div>
            {submitError && <div style={{ color: "#dc2f4a", fontSize: 13, whiteSpace: "pre-wrap" }}>{submitError}</div>}
            <button type="button" className="ca-btn" style={primaryBtn} disabled={submitting || !photos.length || !brief.trim() || !limit || spent >= limit} onClick={plan}>
              {submitting ? "Uploading…" : "Plan reel with Claude (about ₹10-15)"}
            </button>
            <div style={{ fontSize: 11, color: "#8a94aa" }}>Nothing is sent to Veo until you approve the storyboard. Today: {inr(spent)} of {limit ? inr(limit) : "no limit set"}.</div>
          </div>
        </div>
      </div>

      {listError && <div style={{ color: "#dc2f4a", fontSize: 12, marginBottom: 8 }}>{listError}</div>}
      {reels.map((r) => <ReelCard key={r.id} reel={r} spent={spent} limit={limit} onChanged={load} />)}
    </div>
  );
}
