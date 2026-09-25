#
# OpenAI availability gate (added 2026-09-25). At 13:22 UTC that day the
# account ran out of credits in the middle of an NDR "Call All" run; the agent
# kept dialing for 20 minutes and ~20 customers answered to silence (every
# OpenAI request failed). Once a fatal account error is seen (no credits,
# quota, bad key), /start refuses to dial until a tiny probe request succeeds
# again, and the Telegram group gets one alert.

import asyncio
import os
import time

import aiohttp
from loguru import logger

FATAL_MARKERS = ("no credits remaining", "insufficient_quota", "credit_balance_exhausted",
                 "exceeded your current quota", "invalid_api_key", "incorrect api key", "billing")
PROBE_EVERY_SECS = 60.0

_blocked_reason: str | None = None
_last_probe = 0.0
_last_ok = 0.0
# Even when nothing has failed, re-check before dialing if the last good
# probe is older than this — so a restart, or credits running out between
# calls, doesn't cost one silent call to discover.
RECHECK_OK_SECS = 300.0


def is_fatal(message: str | None) -> bool:
    low = (message or "").lower()
    return any(m in low for m in FATAL_MARKERS)


def mark_blocked(reason: str) -> bool:
    """Record a fatal OpenAI account error. True if this is a new block."""
    global _blocked_reason, _last_probe
    new = _blocked_reason is None
    _blocked_reason = reason[:300]
    _last_probe = time.monotonic()
    if new:
        logger.error(f"[openai] account unavailable — refusing new calls: {_blocked_reason}")
        try:
            asyncio.get_running_loop().create_task(_alert(_blocked_reason))
        except RuntimeError:
            pass  # no event loop (e.g. a script) — skip the alert
    return new


async def _alert(reason: str) -> None:
    """One Telegram message per outage (only on a new block)."""
    try:
        import telegram_feed
        async with aiohttp.ClientSession() as session:
            await telegram_feed.send_text(
                session,
                "⚠️ AI calls paused — OpenAI rejected the request:\n"
                f"{reason[:300]}\n\nNo calls are placed until it works again (top up credits / fix the key); "
                "calling resumes automatically.",
            )
    except Exception as e:
        logger.warning(f"[openai] could not send Telegram alert: {e!r}")


async def _probe(session: aiohttp.ClientSession) -> str | None:
    """Tiny paid request; returns an error message, or None if OpenAI works."""
    try:
        async with session.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"},
            json={"model": "gpt-4o-mini", "max_tokens": 1, "messages": [{"role": "user", "content": "ok"}]},
            timeout=aiohttp.ClientTimeout(total=15),
        ) as r:
            if r.status == 200:
                return None
            return f"HTTP {r.status}: {(await r.text())[:200]}"
    except Exception as e:
        return None  # network hiccup: don't block calls on it


async def unavailable_reason(session: aiohttp.ClientSession) -> str | None:
    """None if calls may be placed; otherwise why not."""
    global _blocked_reason, _last_probe, _last_ok
    if _blocked_reason is None:
        if time.monotonic() - _last_ok < RECHECK_OK_SECS:
            return None
        err = await _probe(session)
        if err and is_fatal(err):
            mark_blocked(err)
            return err
        _last_ok = time.monotonic()
        return None
    if time.monotonic() - _last_probe < PROBE_EVERY_SECS:
        return _blocked_reason
    _last_probe = time.monotonic()
    err = await _probe(session)
    if err and is_fatal(err):
        _blocked_reason = err
        return err
    logger.info("[openai] account usable again — calls re-enabled")
    _blocked_reason = None
    _last_ok = time.monotonic()
    return None
