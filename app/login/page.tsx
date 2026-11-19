import BrandLogin from "@/app/components/BrandLogin";
import SharedPasswordLogin from "./SharedPasswordLogin";
import UnifiedLogin from "./UnifiedLogin";

// One login URL for every store (2026-11):
//   /login                 email + password, finds the user's store(s)
//   /login?store=zyvor     Zyvor's own page (password or email code), was /zyvor-login
//   /login?store=towish    same for Towish, was /towish-login
//   /login?store=shukham   Shukham's shared password (TODO: move Shukham to per-user logins)
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const { store } = await searchParams;
  if (store === "shukham") return <SharedPasswordLogin />;
  if (store === "zyvor" || store === "towish") return <BrandLogin brand={store} />;
  return <UnifiedLogin store={store} />;
}
