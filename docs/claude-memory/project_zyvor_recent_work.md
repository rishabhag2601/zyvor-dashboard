---
name: project-zyvor-recent-work
description: "Most recent shipped feature on the Zyvor dashboard (NDR AI auto-reply engine, 2026-09-10)"
metadata: 
  node_type: memory
  type: project
  originSessionId: b5453b48-abdf-44b1-b02b-eca3dfbe1e53
---

Latest commit (`62e55d4`, 2026-09-10) added an **NDR AI auto-reply rules engine** for Zyvor's NDR tab: classifies each open-NDR ticket's live courier reason via AI meaning-based matching into either `CUSTOMER_CANCELLED` (flagged for human review, never auto-replied) or a re-attempt category with an editable template reply — defaults to flagging on any cancellation ambiguity rather than guessing. New models `NdrReplyRule`/`NdrAutoReplyLog`/`NdrReasonClassification`; runs via an internal cron route + `scripts/ndr-auto-reply-cron.mjs` every 5 min; NDR tab in `app/[store]/shipping/page.tsx` got a rules/log modal and a "needs review" flag badge.

Before this, the only other commit is the initial import (`a8e20cc`) — this repo's git history is shallow (2 commits total as of 2026-09-13), so `git log`/`git blame` won't give much depth beyond this. The 626-line `ZYVOR_BLUEPRINT.md` audit (dated 2026-08-26, i.e. before both commits) is the primary source of architectural truth — [[project-zyvor-overview]].
