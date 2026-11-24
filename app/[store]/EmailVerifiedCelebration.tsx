"use client";
import { Note } from "@/app/components/ui";

// "Email verified" note on the setup checklist, once, right after the
// store's email is confirmed (the balloons are StepCelebration's). Trigger:
// the /verify-email page's flag in localStorage (survives the login
// redirect in the same browser), or the checklist seeing the step turn done.
export const JUST_VERIFIED_KEY = (store: string) => `email-just-verified:${store}`;

export function consumeJustVerified(store: string): boolean {
  try {
    if (localStorage.getItem(JUST_VERIFIED_KEY(store)) !== "1") return false;
    localStorage.removeItem(JUST_VERIFIED_KEY(store));
    return true;
  } catch {
    return false;
  }
}

export default function EmailVerifiedCelebration({ connectWhat }: { connectWhat: string }) {
  return <Note kind="ok">Email verified. You can now connect {connectWhat}.</Note>;
}
