// Finds the customer's order(s) for an email so the AI draft can cite real
// facts (status, AWB, courier, amount) instead of guessing. Server-only.
//
// Matching, in order: order numbers written in the subject/body ("#3023",
// "order no is 3023"), then the sender's email address, then any 10-digit
// Indian mobile number in the body. Every match records HOW it matched, so
// staff can see when an order was found only by number and the sender's
// email differs from the order's.
import { ORDER_REF_RE, orderNameCandidates } from "../orderName";
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { paymentTypeLabel } from "../paymentType";

export interface OrderFact {
  orderName: string;
  matchedBy: "order_number" | "sender_email" | "phone";
  senderEmailMatches: boolean;
  placedAt: string;
  customerName: string;
  items: string[];
  totalPrice: number;
  payment: string; // "COD" | "Partial Paid" | "PREPAID" | Shopify financial status
  cancelledInShopify: boolean;
  shipment: null | {
    status: string;
    awb: string;
    courier: string;
    codAmount: number | null;
    expectedDelivery: string | null;
    statusUpdatedAt: string | null;
    lastScans: { time: string; status: string; location: string }[];
  };
}

const ORDER_NUM_RES = [ORDER_REF_RE, /\b(?:order|ref)\.?\s*(?:no\.?|number|num|id)?\s*(?:is|:|-)?\s*(?:#|ZYV-?)?\s*(\d{3,6})\b/gi];
const PHONE_RE = /(?:\+?91[\s-]?)?\b([6-9]\d{9})\b/g;

function orderNumbersIn(text: string): string[] {
  const out = new Set<string>();
  for (const re of ORDER_NUM_RES) for (const m of text.matchAll(re)) out.add(`#${m[1]}`);
  return [...out];
}

function itemTitles(lineItemsJson: string): string[] {
  try {
    const arr = JSON.parse(lineItemsJson);
    if (!Array.isArray(arr)) return [];
    return arr.map((li: { title?: string; name?: string; quantity?: number }) => {
      const t = li.title ?? li.name ?? "item";
      return li.quantity && li.quantity > 1 ? `${t} x${li.quantity}` : t;
    });
  } catch {
    return [];
  }
}

const MAX_ORDERS = 3;

export async function findOrdersForEmail(
  brand: StoreId,
  input: { fromAddress: string; subject: string; text: string }
): Promise<OrderFact[]> {
  const db = getDb(brand);
  const from = input.fromAddress.toLowerCase();
  // Quoted history below the customer's text often carries OUR earlier
  // mails with other numbers; the subject + whole body is still the best
  // signal, and capping at MAX_ORDERS keeps the context small.
  const haystack = `${input.subject}\n${input.text}`.slice(0, 20000);

  const picked = new Map<string, OrderFact["matchedBy"]>();
  for (const n of orderNumbersIn(haystack)) if (picked.size < MAX_ORDERS) picked.set(n, "order_number");

  type OrderRow = { name: string; createdAt: Date; customerName: string; lineItems: string; totalPrice: number; financialStatus: string; email: string | null; phone: string | null; cancelledAt: Date | null };
  const rows = new Map<string, OrderRow>();
  if (picked.size) {
    const found = await db.order.findMany({ where: { brand, name: { in: [...picked.keys()].flatMap(orderNameCandidates) } } });
    picked.clear(); // re-key "#4598" to the real name ("ZYV-4598"); numbers that are not our orders drop out
    for (const o of found) if (picked.size < MAX_ORDERS) { rows.set(o.name, o); picked.set(o.name, "order_number"); }
  }
  if (picked.size < MAX_ORDERS && from) {
    const byEmail = await db.order.findMany({ where: { brand, email: from }, orderBy: { createdAt: "desc" }, take: MAX_ORDERS });
    for (const o of byEmail) if (picked.size < MAX_ORDERS && !picked.has(o.name)) { picked.set(o.name, "sender_email"); rows.set(o.name, o); }
  }
  if (picked.size < MAX_ORDERS) {
    const phones = [...new Set([...haystack.matchAll(PHONE_RE)].map((m) => m[1]))].slice(0, 3);
    for (const ph of phones) {
      const byPhone = await db.order.findMany({ where: { brand, phone: { endsWith: ph } }, orderBy: { createdAt: "desc" }, take: 2 });
      for (const o of byPhone) if (picked.size < MAX_ORDERS && !picked.has(o.name)) { picked.set(o.name, "phone"); rows.set(o.name, o); }
    }
  }

  const facts: OrderFact[] = [];
  for (const [name, matchedBy] of picked) {
    const o = rows.get(name)!;
    const s = await db.shipment.findFirst({ where: { brand, shopifyOrderName: name }, orderBy: { createdAt: "desc" } });
    let lastScans: { time: string; status: string; location: string }[] = [];
    if (s?.orderId) {
      const ev = await db.shipmentTrackingEvent.findMany({ where: { brand, orderId: s.orderId }, orderBy: { id: "desc" }, take: 3 });
      lastScans = ev.map((e) => ({ time: e.eventTime ?? "", status: e.status ?? "", location: e.location ?? "" }));
    }
    facts.push({
      orderName: name,
      matchedBy,
      senderEmailMatches: !!o.email && o.email.toLowerCase() === from,
      placedAt: o.createdAt.toISOString().slice(0, 10),
      customerName: o.customerName,
      items: itemTitles(o.lineItems),
      totalPrice: o.totalPrice,
      payment: (s && paymentTypeLabel(s.paymentType, s.orderTags)) ?? o.financialStatus,
      cancelledInShopify: !!o.cancelledAt || o.financialStatus === "VOIDED",
      shipment: s
        ? {
            status: s.status,
            awb: s.awbNumber ?? "",
            courier: s.courier ?? "",
            codAmount: s.codAmount,
            expectedDelivery: s.expectedDelivery ? s.expectedDelivery.toISOString().slice(0, 10) : null,
            statusUpdatedAt: s.statusUpdatedAt ? s.statusUpdatedAt.toISOString().slice(0, 16).replace("T", " ") : null,
            lastScans,
          }
        : null,
    });
  }
  return facts;
}
