// Onboarding steps of a signup store and their bookkeeping. Server-only.
import { audit, platformDb } from "./platformDb";
import { issueToken } from "./authTokens";
import { sendMail, appBaseUrl } from "./mailer";
import { verifyEmailMail } from "./mailTemplates";

export type StepOwner = "you" | "call" | "together";

export interface StepDef {
  key: string;
  label: string;
  owner: StepOwner;
  auto: boolean; // the app ticks it when it sees it happen
  requiredForLive: boolean;
}

// Order is the order shown on the checklist. go_live is the result, not a
// precondition: progress counts the other 8.
export const ONBOARDING_STEPS: StepDef[] = [
  { key: "verify_email", label: "Verify your email", owner: "you", auto: true, requiredForLive: true },
  // Label and owner follow the store's platform (lib/platforms.ts, applied in
  // lib/onboardingView.ts). Was "connect_shopify" until 2026-11-23.
  { key: "connect_store", label: "Connect your store", owner: "you", auto: true, requiredForLive: true },
  { key: "book_call", label: "Book your onboarding call", owner: "you", auto: true, requiredForLive: true },
  { key: "connect_meta", label: "Connect Meta Ads", owner: "you", auto: true, requiredForLive: true },
  { key: "courier_and_warehouses", label: "Courier aggregator and warehouses", owner: "call", auto: false, requiredForLive: true },
  { key: "cod_rules", label: "COD rules", owner: "call", auto: false, requiredForLive: true },
  { key: "whatsapp_provider", label: "WhatsApp provider and AI caller", owner: "call", auto: false, requiredForLive: true },
  { key: "invite_team", label: "Invite your team", owner: "together", auto: true, requiredForLive: true },
  { key: "go_live", label: "Go live", owner: "call", auto: false, requiredForLive: false },
];

export const STEP_KEYS = ONBOARDING_STEPS.map((s) => s.key);
export const REQUIRED_STEP_KEYS = ONBOARDING_STEPS.filter((s) => s.requiredForLive).map((s) => s.key);

export async function createSteps(storeId: string): Promise<void> {
  for (const key of STEP_KEYS) {
    await platformDb.onboardingStep.upsert({
      where: { storeId_key: { storeId, key } },
      create: { storeId, key },
      update: {},
    });
  }
}

export async function markStepDone(storeId: string, key: string, by: string, done = true): Promise<void> {
  if (!STEP_KEYS.includes(key)) throw new Error(`Unknown onboarding step "${key}"`);
  const existing = await platformDb.onboardingStep.findUnique({ where: { storeId_key: { storeId, key } } });
  if (!existing) return; // legacy stores have no steps
  if (existing.done === done) return;
  await platformDb.onboardingStep.update({
    where: { storeId_key: { storeId, key } },
    data: done ? { done: true, doneAt: new Date(), doneBy: by } : { done: false, doneAt: null, doneBy: null },
  });
  await audit(by === "auto" ? "system" : by, done ? "step.done" : "step.undone", storeId, { key });
}

export async function stepsLeftForLive(storeId: string): Promise<string[]> {
  const steps = await platformDb.onboardingStep.findMany({ where: { storeId } });
  const done = new Set(steps.filter((s) => s.done).map((s) => s.key));
  return REQUIRED_STEP_KEYS.filter((k) => !done.has(k));
}

export async function sendVerificationMail(storeId: string, email: string, name: string, headers?: Headers) {
  const token = await issueToken("verify_email", email, storeId, 24 * 60 * 60 * 1000);
  return sendMail({ to: email, ...verifyEmailMail({ name, link: `${appBaseUrl(headers)}/verify-email?token=${token}` }) });
}
