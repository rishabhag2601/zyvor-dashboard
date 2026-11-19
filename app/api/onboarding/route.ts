import { NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { isLegacyStoreId } from "@/lib/stores";
import { refreshAutoSteps, shopifyOAuthConfigured } from "@/lib/integrations";
import { onboardingView } from "@/lib/onboardingView";

// Setup checklist data for the signed-in user's store. Legacy stores have
// no checklist.
export async function GET() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (isLegacyStoreId(user.brand)) return NextResponse.json({ onboarding: null });
  await refreshAutoSteps(user.brand);
  return NextResponse.json({ onboarding: await onboardingView(user.brand), role: user.role, shopifyOAuth: shopifyOAuthConfigured() });
}
