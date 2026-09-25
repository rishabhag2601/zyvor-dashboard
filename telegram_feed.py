#
# Telegram recording feed (added 2026-09-25). Every answered call's recording
# is posted to a Telegram chat as an audio message, captioned with the order
# number, call type (COD confirmation / NDR re-delivery), outcome and summary,
# so the owner can listen to calls and monitor the agent regularly.
#
# Triggered from two places in server.py, because either can arrive first:
# the result report (_report_result) and Plivo's recording callback. The post
# goes out once BOTH the recording and the result are known, or from the
# recording callback alone after a grace period if the result never arrives.
# claim_telegram_send() makes sure a call is posted at most once.
#
# Off unless TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set in .env.

import asyncio
import os
from datetime import datetime, timedelta, timezone

import aiohttp
from loguru import logger

import storage

RESULT_GRACE_SECS = 120.0

_OUTCOME_TEXT = {
    "confirmed": "✅ Confirmed",
    "confirmed_partial": "✅ Confirmed — held for review (risky customer history)",
    "cancelled": "❌ Cancelled",
    "unclear": "🤷 No decision (will be called again)",
    "wrong_person": "⚠️ Wrong person",
    "reattempt": "🚚 Re-delivery agreed",
    "refused": "❌ Customer refused",
    "not_reachable": "📵 Not answered",
}


def enabled() -> bool:
    return bool(os.getenv("TELEGRAM_BOT_TOKEN") and os.getenv("TELEGRAM_CHAT_ID"))


def _fmt_duration(ms) -> str:
    if not ms:
        return "?"
    s = int(ms) // 1000
    return f"{s // 60}:{s % 60:02d}"


def _fmt_time(iso: str | None) -> str:
    try:
        t = datetime.fromisoformat(iso).astimezone(timezone(timedelta(hours=5, minutes=30)))
        return t.strftime("%d %b %I:%M %p IST")
    except Exception:
        return "?"


def _caption(row: dict) -> str:
    kind = "NDR re-delivery" if row.get("kind") == "ndr" else "COD confirmation"
    agent = row.get("agent_outcome")
    final = row.get("final_outcome")
    lines = [
        f"📞 {kind} · {row.get('order_id') or '?'}",
        f"{row.get('customer_name') or ''} · {_fmt_duration(row.get('recording_duration_ms'))} · {_fmt_time(row.get('started_at'))}".strip(" ·"),
    ]
    if final:
        lines.append(f"Result: {_OUTCOME_TEXT.get(final, final)}")
        if agent and agent != final:
            lines.append(f"(Simran said \"{agent}\" — the transcript check changed it)")
    elif agent:
        lines.append(f"Simran said: {_OUTCOME_TEXT.get(agent, agent)} (dashboard result not received)")
    else:
        lines.append("Result: not reported yet")
    if row.get("summary"):
        lines.append(f"📝 {row['summary']}")
    return "\n".join(lines)[:1000]  # Telegram caption limit is 1024


async def maybe_send(session: aiohttp.ClientSession, call_uuid: str | None, *, force: bool = False) -> None:
    """Post this call's recording if it's ready. `force` = post even without a result."""
    if not call_uuid or not enabled():
        return
    row = storage.get_call(call_uuid)
    if not row or not row.get("recording_url") or row.get("telegram_sent_at"):
        return
    if not (row.get("agent_outcome") or row.get("final_outcome")) and not force:
        return
    if not storage.claim_telegram_send(call_uuid):
        return
    try:
        auth = aiohttp.BasicAuth(os.getenv("PLIVO_AUTH_ID", ""), os.getenv("PLIVO_AUTH_TOKEN", ""))
        async with session.get(row["recording_url"], auth=auth, timeout=aiohttp.ClientTimeout(total=60)) as r:
            if r.status != 200:
                raise RuntimeError(f"recording download HTTP {r.status}")
            audio = await r.read()
        kind = "NDR" if row.get("kind") == "ndr" else "COD"
        order = (row.get("order_id") or "order").lstrip("#")
        form = aiohttp.FormData()
        form.add_field("chat_id", os.environ["TELEGRAM_CHAT_ID"])
        form.add_field("caption", _caption(row))
        form.add_field("title", f"{kind} #{order}")
        form.add_field("performer", "Simran · Zyvor")
        form.add_field("audio", audio, filename=f"{kind}_{order}_{call_uuid[:8]}.mp3", content_type="audio/mpeg")
        url = f"https://api.telegram.org/bot{os.environ['TELEGRAM_BOT_TOKEN']}/sendAudio"
        async with session.post(url, data=form, timeout=aiohttp.ClientTimeout(total=90)) as r:
            body = await r.text()
            if r.status != 200:
                raise RuntimeError(f"Telegram HTTP {r.status}: {body[:200]}")
        logger.info(f"[telegram] posted recording for {call_uuid} ({row.get('order_id')})")
    except Exception as e:
        storage.release_telegram_send(call_uuid)
        logger.warning(f"[telegram] failed for {call_uuid}: {e!r}")


async def send_after_grace(session: aiohttp.ClientSession, call_uuid: str | None) -> None:
    """From the recording callback: wait for the result, then post regardless."""
    await maybe_send(session, call_uuid)
    await asyncio.sleep(RESULT_GRACE_SECS)
    await maybe_send(session, call_uuid, force=True)


async def send_text(session: aiohttp.ClientSession, text: str) -> None:
    """Plain text message to the group (alerts)."""
    if not enabled():
        return
    url = f"https://api.telegram.org/bot{os.environ['TELEGRAM_BOT_TOKEN']}/sendMessage"
    async with session.post(url, data={"chat_id": os.environ["TELEGRAM_CHAT_ID"], "text": text[:3500]},
                            timeout=aiohttp.ClientTimeout(total=20)) as r:
        if r.status != 200:
            logger.warning(f"[telegram] alert HTTP {r.status}: {(await r.text())[:200]}")
