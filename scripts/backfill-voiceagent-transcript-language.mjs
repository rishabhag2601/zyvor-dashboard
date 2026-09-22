#!/usr/bin/env node
// One-time backfill: VoiceAgentLog.transcript was stored as the ENGLISH
// gloss (interaction_transcript[].en_text) of each call turn, not the
// original-language line actually spoken (indic_text) — a real user report
// 2026-09-22 ("transcript is in English even for Hindi calls"). Sarvam's
// real webhook payload already carries indic_text per turn (confirmed live
// by inspecting real VoiceAgentLog.requestJson rows — it was just never
// read into the flattened `transcript` field). Fixed going forward in
// app/api/voice-agent/sarvam-webhook/route.ts; this script re-derives
// `transcript` for every existing sarvam-webhook row from its own already-
// stored requestJson (no Sarvam API call needed — the raw payload, indic_text
// included, has been sitting in requestJson the whole time).
//
// Usage: node scripts/backfill-voiceagent-transcript-language.mjs

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${join(ROOT, "prisma", "zyvor.db")}` }) });

async function main() {
  const rows = await db.voiceAgentLog.findMany({
    where: { brand: "zyvor", endpoint: "sarvam-webhook", transcript: { not: null } },
  });
  console.log(`Found ${rows.length} sarvam-webhook rows with a stored transcript.`);

  let updated = 0, unchanged = 0, skippedNoTurns = 0, errors = 0;
  for (const row of rows) {
    let body;
    try {
      body = JSON.parse(row.requestJson);
    } catch {
      errors++;
      continue;
    }
    const turns = Array.isArray(body.interaction_transcript) ? body.interaction_transcript : null;
    if (!turns || turns.length === 0) {
      skippedNoTurns++;
      continue;
    }
    const newTranscript = turns.map((t) => `${t.role ?? "?"}: ${t.indic_text || t.en_text || ""}`).join("\n");
    if (newTranscript === row.transcript) {
      unchanged++;
      continue;
    }
    await db.voiceAgentLog.update({ where: { id: row.id }, data: { transcript: newTranscript } });
    updated++;
  }

  console.log(`Updated: ${updated}, unchanged (already original-language or identical): ${unchanged}, skipped (no interaction_transcript in requestJson): ${skippedNoTurns}, errors: ${errors}`);
}

main().finally(() => db.$disconnect());
