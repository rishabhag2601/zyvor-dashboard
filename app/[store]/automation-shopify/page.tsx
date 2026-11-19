"use client";

import { useEffect, useRef, useState } from "react";
import {
  SHUKHAM_THEMES, TOWISH_THEMES, ZYVOR_CATEGORIES, ZYVOR_THEMES,
  type PromptTheme, type TowishPromptTheme, type ZyvorCategory, type ZyvorGender, type ZyvorTheme,
} from "@/lib/content-automation/themes";
import { getClientStore, isLegacyStoreId } from "@/lib/stores";
import VideoGeneration from "./VideoGeneration";

// Module-level queue — only one card generates images at a time
let _genChain: Promise<void> = Promise.resolve();
function enqueueGeneration(task: () => Promise<void>): Promise<void> {
  const next = _genChain.then(() => task(), () => task());
  _genChain = next.catch(() => {});
  return next;
}

type Brand = "towish" | "shukham" | "zyvor";
type StepState = "pending" | "running" | "done" | "error";

interface Analysis {
  product_name: string;
  description_html: string;
  suggested_collection: string;
  suggested_price: string;
  product_dna?: string;
  source_image_id?: string;
  source_image_ids?: string[];
  scene_prompts: string[];
  scene_labels: string[];
  video_prompt: string;
  thread_preamble?: string;
}

const BRANDS: Record<Brand, { name: string; site: string; color: string; collections: string[]; hints: string[]; igHashtags: string }> = {
  towish: {
    name: "ToWish",
    site: "towish.in",
    color: "#7F77DD",
    collections: ["Ottomans - All", "Warli Ottomans", "Premium Ottomans", "Chopping Board", "Premium Teak Wood Chopping Board", "Home Decor", "Couple Gifts"],
    hints: ["Ottoman", "Warli Ottoman", "Chopping Board", "Serving Board", "Home Decor", "Gift"],
    igHashtags: "#towish #homedecor #ottoman #indiancraft #handmade #interiordesign #india #decor #ethnicliving",
  },
  shukham: {
    name: "Shukham",
    site: "shukham.com",
    color: "#D85A30",
    collections: ["Nazarbattu & Evil Eye", "Mala & Bracelets", "Murtis & Idols", "Incense & Dhoop", "Yantra & Vastu", "Puja Thali", "Combo Kits"],
    hints: ["Nazarbattu / Evil Eye", "Mala", "Bracelet", "Murti / Idol", "Incense / Dhoop", "Yantra", "Puja Thali", "Combo Kit"],
    igHashtags: "#shukham #spiritual #nazarbattu #evileye #vastu #india #devotional #puja #astrology #handmade",
  },
  zyvor: {
    name: "Zyvor",
    site: "zyvor.fashion",
    color: "#C97B5C",
    collections: ["Bracelets", "Chains & Necklaces", "Pendants", "Rings", "ear cuff", "Best Sellers", "all men", "For Your Loved One"],
    hints: ["Bracelet", "Pendant Necklace", "Ring", "Earrings", "Anklet", "Set"],
    igHashtags: "#zyvor #fashionjewellery #mensjewellery #womensjewellery #bracelet #pendant #jewellery #india #accessoriesofinstagram",
  },
};

const ANALYZE_STEPS = [
  "Analyzing image with Claude Vision",
  "Generating title & description",
  "Generating image prompts",
  "Composing Gemini video prompt",
];

const card: React.CSSProperties = {
  background: "#ffffff",
  border: "1px solid #e6e9f1",
  borderRadius: "12px",
  padding: "20px",
  marginBottom: "20px",
};
const label: React.CSSProperties = { fontSize: "12px", color: "#4a5670", marginBottom: "6px", display: "block", fontWeight: 600 };
const inp: React.CSSProperties = {
  width: "100%", padding: "10px 12px", borderRadius: "8px", border: "1px solid #d6dbe6",
  background: "#f7f8fc", color: "#101a33", fontSize: "14px", fontFamily: "inherit",
};

function Dot({ state }: { state: StepState }) {
  const colors: Record<StepState, string> = { pending: "#d6dbe6", running: "#b45309", done: "#0f9960", error: "#dc2f4a" };
  return (
    <span
      style={{
        width: 10, height: 10, borderRadius: "50%", background: colors[state], flexShrink: 0,
        animation: state === "running" ? "ca-pulse 1s ease-in-out infinite" : "none",
        boxShadow: state === "running" ? `0 0 0 4px ${colors[state]}33` : "none",
      }}
    />
  );
}

function ProductCard({ onRemove, isMulti }: { onRemove: () => void; isMulti: boolean }) {
  const [brand, setBrand] = useState<Brand | null>(null);
  // Locked to the store selected at login — the picker only shows that store.
  const [storeLock, setStoreLock] = useState<Brand | null>(null);
  const [promptTheme, setPromptTheme] = useState<PromptTheme>("devotional");
  const [towishTheme, setTowishTheme] = useState<TowishPromptTheme>("modern");
  // zyvor-specific state
  const [zyvorGender, setZyvorGender] = useState<ZyvorGender>("male");
  const [zyvorCategory, setZyvorCategory] = useState<ZyvorCategory>("bracelet");
  const [zyvorTheme, setZyvorTheme] = useState<ZyvorTheme>("editorial");

  const [photos, setPhotos] = useState<{ file: File; preview: string }[]>([]);
  const [categoryHint, setCategoryHint] = useState("");
  const [collections, setCollections] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [stepStates, setStepStates] = useState<StepState[]>(["pending", "pending", "pending", "pending"]);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);

  const [title, setTitle] = useState("");
  const [descHtml, setDescHtml] = useState("");
  const [collection, setCollection] = useState("");
  const [price, setPrice] = useState("");
  const [comparePrice, setComparePrice] = useState("");
  const [quantity, setQuantity] = useState("100");

  const [tab, setTab] = useState<"copy" | "prompts" | "video">("copy");
  const [images, setImages] = useState<(string | null)[]>([]);
  const [imageIds, setImageIds] = useState<(string | null)[]>([]);
  const [imageErrors, setImageErrors] = useState<(string | null)[]>([]);
  const [generating, setGenerating] = useState(false);
  const [genQueued, setGenQueued] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pushResult, setPushResult] = useState<{ product_url: string; product_id: number | string; warning?: string } | null>(null);
  const [igSelectedIdx, setIgSelectedIdx] = useState<number>(0);
  const [igCaption, setIgCaption] = useState("");
  const [igPosting, setIgPosting] = useState(false);
  const [igResult, setIgResult] = useState<{ success: boolean } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const accent = brand ? BRANDS[brand].color : "#4a54e1";

  useEffect(() => {
    const s = getClientStore();
    if (s && isLegacyStoreId(s)) {
      setStoreLock(s);
      setBrand(s);
      loadCollections(s);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadCollections(b: Brand) {
    setCollections([]);
    try {
      const res = await fetch(`/content-automation/api/collections?brand=${b}`);
      const data = await res.json();
      setCollections(Array.isArray(data.collections) ? data.collections : []);
    } catch {
      setCollections([]);
    }
  }

  const MAX_PHOTOS = 4;
  function addPhotos(list: FileList | File[]) {
    const files = Array.from(list).filter((f) => f.type.startsWith("image/"));
    if (!files.length) { setError("Please select an image file."); return; }
    setError(null);
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = () => setPhotos((prev) =>
        prev.length >= MAX_PHOTOS ? prev : [...prev, { file, preview: reader.result as string }]
      );
      reader.readAsDataURL(file);
    }
  }
  function removePhoto(idx: number) {
    setPhotos((prev) => prev.filter((_, i) => i !== idx));
  }

  async function analyze() {
    if (!brand || !photos.length) return;
    setError(null);
    setAnalyzing(true);
    setAnalysis(null);
    setPushResult(null);
    setImages([]);
    setStepStates(["running", "pending", "pending", "pending"]);

    const fd = new FormData();
    for (const p of photos) fd.append("images", p.file);
    fd.append("brand", brand);
    if (brand === "zyvor") {
      fd.append("category", zyvorCategory);
      fd.append("gender", zyvorGender);
      fd.append("theme", zyvorTheme);
      if (collections.length) fd.append("collections", JSON.stringify(collections));
    } else {
      if (categoryHint) fd.append("categoryHint", categoryHint);
      if (collections.length) fd.append("collections", JSON.stringify(collections));
      if (brand === "shukham") fd.append("promptTheme", promptTheme);
      if (brand === "towish") fd.append("promptTheme", towishTheme);
    }

    try {
      const res = await fetch("/content-automation/api/analyze", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed");
      setStepStates(["done", "done", "done", "done"]);
      const a = data as Analysis;
      setAnalysis(a);
      setTitle(a.product_name || "");
      setDescHtml(a.description_html || "");
      setCollection(a.suggested_collection || BRANDS[brand].collections[0]);
      setPrice(a.suggested_price || "");
      setTab("copy");
      setIgCaption(`${a.product_name}\n\n${BRANDS[brand].igHashtags}`);
    } catch (err) {
      setStepStates((s) => s.map((st) => (st === "running" ? "error" : st)));
      setError((err as Error).message);
    } finally {
      setAnalyzing(false);
    }
  }

  function generateImages() {
    if (!analysis || !brand) return;
    setError(null);
    setGenQueued(true);

    const snap = {
      prompts: analysis.scene_prompts,
      sourceIds: analysis.source_image_ids?.length
        ? analysis.source_image_ids
        : analysis.source_image_id ? [analysis.source_image_id] : [],
      b: brand,
      category: zyvorCategory, gender: zyvorGender, preamble: analysis.thread_preamble ?? "",
    };

    enqueueGeneration(() => new Promise<void>((resolve) => {
      setGenQueued(false);
      setGenerating(true);
      setImages(Array(snap.prompts.length).fill(null));
      setImageIds(Array(snap.prompts.length).fill(null));
      setImageErrors(Array(snap.prompts.length).fill(null));

      const qs = new URLSearchParams({ brand: snap.b, prompts: JSON.stringify(snap.prompts) });
      if (snap.sourceIds.length) qs.set("sourceIds", JSON.stringify(snap.sourceIds));
      if (snap.b === "zyvor") { qs.set("category", snap.category); qs.set("gender", snap.gender); if (snap.preamble) qs.set("preamble", snap.preamble); }
      const es = new EventSource(`/content-automation/api/generate-images-stream?${qs.toString()}`);
      es.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.done) { es.close(); setGenerating(false); resolve(); return; }
        if (typeof msg.index === "number") {
          setImages((prev) => { const next = [...prev]; next[msg.index] = msg.url; return next; });
          setImageIds((prev) => { const next = [...prev]; next[msg.index] = msg.id ?? null; return next; });
          if (msg.error) {
            setImageErrors((prev) => { const next = [...prev]; next[msg.index] = msg.error; return next; });
          }
        }
      };
      es.onerror = () => {
        // Mark all still-null slots as failed
        setImageErrors((prev) => prev.map((e, i) => (images[i] === null && !e) ? "Connection lost" : e));
        es.close(); setGenerating(false); resolve();
      };
    }));
  }

  async function postToInstagram() {
    const imageId = imageIds[igSelectedIdx];
    if (!imageId) { setError("Select a generated image first."); return; }
    setError(null);
    setIgPosting(true);
    setIgResult(null);
    try {
      const res = await fetch("/content-automation/api/post-instagram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageId, caption: igCaption }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Instagram post failed");
      setIgResult(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIgPosting(false);
    }
  }

  async function pushToShopify() {
    if (!brand) return;
    setError(null);
    setPushing(true);
    setPushResult(null);
    try {
      const res = await fetch("/content-automation/api/push-shopify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand,
          title,
          description_html: descHtml,
          price,
          compare_at_price: comparePrice || undefined,
          collection_name: collection,
          image_ids: imageIds.filter(Boolean),
          source_image_ids: analysis?.source_image_ids?.length ? analysis.source_image_ids : analysis?.source_image_id ? [analysis.source_image_id] : [],
          quantity: Number(quantity) || 100,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Push failed");
      setPushResult(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPushing(false);
    }
  }

  function retryImage(slotIndex: number) {
    if (!analysis || !brand) return;
    setImages((prev) => { const n = [...prev]; n[slotIndex] = null; return n; });
    setImageIds((prev) => { const n = [...prev]; n[slotIndex] = null; return n; });
    setImageErrors((prev) => { const n = [...prev]; n[slotIndex] = null; return n; });

    const prompt = analysis.scene_prompts[slotIndex];
    const qs = new URLSearchParams({ brand, prompts: JSON.stringify([prompt]) });
    const retryIds = analysis.source_image_ids?.length
      ? analysis.source_image_ids
      : analysis.source_image_id ? [analysis.source_image_id] : [];
    if (retryIds.length) qs.set("sourceIds", JSON.stringify(retryIds));
    if (brand === "zyvor") { qs.set("category", zyvorCategory); qs.set("gender", zyvorGender); if (analysis.thread_preamble) qs.set("preamble", analysis.thread_preamble); }

    const es = new EventSource(`/content-automation/api/generate-images-stream?${qs.toString()}`);
    es.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.done) { es.close(); return; }
      if (typeof msg.index === "number") {
        setImages((prev) => { const n = [...prev]; n[slotIndex] = msg.url; return n; });
        setImageIds((prev) => { const n = [...prev]; n[slotIndex] = msg.id ?? null; return n; });
        if (msg.error) setImageErrors((prev) => { const n = [...prev]; n[slotIndex] = msg.error; return n; });
      }
    };
    es.onerror = () => {
      setImageErrors((prev) => { const n = [...prev]; n[slotIndex] = "Connection lost — retry"; return n; });
      es.close();
    };
  }

  const readyImages = images.filter(Boolean).length;
  const cardLabel = analysis?.product_name || (brand ? BRANDS[brand].name : "New Product");

  return (
    <div style={{ border: "1px solid #e6e9f1", borderRadius: 16, background: "#f7f8fc", overflow: "hidden" }}>
      {/* Card header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", background: "#ffffff", borderBottom: "1px solid #e6e9f1" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {brand && <span style={{ width: 10, height: 10, borderRadius: "50%", background: BRANDS[brand].color, flexShrink: 0 }} />}
          <span style={{ fontWeight: 700, fontSize: 14, color: "#101a33" }}>{cardLabel}</span>
          {analyzing && <span style={{ fontSize: 11, color: "#b45309" }}>Analyzing…</span>}
          {genQueued && <span style={{ fontSize: 11, color: "#4a5670" }}>⏳ Queued…</span>}
          {generating && <span style={{ fontSize: 11, color: accent }}>Generating images…</span>}
          {pushResult && <span style={{ fontSize: 11, color: "#0f9960" }}>✓ Published</span>}
        </div>
        {isMulti && (
          <button onClick={onRemove} style={{ background: "none", border: "none", color: "#4a5670", fontSize: 18, cursor: "pointer", lineHeight: 1 }} title="Remove">×</button>
        )}
      </div>

      <div style={{ padding: 20 }}>
        {error && (
          <div style={{ ...card, borderColor: "#dc2f4a", background: "rgba(220, 47, 74,0.08)", color: "#dc2f4a", padding: "12px 16px", marginBottom: 16 }}>
            ⚠ {error}
          </div>
        )}

        {/* Step 1: Brand & Upload */}
        <div style={card}>
          <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>1 · Brand &amp; Upload</h2>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: storeLock ? "1fr" : "1fr 1fr 1fr", gap: 10, marginBottom: 14 }}>
            {(Object.keys(BRANDS) as Brand[])
              .filter((b) => !storeLock || b === storeLock)
              .map((b) => {
              const sel = brand === b;
              return (
                <button
                  key={b}
                  onClick={() => { if (storeLock) return; setBrand(b); setCategoryHint(""); loadCollections(b); }}
                  style={{
                    textAlign: "left", padding: "12px 14px", borderRadius: 10, cursor: storeLock ? "default" : "pointer",
                    background: sel ? `${BRANDS[b].color}1a` : "#f7f8fc",
                    border: `2px solid ${sel ? BRANDS[b].color : "#d6dbe6"}`,
                    color: "#101a33",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14, color: BRANDS[b].color }}>{BRANDS[b].name}</div>
                      <div style={{ fontSize: 11, color: "#4a5670" }}>{BRANDS[b].site}</div>
                    </div>
                    {storeLock && <span style={{ fontSize: 10, color: "#8a94aa" }}>Active store 🔒</span>}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Product photos — always rendered so fileRef is always mounted.
              Up to MAX_PHOTOS; 2+ photos = pair/set listing (all attached as
              references, prompts feature every product in the same frame). */}
          <label style={{ ...label, marginBottom: 6 }}>Product Photos ({photos.length}/{MAX_PHOTOS})</label>
          <div
            onClick={() => photos.length < MAX_PHOTOS && fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) addPhotos(e.dataTransfer.files); }}
            style={{ border: `2px dashed ${photos.length ? (brand ? BRANDS[brand].color : "#0f9960") : "#d6dbe6"}`, borderRadius: 10, padding: 16, textAlign: "center", cursor: photos.length < MAX_PHOTOS ? "pointer" : "default", background: "#f7f8fc", marginBottom: photos.length > 1 ? 6 : 14 }}
          >
            {photos.length ? (
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
                {photos.map((p, i) => (
                  <div key={i} style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.preview} alt={`photo ${i + 1}`} style={{ height: 130, maxWidth: 200, objectFit: "contain", borderRadius: 8, display: "block", background: "#ffffff" }} />
                    <button
                      onClick={() => removePhoto(i)}
                      title="Remove photo"
                      style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: "none", background: "#dc2f4a", color: "#ffffff", fontSize: 12, lineHeight: 1, cursor: "pointer" }}
                    >
                      ×
                    </button>
                  </div>
                ))}
                {photos.length < MAX_PHOTOS && (
                  <div style={{ height: 130, width: 90, borderRadius: 8, border: "1.5px dashed #d6dbe6", display: "flex", alignItems: "center", justifyContent: "center", color: "#8a94aa", fontSize: 12 }}>
                    + Add
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: "#4a5670", fontSize: 13 }}>📸 Drag &amp; drop or click to browse — up to {MAX_PHOTOS} photos (add 2 for a pair/set)</div>
            )}
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) addPhotos(e.target.files); e.target.value = ""; }} />
          </div>
          {photos.length > 1 && (
            <div style={{ fontSize: 11, color: (brand === "towish" && towishTheme !== "pair") || (brand === "shukham" && promptTheme !== "pair") ? "#b45309" : "#4a5670", marginBottom: 14 }}>
              {photos.length} photos → pair/set listing: all photos are used as references and every scene features the products together.
              {((brand === "towish" && towishTheme !== "pair") || (brand === "shukham" && promptTheme !== "pair")) && " Tip: pick the 👯 Pair & Set theme below."}
            </div>
          )}

          {/* Zyvor: gender + category + theme + reference images */}
          {brand === "zyvor" && (
            <>
              {/* Gender selection */}
              <div style={{ marginBottom: 14 }}>
                <label style={{ ...label, marginBottom: 8 }}>Gender</label>
                <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {(["male", "female"] as ZyvorGender[]).map((g) => {
                    const sel = zyvorGender === g;
                    return (
                      <button type="button" key={g} onClick={() => setZyvorGender(g)} style={{
                        padding: "10px 14px", borderRadius: 8, cursor: "pointer", textAlign: "left",
                        background: sel ? `${accent}1a` : "#f7f8fc",
                        border: `2px solid ${sel ? accent : "#d6dbe6"}`, color: "#101a33",
                      }}>
                        <div style={{ fontWeight: 700, fontSize: 13, color: sel ? accent : "#101a33" }}>
                          {g === "male" ? "Male" : "Female"}
                        </div>
                        <div style={{ fontSize: 10, color: "#4a5670", marginTop: 2 }}>
                          {g === "male" ? "Men's jewelry & styling" : "Women's jewelry & styling"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Category selection */}
              <div style={{ marginBottom: 14 }}>
                <label style={{ ...label, marginBottom: 8 }}>Category</label>
                <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
                  {(Object.entries(ZYVOR_CATEGORIES) as [ZyvorCategory, typeof ZYVOR_CATEGORIES[ZyvorCategory]][]).map(([key, cat]) => {
                    const sel = zyvorCategory === key;
                    return (
                      <button type="button" key={key} onClick={() => setZyvorCategory(key)}
                        style={{
                          padding: "10px 8px", borderRadius: 8, cursor: "pointer",
                          textAlign: "center",
                          background: sel ? `${accent}1a` : "#f7f8fc",
                          border: `2px solid ${sel ? accent : "#d6dbe6"}`, color: "#101a33",
                        }}>
                        <div style={{ fontSize: 18, marginBottom: 2 }}>{cat.emoji}</div>
                        <div style={{ fontWeight: 700, fontSize: 10, color: sel ? accent : "#101a33", lineHeight: 1.2 }}>{cat.label}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Visual theme selection */}
              <div style={{ marginBottom: 14 }}>
                <label style={{ ...label, marginBottom: 8 }}>Visual Theme</label>
                <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                  {(Object.entries(ZYVOR_THEMES) as [ZyvorTheme, typeof ZYVOR_THEMES[ZyvorTheme]][]).map(([key, t]) => {
                    const sel = zyvorTheme === key;
                    return (
                      <button type="button" key={key} onClick={() => setZyvorTheme(key)} style={{ textAlign: "left", padding: "10px 12px", borderRadius: 8, cursor: "pointer", background: sel ? `${accent}18` : "#f7f8fc", border: `1.5px solid ${sel ? accent : "#d6dbe6"}`, color: "#101a33" }}>
                        <div style={{ fontSize: 16, marginBottom: 2 }}>{t.emoji}</div>
                        <div style={{ fontWeight: 700, fontSize: 11, color: sel ? accent : "#101a33", lineHeight: 1.3 }}>{t.label}</div>
                        <div style={{ fontSize: 10, color: "#4a5670", marginTop: 2, lineHeight: 1.3 }}>{t.description}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

            </>
          )}

          {/* Theme selector — Shukham */}
          {brand === "shukham" && (
            <div style={{ marginBottom: 14 }}>
              <label style={{ ...label, marginBottom: 8 }}>Visual Theme</label>
              <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                {(Object.entries(SHUKHAM_THEMES) as [PromptTheme, typeof SHUKHAM_THEMES[PromptTheme]][]).map(([key, t]) => {
                  const sel = promptTheme === key;
                  return (
                    <button key={key} onClick={() => setPromptTheme(key)} style={{ textAlign: "left", padding: "10px 12px", borderRadius: 8, cursor: "pointer", background: sel ? `${accent}18` : "#f7f8fc", border: `1.5px solid ${sel ? accent : "#d6dbe6"}`, color: "#101a33", transition: "all 0.15s" }}>
                      <div style={{ fontSize: 16, marginBottom: 2 }}>{t.emoji}</div>
                      <div style={{ fontWeight: 700, fontSize: 11, color: sel ? accent : "#101a33", lineHeight: 1.3 }}>{t.label}</div>
                      <div style={{ fontSize: 10, color: "#4a5670", marginTop: 2, lineHeight: 1.3 }}>{t.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Theme selector — ToWish */}
          {brand === "towish" && (
            <div style={{ marginBottom: 14 }}>
              <label style={{ ...label, marginBottom: 8 }}>Visual Theme</label>
              <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                {(Object.entries(TOWISH_THEMES) as [TowishPromptTheme, typeof TOWISH_THEMES[TowishPromptTheme]][]).map(([key, t]) => {
                  const sel = towishTheme === key;
                  return (
                    <button key={key} onClick={() => setTowishTheme(key)} style={{ textAlign: "left", padding: "10px 12px", borderRadius: 8, cursor: "pointer", background: sel ? `${accent}18` : "#f7f8fc", border: `1.5px solid ${sel ? accent : "#d6dbe6"}`, color: "#101a33", transition: "all 0.15s" }}>
                      <div style={{ fontSize: 16, marginBottom: 2 }}>{t.emoji}</div>
                      <div style={{ fontWeight: 700, fontSize: 11, color: sel ? accent : "#101a33", lineHeight: 1.3 }}>{t.label}</div>
                      <div style={{ fontSize: 10, color: "#4a5670", marginTop: 2, lineHeight: 1.3 }}>{t.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {brand && brand !== "zyvor" && (
            <div style={{ marginBottom: 12 }}>
              <label style={label}>Category hint (optional)</label>
              <select style={inp} value={categoryHint} onChange={(e) => setCategoryHint(e.target.value)}>
                <option value="">{collections.length ? "— Shopify collections —" : "— auto-detect —"}</option>
                {(collections.length ? collections : BRANDS[brand].hints).map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </div>
          )}

          <button
            className="ca-btn"
            onClick={analyze}
            disabled={!brand || !photos.length || analyzing}
            style={{ marginTop: 14, padding: "10px 18px", borderRadius: 8, border: "none", cursor: (!brand || !photos.length || analyzing) ? "not-allowed" : "pointer", background: (!brand || !photos.length || analyzing) ? "#e6e9f1" : accent, color: (!brand || !photos.length || analyzing) ? "#8a94aa" : "#ffffff", fontWeight: 600, fontSize: 13 }}
          >
            {analyzing ? "Analyzing…" : "Analyze Product"}
          </button>
          {!brand && <div style={{ fontSize: 11, color: "#8a94aa", marginTop: 6 }}>Select a brand to start</div>}
          {brand && !photos.length && <div style={{ fontSize: 11, color: "#8a94aa", marginTop: 6 }}>Upload at least one product photo above to continue</div>}
        </div>

        {/* Step 2: Progress */}
        {(analyzing || analysis) && (
          <div style={card}>
            <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>2 · Analysis Progress</h2>
            {ANALYZE_STEPS.map((s, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "5px 0" }}>
                <Dot state={stepStates[i]} />
                <span style={{ fontSize: 12, color: stepStates[i] === "pending" ? "#4a5670" : "#101a33" }}>{s}</span>
              </div>
            ))}
          </div>
        )}

        {/* Step 3: Generated content */}
        {analysis && (
          <div style={card}>
            <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>3 · Generated Content</h2>
            <div style={{ display: "flex", gap: 8, marginBottom: 14, borderBottom: "1px solid #e6e9f1" }}>
              {([["copy", "Product Copy"], ["prompts", "Image Prompts"], ["video", "Video"]] as const).map(([k, lbl]) => (
                <button
                  key={k} onClick={() => setTab(k)}
                  style={{
                    padding: "7px 12px", border: "none", background: "none", cursor: "pointer", fontSize: 12,
                    color: tab === k ? accent : "#4a5670", fontWeight: tab === k ? 700 : 400,
                    borderBottom: `2px solid ${tab === k ? accent : "transparent"}`, marginBottom: -1,
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {tab === "copy" && (
              <div style={{ display: "grid", gap: 12 }}>
                <div><label style={label}>Title</label><input style={inp} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
                <div>
                  <label style={label}>Description (HTML)</label>
                  <textarea style={{ ...inp, minHeight: 120, resize: "vertical", fontFamily: "monospace", fontSize: 11 }} value={descHtml} onChange={(e) => setDescHtml(e.target.value)} />
                </div>
                <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                  <div>
                    <label style={label}>Collection</label>
                    <select style={inp} value={collection} onChange={(e) => setCollection(e.target.value)}>
                      {(collections.length ? collections : (brand ? BRANDS[brand].collections : [])).map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div><label style={label}>Price (₹)</label><input style={inp} value={price} onChange={(e) => setPrice(e.target.value)} /></div>
                  <div><label style={label}>Compare at Price (₹)</label><input style={inp} value={comparePrice} onChange={(e) => setComparePrice(e.target.value)} placeholder="Optional" /></div>
                  <div><label style={label}>Stock Quantity</label><input style={inp} type="number" min="0" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
                </div>
              </div>
            )}

            {tab === "prompts" && (
              <div style={{ display: "grid", gap: 10 }}>
                {analysis.product_dna && (
                  <div style={{ border: `1px solid ${accent}55`, borderRadius: 8, padding: 10, background: `${accent}11` }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: accent, marginBottom: 4 }}>Product DNA</div>
                    <div style={{ fontSize: 11, color: "#8a94aa", lineHeight: 1.5 }}>{analysis.product_dna}</div>
                  </div>
                )}
                {analysis.scene_prompts.map((p, i) => (
                  <div key={i} style={{ border: "1px solid #e6e9f1", borderRadius: 8, padding: 10, background: "#f7f8fc" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: accent }}>{analysis.scene_labels[i] || `Scene ${i + 1}`}</span>
                      <button onClick={() => navigator.clipboard.writeText(p)} style={{ fontSize: 10, color: "#4a5670", background: "none", border: "1px solid #d6dbe6", borderRadius: 5, padding: "2px 6px", cursor: "pointer" }}>Copy</button>
                    </div>
                    <div style={{ fontSize: 11, color: "#8a94aa", lineHeight: 1.5 }}>{p}</div>
                  </div>
                ))}
                <button
                  className="ca-btn" onClick={generateImages} disabled={generating || genQueued}
                  style={{ padding: "10px 18px", borderRadius: 8, border: "none", cursor: "pointer", background: accent, color: "#ffffff", fontWeight: 600, fontSize: 13 }}
                >
                  {generating ? "Generating…" : genQueued ? "⏳ Queued — waiting for previous…" : "Generate All Images with gpt-image-1"}
                </button>
              </div>
            )}

            {tab === "video" && (
              <div>
                <div style={{ border: "1px solid #e6e9f1", borderRadius: 8, padding: 12, background: "#f7f8fc", fontSize: 12, color: "#8a94aa", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                  {analysis.video_prompt}
                </div>
                <button onClick={() => navigator.clipboard.writeText(analysis.video_prompt)} style={{ marginTop: 8, fontSize: 11, color: "#4a5670", background: "none", border: "1px solid #d6dbe6", borderRadius: 5, padding: "5px 10px", cursor: "pointer" }}>Copy</button>
              </div>
            )}
          </div>
        )}

        {/* Step 4: Generated images */}
        {images.length > 0 && (
          <div style={card}>
            <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>4 · Generated Images ({readyImages}/{images.length})</h2>
            <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
              {images.map((img, i) => (
                <div key={i} style={{ aspectRatio: "1/1", borderRadius: 8, border: `1px solid ${imageErrors[i] ? "#dc2f4a" : "#e6e9f1"}`, background: "#f7f8fc", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", overflow: "hidden", position: "relative" }}>
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={img} alt={`scene ${i + 1}`} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  ) : imageErrors[i] ? (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: 10, textAlign: "center" }}>
                      <span style={{ fontSize: 10, color: "#dc2f4a", lineHeight: 1.4 }}>Scene {i + 1} failed</span>
                      <button
                        onClick={() => retryImage(i)}
                        style={{ fontSize: 11, fontWeight: 600, padding: "5px 12px", borderRadius: 6, border: "none", background: accent, color: "#ffffff", cursor: "pointer" }}
                      >
                        ↺ Retry
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 20, height: 20, border: "3px solid #d6dbe6", borderTopColor: accent, borderRadius: "50%", animation: "ca-spin 0.8s linear infinite" }} />
                      <span style={{ fontSize: 9, color: "#8a94aa" }}>Scene {i + 1}</span>
                    </div>
                  )}
                  {img && (
                    <div style={{ position: "absolute", bottom: 4, left: 4, fontSize: 9, background: "rgba(0,0,0,0.6)", color: "#8a94aa", padding: "2px 5px", borderRadius: 4 }}>
                      Scene {i + 1}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Step 5: Push to Shopify */}
        {analysis && readyImages > 0 && (
          <div style={card}>
            <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>5 · Push to Shopify</h2>
            <div style={{ fontSize: 12, color: "#8a94aa", lineHeight: 1.8, marginBottom: 12 }}>
              <div><b>Title:</b> {title}</div>
              <div><b>Collection:</b> {collection}</div>
              <div><b>Price:</b> ₹{price}{comparePrice ? ` (Compare at ₹${comparePrice})` : ""}</div>
              <div><b>Images:</b> {readyImages} · <b>Stock:</b> {quantity} · <b>Store:</b> {brand && BRANDS[brand].name}</div>
            </div>
            {pushResult ? (
              <div style={{ border: "1px solid #0f9960", background: "rgba(15, 153, 96,0.08)", borderRadius: 8, padding: 12 }}>
                <div style={{ color: "#0f9960", fontWeight: 700, marginBottom: 4 }}>✓ Product published to Shopify</div>
                <div style={{ fontSize: 11, color: "#8a94aa" }}>Product ID: {pushResult.product_id}</div>
                {pushResult.warning && <div style={{ fontSize: 11, color: "#b45309", marginTop: 4 }}>⚠ {pushResult.warning}</div>}
                <a href={pushResult.product_url} target="_blank" rel="noreferrer" style={{ display: "inline-block", marginTop: 8, color: accent, fontSize: 12, fontWeight: 600 }}>Open in Shopify Admin →</a>
              </div>
            ) : (
              <button
                className="ca-btn" onClick={pushToShopify} disabled={pushing}
                style={{ padding: "10px 18px", borderRadius: 8, border: "none", cursor: "pointer", background: accent, color: "#ffffff", fontWeight: 600, fontSize: 13 }}
              >
                {pushing ? "Pushing…" : "Push Product to Shopify"}
              </button>
            )}
          </div>
        )}

        {/* Step 6: Post to Instagram */}
        {images.length > 0 && imageIds.some(Boolean) && (
          <div style={card}>
            <h2 style={{ fontSize: 14, margin: "0 0 12px" }}>6 · Post to Instagram</h2>
            <div style={{ marginBottom: 12 }}>
              <span style={label}>Select image to post</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {images.map((img, i) => img && imageIds[i] ? (
                  <div
                    key={i}
                    onClick={() => setIgSelectedIdx(i)}
                    style={{ width: 64, height: 64, borderRadius: 8, overflow: "hidden", cursor: "pointer", border: `3px solid ${igSelectedIdx === i ? "#E1306C" : "#d6dbe6"}`, flexShrink: 0 }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img} alt={`scene ${i + 1}`} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  </div>
                ) : null)}
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={label}>Caption</label>
              <textarea
                style={{ ...inp, minHeight: 90, resize: "vertical", fontSize: 12 }}
                value={igCaption}
                onChange={(e) => setIgCaption(e.target.value)}
                placeholder="Write your Instagram caption + hashtags…"
              />
            </div>
            {igResult ? (
              <div style={{ border: "1px solid #0f9960", background: "rgba(15, 153, 96,0.08)", borderRadius: 8, padding: 12 }}>
                <div style={{ color: "#0f9960", fontWeight: 700 }}>✓ Posted to Instagram</div>
              </div>
            ) : (
              <button
                className="ca-btn" onClick={postToInstagram} disabled={igPosting}
                style={{ padding: "10px 18px", borderRadius: 8, border: "none", cursor: "pointer", background: "#E1306C", color: "#ffffff", fontWeight: 600, fontSize: 13 }}
              >
                {igPosting ? "Posting to Instagram…" : "Post to Instagram"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function AutomationShopifyPage() {
  const [cards, setCards] = useState<string[]>(["card-0"]);
  const cardSeq = useRef(1);

  function addCard() {
    setCards((prev) => [...prev, `card-${cardSeq.current++}`]);
  }
  function removeCard(id: string) {
    setCards((prev) => prev.filter((c) => c !== id));
  }

  const isMulti = cards.length > 1;
  // Video Generation is Zyvor only (Veo on Vertex AI).
  const [isZyvor, setIsZyvor] = useState(false);
  const [section, setSection] = useState<"products" | "video">("products");
  useEffect(() => setIsZyvor(getClientStore() === "zyvor"), []);

  return (
    <div style={{ padding: "28px 32px", maxWidth: isMulti ? 1400 : 1100, margin: "0 auto" }}>
      <style>{`
        @keyframes ca-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
        @keyframes ca-spin { to { transform: rotate(360deg); } }
        .ca-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      `}</style>

      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 28 }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0 }}>Product Content Automation</h1>
          <p style={{ color: "#4a5670", fontSize: 13, margin: "4px 0 0" }}>
            ToWish × Shukham × Zyvor · Powered by Claude + gpt-image-1 + Gemini
          </p>
        </div>
        {section === "products" && <button
          onClick={addCard}
          style={{
            padding: "10px 20px", borderRadius: 8, border: "2px solid #4a54e1",
            background: "none", color: "#4a54e1", fontWeight: 700, fontSize: 14, cursor: "pointer",
            flexShrink: 0, marginLeft: 16,
          }}
        >
          + Add Product
        </button>}
      </div>

      {isZyvor && (
        <div style={{ display: "flex", gap: 8, marginBottom: 20, borderBottom: "1px solid #e6e9f1" }}>
          {([["products", "Product Content"], ["video", "Video Generation"]] as const).map(([k, lbl]) => (
            <button
              key={k} onClick={() => setSection(k)}
              style={{
                padding: "8px 14px", border: "none", background: "none", cursor: "pointer", fontSize: 14,
                color: section === k ? "#4a54e1" : "#4a5670", fontWeight: section === k ? 700 : 500,
                borderBottom: `2px solid ${section === k ? "#4a54e1" : "transparent"}`, marginBottom: -1,
              }}
            >
              {lbl}
            </button>
          ))}
        </div>
      )}
      {isZyvor && section === "video" && <VideoGeneration />}

      <div style={{
        display: section === "products" ? "grid" : "none",
        gridTemplateColumns: isMulti ? "repeat(auto-fill, minmax(520px, 1fr))" : "1fr",
        gap: 24,
        alignItems: "start",
      }}>
        {cards.map((id) => (
          <ProductCard key={id} onRemove={() => removeCard(id)} isMulti={isMulti} />
        ))}
      </div>
    </div>
  );
}
