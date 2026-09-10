# Free image generation via ChatGPT subscription (no API key)

The content-automation pipeline can generate images **for free** using your
ChatGPT subscription instead of the paid `gpt-image-1` API. It works exactly
like doing it by hand in the ChatGPT UI: attach the product photo + paste
**Claude's** prompt → generate → pull the image back to the dashboard.

```
dashboard: upload product photo
   → Claude API: writes image prompt (verbatim) + video prompt
   → ChatGPT UI (browser automation): attach photo + paste Claude prompt → image
   → image shown on dashboard (same UX)
```

Strict rule honored: **only Claude's prompt** drives generation, verbatim. Claude
stays on its API (one cheap text call per product); only the expensive image
generation moves to the free subscription path.

## Pieces

| File | Role |
|------|------|
| `xvfb-up.sh` | starts a virtual display (Xvfb :99) + VNC (x11vnc :5900) so headed Chrome runs on this headless server |
| `chatgpt-login.mjs` | one-time: opens Chrome, you log into ChatGPT via VNC, session saved to `.chatgpt-profile` |
| `chatgpt-worker.mjs` | long-running localhost service holding the logged-in Chrome; dashboard calls it |
| `chatgpt-img2img.mjs` | standalone CLI / batch tool (manual use, `--manifest jobs.json`) |

## One-time setup

```bash
# 1. virtual display + VNC
scripts/xvfb-up.sh

# 2. tunnel VNC from your laptop, then open a VNC viewer to localhost:5900
ssh -L 5900:localhost:5900 <user>@<server>

# 3. log into ChatGPT once (browser appears in your VNC viewer)
DISPLAY=:99 node scripts/chatgpt-login.mjs
#   log in, then press Enter in the terminal — session persists in .chatgpt-profile
```

## Run

```bash
# start the worker (keep it running, e.g. under pm2/systemd)
DISPLAY=:99 node scripts/chatgpt-worker.mjs

# point the dashboard at the free backend
#   in .env.local:
#     IMAGE_BACKEND=chatgpt
#     CHATGPT_WORKER_URL=http://127.0.0.1:8088   # default
```

With `IMAGE_BACKEND=chatgpt`, the dashboard's image generation routes through the
worker (free). Unset it to fall back to the paid `gpt-image-1` API.

## Auto-restart (survive reboot / crash)

```bash
# log in first so .chatgpt-profile exists, then:
scripts/install-systemd.sh
systemctl status chatgpt-xvfb chatgpt-worker
journalctl -u chatgpt-worker -f
```

`chatgpt-xvfb.service` runs Xvfb + x11vnc; `chatgpt-worker.service` runs the
worker (depends on it). Both `Restart=always`.

## Test the full path (after login + worker up)

```bash
node scripts/test-worker.mjs --image assets/source/ottoman.jpg \
  --prompt "Place this exact ottoman in a sunlit Scandinavian living room" \
  --out assets/generated/test.png
```

## Caveats

- **Reverse-engineered / UI automation.** chatgpt.com DOM changes can break the
  selectors — override via `SEL_EDITOR`, `SEL_FILE_INPUT`, `SEL_SEND`,
  `SEL_RESULT_IMG` env vars without code changes.
- **Serial + slow.** One chat at a time; each image ~30–90s. The worker queues.
- **Datacenter IP** may trip Cloudflare more than a home IP. If logins keep
  failing, run the worker on a desktop and set `CHATGPT_WORKER_URL` to it.
- **ToS gray area.** Automating the consumer UI carries account-ban risk.

# Free dashboard chat via claude.ai subscription (no API key)

Same pattern as the ChatGPT worker above, applied to the dashboard's AI chat
(`app/components/ChatBot.tsx` / `app/api/chat/route.ts`) so it can run on a
claude.ai Pro/Max subscription instead of paid `ANTHROPIC_API_KEY` credit.

**Why this works despite claude.ai's UI having no tool-calling protocol:**
`app/api/chat/router.ts` does the "which record does this question need"
decision deterministically (regex/keyword match), calls the exact same
`app/api/chat/tools.ts` DB/Shipmozo functions directly, and hands the model
already-fetched exact data as plain text. The model's only job is phrasing —
which is all a plain chat UI can do. See `project_zyvor_chat_agent` memory for
the full design rationale.

## Pieces

| File | Role |
|------|------|
| `claude-login.mjs` | one-time: opens Chrome, you log into claude.ai via VNC, session saved to `.claude-profile` |
| `claude-worker.mjs` | long-running localhost service holding the logged-in Chrome; `app/api/chat/route.ts` calls it |

Reuses `xvfb-up.sh` from the section above — same virtual display, same VNC access pattern.

## One-time setup

```bash
scripts/xvfb-up.sh                              # if not already running for the ChatGPT worker
DISPLAY=:99 node scripts/claude-login.mjs
#   VNC in (see above), log into claude.ai, press Enter in the terminal — session persists in .claude-profile
```

## Run

Matches how `chatgpt-worker` actually runs in this repo (PM2 + `xvfb-run`, not the systemd units under `scripts/systemd/` — those are unused, see project memory):

```bash
pm2 start bash --name claude-worker -- -c "xvfb-run -a node scripts/claude-worker.mjs"
```

In `.env.local`:
```
CLAUDE_CHAT_BACKEND=web                          # "web" (default) = claude.ai worker; "api" = paid Anthropic API
CLAUDE_WORKER_URL=http://127.0.0.1:8089          # default if unset
```

## Caveats

- **Selectors are best-guess, not live-verified.** `claude-worker.mjs` and `claude-login.mjs` were written without live browser access to claude.ai — the composer/send/assistant-message selectors need checking on first real run. Override via `SEL_EDITOR`, `SEL_SEND`, `SEL_STOP`, `SEL_ASSISTANT_TURN` env vars without code changes, same as the ChatGPT worker's `SEL_*` pattern.
- **No thread persistence.** Unlike the ChatGPT worker's `/thread/*` endpoints, `claude-worker.mjs` opens a fresh claude.ai chat per request (mirrors the non-thread `/generate` path) — the dashboard already resends the needed conversation context as text in the prompt each time, so a persistent browser thread isn't needed.
- **claude.ai has its own usage limits** even on Pro/Max — `claude-worker.mjs` detects limit-hit messaging in the assistant's reply and surfaces it as an error rather than hanging.
- **ToS gray area**, same as the ChatGPT worker — account-ban risk from automating the consumer UI.
