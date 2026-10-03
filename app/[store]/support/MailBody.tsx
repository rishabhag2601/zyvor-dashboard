"use client";
import { useMemo, useRef, useState } from "react";

// Renders one mail's body. HTML goes into a sandboxed iframe: no scripts,
// links open in a new tab, and remote images stay blocked until the agent
// presses "Load images" (they can be tracking pixels). Inline images
// (cid:) are served from our own attachment endpoint.
interface Attachment { index: number; filename: string; contentType: string; size: number; contentId: string; inline: boolean }

export default function MailBody({ emailId, html, text, attachments }: { emailId: number; html: string; text: string; attachments: Attachment[] }) {
  const [mode, setMode] = useState<"html" | "text">(html ? "html" : "text");
  const [loadImages, setLoadImages] = useState(false);
  const [height, setHeight] = useState(120);
  const frame = useRef<HTMLIFrameElement>(null);

  const srcDoc = useMemo(() => {
    if (!html) return "";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    let body = html;
    for (const a of attachments) {
      if (!a.contentId) continue;
      const url = `${origin}/api/support/email/${emailId}/attachment/${a.index}?inline=1`;
      body = body.split(`cid:${a.contentId}`).join(url);
    }
    const imgSrc = `data: ${origin}${loadImages ? " https: http:" : ""}`;
    return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline' https:; font-src data: https:">
<style>body{margin:0;padding:4px;font-family:Inter,Arial,sans-serif;font-size:14px;color:#101a33;word-wrap:break-word}img{max-width:100%;height:auto}blockquote{border-left:2px solid #d6dbe6;margin:0 0 0 6px;padding-left:10px;color:#4a5670}</style>
</head><body>${body}</body></html>`;
  }, [html, attachments, emailId, loadImages]);

  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (doc?.body) setHeight(Math.min(Math.max(doc.documentElement.scrollHeight, 60), 4000));
  };

  const hasRemoteImages = /<img[^>]+src=["']?https?:/i.test(html);
  const link = { background: "none", border: "none", padding: 0, color: "#4a54e1", fontSize: "12px", fontWeight: 600, cursor: "pointer" } as const;

  return (
    <div>
      <div style={{ display: "flex", gap: "14px", marginBottom: "6px" }}>
        {html && text && (
          <button style={link} onClick={() => setMode(mode === "html" ? "text" : "html")}>
            {mode === "html" ? "Show plain text" : "Show formatted"}
          </button>
        )}
        {mode === "html" && hasRemoteImages && !loadImages && (
          <button style={link} onClick={() => setLoadImages(true)}>Load images</button>
        )}
      </div>
      {mode === "html" && html ? (
        <iframe
          ref={frame}
          title={`mail-${emailId}`}
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          srcDoc={srcDoc}
          onLoad={fit}
          style={{ width: "100%", height: `${height}px`, border: "none", background: "#fff" }}
        />
      ) : (
        <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "inherit", fontSize: "13.5px", color: "#101a33", margin: 0 }}>
          {text || "(empty)"}
        </pre>
      )}
    </div>
  );
}
