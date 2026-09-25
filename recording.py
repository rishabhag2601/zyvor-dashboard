#
# Zyvor voice agent — call recording via Plivo's Record API.
#
# https://www.plivo.com/docs/voice/use-cases/record-a-call
# POST /v1/Account/{auth_id}/Call/{call_uuid}/Record/ — starts recording an
# ALREADY-ANSWERED call by call_uuid (the RECORD API approach, not
# Record-XML-inside-<Dial>, since our calls are audio-streamed to OpenAI
# Realtime, not dialed to another leg). Auto-stops when the call ends.

import os

import aiohttp

PLIVO_RECORD_URL = "https://api.plivo.com/v1/Account/{auth_id}/Call/{call_uuid}/Record/"


async def start_recording(call_uuid: str, callback_url: str) -> dict:
    """Fire the Record API for an in-progress call. Never raises — logs/returns an error dict instead, since a recording failure must never break the actual call."""
    auth_id = os.getenv("PLIVO_AUTH_ID")
    auth_token = os.getenv("PLIVO_AUTH_TOKEN")
    if not auth_id or not auth_token:
        return {"ok": False, "error": "PLIVO_AUTH_ID / PLIVO_AUTH_TOKEN not set"}

    url = PLIVO_RECORD_URL.format(auth_id=auth_id, call_uuid=call_uuid)
    data = {
        "file_format": "mp3",
        # Plivo's default time_limit is 60s: test call 5a1c5e5f (#3413, 80s
        # long) got a 59.5s recording with the end of the call missing.
        "time_limit": 900,
        "callback_url": callback_url,
        "callback_method": "POST",
    }
    auth = aiohttp.BasicAuth(auth_id, auth_token)

    try:
        async with aiohttp.ClientSession() as session:
            async with session.post(url, headers={"Content-Type": "application/json"}, json=data, auth=auth, timeout=aiohttp.ClientTimeout(total=10)) as response:
                text = await response.text()
                if response.status not in (200, 201):
                    return {"ok": False, "error": f"Plivo Record API returned {response.status}: {text[:300]}"}
                import json as _json

                body = _json.loads(text)
                return {"ok": True, "recording_id": body.get("recording_id"), "url": body.get("url"), "raw": body}
    except Exception as e:
        return {"ok": False, "error": f"Plivo Record API request failed: {e}"}
