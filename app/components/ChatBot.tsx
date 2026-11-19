"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { usePathname } from "next/navigation";
import { isTrackHost } from "@/lib/isTrackHost";
import { isTowishTrackHost } from "@/lib/isTowishTrackHost";
import { storeHas } from "@/lib/storeFeatures";
import { isStoreId } from "@/lib/stores";
import { isChromelessPath } from "@/lib/chromeless";

interface Msg {
  id: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

function TypingDots() {
  return (
    <span style={{ display: "inline-flex", gap: "3px", alignItems: "center", padding: "2px 0" }}>
      {[0, 1, 2].map((i) => (
        <span key={i} style={{
          width: "5px", height: "5px", borderRadius: "50%",
          background: "#4a54e1", display: "inline-block",
          animation: "chatdot 1.2s infinite",
          animationDelay: `${i * 0.2}s`,
        }} />
      ))}
    </span>
  );
}

function MsgBubble({ msg }: { msg: Msg }) {
  const isUser = msg.role === "user";
  return (
    <div style={{
      display: "flex",
      justifyContent: isUser ? "flex-end" : "flex-start",
      marginBottom: "10px",
    }}>
      {!isUser && (
        <div style={{
          width: "26px", height: "26px", borderRadius: "50%",
          background: "linear-gradient(135deg,#4a54e1,#7c3aed)",
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "12px", flexShrink: 0, marginRight: "8px", marginTop: "2px",
        }}>✦</div>
      )}
      <div style={{
        maxWidth: "78%",
        background: isUser ? "#4a54e1" : "#ffffff",
        border: isUser ? "none" : "1px solid #e6e9f1",
        borderRadius: isUser ? "16px 16px 4px 16px" : "4px 16px 16px 16px",
        padding: "9px 13px",
        fontSize: "13px",
        lineHeight: "1.55",
        color: "#101a33",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
      }}>
        {msg.content}
      </div>
    </div>
  );
}

export default function ChatBot() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const scrollBottom = useCallback(() => {
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
  }, []);

  const loadHistory = useCallback(async () => {
    const r = await fetch("/api/chat");
    const data = await r.json();
    setMessages(data.messages ?? []);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (open && !loaded) loadHistory();
    if (open) setTimeout(() => inputRef.current?.focus(), 100);
  }, [open, loaded, loadHistory]);

  useEffect(() => {
    if (open) scrollBottom();
  }, [messages, streamText, open, scrollBottom]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || streaming) return;
    setInput("");
    setStreaming(true);
    setStreamText("");

    const tempUser: Msg = { id: Date.now(), role: "user", content: text, createdAt: new Date().toISOString() };
    setMessages((prev) => [...prev, tempUser]);
    scrollBottom();

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });

      if (!res.body) throw new Error("No stream");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let full = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        full += chunk;
        setStreamText(full);
        scrollBottom();
      }

      const assistantMsg: Msg = {
        id: Date.now() + 1,
        role: "assistant",
        content: full,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setStreamText("");
    } catch {
      setMessages((prev) => [...prev, {
        id: Date.now() + 1, role: "assistant",
        content: "Error reaching AI. Check ANTHROPIC_API_KEY in .env.local.",
        createdAt: new Date().toISOString(),
      }]);
      setStreamText("");
    } finally {
      setStreaming(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [input, streaming, scrollBottom]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  // Signup stores don't get the paid-API assistant (middleware refuses /api/chat too).
  const seg1 = pathname.split("/")[1];
  if (seg1 && isStoreId(seg1) && !storeHas(seg1, "chatbot")) return null;
  if (isChromelessPath(pathname) || pathname === "/select-store" || pathname === "/track" || pathname === "/towish-track" || pathname === "/zyvor-login" || pathname === "/towish-login" || isTrackHost() || isTowishTrackHost()) return null;

  return (
    <>
      <style>{`
        @keyframes chatdot {
          0%,80%,100%{opacity:.2;transform:scale(.8)}
          40%{opacity:1;transform:scale(1)}
        }
        .chat-input:focus{outline:none;border-color:#4a54e1 !important;}
        .chat-send:hover{background:#4a54e1 !important;}
        .chat-send:disabled{background:#d6dbe6 !important;cursor:not-allowed;}
        .chat-fab:hover{transform:scale(1.08);}
        .chat-panel{animation:chatSlideUp .2s ease;}
        @keyframes chatSlideUp{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:translateY(0)}}
        /* Mobile: clear the bottom tab bar (56px) and use full width instead
           of a fixed 380px panel, which would run off a 375-414px screen. */
        @media (max-width: 640px) {
          .chat-fab { bottom: 72px !important; right: 16px !important; }
          .chat-panel {
            left: 12px !important; right: 12px !important; bottom: 128px !important;
            width: auto !important; height: min(60vh, 520px) !important;
          }
        }
      `}</style>

      {/* Floating button */}
      <button
        className="chat-fab"
        onClick={() => setOpen((o) => !o)}
        title="AI Assistant"
        style={{
          position: "fixed", bottom: "24px", right: "24px", zIndex: 9998,
          width: "52px", height: "52px", borderRadius: "50%",
          background: "linear-gradient(135deg,#4a54e1,#7c3aed)",
          border: "none", cursor: "pointer", color: "white",
          fontSize: "22px", display: "flex", alignItems: "center", justifyContent: "center",
          boxShadow: "0 4px 20px rgba(74, 84, 225,0.5)",
          transition: "transform .15s",
        }}
      >
        {open ? "✕" : "✦"}
      </button>

      {/* Chat panel */}
      {open && (
        <div
          className="chat-panel"
          style={{
            position: "fixed", bottom: "88px", right: "24px", zIndex: 9997,
            width: "380px", height: "560px",
            background: "#f7f8fc", border: "1px solid #d6dbe6",
            borderRadius: "16px", display: "flex", flexDirection: "column",
            boxShadow: "0 8px 40px rgba(16, 24, 40, 0.12)",
            overflow: "hidden",
          }}
        >
          {/* Header */}
          <div style={{
            padding: "14px 16px", borderBottom: "1px solid #e6e9f1",
            background: "#f7f8fc", display: "flex", alignItems: "center", gap: "10px",
          }}>
            <div style={{
              width: "30px", height: "30px", borderRadius: "50%",
              background: "linear-gradient(135deg,#4a54e1,#7c3aed)",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: "14px", flexShrink: 0,
            }}>✦</div>
            <div>
              <div style={{ fontSize: "13px", fontWeight: 700, color: "#101a33" }}>Towish AI</div>
              <div style={{ fontSize: "11px", color: "#8a94aa" }}>Ops assistant · live DB access</div>
            </div>
            <div style={{ marginLeft: "auto", display: "flex", gap: "8px", alignItems: "center" }}>
              <div style={{ width: "7px", height: "7px", borderRadius: "50%", background: "#0f9960" }} />
              <span style={{ fontSize: "11px", color: "#0f9960" }}>Online</span>
            </div>
          </div>

          {/* Messages */}
          <div style={{ flex: 1, overflowY: "auto", padding: "14px 12px", scrollbarWidth: "thin" }}>
            {!loaded ? (
              <div style={{ textAlign: "center", color: "#8a94aa", fontSize: "12px", paddingTop: "40px" }}>
                Loading history…
              </div>
            ) : messages.length === 0 && !streamText ? (
              <div style={{ textAlign: "center", color: "#8a94aa", fontSize: "12px", paddingTop: "40px", lineHeight: 1.8 }}>
                <div style={{ fontSize: "28px", marginBottom: "10px" }}>✦</div>
                <div>Ask me anything about Towish.</div>
                <div>Orders, revenue, ad spend, shipments, P&L…</div>
              </div>
            ) : (
              <>
                {messages.map((m) => <MsgBubble key={m.id} msg={m} />)}
                {(streaming || streamText) && (
                  <div style={{ display: "flex", justifyContent: "flex-start", marginBottom: "10px" }}>
                    <div style={{
                      width: "26px", height: "26px", borderRadius: "50%",
                      background: "linear-gradient(135deg,#4a54e1,#7c3aed)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: "12px", flexShrink: 0, marginRight: "8px", marginTop: "2px",
                    }}>✦</div>
                    <div style={{
                      maxWidth: "78%", background: "#ffffff", border: "1px solid #e6e9f1",
                      borderRadius: "4px 16px 16px 16px", padding: "9px 13px",
                      fontSize: "13px", lineHeight: "1.55", color: "#101a33",
                      whiteSpace: "pre-wrap", wordBreak: "break-word",
                    }}>
                      {streamText || <TypingDots />}
                    </div>
                  </div>
                )}
              </>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <div style={{ padding: "10px 12px", borderTop: "1px solid #e6e9f1", background: "#f7f8fc" }}>
            <div style={{ display: "flex", gap: "8px", alignItems: "flex-end" }}>
              <textarea
                ref={inputRef}
                className="chat-input"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  e.target.style.height = "auto";
                  e.target.style.height = Math.min(e.target.scrollHeight, 100) + "px";
                }}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  e.preventDefault();
                  const el = e.currentTarget;
                  const start = el.selectionStart ?? input.length;
                  const end = el.selectionEnd ?? input.length;
                  const next = input.slice(0, start) + text + input.slice(end);
                  setInput(next);
                  setTimeout(() => {
                    el.style.height = "auto";
                    el.style.height = Math.min(el.scrollHeight, 100) + "px";
                    el.selectionStart = el.selectionEnd = start + text.length;
                  }, 0);
                }}
                onKeyDown={onKey}
                placeholder="Ask about orders, spend, shipments…"
                rows={1}
                disabled={streaming}
                style={{
                  flex: 1, background: "#ffffff", border: "1px solid #d6dbe6",
                  borderRadius: "10px", padding: "9px 12px",
                  color: "#101a33", fontSize: "13px", resize: "none",
                  fontFamily: "inherit", lineHeight: "1.4", maxHeight: "100px",
                  overflowY: "auto",
                }}
              />
              <button
                className="chat-send"
                onClick={send}
                disabled={streaming || !input.trim()}
                style={{
                  padding: "9px 14px", borderRadius: "10px", border: "none",
                  background: "#4a54e1", color: "white", fontSize: "16px",
                  cursor: "pointer", transition: "background .15s", flexShrink: 0,
                }}
              >↑</button>
            </div>
            <div style={{ fontSize: "10px", color: "#8a94aa", marginTop: "6px", textAlign: "center" }}>
              Enter to send · Shift+Enter for newline · All history saved
            </div>
          </div>
        </div>
      )}
    </>
  );
}
