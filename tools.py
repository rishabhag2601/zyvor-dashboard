#
# Zyvor voice agent — Phase 2 tool wiring.
#
# Thin HTTP client for the dashboard's existing voice-agent tool endpoints
# (zyvor-dashboard/app/api/voice-agent/{order-lookup,product-search}). Same
# auth (X-Sarvam-Secret header — the header name is unchanged even though
# this service isn't Sarvam; the dashboard's checkSarvamSecret() only reads
# the header value, doesn't care who sends it), same secret VALUE as the
# dashboard's own SARVAM_TOOL_SECRET (reused, per explicit instruction —
# stored here under a service-appropriate name, ZYVOR_TOOL_SECRET, so this
# repo doesn't imply a Sarvam dependency it doesn't have).

import os

import aiohttp

ZYVOR_API_BASE = os.getenv("ZYVOR_API_BASE", "https://tech.zyvor.fashion").rstrip("/")
ZYVOR_TOOL_SECRET = os.getenv("ZYVOR_TOOL_SECRET", "")


async def call_zyvor_tool(endpoint: str, payload: dict) -> dict:
    """POST to one of the dashboard's /api/voice-agent/{endpoint} tool routes.

    Never raises on a business-level failure (not_found, etc.) — those come
    back as ok:false JSON, which the calling tool function hands straight to
    the model to react to conversationally. Only network/auth-config errors
    raise, so the caller's result_callback still always gets SOMETHING to
    say instead of the call silently hanging.
    """
    if not ZYVOR_TOOL_SECRET:
        return {"ok": False, "reason": "not_configured", "message": "Tool secret not configured on this call server."}

    url = f"{ZYVOR_API_BASE}/api/voice-agent/{endpoint}"
    headers = {"Content-Type": "application/json", "X-Sarvam-Secret": ZYVOR_TOOL_SECRET}
    try:
        async with aiohttp.ClientSession() as session:
            async with session.post(url, headers=headers, json=payload, timeout=aiohttp.ClientTimeout(total=10)) as response:
                data = await response.json()
                return data
    except Exception as e:
        return {"ok": False, "reason": "tool_error", "message": f"I'm having trouble looking that up right now. ({e})"}
