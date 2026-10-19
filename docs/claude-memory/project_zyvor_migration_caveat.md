---
name: project-zyvor-migration-caveat
description: "Repo was freshly re-cloned onto a new server after a migration — memory was empty, blueprint's live-infra claims are stale"
metadata: 
  node_type: memory
  type: project
  originSessionId: b5453b48-abdf-44b1-b02b-eca3dfbe1e53
---

As of 2026-09-13, `/root/zyvor-dashboard` is a fresh checkout on a new server — the memory store for this project was completely empty at session start (no prior MEMORY.md or memory files existed), consistent with a post-migration re-clone. Working tree is clean, 2 commits total (`a8e20cc` initial import, `62e55d4` NDR auto-reply).

**`ZYVOR_BLUEPRINT.md` was audited 2026-08-26 against a *different* live host** (`/home/gkguest/Towish-dashboard`, PM2 process `dashboard`, nginx at `app.towish.in`, a specific crontab). Any claim in that doc sourced from *live* inspection (PM2 uptime/restarts, crontab contents, nginx config, `.env.local` var presence, `pm2 show` cwd/user) should be re-verified on this new server before being treated as current — it may no longer match this host's actual deployment path, cron schedule, or environment. Claims sourced from the *codebase itself* (schema, route logic, business rules) are still reliable since they're read from files, not live state.

No CLAUDE.md exists anywhere in this repo (root or subdirectories) — `ZYVOR_BLUEPRINT.md` is the closest thing to project documentation.
