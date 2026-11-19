"use client";
import NotesTab from "./NotesTab";

// RBAC module key and URL stay "prompt" so existing user permissions keep working.
export default function NotesPage() {
  return (
    <div>
      <div style={{ padding: "28px 32px 0", maxWidth: "980px", margin: "0 auto" }}>
        <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>Notes</h1>
        <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "4px", marginBottom: "0" }}>
          Your daily work-notes journal.
        </p>
      </div>
      <NotesTab />
    </div>
  );
}
