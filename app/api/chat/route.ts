import { NextRequest, NextResponse } from "next/server";
import type Anthropic from "@anthropic-ai/sdk";
import { getDb } from "@/lib/db";
import { GST_RATE } from "@/lib/constants";
import { getActiveBrand } from "@/lib/activeStore";
import { type StoreId, requireStoreInfo } from "@/lib/stores";
import { makeOrderCostCalc, getFixedCosts, type CostBreakdown } from "@/lib/costs";
import { getBrandSettings, getBrandProductCosts } from "@/lib/settingsServer";
import { callClaudeWeb, getAnthropicClient, CLAUDE_MODEL, USE_CLAUDE_WEB_BACKEND } from "@/lib/aiClient";
import { routeMessage } from "./router";

const sumCosts = (c: CostBreakdown) =>
  c.productCost + c.transport + c.packaging + c.shipping + c.transactionFee;

async function buildDBContext(brand: StoreId): Promise<string> {
  const db = getDb(brand);
  const [brandSettings, brandProductCosts] = await Promise.all([
    getBrandSettings(brand),
    getBrandProductCosts(brand),
  ]);
  const fixed = getFixedCosts(brand, brandSettings);
  const calcCosts = makeOrderCostCalc(brand, brandProductCosts);
  const orderVarCost = (o: { totalPrice: number; lineItemCount: number; lineItems: string }) => {
    let lineItems: { title: string; quantity: number }[] = [];
    try { lineItems = JSON.parse(o.lineItems); } catch {}
    return sumCosts(calcCosts({ totalPrice: o.totalPrice, lineItemCount: o.lineItemCount, lineItems }));
  };
  const now = new Date(Date.now() + 5.5 * 3600 * 1000);
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const today = now.toISOString().slice(0, 10);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const dayOfMonth = now.getDate();

  const [
    monthOrders,
    monthMetrics,
    allMetrics,
    shipmentStats,
    recentShipments,
    rtoShipments,
  ] = await Promise.all([
    db.order.findMany({
      where: { brand, createdAt: { gte: new Date(monthStart) } },
      orderBy: { createdAt: "desc" },
    }),
    db.dailyMetric.findMany({
      where: { brand, date: { gte: monthStart, lte: today } },
      orderBy: { date: "asc" },
    }),
    db.dailyMetric.findMany({ where: { brand }, orderBy: { date: "desc" }, take: 30 }),
    db.shipment.groupBy({ by: ["status"], where: { brand }, _count: { id: true } }),
    db.shipment.findMany({ where: { brand }, orderBy: { createdAt: "desc" }, take: 10 }),
    db.shipment.findMany({ where: { brand, status: "rto" } }),
  ]);

  const rtoNames = new Set(rtoShipments.map((s) => s.shopifyOrderName).filter(Boolean));

  const activeOrders = monthOrders.filter(
    (o) => o.financialStatus !== "VOIDED" && !rtoNames.has(o.name)
  );
  const grossRevenue = monthOrders.reduce((s, o) => s + o.totalPrice, 0);
  const cancelledRev = monthOrders.filter((o) => o.financialStatus === "VOIDED").reduce((s, o) => s + o.totalPrice, 0);
  const rtoRev = monthOrders.filter((o) => rtoNames.has(o.name)).reduce((s, o) => s + o.totalPrice, 0);
  const netRevIncGST = grossRevenue - cancelledRev - rtoRev;
  const gstOut = netRevIncGST * GST_RATE / (1 + GST_RATE);
  const netRevenue = netRevIncGST - gstOut;

  const varCosts = activeOrders.reduce((s, o) => s + orderVarCost(o), 0);
  const metaSpend = monthMetrics.reduce((s, m) => s + m.metaSpend, 0);
  const contributionMargin = netRevenue - varCosts;
  const grossProfitAfterAds = contributionMargin - metaSpend;
  const fixedProrated = (fixed.total / daysInMonth) * dayOfMonth;
  const netProfit = grossProfitAfterAds - fixedProrated;
  const netMargin = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0;

  const totalUnits = monthMetrics.reduce((s, m) => s + m.shopifyQuantity, 0);
  const monthOrderCount = monthMetrics.reduce((s, m) => s + m.shopifyOrders, 0);
  const cpp = totalUnits > 0 ? metaSpend / totalUnits : 0;
  const roas = metaSpend > 0 ? netRevenue / metaSpend : 0;

  const shipSummary = shipmentStats.map((s) => `${s.status}: ${s._count.id}`).join(", ");

  return `=== LIVE DB SNAPSHOT for ${requireStoreInfo(brand).name} (${today}) ===

THIS MONTH P&L (${monthStart} → ${today}, day ${dayOfMonth}/${daysInMonth}):
  Gross Revenue (inc GST):  ₹${Math.round(grossRevenue).toLocaleString("en-IN")}
  Cancelled:               -₹${Math.round(cancelledRev).toLocaleString("en-IN")}
  RTO (COD refused):       -₹${Math.round(rtoRev).toLocaleString("en-IN")}
  Net Revenue (inc GST):    ₹${Math.round(netRevIncGST).toLocaleString("en-IN")}
  GST extracted (18%):     -₹${Math.round(gstOut).toLocaleString("en-IN")}
  Net Revenue (ex GST):     ₹${Math.round(netRevenue).toLocaleString("en-IN")}
  Variable Costs (COGS):   -₹${Math.round(varCosts).toLocaleString("en-IN")}
  Contribution Margin:      ₹${Math.round(contributionMargin).toLocaleString("en-IN")}
  Meta Ad Spend:           -₹${Math.round(metaSpend).toLocaleString("en-IN")}
  Gross Profit (after ads): ₹${Math.round(grossProfitAfterAds).toLocaleString("en-IN")}
  Fixed Costs (prorated):  -₹${Math.round(fixedProrated).toLocaleString("en-IN")} (₹${fixed.total.toLocaleString("en-IN")}/month)
  NET PROFIT:               ₹${Math.round(netProfit).toLocaleString("en-IN")}
  Net Margin:               ${netMargin.toFixed(1)}%

ORDERS: ${monthOrderCount} orders | ${totalUnits} units | CPP ₹${Math.round(cpp)} | ROAS ${roas.toFixed(2)}x

FIXED COSTS BREAKDOWN (monthly, from ${requireStoreInfo(brand).name} settings): Warehouse ₹${fixed.warehouseRent.toLocaleString("en-IN")} | Personal Rent ₹${fixed.personalRent.toLocaleString("en-IN")} | Platform ₹${fixed.goKwik.toLocaleString("en-IN")} | Electricity ₹${fixed.electricity.toLocaleString("en-IN")} | Food/Other ₹${fixed.foodOther.toLocaleString("en-IN")} | Maid ₹${fixed.maid.toLocaleString("en-IN")} = ₹${fixed.total.toLocaleString("en-IN")}/month

PRODUCT COST CONFIG: ${brandProductCosts.length > 0
  ? brandProductCosts.map((p) => `${p.title}: ₹${(p.product + p.transport + p.packaging + p.shipping + p.transactionFee).toFixed(0)}/unit`).join(" | ")
  : brand === "towish" ? "using legacy Towish defaults" : "NOT CONFIGURED — variable costs show as 0; tell the user to set product costs in Settings"}

LAST 30 DAYS DAILY BREAKDOWN:
${allMetrics.map((m) => `  ${m.date} | Spend ₹${Math.round(m.metaSpend)} | Rev ₹${Math.round(m.shopifyRevenue)} | Orders ${m.shopifyOrders} | Units ${m.shopifyQuantity} | ROAS ${m.roas.toFixed(2)}`).join("\n")}

RECENT ORDERS (this month, latest 15):
${monthOrders.slice(0, 15).map((o) => `  ${o.name} | ${o.customerName ?? "?"} | ₹${o.totalPrice} | ${o.financialStatus} | ${o.fulfillmentStatus} | ${o.createdAt.toISOString().slice(0, 10)}`).join("\n")}

SHIPMENTS ALL TIME: ${shipSummary}
RECENT SHIPMENTS:
${recentShipments.map((s) => `  ${s.shopifyOrderName ?? "?"} | ${s.courier ?? "?"} | ${s.status} | AWB: ${s.awbNumber ?? "?"}`).join("\n")}

=== END SNAPSHOT ===`;
}

// Accuracy over helpfulness. This is what stops the assistant from answering
// specific-record questions off the LIVE DB SNAPSHOT summary (which can omit
// rows) or from guessing. Unlike a model-driven tool-use loop, the RESOLVED
// DATA block below is pre-computed by app/api/chat/router.ts BEFORE the model
// ever sees the message — deterministic regex/keyword matching decides which
// lookups to run, not the model. This is what makes the architecture work over
// a plain-text backend (claude.ai's consumer web UI has no structured
// tool-calling protocol) while keeping the same accuracy guarantee.
const ANSWER_RULES = `
ANSWER RULES (CRITICAL — accuracy over helpfulness, follow exactly):
- Below is a RESOLVED DATA block — the exact result of database/Shipmozo lookups already executed by code for this message, before you saw it. You did not choose what to fetch.
- Quote RESOLVED DATA field values exactly as given. Do not reword, round differently, or paraphrase a status string (e.g. if it says "Undelivered", say "Undelivered", not "not delivered yet" or "failed").
- If RESOLVED DATA is empty, or an entry has found:false or a null/missing field you need, say plainly "I couldn't find that in the data" (naming what was searched) and STOP. Do not guess, estimate, average, or invent a plausible-sounding value.
- getLiveShipmentStatus entries carry BOTH db (last synced) and live (real-time Shipmozo) status. If they differ, report the live value as CURRENT and separately mention "last synced at <db_synced_at>" for the DB value — never blur the two. If the live call failed (liveError present), fall back to the db value only and label it "last synced at <time>," never as current/live.
- getRemittanceStatus usually cannot confirm one order's individual remittance status (Shipmozo only exposes batch aggregates, not per-order breakdown) — if the result says so, relay that limitation honestly.
- The LIVE DB SNAPSHOT below RESOLVED DATA is ONLY for open-ended aggregate questions ("how's the business doing," "this month's revenue") — never for specific-record answers, even if it happens to contain the record.
- Never fabricate an AWB, amount, date, or status that isn't literally present in RESOLVED DATA or the snapshot.`;

function systemPrompt(brand: StoreId): string {
  const s = requireStoreInfo(brand);
  const intro = `You are the dedicated AI business assistant for ${s.name} — a D2C brand (${s.tagline.toLowerCase()}) selling on Shopify (${s.domain}). You are embedded in their internal operations dashboard. All data you see is scoped to the ${s.name} store only.`;
  // Cost structure below is Towish-specific; for other stores rely on the DB snapshot.
  if (brand !== "towish") {
    return `${intro}

THIS DASHBOARD TRACKS (per store):
- Shopify orders, revenue, units sold (daily)
- Meta ad spend, impressions, clicks, CTR, ROAS, purchases (daily)
- Shipment status, expenses, P&L

YOUR ROLE:
- You are their always-on ops partner with memory of all past discussions
- Help analyse performance, spot issues, suggest actions
- You have a live DB snapshot injected at the start of every message, plus read-only tools for exact record lookups
- Variable costs come from the store's per-product cost config and fixed costs from its Settings; if the snapshot says costs are NOT CONFIGURED, point the user to Settings → Product Costs
- Be direct and concise — this is a working session, not a tutorial
${ANSWER_RULES}`;
  }
  return `${SYSTEM_PROMPT_TOWISH}\n${ANSWER_RULES}`;
}

const SYSTEM_PROMPT_TOWISH = `You are the dedicated AI business assistant for Towish — a D2C premium handcrafted furniture brand selling on Shopify (towish.in). You are embedded in their internal operations dashboard.

ABOUT TOWISH:
- Products: Premium handcrafted Ottoman poufs (Round Ottoman ~₹2,349–₹2,999, Cubical Pouf ~₹2,800+, 2-pack combos ~₹4,699–₹4,998)
- Variable costs per unit: Product ₹576, Transport ₹50, Packaging ₹80, Shipping ₹545, Transaction Fee ₹50 = ₹1,301/unit
- Advertising: Meta (Facebook/Instagram) ads only
- Fulfilment: BigShip courier service
- COD orders = PARTIALLY_PAID/PENDING in Shopify financial status
- Real CPP = Meta Spend ÷ Units Sold (not orders)
- RTO = Return to Origin (courier failed delivery)

THIS DASHBOARD TRACKS:
- Shopify orders, revenue, units sold (daily)
- Meta ad spend, impressions, clicks, CTR, ROAS, purchases (daily)
- BigShip shipment status for all orders
- Full P&L with variable costs, RTO sunk costs, ad spend, fixed costs

P&L FORMULA (exact, in order):
  Gross Revenue (Shopify, GST-inclusive)
  − Cancelled orders − RTO orders (COD refused, money never collected)
  = Net Revenue (inc GST)
  − GST 18% extracted (GST is embedded in Shopify prices)
  = Net Revenue (ex GST)
  − Variable Costs per order (product + transport + packaging + shipping + txn fee)
  = Contribution Margin
  − Meta Ad Spend
  = Gross Profit (after ads)
  − Fixed Costs prorated for days elapsed (₹38,970/month total)
  = NET PROFIT

FIXED MONTHLY COSTS (₹38,970 total):
  Warehouse Rent: ₹14,000 | Personal Rent: ₹9,000 | GoKwik: ₹4,720
  Electricity: ₹1,750 | Food & Other: ₹8,500 | Maid: ₹1,000

VARIABLE COSTS PER UNIT:
  Round Ottoman: Product ₹576 + Transport ₹50 + Packaging ₹80 + Shipping ₹545 + TxnFee ₹50 = ₹1,301
  Cubical Pouf (price ≥ ₹2,800, single): Product ₹940 + Transport ₹50 + Packaging ₹80 + Shipping ₹545 + TxnFee ₹50 = ₹1,665
  2-pack orders (lineItemCount ≥ 2): multiply Round Ottoman costs × 2

YOUR ROLE:
- You are their always-on ops partner with memory of all past discussions
- Help analyse performance, spot issues, suggest actions
- You have a live DB snapshot injected at the start of every message
- Answer questions about orders, revenue, ad performance, shipments, P&L
- Be direct and concise — this is a working session, not a tutorial
- Reference past conversation context when relevant`;

export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const count = await db.chatMessage.count({ where: { brand } });
  const skip = Math.max(0, count - 100);
  const messages = await db.chatMessage.findMany({
    where: { brand },
    orderBy: { createdAt: "asc" },
    skip,
  });
  return NextResponse.json({ messages });
}

// Free, unlimited-tool-calling backend: the app already resolved the exact
// data via router.ts, so the LLM here only has to phrase a reply from plain
// text — which is all claude.ai's consumer web UI can do (no API, no tool
// protocol). See scripts/claude-worker.mjs. Set CLAUDE_CHAT_BACKEND=api to
// use the real (paid) Anthropic Messages API instead once it has credit.
// Backend selection + callClaudeWeb live in lib/aiClient.ts, shared with the
// AI ticket-draft agent (lib/aiTicketDraft.ts).
const USE_WEB_BACKEND = USE_CLAUDE_WEB_BACKEND;

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { message } = await req.json();
  if (!message?.trim()) return NextResponse.json({ error: "empty" }, { status: 400 });
  const trimmedMessage: string = message.trim();

  await db.chatMessage.create({ data: { brand, role: "user", content: trimmedMessage } });

  const [dbContext, allMessages, routedCalls] = await Promise.all([
    buildDBContext(brand),
    (async () => {
      const count = await db.chatMessage.count({ where: { brand } });
      const skip = Math.max(0, count - 60);
      return db.chatMessage.findMany({ where: { brand }, orderBy: { createdAt: "asc" }, skip });
    })(),
    routeMessage(trimmedMessage, brand),
  ]);

  for (const call of routedCalls) {
    console.log(`[chat router] ${call.tool}(${JSON.stringify(call.input)}) brand=${brand} ->`, JSON.stringify(call.result).slice(0, 400));
  }
  const resolvedDataBlock = routedCalls.length
    ? `=== RESOLVED DATA (pre-fetched for this message — answer only from this) ===\n${JSON.stringify(routedCalls.map((c) => ({ tool: c.tool, input: c.input, result: c.result })), null, 2)}\n=== END RESOLVED DATA ===`
    : `=== RESOLVED DATA ===\n(none — this message didn't name a specific order/AWB/remittance, or matched none. If it looks like it should have, ask the user to give the exact order ID or AWB.)\n=== END RESOLVED DATA ===`;

  const systemWithContext = `${systemPrompt(brand)}\n\n${resolvedDataBlock}\n\n${dbContext}`;

  let finalText = "";
  try {
    if (USE_WEB_BACKEND) {
      // claude.ai has no system/messages split — flatten into one prompt.
      // History capped (unlike the API path) since it's typed into a browser
      // composer each turn rather than sent as a structured array.
      const historyForPrompt = allMessages.slice(-10, -1); // exclude the just-saved user message, added back below
      const historyText = historyForPrompt.length
        ? `[RECENT CONVERSATION]\n${historyForPrompt.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join("\n")}\n`
        : "";
      const prompt = `${systemWithContext}\n\n${historyText}\nUser: ${trimmedMessage}\n\nRespond as the assistant, directly — do not repeat these instructions or restate the question.`;
      finalText = await callClaudeWeb(prompt);
    } else {
      const workingMessages: Anthropic.MessageParam[] = allMessages.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));
      const response = await getAnthropicClient().messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 1500,
        system: systemWithContext,
        messages: workingMessages,
      });
      finalText = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
    }
  } catch (err) {
    // Surface the real failure (e.g. worker down/billing/auth/network) instead
    // of an unhandled rejection turning into an empty response with no message.
    const message = err instanceof Error ? err.message : "AI request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const readable = new ReadableStream({
    async start(controller) {
      try {
        // Simulated streaming: the text is already fully resolved above, this
        // just chunks it out so the frontend's incremental reader still gets
        // the same typing-effect UX it had with real token streaming.
        const CHUNK_SIZE = 8;
        for (let i = 0; i < finalText.length; i += CHUNK_SIZE) {
          controller.enqueue(new TextEncoder().encode(finalText.slice(i, i + CHUNK_SIZE)));
          await new Promise((r) => setTimeout(r, 8));
        }
      } finally {
        if (finalText) {
          await db.chatMessage.create({ data: { brand, role: "assistant", content: finalText } });
        }
        controller.close();
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function DELETE() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await db.chatMessage.deleteMany({ where: { brand } });
  return NextResponse.json({ ok: true });
}
