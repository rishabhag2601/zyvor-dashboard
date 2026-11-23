"use client";
// Preview page for a module a signup store can't use yet: the sidebar's
// locked items link here (?m=<module>) instead of to the module itself.
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Card } from "@/app/components/ui";
import { ALL_MODULES, MODULE_BLURBS, type ModuleKey } from "@/lib/zyvorModules";

function LockedModule() {
  const params = useParams();
  const store = params?.store as string;
  const m = useSearchParams().get("m") as ModuleKey | null;
  const label = ALL_MODULES.find((x) => x.key === m)?.label ?? "This module";
  const blurb = m ? MODULE_BLURBS[m] : undefined;

  return (
    <div style={{ maxWidth: "560px", margin: "48px auto", padding: "0 16px" }}>
      <Card>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: "12px", padding: "16px 8px" }}>
          <span style={{ width: "44px", height: "44px", borderRadius: "50%", background: "var(--accent-soft)", color: "var(--accent-text)", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </span>
          <h1 style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: "22px", fontWeight: 800, color: "var(--ink)" }}>{label}</h1>
          {blurb && <p style={{ margin: 0, fontSize: "14px", color: "var(--ink-2)" }}>{blurb}</p>}
          <p style={{ margin: 0, fontSize: "13.5px", color: "var(--muted)" }}>
            Unlocks after onboarding. Your onboarding manager sets it up with you on the onboarding call, and it switches on when your store goes live.
          </p>
          <Link href={`/${store}`} className="ui-btn ui-btn-primary" style={{ marginTop: "8px", textDecoration: "none" }}>
            Back to setup checklist
          </Link>
        </div>
      </Card>
    </div>
  );
}

export default function LockedPage() {
  return (
    <Suspense>
      <LockedModule />
    </Suspense>
  );
}
