"use client";
import { useState, useRef, useCallback } from "react";

const AGENTS = [
  {
    id: "claude",
    name: "Claude",
    by: "Anthropic",
    color: "#d97757",
    gradient: "linear-gradient(135deg,#d97757,#c8602a)",
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14H9V8h2v8zm4 0h-2V8h2v8z" />
      </svg>
    ),
  },
  {
    id: "gemini",
    name: "Gemini",
    by: "Google",
    color: "#4285f4",
    gradient: "linear-gradient(135deg,#4285f4,#34a853)",
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    ),
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    by: "OpenAI",
    color: "#10a37f",
    gradient: "linear-gradient(135deg,#10a37f,#0d8c6b)",
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
        <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>
      </svg>
    ),
  },
];

export default function PromptGenerator() {
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [direction, setDirection] = useState("");
  const [image, setImage] = useState<{ base64: string; mimeType: string; preview: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState("");
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImageUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const [meta, data] = dataUrl.split(",");
      const mimeType = meta.match(/:(.*?);/)?.[1] ?? "image/jpeg";
      setImage({ base64: data, mimeType, preview: dataUrl });
    };
    reader.readAsDataURL(file);
  }, []);

  const handleGenerate = useCallback(async () => {
    if (!selectedAgent || !direction.trim()) return;
    setGenerating(true);
    setResult("");
    try {
      const res = await fetch("/api/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: selectedAgent,
          direction: direction.trim(),
          imageBase64: image?.base64 ?? null,
          imageMimeType: image?.mimeType ?? null,
        }),
      });
      const data = await res.json();
      setResult(data.prompt ?? data.error ?? "Error generating prompt.");
    } catch {
      setResult("Failed to generate. Check server logs.");
    }
    setGenerating(false);
  }, [selectedAgent, direction, image]);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(result);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [result]);

  const agent = AGENTS.find((a) => a.id === selectedAgent);

  return (
    <div style={{ padding: "28px 28px 60px", maxWidth: "860px", margin: "0 auto" }}>
      {/* Header */}
      <div style={{ marginBottom: "28px" }}>
        <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>Prompt Generator</h1>
        <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "4px" }}>
          Select an AI, describe your goal, generate an optimised prompt ready to paste.
        </p>
      </div>

      {/* Agent selector */}
      <div style={{ marginBottom: "24px" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: "#8a94aa", marginBottom: "12px" }}>
          1. Select AI Model
        </div>
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
          {AGENTS.map((a) => {
            const active = selectedAgent === a.id;
            return (
              <button
                key={a.id}
                onClick={() => setSelectedAgent(a.id)}
                style={{
                  display: "flex", alignItems: "center", gap: "12px",
                  padding: "14px 20px", borderRadius: "12px", cursor: "pointer",
                  background: active ? `${a.color}18` : "#ffffff",
                  border: active ? `1.5px solid ${a.color}` : "1.5px solid #e6e9f1",
                  transition: "all 0.15s", minWidth: "160px",
                  color: active ? a.color : "#4a5670",
                }}
              >
                <span style={{ color: active ? a.color : "#8a94aa" }}>{a.icon}</span>
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: "14px", fontWeight: 700, color: active ? a.color : "#101a33" }}>{a.name}</div>
                  <div style={{ fontSize: "11px", color: "#8a94aa" }}>{a.by}</div>
                </div>
                {active && (
                  <div style={{
                    marginLeft: "auto", width: "18px", height: "18px", borderRadius: "50%",
                    background: a.color, display: "flex", alignItems: "center", justifyContent: "center",
                    flexShrink: 0,
                  }}>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Direction + image upload */}
      {selectedAgent && (
        <>
          <div style={{ marginBottom: "20px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: "#8a94aa", marginBottom: "12px" }}>
              2. Describe Your Goal
            </div>
            <textarea
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
              placeholder={`What do you want ${agent?.name} to do? Be specific — include context, tone, format, audience…`}
              rows={5}
              style={{
                width: "100%", background: "#ffffff", border: "1.5px solid #e6e9f1",
                borderRadius: "10px", padding: "14px 16px", color: "#101a33",
                fontSize: "13px", lineHeight: "1.6", resize: "vertical",
                fontFamily: "inherit", outline: "none", boxSizing: "border-box",
              }}
              onFocus={(e) => (e.target.style.borderColor = agent?.color ?? "#4a54e1")}
              onBlur={(e) => (e.target.style.borderColor = "#e6e9f1")}
            />
          </div>

          {/* Image upload */}
          <div style={{ marginBottom: "24px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: "#8a94aa", marginBottom: "12px" }}>
              3. Reference Image <span style={{ color: "#8a94aa", fontWeight: 400, textTransform: "none" }}>(optional)</span>
            </div>
            <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handleImageUpload} />
            {image ? (
              <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                <img src={image.preview} alt="ref" style={{ width: "80px", height: "80px", objectFit: "cover", borderRadius: "8px", border: "1px solid #e6e9f1" }} />
                <div>
                  <div style={{ fontSize: "12px", color: "#4a5670", marginBottom: "6px" }}>Reference image attached</div>
                  <button
                    onClick={() => { setImage(null); if (fileRef.current) fileRef.current.value = ""; }}
                    style={{ fontSize: "12px", color: "#dc2f4a", background: "none", border: "none", cursor: "pointer", padding: 0 }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => fileRef.current?.click()}
                style={{
                  display: "flex", alignItems: "center", gap: "10px",
                  padding: "12px 18px", borderRadius: "10px", cursor: "pointer",
                  background: "#ffffff", border: "1.5px dashed #d6dbe6",
                  color: "#8a94aa", fontSize: "13px", transition: "all 0.15s",
                }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = "#4a54e1"; (e.currentTarget as HTMLButtonElement).style.color = "#4a54e1"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.borderColor = "#d6dbe6"; (e.currentTarget as HTMLButtonElement).style.color = "#8a94aa"; }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <polyline points="21 15 16 10 5 21" />
                </svg>
                Upload reference image
              </button>
            )}
          </div>

          {/* Generate button */}
          <button
            onClick={handleGenerate}
            disabled={generating || !direction.trim()}
            style={{
              display: "flex", alignItems: "center", gap: "10px",
              padding: "13px 28px", borderRadius: "10px", cursor: generating || !direction.trim() ? "not-allowed" : "pointer",
              background: generating || !direction.trim() ? "#e6e9f1" : (agent?.gradient ?? "#4a54e1"),
              border: "none", color: generating || !direction.trim() ? "#8a94aa" : "white", fontSize: "14px", fontWeight: 700,
              transition: "all 0.15s",
            }}
          >
            {generating ? (
              <>
                <span style={{ display: "inline-flex", gap: "3px" }}>
                  {[0,1,2].map((i) => (
                    <span key={i} style={{ width: "5px", height: "5px", borderRadius: "50%", background: "white", display: "inline-block", animation: "chatdot 1.2s infinite", animationDelay: `${i*0.2}s` }} />
                  ))}
                </span>
                Generating…
              </>
            ) : (
              <>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
                Generate Prompt for {agent?.name}
              </>
            )}
          </button>
        </>
      )}

      {/* Result */}
      {result && (
        <div style={{ marginTop: "28px", background: "#ffffff", border: "1.5px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{
            padding: "12px 16px", borderBottom: "1px solid #e6e9f1",
            display: "flex", alignItems: "center", justifyContent: "space-between",
            background: "#f7f8fc",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ color: agent?.color, display: "flex" }}>{agent?.icon && <span style={{ transform: "scale(0.7)", transformOrigin: "left" }}>{agent.icon}</span>}</span>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>
                Generated prompt for {agent?.name}
              </span>
            </div>
            <button
              onClick={handleCopy}
              style={{
                display: "flex", alignItems: "center", gap: "6px",
                padding: "6px 14px", borderRadius: "8px", border: "1px solid #d6dbe6",
                background: copied ? "rgba(15, 153, 96,0.12)" : "#ffffff",
                color: copied ? "#0f9960" : "#4a5670", fontSize: "12px", fontWeight: 600,
                cursor: "pointer", transition: "all 0.15s",
              }}
            >
              {copied ? (
                <>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  Copied!
                </>
              ) : (
                <>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                  Copy Prompt
                </>
              )}
            </button>
          </div>
          <div style={{ padding: "18px 20px" }}>
            <pre style={{
              margin: 0, fontSize: "13px", color: "#8a94aa", lineHeight: "1.7",
              whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "inherit",
            }}>
              {result}
            </pre>
          </div>
        </div>
      )}

      <style>{`
        @keyframes chatdot {
          0%,80%,100%{opacity:.2;transform:scale(.8)}
          40%{opacity:1;transform:scale(1)}
        }
      `}</style>
    </div>
  );
}
