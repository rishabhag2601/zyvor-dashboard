---
name: feedback-claude-md-workflow
description: "Standing workflow - update repo CLAUDE.md after every verified build/feature, then commit+push"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: a69e392a-3d54-4cca-a99c-20a676269cb7
  modified: 2026-09-13T17:20:02.776Z
---

After every successful build / verified change in `/root/zyvor-dashboard`, append a dated entry to `docs/CHANGELOG.md` (NOT CLAUDE.md — split out 2026-09-25 because CLAUDE.md hit the 150k-char load limit) and update CLAUDE.md's current-state summary only if a fact/rule changed before/alongside the feature commit. Then commit + push, matching the project's own stated convention (verify → commit → push per feature).

**Why:** User made this an explicit standing instruction (2026-09-13) after `CLAUDE.md` didn't exist yet post-OCI→DigitalOcean migration and stale infra assumptions caused confusion. `CLAUDE.md` is the durable, in-repo source of truth for architecture/conventions/infra/gotchas — [[project-zyvor-overview]] and [[project-zyvor-migration-caveat]] previously had to fill this gap from memory alone, which doesn't travel with the repo.

**How to apply:** Treat this as part of standard task-completion routine, not optional. Sections to keep current: Architecture, Conventions (no silent failures, WalletTransaction=passbook=source of truth, brand DBs never cross-written), Infra (current server facts — flag/update if stale), Gotchas (1-2 line rules; full write-ups go in `docs/gotchas.md`, voice/AI-calling detail in `docs/voice-agent.md`/`docs/ai-calling.md`). Keep CLAUDE.md under ~40k chars. Don't duplicate content already in `ZYVOR_BLUEPRINT.md`'s code/schema sections — CLAUDE.md is for durable facts + running changelog, blueprint is the deep one-time architectural audit (now infra-stale, banner added pointing to CLAUDE.md).
