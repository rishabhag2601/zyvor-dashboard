"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams, useParams } from "next/navigation";
import EmailInbox from "./EmailInbox";
import AdComments from "./AdComments";
import ActionPending from "./ActionPending";
import AgentLearning from "./AgentLearning";
import IgInbox from "./IgInbox";
import { storeHas } from "@/lib/storeFeatures";

type Tab = "email" | "dms" | "comments" | "actions" | "learning";
const TABS: Tab[] = ["email", "dms", "comments", "actions", "learning"];

export default function CustomerSupportPage() {
  return (
    <Suspense>
      <CustomerSupport />
    </Suspense>
  );
}

function CustomerSupport() {
  const params = useParams<{ store: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const tab: Tab = TABS.find((t) => t === search.get("tab")) ?? "email";
  // Social Comments needs the Meta Ads module; hide the tab for anyone without it.
  const [canComments, setCanComments] = useState(true);
  // Open Action Pending items, for the tab's badge.
  const [openActions, setOpenActions] = useState<number | null>(null);

  useEffect(() => {
    fetch("/api/zyvor-auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.modules)) setCanComments(d.modules.includes("meta"));
      })
      .catch(() => {});
    fetch("/api/support/actions?status=open")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.counts) setOpenActions(d.counts.open ?? 0); })
      .catch(() => {});
  }, []);

  const setTab = (t: Tab) => router.replace(`/${params.store}/support${t === "email" ? "" : `?tab=${t}`}`);
  const tabBtn = (t: Tab, label: string) => (
    <button
      onClick={() => setTab(t)}
      style={{
        padding: "7px 14px",
        border: "none",
        borderBottom: tab === t ? "2px solid #4a54e1" : "2px solid transparent",
        background: "none",
        color: tab === t ? "#101a33" : "#4a5670",
        fontWeight: tab === t ? 700 : 600,
        fontSize: "13.5px",
        cursor: "pointer",
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ maxWidth: "1280px", margin: "0 auto", padding: "28px 32px", display: "flex", flexDirection: "column", gap: "16px" }}>
      <h1 style={{ fontSize: "20px", fontWeight: 800, color: "#101a33", margin: 0, fontFamily: "var(--font-display)" }}>Customer Support</h1>
      <div style={{ display: "flex", gap: "4px", borderBottom: "1px solid #e6e9f1" }}>
        {tabBtn("email", "Email")}
        {storeHas(params.store, "ig-dms") && tabBtn("dms", "Instagram DMs")}
        {canComments && tabBtn("comments", "Social Comments")}
        {tabBtn("actions", openActions ? `Action Pending (${openActions})` : "Action Pending")}
        {storeHas(params.store, "support-learning") && tabBtn("learning", "Agent Learning")}
      </div>
      {tab === "dms" && storeHas(params.store, "ig-dms") ? <IgInbox /> : tab === "comments" && canComments ? <AdComments /> : tab === "actions" ? <ActionPending onCount={setOpenActions} /> : tab === "learning" ? <AgentLearning /> : <EmailInbox />}
    </div>
  );
}
