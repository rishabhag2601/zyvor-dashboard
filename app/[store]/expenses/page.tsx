"use client";
import { useState, useEffect, useCallback } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { inr, inrK, todayIST } from "@/lib/format";
import { EXPENSE_CATEGORIES, PAYMENT_METHODS } from "@/lib/constants";
import DateRangePicker from "@/app/components/DateRangePicker";

interface Expense {
  id: number;
  date: string;
  category: string;
  amount: number;
  paymentMethod: string;
  notes: string | null;
  isRecurring: boolean;
  frequency: string | null;
  createdAt: string;
}

const PM_LABEL: Record<string, string> = {
  upi: "UPI", bank_transfer: "Bank Transfer", cash: "Cash", credit_card: "Credit Card",
};

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e7e9ef", borderRadius: "12px", overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid #e7e9ef" }}>
        <div style={{ fontSize: "14px", fontWeight: 600, color: "#1e293b" }}>{title}</div>
        {sub && <div style={{ fontSize: "11px", color: "#94a0b8", marginTop: "2px" }}>{sub}</div>}
      </div>
      {children}
    </div>
  );
}

function Input({ label, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <div>
      <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "5px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</label>
      <input {...props} style={{ width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "8px 12px", color: "#1e293b", fontSize: "13px", outline: "none", ...props.style }} />
    </div>
  );
}

function Select({ label, children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <div>
      <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "5px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</label>
      <select {...props} style={{ width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "8px 12px", color: "#1e293b", fontSize: "13px", outline: "none" }}>
        {children}
      </select>
    </div>
  );
}

export default function ExpensesPage() {
  const today = todayIST();

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [startDate, setStartDate] = useState(today.slice(0, 7) + "-01");
  const [endDate, setEndDate] = useState(today);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const handleRangeChange = useCallback((s: string, e: string) => {
    setStartDate(s);
    setEndDate(e);
  }, []);

  const [form, setForm] = useState<{
    date: string;
    category: string;
    amount: string;
    paymentMethod: string;
    notes: string;
    isRecurring: boolean;
    frequency: string;
  }>({
    date: today,
    category: EXPENSE_CATEGORIES[0],
    amount: "",
    paymentMethod: "upi",
    notes: "",
    isRecurring: false,
    frequency: "monthly",
  });

  const fetchExpenses = useCallback(async () => {
    setLoading(true);
    const r = await fetch(`/api/expenses?start=${startDate}&end=${endDate}`);
    const data = await r.json();
    setExpenses(data);
    setLoading(false);
  }, [startDate, endDate]);

  useEffect(() => { fetchExpenses(); }, [fetchExpenses]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.amount || parseFloat(form.amount) <= 0) return;
    setSubmitting(true);
    await fetch("/api/expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        amount: parseFloat(form.amount),
        frequency: form.isRecurring ? form.frequency : null,
      }),
    });
    setForm((f) => ({ ...f, amount: "", notes: "" }));
    await fetchExpenses();
    setSubmitting(false);
  };

  const handleDelete = async (id: number) => {
    setDeleteId(id);
    await fetch(`/api/expenses/${id}`, { method: "DELETE" });
    await fetchExpenses();
    setDeleteId(null);
  };

  // Group by week
  const grouped: Record<string, Expense[]> = {};
  expenses.forEach((e) => {
    const d = new Date(e.date);
    const weekStart = new Date(d);
    weekStart.setDate(d.getDate() - d.getDay() + 1);
    const key = weekStart.toISOString().slice(0, 10);
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(e);
  });

  const periodTotal = expenses.reduce((s, e) => s + e.amount, 0);
  const recurringExpenses = expenses.filter((e) => e.isRecurring);

  const byCat: Record<string, number> = {};
  expenses.forEach((e) => { byCat[e.category] = (byCat[e.category] ?? 0) + e.amount; });
  const catData = Object.entries(byCat)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([cat, amount]) => ({ cat: cat.slice(0, 20), amount: Math.round(amount) }));

  const rangeDateLabel = startDate === endDate ? startDate : `${startDate} → ${endDate}`;

  return (
    <div style={{ padding: "24px 28px", maxWidth: "1400px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "24px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "20px", fontWeight: 700, color: "#1e293b", margin: 0 }}>Expense Tracker</h1>
          <p style={{ fontSize: "12px", color: "#94a0b8", marginTop: "3px" }}>Track, categorise, and analyse your business expenses</p>
        </div>
        <DateRangePicker defaultPreset="month" onChange={handleRangeChange} />
      </div>

      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: "20px", alignItems: "start" }}>
        {/* ── Left: Entry form ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <Section title="Add Expense">
            <form onSubmit={handleSubmit} style={{ padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
              <Input label="Date" type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />

              <Select label="Category" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
                {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>

              <Input label="Amount (₹)" type="number" placeholder="0" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />

              <Select label="Payment Method" value={form.paymentMethod} onChange={(e) => setForm((f) => ({ ...f, paymentMethod: e.target.value }))}>
                {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </Select>

              <div>
                <label style={{ display: "block", fontSize: "11px", color: "#52607a", marginBottom: "5px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>Notes</label>
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Optional notes…"
                  rows={2}
                  style={{ width: "100%", background: "#f8f9fb", border: "1px solid #d8dbe3", borderRadius: "8px", padding: "8px 12px", color: "#1e293b", fontSize: "13px", outline: "none", resize: "vertical", fontFamily: "inherit" }}
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <input
                  type="checkbox"
                  id="recurring"
                  checked={form.isRecurring}
                  onChange={(e) => setForm((f) => ({ ...f, isRecurring: e.target.checked }))}
                  style={{ width: "15px", height: "15px", cursor: "pointer" }}
                />
                <label htmlFor="recurring" style={{ fontSize: "13px", color: "#52607a", cursor: "pointer" }}>Recurring expense</label>
              </div>

              {form.isRecurring && (
                <Select label="Frequency" value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value }))}>
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                </Select>
              )}

              <button
                type="submit"
                disabled={submitting || !form.amount}
                style={{ padding: "10px", borderRadius: "8px", border: "none", background: submitting ? "#d8dbe3" : "#4f46e5", color: submitting ? "#52607a" : "white", fontSize: "13px", fontWeight: 600, cursor: submitting ? "not-allowed" : "pointer" }}
              >
                {submitting ? "Adding…" : "Add Expense"}
              </button>
            </form>
          </Section>

          {/* Period Summary Card */}
          <div style={{ background: "#ffffff", border: "1px solid #e7e9ef", borderRadius: "12px", padding: "16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <span style={{ fontSize: "13px", fontWeight: 600, color: "#1e293b" }}>Period Total</span>
              <span style={{ fontSize: "20px", fontWeight: 700, color: "#dc2626" }}>{inr(periodTotal)}</span>
            </div>
            <div style={{ fontSize: "11px", color: "#94a0b8", marginBottom: "8px" }}>{rangeDateLabel}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {catData.slice(0, 5).map(({ cat, amount }) => (
                <div key={cat} style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ fontSize: "12px", color: "#52607a" }}>{cat}</span>
                  <span style={{ fontSize: "12px", fontWeight: 600, color: "#1e293b" }}>{inrK(amount)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Right: Expense list ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {/* Stats row */}
          <div style={{ display: "flex", alignItems: "center" }}>
            <span style={{ fontSize: "12px", color: "#94a0b8", marginLeft: "auto" }}>{expenses.length} entries · {inr(periodTotal)} total</span>
          </div>

          {/* Category chart */}
          {catData.length > 0 && (
            <div style={{ background: "#ffffff", border: "1px solid #e7e9ef", borderRadius: "12px", padding: "16px" }}>
              <div style={{ fontSize: "13px", fontWeight: 600, color: "#1e293b", marginBottom: "12px" }}>By Category</div>
              <ResponsiveContainer width="100%" height={160}>
                <BarChart data={catData} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 0 }}>
                  <XAxis type="number" tick={{ fontSize: 10, fill: "#94a0b8" }} tickLine={false} axisLine={false} tickFormatter={(v) => inrK(v)} />
                  <YAxis type="category" dataKey="cat" tick={{ fontSize: 11, fill: "#52607a" }} tickLine={false} axisLine={false} width={140} />
                  <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #d8dbe3", borderRadius: "8px", fontSize: "12px" }} formatter={(v) => [inr(Number(v)), "Amount"]} />
                  <Bar dataKey="amount" fill="#4f46e5" radius={[0, 3, 3, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Expense list grouped by week */}
          <Section title={`Expenses — ${rangeDateLabel}`}>
            {loading ? (
              <div style={{ padding: "24px", textAlign: "center", color: "#94a0b8", fontSize: "13px" }}>Loading…</div>
            ) : expenses.length === 0 ? (
              <div style={{ padding: "32px", textAlign: "center", color: "#94a0b8", fontSize: "13px" }}>No expenses logged for this period</div>
            ) : (
              <div>
                {Object.entries(grouped)
                  .sort((a, b) => b[0].localeCompare(a[0]))
                  .map(([weekStart, weekExpenses]) => (
                    <div key={weekStart}>
                      <div style={{ padding: "8px 16px", background: "rgba(79, 70, 229,0.02)", borderBottom: "1px solid #e7e9ef", borderTop: "1px solid #e7e9ef" }}>
                        <span style={{ fontSize: "11px", fontWeight: 700, color: "#4f46e5", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                          Week of {new Date(weekStart).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                        </span>
                        <span style={{ fontSize: "11px", color: "#94a0b8", marginLeft: "8px" }}>
                          {inrK(weekExpenses.reduce((s, e) => s + e.amount, 0))}
                        </span>
                      </div>
                      {weekExpenses.map((expense) => (
                        <div key={expense.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "10px 16px", borderBottom: "1px solid #e7e9ef" }}>
                          <div style={{ fontSize: "12px", color: "#94a0b8", whiteSpace: "nowrap", minWidth: "60px" }}>
                            {new Date(expense.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                          </div>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: "13px", color: "#1e293b", fontWeight: 500 }}>{expense.category}</div>
                            {expense.notes && <div style={{ fontSize: "11px", color: "#94a0b8", marginTop: "1px" }}>{expense.notes}</div>}
                          </div>
                          <div style={{ textAlign: "right" }}>
                            <div style={{ fontSize: "13px", fontWeight: 700, color: "#1e293b" }}>-{inr(expense.amount)}</div>
                            <div style={{ fontSize: "11px", color: "#94a0b8" }}>{PM_LABEL[expense.paymentMethod] ?? expense.paymentMethod}</div>
                          </div>
                          {expense.isRecurring && (
                            <span style={{ fontSize: "10px", background: "rgba(79, 70, 229,0.15)", color: "#4f46e5", border: "1px solid rgba(79, 70, 229,0.3)", borderRadius: "12px", padding: "1px 7px" }}>
                              {expense.frequency ?? "recurring"}
                            </span>
                          )}
                          <button
                            onClick={() => handleDelete(expense.id)}
                            disabled={deleteId === expense.id}
                            style={{ background: "transparent", border: "none", color: "#94a0b8", cursor: "pointer", fontSize: "16px", padding: "2px 4px", lineHeight: 1 }}
                          >
                            {deleteId === expense.id ? "…" : "×"}
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
              </div>
            )}
          </Section>

          {/* Recurring expenses */}
          {recurringExpenses.length > 0 && (
            <Section title="Recurring Expenses" sub="Set up once, tracked every period">
              <div style={{ padding: "4px 0" }}>
                {recurringExpenses.map((e) => (
                  <div key={e.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 16px", borderBottom: "1px solid #e7e9ef" }}>
                    <div>
                      <div style={{ fontSize: "13px", color: "#1e293b", fontWeight: 500 }}>{e.category}</div>
                      <div style={{ fontSize: "11px", color: "#94a0b8" }}>{e.frequency} · {PM_LABEL[e.paymentMethod] ?? e.paymentMethod}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: "13px", fontWeight: 700, color: "#1e293b" }}>{inr(e.amount)}</div>
                      <span style={{ fontSize: "10px", background: "rgba(16,185,129,0.15)", color: "#059669", border: "1px solid rgba(16,185,129,0.3)", borderRadius: "12px", padding: "1px 7px" }}>Active</span>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
