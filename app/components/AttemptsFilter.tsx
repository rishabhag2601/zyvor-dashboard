"use client";
import MultiSelectFilter from "./MultiSelectFilter";

// "Call All" target picker for the AI Calling page and the NDR tab: call only
// the orders with the chosen numbers of AI call attempts so far. Empty = all.
export type AttemptsChoice = number[];

export function matchesAttempts(attempts: number, choice: AttemptsChoice): boolean {
  return choice.length === 0 || choice.includes(attempts);
}

export default function AttemptsFilter({ counts, value, onChange, disabled }: {
  counts: number[]; // attempts of every order that Call All could dial
  value: AttemptsChoice;
  onChange: (v: AttemptsChoice) => void;
  disabled?: boolean;
}) {
  const byAttempts = new Map<number, number>();
  for (const a of counts) byAttempts.set(a, (byAttempts.get(a) ?? 0) + 1);
  // Keep chosen values listed even when no order has them any more.
  for (const v of value) if (!byAttempts.has(v)) byAttempts.set(v, 0);
  const options = [...byAttempts.entries()].sort((a, b) => a[0] - b[0]).map(([a, n]) => ({
    value: a,
    label: a === 0 ? "Not called yet" : `${a} attempt${a !== 1 ? "s" : ""}`,
    count: n,
  }));
  return <MultiSelectFilter label="Attempts" options={options} value={value} onChange={onChange} disabled={disabled} />;
}
