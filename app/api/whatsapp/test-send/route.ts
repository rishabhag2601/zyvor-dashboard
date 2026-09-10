import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { sendTemplate } from "@/lib/whatsapp/send";
import { TEMPLATE_BY_KEY } from "@/lib/whatsapp/templates";
import { TRIGGERS, type Trigger } from "@/lib/whatsapp/types";

// Fire a single template to a test number using its sample variable values.
// In mock mode this exercises the full log/analytics path without a live WABA.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const { to, templateKey, name } = await req.json();
  if (!to) return NextResponse.json({ error: "phone number required" }, { status: 400 });

  const key = (TRIGGERS.includes(templateKey) ? templateKey : "order_confirmed") as Trigger;
  const def = TEMPLATE_BY_KEY[key];
  const bodyVars = def.variables.map((v) => (v.name === "customer_name" && name ? name : v.example));

  const result = await sendTemplate({
    brand,
    templateKey: key,
    to,
    bodyVars,
    trigger: "test",
    contactName: name,
  });

  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
