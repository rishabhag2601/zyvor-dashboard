---
name: project-zyvor-overview
description: "Core architecture of the Towish/Zyvor/Shukham multi-brand dashboard — stack, dual-DB, brand routing"
metadata: 
  node_type: memory
  type: project
  originSessionId: b5453b48-abdf-44b1-b02b-eca3dfbe1e53
---

The repo (`/root/zyvor-dashboard`, package name `towish-dashboard`) is a single Next.js 16 / React 19 / Prisma 7 app serving **three brands** — Towish, Shukham, Zyvor — from one deployment, distinguished only by an `active_store` cookie and `/[store]/...` URL segment (`middleware.ts`). Zyvor (`zyvor.fashion`) is the brand the user is actively working on.

**Full technical audit lives in `ZYVOR_BLUEPRINT.md`** (626 lines, repo root) — read it directly for anything architectural; don't rely on this summary for specifics. It was audited 2026-08-26 from a host at `/home/gkguest/Towish-dashboard` with live PM2/crontab/nginx inspection — see [[project-zyvor-migration-caveat]] for why those live-infra claims may now be stale.

Key facts worth knowing without re-reading the blueprint:
- **Two physical SQLite DBs** via `@libsql/client`/Prisma adapter: `prisma/dev.db` (Towish+Shukham+shared `Setting` table) and `prisma/zyvor.db` (all Zyvor data, fully isolated file). `lib/db.ts`'s `getDb(brand)` is the sole chokepoint.
- **No real migrations** — schema reached via `prisma db push`, not `prisma migrate`. Only one migration file exists (`20260601_init`).
- Brand-specific credential resolution pattern repeated everywhere: `{BRAND}_{SERVICE}_*` env var → Towish-only legacy unprefixed env var → `{brand}:{service}_*` row in the shared `Setting` table (always in `mainDb` even for Zyvor).
- Shipping module (`app/[store]/shipping/page.tsx`, ~4200 lines, 11 tabs) is by far the largest surface, backed by `app/api/shipmozo/*` (59 files) talking to two different Shipmozo APIs: the reverse-engineered "webparex.in" panel API and the documented shipping-api.com v1 API — three distinct courier id-spaces must never be crossed (§7.4 of blueprint).
- AI stack: Anthropic SDK + OpenAI SDK + Playwright-driven claude.ai/chatgpt.com web sessions for cost-free generation, used across the chat agent, prompt tool, and content-automation image/copy pipeline.

See [[project-zyvor-known-issues]] for tech debt/fragilities and [[project-zyvor-recent-work]] for what shipped most recently.
