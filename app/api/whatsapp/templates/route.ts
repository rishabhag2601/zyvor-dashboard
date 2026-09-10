import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { ensureWaDefaults } from "@/lib/whatsapp/seed";
import { renderPreview } from "@/lib/whatsapp/send";
import { deleteTemplate, validateTemplate } from "@/lib/whatsapp/metaTemplates";
import type { StoreId } from "@/lib/stores";

const NAME_RE = /^[a-z0-9_]+$/;
// Once Meta has seen a submission, edits must go through delete+recreate —
// see lib/whatsapp/metaTemplates.ts:resubmitTemplate. Only these are locally editable.
const EDITABLE_STATUSES = new Set(["DRAFT", "REJECTED", "PAUSED", "DISABLED"]);

// List a store's templates with a rendered sample preview.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await ensureWaDefaults(brand);
  const rows = await db.waTemplate.findMany({ where: { brand }, orderBy: { key: "asc" } });
  const templates = await Promise.all(
    rows.map(async (t) => {
      const vars: { index: number; name: string; example: string }[] = JSON.parse(t.variables || "[]");
      return {
        key: t.key,
        metaName: t.metaName,
        category: t.category,
        language: t.language,
        status: t.status,
        headerType: t.headerType,
        headerText: t.headerText,
        bodyText: t.bodyText,
        footerText: t.footerText,
        buttons: JSON.parse(t.buttons || "[]"),
        variables: vars,
        authConfig: JSON.parse(t.authConfig || "{}"),
        metaTemplateId: t.metaTemplateId,
        rejectedReason: t.rejectedReason,
        editable: EDITABLE_STATUSES.has(t.status),
        preview: t.category === "AUTHENTICATION" ? "" : await renderPreview(brand as StoreId, t.key, vars.map((v) => v.example)),
      };
    })
  );
  return NextResponse.json({ templates });
}

// Create a new local template (status DRAFT — not submitted to Meta yet).
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const { key, category, language, headerType, headerText, bodyText, footerText, buttons, variables, authConfig } = body ?? {};

  if (!key || !NAME_RE.test(key)) {
    return NextResponse.json({ ok: false, error: "Template name must be lowercase letters, numbers, and underscores only" }, { status: 400 });
  }
  const existing = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (existing) return NextResponse.json({ ok: false, error: "A template with this name already exists" }, { status: 409 });

  const row = {
    category: category === "MARKETING" || category === "AUTHENTICATION" ? category : "UTILITY",
    language: language || "en",
    headerType: headerType === "TEXT" ? "TEXT" : "NONE",
    headerText: headerText ?? "",
    bodyText: bodyText ?? "",
    footerText: footerText ?? "",
    buttons: JSON.stringify(buttons ?? []),
    variables: JSON.stringify(variables ?? []),
    authConfig: JSON.stringify(authConfig ?? {}),
  };

  const validation = validateTemplate({ key, ...row });
  if (!validation.ok) return NextResponse.json({ ok: false, error: validation.errors.join("; ") }, { status: 400 });

  await db.waTemplate.create({ data: { brand, key, metaName: "", status: "DRAFT", ...row } });
  return NextResponse.json({ ok: true });
}

// Edit a template — only while it hasn't been (successfully) submitted to
// Meta, or was rejected/paused/disabled. PENDING/APPROVED must be deleted +
// recreated (Meta ties approval history to the name).
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const { key, category, language, headerType, headerText, bodyText, footerText, buttons, variables, authConfig } = body ?? {};
  if (!key) return NextResponse.json({ ok: false, error: "key required" }, { status: 400 });

  const existing = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (!existing) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });
  if (!EDITABLE_STATUSES.has(existing.status)) {
    return NextResponse.json(
      { ok: false, error: `Template is ${existing.status} — already submitted to Meta. Delete and create a new template to change it.` },
      { status: 409 }
    );
  }

  const patch = {
    ...(category !== undefined ? { category } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(headerType !== undefined ? { headerType } : {}),
    ...(headerText !== undefined ? { headerText } : {}),
    ...(bodyText !== undefined ? { bodyText } : {}),
    ...(footerText !== undefined ? { footerText } : {}),
    ...(buttons !== undefined ? { buttons: JSON.stringify(buttons) } : {}),
    ...(variables !== undefined ? { variables: JSON.stringify(variables) } : {}),
    ...(authConfig !== undefined ? { authConfig: JSON.stringify(authConfig) } : {}),
  };

  const merged = { ...existing, ...patch };
  const validation = validateTemplate(merged);
  if (!validation.ok) return NextResponse.json({ ok: false, error: validation.errors.join("; ") }, { status: 400 });

  // A previously-rejected template goes back to DRAFT on edit — the old
  // rejection no longer applies to the new content, and it must be
  // (re)submitted explicitly rather than silently treated as still REJECTED.
  await db.waTemplate.update({
    where: { brand_key: { brand, key } },
    data: { ...patch, ...(existing.status === "REJECTED" ? { status: "DRAFT", rejectedReason: "" } : {}) },
  });
  return NextResponse.json({ ok: true });
}

// Delete a template — local row always removed; Meta-side delete attempted
// if it was ever submitted, with its own failure surfaced distinctly.
export async function DELETE(req: NextRequest) {
  const brand = await getActiveBrand();
  const { key } = await req.json().catch(() => ({}));
  if (!key) return NextResponse.json({ ok: false, error: "key required" }, { status: 400 });
  const result = await deleteTemplate(brand, key);
  return NextResponse.json(result);
}
