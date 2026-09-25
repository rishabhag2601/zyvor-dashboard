"use client";
import BrandLogin from "@/app/components/BrandLogin";

// Towish per-user login (2026-09-25) — same system as Zyvor's, own users in
// towish.db and own session cookie (lib/zyvorAuth.ts).
export default function TowishLoginPage() {
  return <BrandLogin brand="towish" />;
}
