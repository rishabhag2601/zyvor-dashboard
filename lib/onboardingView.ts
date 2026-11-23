// What the setup checklist (client) and the admin console show for one
// signup store. Server-only.
import { platformDb } from "./platformDb";
import { ONBOARDING_STEPS, type StepOwner } from "./onboarding";
import { connectionState, type ConnectionState } from "./integrations";

export interface OnboardingStepView {
  key: string;
  label: string;
  owner: StepOwner;
  done: boolean;
  doneAt: string | null;
  doneBy: string | null;
  requiredForLive: boolean;
}

export interface OnboardingView {
  storeId: string;
  name: string;
  status: string;
  emailVerified: boolean;
  contactName: string | null;
  shopifyDomain: string | null; // set when Shopify is connected (or a .myshopify.com was given at signup)
  steps: OnboardingStepView[];
  done: number; // of `total`, go_live not counted
  total: number;
  leftForLive: string[];
  call: { at: string | null; url: string | null };
  poc: { name: string; email: string; phone: string | null; photoUrl: string | null; bookingUrl: string | null } | null;
  connections: ConnectionState;
}

export async function onboardingView(storeId: string): Promise<OnboardingView | null> {
  const store = await platformDb.store.findUnique({ where: { id: storeId }, include: { steps: true, poc: true } });
  if (!store) return null;
  const byKey = new Map(store.steps.map((s) => [s.key, s]));
  const steps = ONBOARDING_STEPS.map((d) => {
    const s = byKey.get(d.key);
    return { key: d.key, label: d.label, owner: d.owner, requiredForLive: d.requiredForLive, done: !!s?.done, doneAt: s?.doneAt?.toISOString() ?? null, doneBy: s?.doneBy ?? null };
  });
  const counted = steps.filter((s) => s.key !== "go_live");
  return {
    storeId,
    name: store.name,
    status: store.status,
    emailVerified: !!store.emailVerifiedAt,
    contactName: store.contactName,
    shopifyDomain: store.shopifyDomain,
    steps,
    done: counted.filter((s) => s.done).length,
    total: counted.length,
    leftForLive: steps.filter((s) => s.requiredForLive && !s.done).map((s) => s.key),
    call: { at: store.onboardingCallAt?.toISOString() ?? null, url: store.onboardingCallUrl },
    poc: store.poc && store.poc.status === "active" ? { name: store.poc.name, email: store.poc.email, phone: store.poc.phone, photoUrl: store.poc.photoUrl, bookingUrl: store.poc.bookingUrl } : null,
    connections: await connectionState(storeId),
  };
}
