// Server-only. Mints a Facebook Page access token for Zyvor's page from the
// existing system-user ZYVOR_ADS_TOKEN via GET /me/accounts — no separate
// page-token env var needed. The system user already has pages_show_list +
// MODERATE/MANAGE tasks on this page (confirmed live during the feasibility
// audit), so this mint works today even though comment reads/writes are
// still blocked pending pages_read_user_content / pages_manage_engagement.
// Never import this from a client component — the token never leaves the server.
const GRAPH = "https://graph.facebook.com/v21.0";
export const ZYVOR_PAGE_ID = "1125231400678309";

interface CachedToken {
  token: string;
  mintedAt: number;
}

let cache: CachedToken | null = null;
// System-user-derived page tokens don't carry a normal short expiry (the
// system user token itself reports expires_at:0), but we still refresh
// periodically rather than assume "forever" — cheap to re-mint, and this
// bounds how stale a revoked/rotated token can stay cached.
const TTL_MS = 50 * 60 * 1000;

function adsToken(): string {
  const t = process.env.ZYVOR_ADS_TOKEN;
  if (!t) throw new Error("ZYVOR_ADS_TOKEN not set");
  return t;
}

interface AccountsPage {
  id: string;
  access_token: string;
}

async function mint(): Promise<string> {
  const res = await fetch(`${GRAPH}/me/accounts?access_token=${encodeURIComponent(adsToken())}`);
  const data = await res.json();
  if (data?.error) throw new Error(data.error.message || `HTTP ${res.status}`);
  const page = ((data.data ?? []) as AccountsPage[]).find((p) => p.id === ZYVOR_PAGE_ID);
  if (!page?.access_token) {
    throw new Error(`page ${ZYVOR_PAGE_ID} not found in /me/accounts — system user may have lost page access`);
  }
  return page.access_token;
}

// Returns a cached Page token, minting/refreshing as needed. Callers that hit
// a code-190 (invalid/expired token) error should call again with
// forceRefresh so a rotated token doesn't wedge every subsequent call.
export async function getPageToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cache && Date.now() - cache.mintedAt < TTL_MS) return cache.token;
  const token = await mint();
  cache = { token, mintedAt: Date.now() };
  return token;
}

export function invalidatePageToken(): void {
  cache = null;
}
