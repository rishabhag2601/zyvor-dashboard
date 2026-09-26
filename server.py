#
# Zyvor voice agent — outbound-call server.
#
# Three jobs: (1) POST /start triggers a real Plivo outbound call via Plivo's
# REST API, carrying this call's order data through; (2) GET /answer returns
# the XML Plivo fetches once the call is answered, telling it to open a
# bidirectional media-stream WebSocket back to us (and re-embeds the order
# data into that WebSocket's URL); (3) the /ws WebSocket decodes the order
# data and bridges the audio stream into bot.py's Pipecat pipeline. Adapted
# from pipecat-ai/pipecat-examples's plivo-chatbot/outbound server.py
# (including its base64-in-query-param body-passing technique), trimmed to
# this box's actual deployment (self-hosted behind nginx, no Pipecat Cloud).

import asyncio
import base64
import io
import wave
import hmac
import time
import json
import os
import urllib.parse
from contextlib import asynccontextmanager

import aiohttp
import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse

import storage
import telegram_feed
import openai_status
from recording import start_recording

load_dotenv(override=True)

# Imported at startup, not inside /ws: loading pipecat + bot took ~0.6s and
# was paid by the first call after every restart, during the customer's
# pre-greeting silence (call c0fb7c27, 2026-09-24).
import uuid  # noqa: E402

from loguru import logger  # noqa: E402
from pipecat.runner.types import WebSocketRunnerArguments  # noqa: E402

from bot import bot, build_llm  # noqa: E402
from ndr import NDR_FIELDS  # noqa: E402

PORT = int(os.getenv("PORT", "7860"))

# Fields /start accepts as this call's order context — passed straight
# through to bot.py's system prompt + order-lookup tool (see bot.py's
# build_system_instruction/make_order_lookup_tool). All optional except
# phone_number itself (the actual dial target); a bare {"phone_number": ...}
# still works for smoke-testing, just with a generic greeting.
ORDER_FIELDS = ["customer_name", "order_id", "item_name", "item_category", "cod_amount"]
# "mode": "ndr" selects the NDR re-delivery call (ndr.py), with its extra fields.
ORDER_FIELDS += ["mode", *NDR_FIELDS]
# Delivery state, for the likely-language hint (language.py). Both modes.
ORDER_FIELDS += ["delivery_state"]
# Spoken product name, e.g. "Zyvor stainless steel signet ring for men" (dashboard
# shortItemName()). Both modes; falls back to item_name when absent.
ORDER_FIELDS += ["item_short_name"]

# Key carried inside the order JSON from /start to /ws so the answered call
# can find the OpenAI session pre-connected for it during the ring. Stripped
# before the order reaches the bot or the call log.
PREWARM_KEY = "_prewarm_id"
# An unanswered call's prewarmed session is closed after this long.
PREWARM_TTL_SECS = 120.0
# How long an answered call waits for a prewarm still in flight before it
# gives up on it and connects normally.
PREWARM_ADOPT_WAIT_SECS = 5.0

_prewarms: dict[str, asyncio.Task] = {}

# --- Dashboard wiring (Phase 3, 2026-09-24) -------------------------------
#
# /start and /calls used to be open to the whole internet: anyone could make
# this service dial any number, and /calls listed customer names and phones.
# Both now need header X-Agent-Secret = VOICE_AGENT_START_SECRET (the same
# value is set in the dashboard's .env.local). Fail closed if unset.
SECRET_HEADER = "x-agent-secret"


def _require_secret(request: Request) -> None:
    expected = os.getenv("VOICE_AGENT_START_SECRET")
    got = request.headers.get(SECRET_HEADER)
    if not expected or not got or not hmac.compare_digest(got, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


# Per-call reporting state, keyed by the same id carried through Plivo's
# URLs as PREWARM_KEY. Only calls placed with a webhook_url (i.e. by the
# dashboard) get an entry. Exactly one result is POSTed per call:
#   - answered: when the bot's pipeline ends (/ws), with the model's outcome
#   - never answered: from Plivo's hangup callback (/hangup), as busy/no_answer/failed
_calls: dict[str, dict] = {}
_request_to_key: dict[str, str] = {}

# Concurrency cap (added 2026-09-24). Every live call runs in this one
# process on a 1-core / 2GB box, each continuously transcoding phone audio,
# and the dashboard's bulk callers (NDR "AI Call All", AI Calling "Call All")
# can ask for dozens at once. Beyond the cap /start answers 429 "busy" —
# nothing is dialled and the caller retries once a slot frees. A call is
# in flight from /start until its pipeline ends (/ws) or Plivo reports it
# ended unanswered (/hangup); anything older than INFLIGHT_STALE_SECS is
# dropped so a lost hangup can't block the cap forever.
MAX_CONCURRENT_CALLS = int(os.getenv("MAX_CONCURRENT_CALLS", "5"))
INFLIGHT_STALE_SECS = 15 * 60
_inflight: dict[str, float] = {}


def _active_calls() -> int:
    now = time.monotonic()
    for k in [k for k, t in _inflight.items() if now - t > INFLIGHT_STALE_SECS]:
        _inflight.pop(k, None)
    return len(_inflight)

# Plivo CallStatus on hangup -> the dialer statuses the dashboard's webhook
# maps to not_reachable (same vocabulary as Sarvam's webhook status).
_PLIVO_STATUS = {"busy": "busy", "no-answer": "no_answer", "cancel": "no_answer", "timeout": "no_answer"}
# An answered call's own report should arrive when the pipeline ends; if
# nothing has come this long after Plivo's hangup, report it as unclear so
# the dashboard never waits forever.
ANSWERED_REPORT_GRACE_SECS = 90.0


# One-pass transcription of the customer's side of an answered call (see
# bot.CustomerAudioRecorder). Much more accurate than the in-call streaming
# transcript; sent to the dashboard as customer_audio_transcript for its
# confirm / cancel / NDR checks. None on any failure (the checks then fall
# back to the in-call transcript alone).
CUSTOMER_TRANSCRIBE_PROMPT = (
    "Customer's side of a phone call with an Indian jewellery brand about their order (confirmation or re-delivery). "
    "The customer may speak Hindi, English, Hinglish or another Indian language and may switch. "
    "Transcribe exactly what is said in the language spoken; do not translate."
)


async def _transcribe_customer_audio(audio: tuple[bytes, int] | None) -> str | None:
    if not audio or not audio[0]:
        return None
    pcm, rate = audio
    if len(pcm) < rate * 2 // 2:  # under half a second of audio
        return None
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    form = aiohttp.FormData()
    form.add_field("file", buf.getvalue(), filename="customer.wav", content_type="audio/wav")
    form.add_field("model", "gpt-4o-transcribe")
    form.add_field("prompt", CUSTOMER_TRANSCRIBE_PROMPT)
    try:
        session: aiohttp.ClientSession = app.state.session
        async with session.post(
            "https://api.openai.com/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"},
            data=form, timeout=aiohttp.ClientTimeout(total=40),
        ) as r:
            body = await r.json(content_type=None)
            text = (body or {}).get("text")
            if r.status != 200 or not isinstance(text, str):
                logger.warning(f"[transcribe] HTTP {r.status}: {str(body)[:200]}")
                if openai_status.is_fatal(str(body)):
                    openai_status.mark_blocked(str(body))
                return None
            return text.strip() or None
    except Exception as e:
        logger.warning(f"[transcribe] failed: {e!r}")
        return None


async def _report_result(key: str, status: str, outcome: str | None, summary: str | None,
                         transcript: list | None, note: str | None = None, details: dict | None = None,
                         customer_audio: tuple[bytes, int] | None = None) -> None:
    call = _calls.get(key)
    if not call or call.get("reported"):
        return
    call["reported"] = True
    customer_audio_transcript = await _transcribe_customer_audio(customer_audio)
    payload = {
        "attempt_id": call.get("request_uuid"),
        "call_uuid": call.get("call_uuid"),
        "status": status,
        "outcome": outcome,
        "summary": summary,
        "transcript": transcript or [],
        "note": note,
        "details": details,
        "customer_audio_transcript": customer_audio_transcript,
        "metadata": call.get("metadata") or {},
    }
    session: aiohttp.ClientSession = app.state.session
    dashboard_reply: dict = {}
    for attempt in range(1, 4):
        try:
            async with session.post(call["webhook_url"], json=payload, timeout=aiohttp.ClientTimeout(total=15)) as r:
                body = await r.text()
                logger.info(f"[report] {key} status={status} outcome={outcome} -> HTTP {r.status} {body[:300]}")
                if r.status < 500:
                    try:
                        dashboard_reply = json.loads(body) if r.status == 200 else {}
                    except Exception:
                        dashboard_reply = {}
                    break
        except Exception as e:
            logger.warning(f"[report] {key} attempt {attempt} failed: {e!r}")
        await asyncio.sleep(2 * attempt)
    else:
        logger.error(f"[report] {key} gave up after 3 attempts — dashboard never got this call's result")
    # Telegram recording feed: remember what happened, post once the
    # recording is also in (telegram_feed.py). What the dashboard finally
    # recorded can differ from the agent's outcome (transcript checks).
    call_uuid = call.get("call_uuid")
    if status == "connected" and call_uuid:
        if dashboard_reply.get("ndr"):
            final = dashboard_reply.get("outcome")
        elif dashboard_reply.get("ai_calling"):
            final = dashboard_reply.get("ai_call_outcome") or "unclear"
        else:
            final = None
        try:
            storage.save_call_result(call_uuid, outcome, final, summary)
            asyncio.create_task(telegram_feed.maybe_send(session, call_uuid))
        except Exception as e:
            logger.warning(f"[telegram] could not record result for {call_uuid}: {e!r}")
    _calls.pop(key, None)
    if call.get("request_uuid"):
        _request_to_key.pop(call["request_uuid"], None)


async def _report_if_still_missing(key: str) -> None:
    await asyncio.sleep(ANSWERED_REPORT_GRACE_SECS)
    if key in _calls and not _calls[key].get("reported"):
        await _report_result(key, "connected", "unclear", None, None,
                             note="call was answered but the agent produced no result")


async def _prewarm(prewarm_id: str, order: dict):
    t0 = asyncio.get_running_loop().time()
    llm = build_llm(order)
    await llm.prewarm()
    logger.info(f"[prewarm] {prewarm_id} ready in {(asyncio.get_running_loop().time() - t0) * 1000:.0f}ms")
    return llm


async def _expire_prewarm(prewarm_id: str) -> None:
    await asyncio.sleep(PREWARM_TTL_SECS)
    task = _prewarms.pop(prewarm_id, None)
    if task and task.done() and not task.cancelled() and not task.exception():
        await task.result().close_unused()
        logger.info(f"[prewarm] {prewarm_id} expired unused, closed")
    elif task and not task.done():
        task.cancel()


def _start_prewarm(order: dict) -> str:
    prewarm_id = uuid.uuid4().hex
    _prewarms[prewarm_id] = asyncio.create_task(_prewarm(prewarm_id, order))
    asyncio.create_task(_expire_prewarm(prewarm_id))
    return prewarm_id


async def _claim_prewarm(prewarm_id: str | None):
    """Returns the pre-connected LLM for this call, or None (the bot then
    connects the normal way). Never raises."""
    task = _prewarms.pop(prewarm_id, None) if prewarm_id else None
    if task is None:
        return None
    try:
        return await asyncio.wait_for(asyncio.shield(task), PREWARM_ADOPT_WAIT_SECS)
    except Exception as e:
        logger.warning(f"[prewarm] {prewarm_id} unusable, connecting normally: {e!r}")
        if openai_status.is_fatal(repr(e)):
            openai_status.mark_blocked(repr(e))
        return None


async def make_plivo_call(session: aiohttp.ClientSession, to_number: str, from_number: str, answer_url: str,
                          hangup_url: str | None = None) -> dict:
    """Trigger a real outbound call via Plivo's REST API."""
    auth_id = os.getenv("PLIVO_AUTH_ID")
    auth_token = os.getenv("PLIVO_AUTH_TOKEN")
    if not auth_id or not auth_token:
        raise ValueError("PLIVO_AUTH_ID / PLIVO_AUTH_TOKEN not set")

    url = f"https://api.plivo.com/v1/Account/{auth_id}/Call/"
    data = {"to": to_number, "from": from_number, "answer_url": answer_url, "answer_method": "GET"}
    if hangup_url:
        data["hangup_url"] = hangup_url
        data["hangup_method"] = "POST"
    auth = aiohttp.BasicAuth(auth_id, auth_token)

    async with session.post(url, headers={"Content-Type": "application/json"}, json=data, auth=auth) as response:
        text = await response.text()
        if response.status != 201:
            raise Exception(f"Plivo API error ({response.status}): {text}")
        return json.loads(text)


@asynccontextmanager
async def lifespan(app: FastAPI):
    storage.init_db()
    app.state.session = aiohttp.ClientSession()
    yield
    await app.state.session.close()


app = FastAPI(lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse({"ok": True, "service": "zyvor-voice-agent", "phase": 2,
                         "active_calls": _active_calls(), "max_concurrent_calls": MAX_CONCURRENT_CALLS})


@app.post("/start")
async def initiate_outbound_call(request: Request) -> JSONResponse:
    """Trigger a real outbound call.

    POST {"phone_number": "+91...", "customer_name": "...", "order_id": "#3107",
          "item_name": "...", "item_category": "bracelet", "cod_amount": "799 rupees"}

    Only phone_number is required — the rest fill in this call's order
    context (bot.py's greeting + order_lookup tool). customer_phone for
    order_lookup's own phone-verification is taken from phone_number itself
    (the number we're calling IS the order's phone in every real case).

    Optional "webhook_url" + "metadata": where to POST this call's result
    when it ends (the dashboard's /api/voice-agent/plivo-webhook).
    Requires header X-Agent-Secret.
    """
    _require_secret(request)
    data = await request.json()
    webhook_url = data.get("webhook_url")
    if webhook_url is not None and not (isinstance(webhook_url, str) and webhook_url.startswith(("https://", "http://localhost", "http://127.0.0.1"))):
        raise HTTPException(status_code=400, detail="webhook_url must be an https URL")
    metadata = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    active = _active_calls()
    if active >= MAX_CONCURRENT_CALLS:
        raise HTTPException(status_code=429, detail=f"busy: {active} calls in progress (limit {MAX_CONCURRENT_CALLS})")
    blocked = await openai_status.unavailable_reason(app.state.session)
    if blocked:
        # Nothing is dialed: calling customers while OpenAI can't answer
        # means they pick up to silence (openai_status.py).
        raise HTTPException(status_code=503, detail=f"openai_unavailable: {blocked[:200]}")
    phone_number = str(data.get("phone_number") or "")
    if not phone_number:
        raise HTTPException(status_code=400, detail="Missing 'phone_number' in the request body")

    from_number = os.getenv("PLIVO_PHONE_NUMBER")
    if not from_number:
        raise HTTPException(status_code=500, detail="PLIVO_PHONE_NUMBER not set")

    order = {k: data[k] for k in ORDER_FIELDS if data.get(k)}
    order["customer_phone"] = phone_number
    # Connect + configure the OpenAI session now, while the phone rings.
    prewarm_id = _start_prewarm(dict(order))

    # Host header comes through as our own public domain (nginx passes it
    # through — see the nginx vhost this service is deployed behind), so the
    # answer_url Plivo fetches back always resolves publicly, in both local
    # (curl from this box) and real-call testing.
    host = request.headers.get("host")
    if not host:
        raise HTTPException(status_code=400, detail="Unable to determine server host")
    protocol = "http" if host.startswith("localhost") or host.startswith("127.0.0.1") else "https"
    # urlsafe base64 (no raw '+'/'/' ) then percent-encode the whole thing —
    # this value gets embedded in a URL inside XML Plivo parses and then
    # re-embedded in a second URL (the WebSocket URL) inside that XML, so it
    # needs to survive two rounds of URL handling without corruption.
    order_encoded = urllib.parse.quote(
        base64.urlsafe_b64encode(json.dumps({**order, PREWARM_KEY: prewarm_id}).encode("utf-8")).decode("utf-8")
    )
    answer_url = f"{protocol}://{host}/answer?order={order_encoded}"
    # Always ask Plivo for the hangup callback: it's what frees the
    # concurrency slot of a call nobody answered.
    hangup_url = f"{protocol}://{host}/hangup"
    if webhook_url:
        _calls[prewarm_id] = {"webhook_url": webhook_url, "metadata": metadata, "answered": False, "reported": False}

    try:
        call_result = await make_plivo_call(request.app.state.session, phone_number, from_number, answer_url, hangup_url)
    except Exception as e:
        print(f"Error initiating Plivo call: {e}")
        task = _prewarms.pop(prewarm_id, None)
        if task:
            task.cancel()
        _calls.pop(prewarm_id, None)
        raise HTTPException(status_code=500, detail=f"Failed to initiate call: {e}")

    call_uuid = call_result.get("request_uuid") or call_result.get("message_uuid") or "unknown"
    _inflight[prewarm_id] = time.monotonic()
    _request_to_key[call_uuid] = prewarm_id
    if prewarm_id in _calls:
        _calls[prewarm_id]["request_uuid"] = call_uuid
    return JSONResponse({"call_uuid": call_uuid, "status": "call_initiated", "phone_number": phone_number, "order": order})


@app.get("/answer")
async def get_answer_xml(request: Request, order: str = Query(None), CallUUID: str = Query(None)) -> HTMLResponse:
    """XML Plivo fetches once the call is ANSWERED — opens the media-stream
    WebSocket, carrying the order data through as a query param. This is
    also the earliest point we have a real call_uuid (Plivo appends
    CallUUID to every request for this call, starting here — the /start
    response's request_uuid identifies the dial REQUEST, not the answered
    call), so it's where call recording gets triggered — the call is
    already answered by the time Plivo fetches this, which is exactly the
    Record API's precondition (it records an in-progress call by call_uuid,
    as opposed to the Record-XML-inside-<Dial> approach, which doesn't fit
    our audio-streaming setup)."""
    logger.info(f"[timing] /answer fetched by Plivo (call answered) CallUUID={CallUUID}")
    host = request.headers.get("host")
    if not host:
        raise HTTPException(status_code=400, detail="Unable to determine server host")
    protocol = "http" if host.startswith("localhost") or host.startswith("127.0.0.1") else "https"
    ws_url = f"wss://{host}/ws"
    if order:
        # `order` arrived here already percent-decoded once by FastAPI's
        # query-param parsing — re-encode before embedding it in the NEXT
        # URL (the WebSocket URL) so it survives Plivo's second hop intact.
        ws_url = f"{ws_url}?order={urllib.parse.quote(order)}"

    if CallUUID:
        order_data = {}
        if order:
            try:
                order_data = json.loads(base64.urlsafe_b64decode(order).decode("utf-8"))
                key = order_data.pop(PREWARM_KEY, None)
                if key in _calls:
                    _calls[key]["answered"] = True
                    _calls[key]["call_uuid"] = CallUUID
            except Exception as e:
                print(f"Error decoding order data for recording log: {e}")
        storage.save_call_started(CallUUID, order_data)

        callback_url = f"{protocol}://{host}/recording-callback"
        # Fire-and-forget — don't make Plivo (and the customer's greeting)
        # wait on this HTTP round-trip before we return the stream XML.
        # start_recording() never raises; a recording failure never breaks
        # the actual call.
        asyncio.create_task(_trigger_recording_and_log(CallUUID, callback_url))

    xml_content = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">
        {ws_url}
    </Stream>
</Response>"""
    return HTMLResponse(content=xml_content, media_type="application/xml")


async def _trigger_recording_and_log(call_uuid: str, callback_url: str) -> None:
    result = await start_recording(call_uuid, callback_url)
    if result.get("ok"):
        print(f"[recording] started for {call_uuid}: recording_id={result.get('recording_id')} url={result.get('url')}")
        storage.save_recording_started(call_uuid, result.get("recording_id"), result.get("url"))
    else:
        print(f"[recording] FAILED to start for {call_uuid}: {result.get('error')}")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, order: str = Query(None)):
    """Plivo's bidirectional media-stream WebSocket — bridges into bot.py."""
    await websocket.accept()
    logger.info("[timing] /ws media stream accepted")

    order_data = {}
    if order:
        try:
            order_data = json.loads(base64.urlsafe_b64decode(order).decode("utf-8"))
        except Exception as e:
            print(f"Error decoding order data: {e}")

    key = order_data.pop(PREWARM_KEY, None)
    llm = await _claim_prewarm(key)
    result: dict = {}
    try:
        runner_args = WebSocketRunnerArguments(websocket=websocket, body=order_data)
        await bot(runner_args, llm, result)
    except Exception as e:
        print(f"Error in WebSocket endpoint: {e}")
        result.setdefault("error", repr(e))
        if llm:
            await llm.close_unused()
        await websocket.close()
    finally:
        _inflight.pop(key, None)
        if key in _calls:
            asyncio.create_task(_report_result(
                key, "connected", result.get("outcome") or "unclear", result.get("summary"),
                result.get("transcript"),
                note=result.get("note") or (None if result.get("outcome") else "agent did not call end_call; recorded as unclear"),
                details=result.get("details"),
                customer_audio=result.get("customer_audio"),
            ))


@app.post("/hangup")
async def hangup_callback(request: Request) -> JSONResponse:
    """Plivo POSTs here when a dashboard-placed call ends, answered or not
    (hangup_url set in /start). For a call nobody answered this is the only
    signal we get, so it reports busy/no_answer/failed to the dashboard,
    which maps them to not_reachable. Answered calls report from /ws."""
    form = dict(await request.form())
    request_uuid = _get_ci(form, "RequestUUID", "ALegRequestUUID")
    status = str(_get_ci(form, "CallStatus") or "").lower()
    cause = _get_ci(form, "HangupCause", "HangupCauseName")
    key = _request_to_key.get(str(request_uuid or ""))
    logger.info(f"[hangup] request_uuid={request_uuid} status={status} cause={cause} known={bool(key)}")
    if key and not (key in _calls and _calls[key].get("answered")):
        # Never answered, so /ws never ran and won't free the slot.
        _inflight.pop(key, None)
    if key and key not in _calls:
        _request_to_key.pop(str(request_uuid), None)
    if key and key in _calls:
        if _calls[key].get("answered"):
            asyncio.create_task(_report_if_still_missing(key))
        else:
            # Small delay: the dashboard records the attempt id only after
            # /start returns, and an instant failure could otherwise beat it.
            async def _report_unanswered():
                await asyncio.sleep(3)
                await _report_result(key, _PLIVO_STATUS.get(status, "failed"), None, None, None,
                                     note=f"not answered: CallStatus={status} HangupCause={cause}")
            asyncio.create_task(_report_unanswered())
    return JSONResponse({"ok": True})


def _get_ci(d: dict, *names: str):
    """Case-insensitive lookup — Plivo's docs for this exact callback's field
    casing were incomplete/inconsistent to confirm (CallUUID vs call_uuid,
    RecordUrl vs url, etc.) at build time, so this tolerates whichever
    casing/naming Plivo actually sends rather than guessing wrong and
    silently dropping the value."""
    lower = {k.lower(): v for k, v in d.items()}
    for n in names:
        if n.lower() in lower:
            return lower[n.lower()]
    return None


@app.post("/recording-callback")
async def recording_callback(request: Request) -> JSONResponse:
    """Plivo POSTs here once a recording file is ready (callback_url passed
    to the Record API in /answer above). Confirmed live 2026-09-22 (real
    call, real callback): the actual body shape is NOT flat fields — it's
    `{"response": "<JSON-encoded string>"}`, one level nested, with the real
    fields inside that string in lowercase snake_case (`call_uuid`,
    `record_url`, `recording_id`, `recording_duration_ms`, `message`), NOT
    the PascalCase (`CallUUID`, `RecordUrl`, ...) the XML Record-verb's own
    callback docs use — those are a different, unrelated callback shape.
    Unwrap `response` first if present; still handles a flat/PascalCase body
    as a fallback in case Plivo's shape ever varies. The FULL raw payload is
    always stored regardless of what's extracted, so nothing is lost even if
    the shape drifts again."""
    raw: dict = {}
    try:
        raw = await request.json()
    except Exception:
        try:
            form = await request.form()
            raw = dict(form)
        except Exception as e:
            print(f"[recording-callback] could not parse body as JSON or form: {e}")

    print(f"[recording-callback] received: {raw}")

    # Unwrap the real Plivo shape: {"response": "<json string>"}.
    payload = raw
    inner = raw.get("response") if isinstance(raw, dict) else None
    if isinstance(inner, str):
        try:
            payload = json.loads(inner)
        except Exception as e:
            print(f"[recording-callback] could not parse nested 'response' string: {e}")

    call_uuid = _get_ci(payload, "call_uuid", "CallUUID") or _get_ci(raw, "call_uuid", "CallUUID")
    recording_id = _get_ci(payload, "recording_id", "RecordingID") or _get_ci(raw, "recording_id", "RecordingID")
    url = _get_ci(payload, "record_url", "RecordUrl", "recording_url", "url") or _get_ci(raw, "record_url", "RecordUrl", "recording_url", "url")
    duration_raw = _get_ci(payload, "recording_duration_ms", "RecordingDurationMs", "recording_duration", "RecordingDuration") or _get_ci(raw, "recording_duration_ms", "RecordingDurationMs")
    duration_ms = None
    if duration_raw is not None:
        try:
            duration_ms = int(duration_raw)
        except (TypeError, ValueError):
            duration_ms = None

    storage.save_recording_result(call_uuid, recording_id, url, duration_ms, payload)
    if call_uuid and telegram_feed.enabled():
        asyncio.create_task(telegram_feed.send_after_grace(app.state.session, call_uuid))
    return JSONResponse({"ok": True})


@app.get("/calls")
async def list_calls_endpoint(request: Request) -> JSONResponse:
    """Small review surface for recordings until this is wired into the real dashboard — every call this service has placed, with its recording_url/duration once the callback has arrived."""
    _require_secret(request)
    return JSONResponse({"ok": True, "calls": storage.list_calls()})


@app.get("/calls/{call_uuid}")
async def get_call_endpoint(call_uuid: str, request: Request) -> JSONResponse:
    _require_secret(request)
    call = storage.get_call(call_uuid)
    if not call:
        raise HTTPException(status_code=404, detail="No call logged with that call_uuid")
    return JSONResponse({"ok": True, "call": call})


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT)
