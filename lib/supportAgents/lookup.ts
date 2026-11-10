import { ORDER_REF_RE, orderNameCandidates } from "../orderName";
import { callOpenAIJson } from "../aiClient";
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { paymentTypeLabel } from "../paymentType";

// Order Desk agent: finds the order(s) a support mail is about, straight from
// the brand DB, and says how sure that match is. An AI pass reads the mail
// for every identifier the customer gave (order number, phone, email, name,
// AWB); regexes catch the obvious ones too, so a failed AI call still finds
// "#4192". Every match records each signal that tied it to this customer,
// and `verification` grades it:
//   strong: the order's email is the sender's, or two independent signals
//           agree (e.g. order number + phone, order number + name);
//   medium: one non-name signal (order number, AWB or phone alone);
//   weak:   only the name matched.
// The Reply Writer may state status for medium matches (no personal data),
// takes decisions only on strong ones, and asks for the order number on weak
// or no match.

const LOOKUP_MODEL = process.env.SUPPORT_LOOKUP_MODEL || "gpt-4o-mini";
const MAX_ORDERS = 3;
const NAME_LOOKBACK_DAYS = 120;

export type Signal = "sender_email" | "order_number" | "awb" | "phone" | "mentioned_email" | "name";
export type Verification = "strong" | "medium" | "weak";

export interface OrderItem { title: string; quantity: number; productId: string | null; price: number | null }

export interface OrderRecord {
  orderName: string;
  signals: Signal[];
  verification: Verification;
  placedAt: string;
  customerName: string;
  items: OrderItem[];
  totalPrice: number;
  payment: string;
  cancelledInShopify: boolean;
  shipment: null | {
    status: string;
    awb: string;
    courier: string;
    codAmount: number | null;
    expectedDelivery: string | null;
    rtoDelivered: boolean;
    deliveredAt: string | null; // ISO, from the courier's "Delivered" scan when we have it
    deliveredAtSource: "scan" | "status_change" | null;
    daysSinceDelivery: number | null;
    lastScans: { time: string; status: string; location: string }[];
  };
}

export interface LookupResult {
  identifiers: { orderNumbers: string[]; phones: string[]; emails: string[]; names: string[]; awbs: string[] };
  orders: OrderRecord[];
  aiError: string | null;
}

const ORDER_NUM_RES = [ORDER_REF_RE, /\b(?:order|ref)\.?\s*(?:no\.?|number|num|id)?\s*(?:is|:|-)?\s*(?:#|ZYV-?)?\s*(\d{3,6})\b/gi];
const PHONE_RE = /(?:\+?91[\s-]?)?\b([6-9]\d{9})\b/g;
const SHIPMOZO_ID_RE = /\b(?:55063GR|54797PD)(\d{3,6})\b/gi;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const normName = (s: string) => s.toLowerCase().replace(/[^a-zऀ-ॿ ]/g, " ").replace(/\s+/g, " ").trim();
const digits = (s: string) => s.replace(/\D/g, "");

const EXTRACT_SYSTEM = `You read one customer support email for an Indian online jewellery store and list every identifier the customer gives for finding their order. Read the subject, the body and any signature. Ignore identifiers that belong to the store itself (support@zyvor.fashion, zyvor.fashion) and anything inside quoted earlier replies from the store.
Return ONLY a JSON object:
{"orderNumbers":["#4192"],"phones":["9876543210"],"emails":["a@b.com"],"names":["Full Name"],"awbs":["1234567890123"]}
- orderNumbers: Shopify order numbers, written "#" + 3-6 digits. "my order 4192" → "#4192". Newer orders are written "ZYV-4598" (e.g. "Ref. ID: ZYV-4598") → "#4598".
- phones: 10-digit Indian mobile numbers, digits only.
- emails: email addresses the customer says they ordered with (not just the sender address).
- names: the customer's own full name if they state or sign it.
- awbs: courier tracking / AWB numbers (8+ digits or letters+digits). A shipping-panel order id like "55063GR3830" is order "#3830", not an AWB.
Use empty arrays when absent. Never guess.`;

async function extractIdentifiers(input: { fromAddress: string; fromName: string; subject: string; text: string }): Promise<{ ids: LookupResult["identifiers"]; aiError: string | null }> {
  const haystack = `${input.subject}\n${input.text}`.slice(0, 20000);
  const ids: LookupResult["identifiers"] = { orderNumbers: [], phones: [], emails: [], names: [], awbs: [] };
  for (const re of ORDER_NUM_RES) for (const m of haystack.matchAll(re)) ids.orderNumbers.push(`#${m[1]}`);
  // Shipmozo order ids carry the order number after the brand prefix
  // (Zyvor "55063GR3830" = #3830, see CLAUDE.md's Towish sync notes).
  for (const m of haystack.matchAll(SHIPMOZO_ID_RE)) ids.orderNumbers.push(`#${m[1]}`);
  for (const m of haystack.matchAll(PHONE_RE)) ids.phones.push(m[1]);
  for (const m of haystack.matchAll(EMAIL_RE)) ids.emails.push(m[0].toLowerCase());
  if (input.fromName && !/@/.test(input.fromName)) ids.names.push(input.fromName);

  let aiError: string | null = null;
  try {
    const r = await callOpenAIJson(EXTRACT_SYSTEM, `From: ${input.fromName} <${input.fromAddress}>\nSubject: ${input.subject}\n\n${input.text.slice(0, 8000)}`, { model: LOOKUP_MODEL, maxTokens: 300 });
    const arr = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).filter((x): x is string => typeof x === "string") : []);
    for (const n of arr("orderNumbers")) { const d = digits(n); if (d.length >= 3 && d.length <= 6) ids.orderNumbers.push(`#${d}`); }
    for (const p of arr("phones")) { const d = digits(p).slice(-10); if (/^[6-9]\d{9}$/.test(d)) ids.phones.push(d); }
    for (const e of arr("emails")) if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) ids.emails.push(e.toLowerCase());
    for (const n of arr("names")) if (n.trim().length >= 3) ids.names.push(n.trim());
    for (const a of arr("awbs")) { const t = a.replace(/\s/g, ""); if (/^[A-Z0-9]{8,20}$/i.test(t)) ids.awbs.push(t); }
  } catch (err) {
    aiError = err instanceof Error ? err.message : String(err);
  }
  const uniq = (a: string[]) => [...new Set(a)];
  const own = /@zyvor\.fashion$/i;
  return {
    ids: {
      orderNumbers: uniq(ids.orderNumbers),
      phones: uniq(ids.phones),
      emails: uniq(ids.emails).filter((e) => !own.test(e) && e !== input.fromAddress.toLowerCase()),
      names: uniq(ids.names.map((n) => n.replace(/\s+/g, " ").trim())),
      awbs: uniq(ids.awbs).filter((a) => !ids.phones.includes(a) && !/^(55063GR|54797PD)\d+$/i.test(a)),
    },
    aiError,
  };
}

function grade(signals: Signal[]): Verification {
  if (signals.includes("sender_email")) return "strong";
  const strongish = signals.filter((s) => s !== "name");
  if (strongish.length >= 2 || (strongish.length >= 1 && signals.includes("name"))) return "strong";
  if (strongish.length === 1) return "medium";
  return "weak";
}

function parseItems(json: string): OrderItem[] {
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return arr.map((li: { title?: string; name?: string; quantity?: number; productId?: string | number; price?: number }) => ({
      title: li.title ?? li.name ?? "item",
      quantity: li.quantity ?? 1,
      productId: li.productId != null ? String(li.productId) : null,
      price: typeof li.price === "number" ? li.price : null,
    }));
  } catch {
    return [];
  }
}

// Courier scan times are IST wall-clock strings ("2026-08-09 09:24:07").
function scanTimeToIso(t: string | null): string | null {
  if (!t) return null;
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3] ?? "00"}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// asOf: when the customer wrote. The return window is counted to the
// request, not to when the agents read it.
export async function lookupOrders(brand: StoreId, mail: { fromAddress: string; fromName: string; subject: string; text: string; asOf: Date }): Promise<LookupResult> {
  const db = getDb(brand);
  const { ids, aiError } = await extractIdentifiers(mail);
  const from = mail.fromAddress.toLowerCase();

  type Row = { name: string; createdAt: Date; customerName: string; lineItems: string; totalPrice: number; financialStatus: string; email: string | null; phone: string | null; cancelledAt: Date | null };
  const rows = new Map<string, Row>();
  const signals = new Map<string, Set<Signal>>();
  const add = (o: Row, s: Signal) => {
    rows.set(o.name, o);
    if (!signals.has(o.name)) signals.set(o.name, new Set());
    signals.get(o.name)!.add(s);
  };

  if (ids.orderNumbers.length) for (const o of await db.order.findMany({ where: { brand, name: { in: ids.orderNumbers.slice(0, 6).flatMap(orderNameCandidates) } } })) add(o, "order_number");
  if (ids.awbs.length) {
    const ships = await db.shipment.findMany({ where: { brand, awbNumber: { in: ids.awbs.slice(0, 4) } }, select: { shopifyOrderName: true } });
    const names = ships.map((s) => s.shopifyOrderName).filter((n): n is string => !!n);
    if (names.length) for (const o of await db.order.findMany({ where: { brand, name: { in: names } } })) add(o, "awb");
  }
  if (from) for (const o of await db.order.findMany({ where: { brand, email: from }, orderBy: { createdAt: "desc" }, take: MAX_ORDERS })) add(o, "sender_email");
  for (const e of ids.emails.slice(0, 2)) for (const o of await db.order.findMany({ where: { brand, email: e }, orderBy: { createdAt: "desc" }, take: MAX_ORDERS })) add(o, "mentioned_email");
  for (const ph of ids.phones.slice(0, 3)) for (const o of await db.order.findMany({ where: { brand, phone: { endsWith: ph } }, orderBy: { createdAt: "desc" }, take: 3 })) add(o, "phone");
  // A name ties an order to this customer only as a second signal, or as a
  // weak lead when nothing else matched. SQLite LIKE is case-insensitive.
  const since = new Date(Date.now() - NAME_LOOKBACK_DAYS * 86_400_000);
  for (const n of ids.names.slice(0, 2)) {
    const want = normName(n);
    if (want.split(" ").length < 2) continue; // a first name alone matches too many customers
    const cands = await db.order.findMany({ where: { brand, customerName: { contains: want.split(" ")[0] }, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 50 });
    for (const o of cands) if (normName(o.customerName) === want) add(o, "name");
  }
  // Also tie existing matches to the given phone / email / name when the
  // order carries them, even if that search above was capped.
  for (const o of rows.values()) {
    const sig = signals.get(o.name)!;
    if (o.phone && ids.phones.some((p) => digits(o.phone!).endsWith(p))) sig.add("phone");
    if (o.email && ids.emails.includes(o.email.toLowerCase())) sig.add("mentioned_email");
    if (o.email && o.email.toLowerCase() === from) sig.add("sender_email");
    if (ids.names.some((n) => normName(n) === normName(o.customerName))) sig.add("name");
  }

  // Strongest matches first, then the newest.
  const ranked = [...rows.values()]
    .map((o) => ({ o, sig: [...signals.get(o.name)!], v: grade([...signals.get(o.name)!]) }))
    .sort((a, b) => ({ strong: 0, medium: 1, weak: 2 }[a.v] - { strong: 0, medium: 1, weak: 2 }[b.v]) || b.o.createdAt.getTime() - a.o.createdAt.getTime())
    .slice(0, MAX_ORDERS);

  const orders: OrderRecord[] = [];
  for (const { o, sig, v } of ranked) {
    const s = await db.shipment.findFirst({ where: { brand, shopifyOrderName: o.name }, orderBy: { createdAt: "desc" } });
    let shipment: OrderRecord["shipment"] = null;
    if (s) {
      const ev = s.orderId ? await db.shipmentTrackingEvent.findMany({ where: { brand, orderId: s.orderId }, orderBy: { id: "desc" }, take: 40 }) : [];
      const deliveredScan = s.status === "delivered" ? ev.find((e) => /^delivered\b/i.test((e.status ?? "").trim())) : undefined;
      let deliveredAt = scanTimeToIso(deliveredScan?.eventTime ?? null);
      let deliveredAtSource: "scan" | "status_change" | null = deliveredAt ? "scan" : null;
      if (!deliveredAt && s.status === "delivered" && s.lastStatusChangeAt) {
        deliveredAt = s.lastStatusChangeAt.toISOString();
        deliveredAtSource = "status_change";
      }
      shipment = {
        status: s.status,
        awb: s.awbNumber ?? "",
        courier: s.courier ?? "",
        codAmount: s.codAmount,
        expectedDelivery: s.expectedDelivery ? s.expectedDelivery.toISOString().slice(0, 10) : null,
        rtoDelivered: s.rtoDelivered,
        deliveredAt,
        deliveredAtSource,
        daysSinceDelivery: deliveredAt ? Math.max(0, Math.floor((mail.asOf.getTime() - new Date(deliveredAt).getTime()) / 86_400_000)) : null,
        lastScans: ev.slice(0, 3).map((e) => ({ time: e.eventTime ?? "", status: e.status ?? "", location: e.location ?? "" })),
      };
    }
    orders.push({
      orderName: o.name,
      signals: sig,
      verification: v,
      placedAt: o.createdAt.toISOString().slice(0, 10),
      customerName: o.customerName,
      items: parseItems(o.lineItems),
      totalPrice: o.totalPrice,
      payment: (s && paymentTypeLabel(s.paymentType, s.orderTags)) ?? o.financialStatus,
      cancelledInShopify: !!o.cancelledAt || o.financialStatus === "VOIDED",
      shipment,
    });
  }
  return { identifiers: ids, orders, aiError };
}
