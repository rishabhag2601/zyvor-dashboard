---
name: feedback-voice-agent-costs
description: "Owner keeps gpt-realtime-2 for call quality despite cost; don't burn OpenAI credits on expensive test simulations"
metadata:
  node_type: memory
  type: feedback
  originSessionId: e4ba9ea7-938d-46d3-bca5-0e019441b418
  modified: 2026-09-25T14:22:06.123Z
---

Owner chose to keep `gpt-realtime-2` for the voice agent on 2026-09-25 ("Now the quality is good"), even after I showed that `gpt-realtime-mini` would cut about ₹7/call to about ₹2.5-3/call. Don't switch the model without asking.

The OpenAI key is shared by the dashboard and `~/voice-agent`, and credits are prepaid in small top-ups ($10). About $2 of one top-up went on my own text simulations of the prompt run on `gpt-realtime-2`.

**Why:** the owner is cost-sensitive ("pay as you go is costing too much"). Test runs eat the same credits live customer calls need, and running out mid Call All once left about 20 NDR customers hearing silence.

**How to apply:** keep prompt simulations minimal and run them on `gpt-realtime-mini` (or a text model) unless realtime-2 behaviour specifically must be checked. Say roughly what a test batch will cost before running a large one. Place live test calls only to the owner's number (#3413) and only when asked. Related: [[feedback-claude-md-workflow]].
