// Pulls the real failure message out of a child_process stderr blob. Node
// prints the thrown Error's message FIRST, then a multi-line stack trace, then
// "Node.js vX.X.X" — a blind tail-slice (stderr.slice(-N)) can cut the actual
// message and leave only stack-frame noise if the trace is long. Preferring
// the first "Error: ..." line keeps the part that actually pinpoints the
// cause (e.g. Meta's own Graph API error message/code).
export function extractScriptError(stderr: string, fallbackMessage: string | undefined, maxLen = 400): string {
  const errorLine = stderr.split("\n").find((l) => /^Error:/.test(l.trim()));
  const picked = errorLine?.trim() || stderr.trim() || fallbackMessage || "script produced no output";
  return picked.slice(0, maxLen);
}
