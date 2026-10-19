---
name: feedback-no-paid-claude-api
description: "Owner won't pay for Anthropic API credits for new features; has a Claude Max plan and does planning/creative work by hand in the Claude and Gemini apps"
metadata:
  node_type: memory
  type: feedback
  originSessionId: a5151113-7a6d-438d-bb34-c4a88114330c
  modified: 2026-10-14T17:25:46.208Z
---

Don't build new features that call the paid Anthropic API (or other new paid AI spend) without asking first. On 2026-10-14 the owner rejected the Video Studio storyboard planner (Claude Opus 5.5 via API, ~₹10-15/plan): "we have max plan for claude... why invest another money". They do storyboards in the Claude UI and video in the Gemini UI by hand. The Studio was kept in code but switched off (`VIDEO_STUDIO_ENABLED`).

**Why:** money is tight and they already pay for Claude Max; API is billed separately and a subscription can't power a server feature.

**How to apply:** state up front which steps bill the Anthropic API vs Google vs free, before building. Offer manual/in-Claude-Code workflows or Google (Vertex) alternatives. Never wire a subscription login (e.g. claude.ai browser automation) into the app as a workaround. Related: [[feedback_voice_agent_costs]].
