"use client";
import { useState } from "react";
import PromptGenerator from "./PromptGenerator";
import NotesTab from "./NotesTab";

type Tab = "generator" | "notes";

const TABS: { key: Tab; label: string }[] = [
  { key: "generator", label: "Prompt Generator" },
  { key: "notes", label: "Notes" },
];

export default function PromptNotesPage() {
  const [tab, setTab] = useState<Tab>("generator");

  return (
    <div>
      <div style={{ padding: "28px 32px 0", maxWidth: "980px", margin: "0 auto" }}>
        <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>Prompt Notes</h1>
        <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "4px", marginBottom: "20px" }}>
          Generate optimised prompts, and keep a daily work-notes journal.
        </p>

        <div style={{ display: "flex", gap: "4px", borderBottom: "1.5px solid #e6e9f1" }}>
          {TABS.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                style={{
                  padding: "10px 18px", border: "none", background: "none", cursor: "pointer",
                  fontSize: "13px", fontWeight: 700, color: active ? "#4a54e1" : "#8a94aa",
                  borderBottom: active ? "2.5px solid #4a54e1" : "2.5px solid transparent",
                  marginBottom: "-1.5px", transition: "color 0.15s",
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {tab === "generator" ? <PromptGenerator /> : <NotesTab />}
    </div>
  );
}
