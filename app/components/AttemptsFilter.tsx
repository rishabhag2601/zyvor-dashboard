"use client";

// "Call All" target picker for the AI Calling page and the NDR tab: call only
// the orders with a given number of AI call attempts so far. "all" = no filter.
export type AttemptsChoice = "all" | number;

export function matchesAttempts(attempts: number, choice: AttemptsChoice): boolean {
  return choice === "all" || attempts === choice;
}

export default function AttemptsFilter({ counts, value, onChange, disabled }: {
  counts: number[]; // attempts of every order that Call All could dial
  value: AttemptsChoice;
  onChange: (v: AttemptsChoice) => void;
  disabled?: boolean;
}) {
  const byAttempts = new Map<number, number>();
  for (const a of counts) byAttempts.set(a, (byAttempts.get(a) ?? 0) + 1);
  const options = [...byAttempts.keys()].sort((a, b) => a - b);
  // Keep the chosen value listed even when no order has it any more.
  if (value !== "all" && !byAttempts.has(value)) options.push(value);

  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#4a5670" }}>
      Attempts
      <select
        value={value === "all" ? "all" : String(value)}
        onChange={(e) => onChange(e.target.value === "all" ? "all" : Number(e.target.value))}
        disabled={disabled}
        style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid #d6dbe6", background: "#fff", fontSize: "12px", color: "#101a33" }}
      >
        <option value="all">All ({counts.length})</option>
        {options.map((a) => (
          <option key={a} value={a}>
            {a === 0 ? "Not called yet" : `${a} attempt${a !== 1 ? "s" : ""}`} ({byAttempts.get(a) ?? 0})
          </option>
        ))}
      </select>
    </label>
  );
}
