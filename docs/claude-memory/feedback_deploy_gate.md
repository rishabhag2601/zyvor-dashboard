---
name: feedback-deploy-gate
description: Only restart the dashboard (PM2) after a successful build — a failed build + restart took the live site down
metadata:
  node_type: memory
  type: feedback
  originSessionId: e4ba9ea7-938d-46d3-bca5-0e019441b418
  modified: 2026-09-28T11:19:54.678Z
---

Never restart `pm2 dashboard` unless `npm run build` exited 0. Chain them as `npm run build && pm2 restart dashboard --update-env`, never with `;` and never in the same command as an unconditional restart.

**Why:** on 2026-09-25 a build failed on a transient Google Fonts download error, my command restarted PM2 anyway, and the live dashboard (tech.zyvor.fashion) was down for about 5 minutes until a rebuild succeeded.

**Also the reverse:** a successful build replaces `.next` under the running server, and the old process then serves broken pages until it is restarted. On 2026-09-28 I built, then held the restart ~15 min waiting for a call run to end, and the owner reported "dashboard is not opening". So restart right after a good build. If a restart must wait (AI/NDR call run in progress), wait BEFORE building, not after. Also never `pkill -f <pattern>` inside a Bash command whose own text contains that pattern: it kills its own shell (exit 144), twice on 2026-09-28.

**How to apply:** for every deploy, check the build exit code first. If the failure is a `next/font/google` fetch error, just retry the build; the old `.next` output is still usable only if you haven't restarted. Related: [[feedback-claude-md-workflow]].
