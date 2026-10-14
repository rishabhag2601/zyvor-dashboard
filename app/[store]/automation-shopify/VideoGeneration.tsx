"use client";

// Content → Video Generation (Zyvor only). Veo image-to-video on Vertex AI.
// Jobs run in the background on the server (lib/videoGen/jobs.ts); this page
// starts them and polls the list.
import { useEffect, useRef, useState } from "react";
import {
  ASPECT_RATIOS, DEFAULT_MODEL, DURATIONS, PRICES_CHECKED, VEO_MODELS,
  estimateCostInr, suggestPrompt, type VeoModel,
} from "@/lib/videoGen/config";
import VideoStudio from "./VideoStudio";

// Studio (Claude plans the storyboard) calls the paid Anthropic API, which the
// owner does not want to pay for (2026-10-14: storyboards are done by hand in
// the Claude and Gemini apps instead). Built and kept, but hidden. Set to true
// to show it again.
const STUDIO_ENABLED = false;

const API = "/content-automation/api/video";

interface Product { id: string; title: string; productType: string; status: string; images: string[] }
interface Job {
  id: number; productTitle: string; prompt: string; model: string; aspectRatio: string; durationSec: number;
  audio: boolean; status: "queued" | "running" | "done" | "failed"; estCostInr: number; error: string;
  createdAt: string; finishedAt: string | null; hasSource: boolean; hasVideo: boolean; started: boolean;
}

const card: React.CSSProperties = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: 12, padding: 20, marginBottom: 20 };
const label: React.CSSProperties = { fontSize: 12, color: "#4a5670", marginBottom: 6, display: "block", fontWeight: 600 };
const inp: React.CSSProperties = {
  width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #d6dbe6",
  background: "#f7f8fc", color: "#101a33", fontSize: 14, fontFamily: "inherit",
};
const primaryBtn: React.CSSProperties = { padding: "10px 18px", borderRadius: 8, border: "none", cursor: "pointer", background: "#4a54e1", color: "#ffffff", fontWeight: 600, fontSize: 13 };
const smallBtn: React.CSSProperties = { fontSize: 12, color: "#4a5670", background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: 6, padding: "5px 10px", cursor: "pointer", textDecoration: "none" };

const STATUS: Record<Job["status"], { text: string; color: string }> = {
  queued: { text: "Queued", color: "#8a94aa" },
  running: { text: "Generating", color: "#b45309" },
  done: { text: "Done", color: "#0f9960" },
  failed: { text: "Failed", color: "#dc2f4a" },
};

const inr = (n: number) => `₹${n.toFixed(2)}`;

// Shopify CDN resize: add ?width= without breaking an existing query string.
function thumb(u: string, width: number): string {
  try {
    const url = new URL(u);
    url.searchParams.set("width", String(width));
    return url.toString();
  } catch {
    return u;
  }
}

function Segmented<T extends string | number>({ value, options, onChange, render }: { value: T; options: readonly T[]; onChange: (v: T) => void; render?: (v: T) => string }) {
  return (
    <div style={{ display: "flex", gap: 6 }}>
      {options.map((o) => (
        <button
          key={String(o)} type="button" onClick={() => onChange(o)}
          style={{
            flex: 1, padding: "8px 10px", borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: 600,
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

export default function VideoGeneration() {
  const [source, setSource] = useState<"shopify" | "upload">("shopify");
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [product, setProduct] = useState<Product | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<VeoModel>(DEFAULT_MODEL);
  const [ratio, setRatio] = useState<(typeof ASPECT_RATIOS)[number]>("9:16");
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]>(8);
  const [audio, setAudio] = useState(false);

  const [jobs, setJobs] = useState<Job[]>([]);
  const [spent, setSpent] = useState(0);
  const [limit, setLimit] = useState(0);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<number | null>(null);
  const [mode, setMode] = useState<"studio" | "clip">(STUDIO_ENABLED ? "studio" : "clip");

  const est = estimateCostInr(model, duration, audio);
  const overLimit = !limit || spent + est > limit;
  const hasImage = source === "shopify" ? !!imageUrl : !!file;

  async function loadProducts(q: string) {
    setLoadingProducts(true);
    setProductsError(null);
    try {
      const r = await fetch(`${API}/products?q=${encodeURIComponent(q)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setProducts(d.products);
    } catch (e) {
      setProductsError((e as Error).message);
    } finally {
      setLoadingProducts(false);
    }
  }

  async function loadJobs() {
    try {
      const r = await fetch(`${API}/jobs`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setJobs(d.jobs);
      setSpent(d.spentTodayInr);
      setLimit(d.dailyLimitInr);
      setJobsError(null);
    } catch (e) {
      setJobsError((e as Error).message);
    }
  }

  useEffect(() => {
    loadProducts("");
    loadJobs();
  }, []);

  // Poll while anything is in progress.
  const active = jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!active) return;
    const t = setInterval(loadJobs, 10_000);
    return () => clearInterval(t);
  }, [active]);

  function pickProduct(p: Product) {
    setProduct(p);
    setImageUrl(p.images[0]);
    setTitle(p.title);
    if (!prompt.trim()) setPrompt(suggestPrompt(p.title, p.productType));
  }

  function pickFile(f: File) {
    setFile(f);
    setFilePreview(URL.createObjectURL(f));
  }

  async function generate() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const fd = new FormData();
      fd.set("prompt", prompt);
      fd.set("model", model);
      fd.set("aspectRatio", ratio);
      fd.set("durationSec", String(duration));
      fd.set("audio", String(audio));
      fd.set("productTitle", title);
      if (source === "upload" && file) fd.set("image", file);
      if (source === "shopify" && imageUrl) fd.set("imageUrl", imageUrl);
      const r = await fetch(`${API}/jobs`, { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setSubmitError(d.job?.error || d.error || `HTTP ${r.status}`);
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(false);
      loadJobs();
    }
  }

  async function retry(id: number) {
    setRetrying(id);
    try {
      const r = await fetch(`${API}/jobs/${id}/retry`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) alert(d.job?.error || d.error || `HTTP ${r.status}`);
    } finally {
      setRetrying(null);
      loadJobs();
    }
  }

  return (
    <div>
      {STUDIO_ENABLED && (
        <div style={{ maxWidth: 460, marginBottom: 16 }}>
          <Segmented value={mode} options={["studio", "clip"] as const} onChange={setMode} render={(v) => (v === "studio" ? "Studio: Claude plans a reel" : "Single clip")} />
        </div>
      )}
      {mode === "studio" ? <VideoStudio spent={spent} limit={limit} onSpendChanged={loadJobs} /> : <>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, alignItems: "start" }}>
        {/* Source */}
        <div style={card}>
          <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>1 · Product photo</h2>
          <div style={{ marginBottom: 12 }}>
            <Segmented value={source} options={["shopify", "upload"] as const} onChange={setSource} render={(v) => (v === "shopify" ? "Shopify product" : "Upload photo")} />
          </div>

          {source === "shopify" ? (
            <div>
              <form onSubmit={(e) => { e.preventDefault(); loadProducts(query); }} style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input style={inp} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Zyvor products…" />
                <button type="submit" style={smallBtn}>Search</button>
              </form>
              {productsError && <div style={{ color: "#dc2f4a", fontSize: 12, marginBottom: 8 }}>{productsError}</div>}
              {loadingProducts && <div style={{ color: "#8a94aa", fontSize: 12 }}>Loading…</div>}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(92px, 1fr))", gap: 8, maxHeight: 280, overflowY: "auto" }}>
                {products.map((p) => (
                  <button
                    key={p.id} type="button" onClick={() => pickProduct(p)} title={p.title}
                    style={{
                      padding: 4, borderRadius: 8, cursor: "pointer", textAlign: "left", background: "#ffffff",
                      border: `2px solid ${product?.id === p.id ? "#4a54e1" : "#e6e9f1"}`,
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumb(p.images[0], 200)} alt="" style={{ width: "100%", aspectRatio: "1/1", objectFit: "cover", borderRadius: 6 }} />
                    <div style={{ fontSize: 10, color: "#4a5670", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.title}</div>
                  </button>
                ))}
              </div>
              {product && product.images.length > 1 && (
                <div style={{ marginTop: 12 }}>
                  <span style={label}>Image to animate</span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {product.images.map((u) => (
                      <button key={u} type="button" onClick={() => setImageUrl(u)} style={{ padding: 0, border: `3px solid ${imageUrl === u ? "#4a54e1" : "#d6dbe6"}`, borderRadius: 8, cursor: "pointer", overflow: "hidden", width: 60, height: 60 }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={thumb(u, 120)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files[0]) pickFile(e.dataTransfer.files[0]); }}
              style={{ border: "2px dashed #d6dbe6", borderRadius: 10, padding: 16, textAlign: "center", cursor: "pointer", background: "#f7f8fc" }}
            >
              {filePreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={filePreview} alt="preview" style={{ maxHeight: 220, maxWidth: "100%", borderRadius: 8 }} />
              ) : (
                <div style={{ color: "#4a5670", fontSize: 13 }}>Drag &amp; drop or click to choose a JPG, PNG or WebP</div>
              )}
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files?.[0] && pickFile(e.target.files[0])} />
            </div>
          )}
        </div>

        {/* Settings */}
        <div style={card}>
          <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>2 · Video settings</h2>
          <div style={{ display: "grid", gap: 12 }}>
            <div>
              <label style={label}>Product title</label>
              <input style={inp} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Used for the suggested prompt and the file name" />
            </div>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span style={{ ...label, marginBottom: 0 }}>Prompt</span>
                <button type="button" style={smallBtn} onClick={() => setPrompt(suggestPrompt(title, product?.productType))}>Suggest prompt</button>
              </div>
              <textarea style={{ ...inp, minHeight: 130, resize: "vertical", fontSize: 13 }} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the motion, camera and light…" />
            </div>
            <div>
              <label style={label}>Model</label>
              <select style={inp} value={model} onChange={(e) => setModel(e.target.value as VeoModel)}>
                {(Object.keys(VEO_MODELS) as VeoModel[]).map((m) => <option key={m} value={m}>{VEO_MODELS[m].label} ({m})</option>)}
              </select>
            </div>
            <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div><span style={label}>Aspect ratio</span><Segmented value={ratio} options={ASPECT_RATIOS} onChange={setRatio} /></div>
              <div><span style={label}>Duration</span><Segmented value={duration} options={DURATIONS} onChange={setDuration} render={(v) => `${v} sec`} /></div>
            </div>
            <div><span style={label}>Audio</span><Segmented value={audio ? "on" : "off"} options={["off", "on"] as const} onChange={(v) => setAudio(v === "on")} render={(v) => (v === "on" ? "Audio on" : "Audio off")} /></div>

            <div style={{ border: "1px solid #e6e9f1", borderRadius: 8, padding: 12, background: "#f7f8fc", fontSize: 13, color: "#101a33", lineHeight: 1.7 }}>
              <div>Estimated cost: <b>{inr(est)}</b> <span style={{ color: "#8a94aa", fontSize: 11 }}>(720p, Google rates as of {PRICES_CHECKED})</span></div>
              <div>Today: <b>{inr(spent)}</b> of {limit ? inr(limit) : "no limit set"}</div>
              {limit > 0 && overLimit && <div style={{ color: "#dc2f4a", fontWeight: 600 }}>This job would go over today&apos;s limit.</div>}
              {!limit && <div style={{ color: "#dc2f4a", fontWeight: 600 }}>VEO_DAILY_LIMIT_INR is not set, so nothing can be generated.</div>}
            </div>

            {submitError && <div style={{ color: "#dc2f4a", fontSize: 13, whiteSpace: "pre-wrap" }}>{submitError}</div>}
            <button
              type="button" className="ca-btn" onClick={generate}
              disabled={submitting || !prompt.trim() || !hasImage || overLimit}
              style={primaryBtn}
            >
              {submitting ? "Starting…" : `Generate video (${inr(est)})`}
            </button>
            {!hasImage && <div style={{ color: "#8a94aa", fontSize: 12 }}>Pick a product image or upload a photo first.</div>}
          </div>
        </div>
      </div>

      {/* Jobs */}
      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ fontSize: 14, margin: 0 }}>Jobs</h2>
          <div style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 12, color: "#4a5670" }}>
            <span>Today {inr(spent)} / {limit ? inr(limit) : "—"}</span>
            <button type="button" style={smallBtn} onClick={loadJobs}>Refresh</button>
          </div>
        </div>
        {jobsError && <div style={{ color: "#dc2f4a", fontSize: 12, marginBottom: 8 }}>{jobsError}</div>}
        {!jobs.length && !jobsError && <div style={{ color: "#8a94aa", fontSize: 13 }}>No videos yet.</div>}
        <div style={{ display: "grid", gap: 12 }}>
          {jobs.map((j) => (
            <div key={j.id} style={{ display: "flex", gap: 14, border: "1px solid #e6e9f1", borderRadius: 10, padding: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
              {j.hasVideo ? (
                <video
                  src={`${API}/jobs/${j.id}/file`} controls preload="metadata"
                  style={{ width: j.aspectRatio === "9:16" ? 160 : 284, aspectRatio: j.aspectRatio.replace(":", "/"), borderRadius: 8, background: "#101a33" }}
                />
              ) : j.hasSource ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`${API}/jobs/${j.id}/source`} alt="" style={{ width: 90, height: 90, objectFit: "cover", borderRadius: 8, border: "1px solid #e6e9f1" }} />
              ) : null}
              <div style={{ flex: 1, minWidth: 220 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b style={{ fontSize: 14, color: "#101a33" }}>{j.productTitle || "Untitled"}</b>
                  <span style={{ fontSize: 11, fontWeight: 700, color: STATUS[j.status].color, border: `1px solid ${STATUS[j.status].color}55`, background: `${STATUS[j.status].color}11`, borderRadius: 999, padding: "2px 8px" }}>
                    {STATUS[j.status].text}
                  </span>
                  <span style={{ fontSize: 11, color: "#8a94aa" }}>#{j.id}</span>
                </div>
                <div style={{ fontSize: 12, color: "#4a5670", marginTop: 4 }}>
                  {VEO_MODELS[j.model as VeoModel]?.label ?? j.model} · {j.aspectRatio} · {j.durationSec} sec · audio {j.audio ? "on" : "off"} · est. {inr(j.estCostInr)}
                </div>
                <div style={{ fontSize: 11, color: "#8a94aa", marginTop: 2 }}>
                  {new Date(j.createdAt).toLocaleString("en-IN")}
                  {j.finishedAt && ` · took ${Math.round((new Date(j.finishedAt).getTime() - new Date(j.createdAt).getTime()) / 1000)}s`}
                </div>
                <div style={{ fontSize: 12, color: "#4a5670", marginTop: 6, lineHeight: 1.5, maxHeight: 54, overflow: "hidden" }} title={j.prompt}>{j.prompt}</div>
                {j.error && <div style={{ fontSize: 12, color: "#dc2f4a", marginTop: 6, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{j.error}</div>}
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  {j.hasVideo && <a href={`${API}/jobs/${j.id}/file?download=1`} style={smallBtn}>Download</a>}
                  {(j.status === "failed" || j.status === "done") && (
                    <button type="button" style={smallBtn} disabled={retrying === j.id} onClick={() => retry(j.id)}>
                      {retrying === j.id ? "Starting…" : `Retry (${inr(j.estCostInr)})`}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      </>}
    </div>
  );
}
