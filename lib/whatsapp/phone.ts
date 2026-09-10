// Normalize a phone number to WhatsApp's E.164-without-plus form (e.g.
// "919876543210"). Assumes India (+91) when no country code is present, which
// matches the current store base; pass a different default when we expand.
export function normalizePhone(raw: string | null | undefined, defaultCc = "91"): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d]/g, "");
  if (!d) return null;
  // Strip a leading international-access "00".
  if (d.startsWith("00")) d = d.slice(2);
  // Bare 10-digit Indian mobile → prefix the country code.
  if (d.length === 10) d = defaultCc + d;
  // "0XXXXXXXXXX" domestic trunk form → drop the 0, add cc.
  else if (d.length === 11 && d.startsWith("0")) d = defaultCc + d.slice(1);
  // Reject anything implausibly short even after normalization.
  if (d.length < 11 || d.length > 15) return null;
  return d;
}

// Pretty form for display in the dashboard.
export function displayPhone(e164: string): string {
  if (e164.length === 12 && e164.startsWith("91")) {
    return `+91 ${e164.slice(2, 7)} ${e164.slice(7)}`;
  }
  return `+${e164}`;
}
