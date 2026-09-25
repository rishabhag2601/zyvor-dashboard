"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Category = "operational" | "tech";

type WorkNote = {
  id: number;
  date: string;
  category: Category;
  body: string;
  author: string | null;
  done: boolean;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
};

const CATS: { key: Category; label: string; color: string }[] = [
  { key: "operational", label: "Operational Notes", color: "#4a54e1" },
  { key: "tech", label: "Tech Notes", color: "#0d9488" },
];

const DAYS_PER_PAGE = 20;
const AUTOSAVE_DELAY_MS = 800;

function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDayHeading(dateStr: string, today: string): string {
  if (dateStr === today) return "Today";
  const d = new Date(`${dateStr}T00:00:00`);
  const yesterday = new Date(`${today}T00:00:00`);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateStr === localDateStr(yesterday)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

const draftKey = (date: string, cat: Category) => `worknote-draft:${date}:${cat}`;

// Surface API failures instead of pushing an error body into state as if it
// were a note (which either crashes the grouping or silently shows nothing).
async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export default function NotesTab() {
  // Re-derived on a timer + on tab focus, not memoized once at mount: a tab
  // left open past midnight otherwise keeps labelling yesterday as "Today"
  // and files new entries under yesterday's date.
  const [today, setToday] = useState(() => localDateStr(new Date()));
  useEffect(() => {
    const refresh = () => setToday(localDateStr(new Date()));
    const t = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const [notes, setNotes] = useState<WorkNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [jumpDate, setJumpDate] = useState("");

  const load = useCallback(async (opts?: { search?: string }) => {
    setLoading(true);
    const params = new URLSearchParams();
    const s = opts?.search ?? "";
    if (s) params.set("search", s);
    else params.set("limitDays", String(DAYS_PER_PAGE));
    const res = await fetch(`/api/worknotes?${params.toString()}`);
    const data: WorkNote[] = await res.json();
    setNotes(data);
    setHasMore(!s);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
    }, 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    load({ search });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const loadMore = useCallback(async () => {
    const dates = notes.map((n) => n.date);
    const oldest = dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : today;
    setLoadingMore(true);
    const params = new URLSearchParams({ before: oldest, limitDays: String(DAYS_PER_PAGE) });
    const res = await fetch(`/api/worknotes?${params.toString()}`);
    const more: WorkNote[] = await res.json();
    setNotes((prev) => [...prev, ...more]);
    setHasMore(more.length > 0);
    setLoadingMore(false);
  }, [notes, today]);

  const jumpToDate = useCallback(async () => {
    if (!jumpDate) return;
    const already = notes.some((n) => n.date === jumpDate);
    if (!already) {
      const res = await fetch(`/api/worknotes?date=${jumpDate}`);
      const found: WorkNote[] = await res.json();
      setNotes((prev) => [...prev, ...found]);
    }
    requestAnimationFrame(() => {
      document.getElementById(`day-${jumpDate}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, [jumpDate, notes]);

  const grouped = useMemo(() => {
    const map = new Map<string, { operational: WorkNote[]; tech: WorkNote[] }>();
    if (!search) map.set(today, { operational: [], tech: [] });
    for (const n of notes) {
      if (!map.has(n.date)) map.set(n.date, { operational: [], tech: [] });
      map.get(n.date)![n.category].push(n);
    }
    for (const g of map.values()) {
      g.operational.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      g.tech.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [notes, today, search]);

  const addEntry = useCallback(async (date: string, category: Category, body: string) => {
    const res = await fetch("/api/worknotes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, category, body }),
    });
    const created = await jsonOrThrow<WorkNote>(res);
    setNotes((prev) => [...prev, created]);
    localStorage.removeItem(draftKey(date, category));
  }, []);

  const editEntry = useCallback(async (id: number, body: string) => {
    const res = await fetch(`/api/worknotes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const updated = await jsonOrThrow<WorkNote>(res);
    setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
  }, []);

  const deleteEntry = useCallback(async (id: number) => {
    if (!confirm("Delete this entry?")) return;
    await fetch(`/api/worknotes/${id}`, { method: "DELETE" });
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const toggleDone = useCallback(async (id: number, done: boolean) => {
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, done } : n))); // optimistic
    const res = await fetch(`/api/worknotes/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ done }),
    });
    try {
      const updated = await jsonOrThrow<WorkNote>(res);
      setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
    } catch (e) {
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, done: !done } : n))); // roll back optimistic flip
      alert(`Couldn't update entry: ${(e as Error).message}`);
    }
  }, []);

  return (
    <div style={{ padding: "28px 20px 60px", maxWidth: "980px", margin: "0 auto" }}>
      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "22px" }}>
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search notes…"
          style={{
            flex: "1 1 220px", background: "#ffffff", border: "1.5px solid #e6e9f1",
            borderRadius: "10px", padding: "10px 14px", color: "#101a33",
            fontSize: "13px", outline: "none", boxSizing: "border-box",
          }}
        />
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            type="date"
            value={jumpDate}
            onChange={(e) => setJumpDate(e.target.value)}
            max={today}
            style={{
              background: "#ffffff", border: "1.5px solid #e6e9f1", borderRadius: "10px",
              padding: "10px 12px", color: "#101a33", fontSize: "13px", outline: "none",
            }}
          />
          <button
            onClick={jumpToDate}
            disabled={!jumpDate}
            style={{
              padding: "10px 16px", borderRadius: "10px", border: "1.5px solid #e6e9f1",
              background: "#ffffff", color: "#4a5670", fontSize: "13px", fontWeight: 600,
              cursor: jumpDate ? "pointer" : "not-allowed",
            }}
          >
            Jump
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ color: "#8a94aa", fontSize: "13px", padding: "20px 0" }}>Loading…</div>
      ) : (
        <>
          {grouped.length === 0 && (
            <div style={{ color: "#8a94aa", fontSize: "13px", padding: "20px 0" }}>No notes found.</div>
          )}
          {grouped.map(([date, entries]) => (
            <DayGroup
              key={date}
              date={date}
              today={today}
              entries={entries}
              onAdd={addEntry}
              onEdit={editEntry}
              onDelete={deleteEntry}
              onToggleDone={toggleDone}
            />
          ))}
          {!search && hasMore && grouped.length > 0 && (
            <div style={{ textAlign: "center", marginTop: "12px" }}>
              <button
                onClick={loadMore}
                disabled={loadingMore}
                style={{
                  padding: "10px 20px", borderRadius: "10px", border: "1.5px solid #e6e9f1",
                  background: "#ffffff", color: "#4a5670", fontSize: "13px", fontWeight: 600,
                  cursor: loadingMore ? "wait" : "pointer",
                }}
              >
                {loadingMore ? "Loading…" : "Load older days"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function DayGroup({
  date, today, entries, onAdd, onEdit, onDelete, onToggleDone,
}: {
  date: string;
  today: string;
  entries: { operational: WorkNote[]; tech: WorkNote[] };
  onAdd: (date: string, category: Category, body: string) => Promise<void>;
  onEdit: (id: number, body: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onToggleDone: (id: number, done: boolean) => Promise<void>;
}) {
  const isToday = date === today;
  return (
    <div id={`day-${date}`} style={{
      marginBottom: "22px", background: "#ffffff", border: "1.5px solid #e6e9f1",
      borderRadius: "14px", overflow: "hidden",
      ...(isToday ? { borderColor: "#4a54e1" } : {}),
    }}>
      <div style={{
        padding: "14px 18px", borderBottom: "1px solid #e6e9f1",
        background: isToday ? "#eef0ff" : "#f7f8fc",
        display: "flex", alignItems: "center", gap: "10px",
      }}>
        <span style={{ fontSize: "14px", fontWeight: 700, color: isToday ? "#4a54e1" : "#101a33" }}>
          {formatDayHeading(date, today)}
        </span>
        <span style={{ fontSize: "12px", color: "#8a94aa" }}>{date}</span>
      </div>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1px", background: "#e6e9f1" }}>
        {CATS.map((cat) => (
          <CategoryColumn
            key={cat.key}
            date={date}
            cat={cat}
            entries={entries[cat.key]}
            defaultOpen={isToday}
            onAdd={onAdd}
            onEdit={onEdit}
            onDelete={onDelete}
            onToggleDone={onToggleDone}
          />
        ))}
      </div>
    </div>
  );
}

function CategoryColumn({
  date, cat, entries, defaultOpen, onAdd, onEdit, onDelete, onToggleDone,
}: {
  date: string;
  cat: { key: Category; label: string; color: string };
  entries: WorkNote[];
  defaultOpen: boolean;
  onAdd: (date: string, category: Category, body: string) => Promise<void>;
  onEdit: (id: number, body: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onToggleDone: (id: number, done: boolean) => Promise<void>;
}) {
  const [composerOpen, setComposerOpen] = useState(defaultOpen);
  // A day that becomes "Today" while mounted (midnight rollover) opens its composer too.
  useEffect(() => {
    if (defaultOpen) setComposerOpen(true);
  }, [defaultOpen]);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftLoaded = useRef(false);

  useEffect(() => {
    if (draftLoaded.current) return;
    draftLoaded.current = true;
    const saved = localStorage.getItem(draftKey(date, cat.key));
    if (saved) {
      setDraft(saved);
      setComposerOpen(true);
    }
  }, [date, cat.key]);

  useEffect(() => {
    if (!draftLoaded.current) return;
    const t = setTimeout(() => {
      if (draft.trim()) localStorage.setItem(draftKey(date, cat.key), draft);
      else localStorage.removeItem(draftKey(date, cat.key));
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [draft, date, cat.key]);

  const submit = useCallback(async () => {
    if (!draft.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onAdd(date, cat.key, draft.trim());
      setDraft("");
    } catch (e) {
      setError(`Couldn't add entry: ${(e as Error).message}`); // draft kept so nothing typed is lost
    } finally {
      setSaving(false);
    }
  }, [draft, date, cat.key, onAdd]);

  return (
    <div style={{ background: "#ffffff", padding: "14px 16px" }}>
      <div style={{
        fontSize: "11px", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase",
        color: cat.color, marginBottom: "10px",
      }}>
        {cat.label} {entries.length > 0 && <span style={{ color: "#8a94aa", fontWeight: 500 }}>({entries.length})</span>}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "10px" }}>
        {entries.map((entry) => (
          <EntryItem key={entry.id} entry={entry} onEdit={onEdit} onDelete={onDelete} onToggleDone={onToggleDone} />
        ))}
        {entries.length === 0 && (
          <div style={{ fontSize: "12px", color: "#c3c9d6", fontStyle: "italic" }}>No entries yet.</div>
        )}
      </div>

      {composerOpen ? (
        <div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Add a ${cat.label.toLowerCase()} entry…`}
            rows={3}
            style={{
              width: "100%", background: "#f7f8fc", border: "1.5px solid #e6e9f1",
              borderRadius: "8px", padding: "10px 12px", color: "#101a33",
              fontSize: "13px", lineHeight: "1.5", resize: "vertical",
              fontFamily: "inherit", outline: "none", boxSizing: "border-box",
            }}
          />
          {error && (
            <div style={{ fontSize: "12px", color: "#dc2f4a", marginTop: "6px" }}>{error}</div>
          )}
          <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
            <button
              onClick={submit}
              disabled={saving || !draft.trim()}
              style={{
                padding: "8px 16px", borderRadius: "8px", border: "none",
                background: saving || !draft.trim() ? "#e6e9f1" : cat.color,
                color: saving || !draft.trim() ? "#8a94aa" : "#ffffff",
                fontSize: "12px", fontWeight: 700, cursor: saving || !draft.trim() ? "not-allowed" : "pointer",
              }}
            >
              {saving ? "Adding…" : "Add Entry"}
            </button>
            {!defaultOpen && (
              <button
                onClick={() => { setComposerOpen(false); setDraft(""); localStorage.removeItem(draftKey(date, cat.key)); }}
                style={{
                  padding: "8px 16px", borderRadius: "8px", border: "1.5px solid #e6e9f1",
                  background: "#ffffff", color: "#4a5670", fontSize: "12px", fontWeight: 600, cursor: "pointer",
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
        <button
          onClick={() => setComposerOpen(true)}
          style={{
            padding: "8px 14px", borderRadius: "8px", border: "1.5px dashed #d6dbe6",
            background: "#ffffff", color: "#8a94aa", fontSize: "12px", fontWeight: 600, cursor: "pointer",
          }}
        >
          + Add entry
        </button>
      )}
    </div>
  );
}

function EntryItem({
  entry, onEdit, onDelete, onToggleDone,
}: {
  entry: WorkNote;
  onEdit: (id: number, body: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onToggleDone: (id: number, done: boolean) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(entry.body);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [togglingDone, setTogglingDone] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => setText(entry.body), [entry.body]);

  const save = useCallback(async (value: string) => {
    setSaveState("saving");
    try {
      await onEdit(entry.id, value.trim());
      setSaveState("saved");
      setTimeout(() => setSaveState("idle"), 1200);
    } catch {
      setSaveState("failed"); // stays visible until the next successful save
    }
  }, [entry.id, onEdit]);

  const scheduleSave = useCallback((value: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!value.trim() || value === entry.body) return;
      void save(value);
    }, AUTOSAVE_DELAY_MS);
  }, [entry.body, save]);

  const flushSave = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (text.trim() && text !== entry.body) await save(text);
  }, [text, entry.body, save]);

  const handleToggleDone = useCallback(async () => {
    setTogglingDone(true);
    await onToggleDone(entry.id, !entry.done);
    setTogglingDone(false);
  }, [entry.id, entry.done, onToggleDone]);

  // Own tap target, physically separate from the Edit/Delete row below, so a
  // finger aiming for the checkbox on mobile can't land on an unrelated action.
  const doneCheckbox = (
    <button
      onClick={handleToggleDone}
      disabled={togglingDone}
      aria-label={entry.done ? "Mark not done" : "Mark done"}
      title={entry.done ? "Mark not done" : "Mark done"}
      style={{
        flexShrink: 0, width: "22px", height: "22px", borderRadius: "6px",
        border: entry.done ? "1.5px solid #16a34a" : "1.5px solid #d6dbe6",
        background: entry.done ? "#16a34a" : "#ffffff",
        display: "flex", alignItems: "center", justifyContent: "center",
        cursor: togglingDone ? "wait" : "pointer", padding: 0, marginTop: "1px",
      }}
    >
      {entry.done && (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      )}
    </button>
  );

  if (editing) {
    return (
      <div style={{ display: "flex", gap: "8px", border: "1.5px solid #d6dbe6", borderRadius: "8px", padding: "8px" }}>
        {doneCheckbox}
        <div style={{ flex: 1, minWidth: 0 }}>
          <textarea
            autoFocus
            value={text}
            onChange={(e) => { setText(e.target.value); scheduleSave(e.target.value); }}
            onBlur={flushSave}
            rows={3}
            style={{
              width: "100%", border: "none", background: "transparent", color: "#101a33",
              fontSize: "13px", lineHeight: "1.5", resize: "vertical", fontFamily: "inherit",
              outline: "none", boxSizing: "border-box",
            }}
          />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "4px" }}>
            <span style={{ fontSize: "11px", color: saveState === "failed" ? "#dc2f4a" : "#8a94aa" }}>
              {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "failed" ? "Save failed — not saved" : "Auto-saves as you type"}
            </span>
            <button
              onClick={async () => { await flushSave(); setEditing(false); }}
              style={{
                padding: "5px 12px", borderRadius: "6px", border: "1px solid #d6dbe6",
                background: "#ffffff", color: "#4a5670", fontSize: "12px", fontWeight: 600, cursor: "pointer",
              }}
            >
              Save
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      display: "flex", gap: "8px", border: "1px solid #f0f1f5", borderRadius: "8px",
      padding: "8px 10px", background: entry.done ? "#f4f5f7" : "#fbfbfd",
    }}>
      {doneCheckbox}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          fontSize: "13px", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: "1.5",
          color: entry.done ? "#8a94aa" : "#101a33",
          textDecoration: entry.done ? "line-through" : "none",
        }}>
          {entry.body}
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "6px" }}>
          <span style={{ fontSize: "11px", color: "#8a94aa" }}>
            {entry.done ? `✓ Done${entry.doneAt ? ` · ${formatTime(entry.doneAt)}` : ""}` : formatTime(entry.createdAt)}
            {entry.author ? ` · ${entry.author}` : ""}
          </span>
          <div style={{ display: "flex", gap: "10px" }}>
            <button
              onClick={() => setEditing(true)}
              style={{ background: "none", border: "none", color: "#4a54e1", fontSize: "11px", fontWeight: 600, cursor: "pointer", padding: 0 }}
            >
              Edit
            </button>
            <button
              onClick={() => onDelete(entry.id)}
              style={{ background: "none", border: "none", color: "#dc2f4a", fontSize: "11px", fontWeight: 600, cursor: "pointer", padding: 0 }}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
