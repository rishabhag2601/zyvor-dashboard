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

import base64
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

load_dotenv(override=True)

PORT = int(os.getenv("PORT", "7860"))

# Fields /start accepts as this call's order context — passed straight
# through to bot.py's system prompt + order-lookup tool (see bot.py's
# build_system_instruction/make_order_lookup_tool). All optional except
# phone_number itself (the actual dial target); a bare {"phone_number": ...}
# still works for smoke-testing, just with a generic greeting.
ORDER_FIELDS = ["customer_name", "order_id", "item_name", "item_category", "cod_amount"]


async def make_plivo_call(session: aiohttp.ClientSession, to_number: str, from_number: str, answer_url: str) -> dict:
    """Trigger a real outbound call via Plivo's REST API."""
    auth_id = os.getenv("PLIVO_AUTH_ID")
    auth_token = os.getenv("PLIVO_AUTH_TOKEN")
    if not auth_id or not auth_token:
        raise ValueError("PLIVO_AUTH_ID / PLIVO_AUTH_TOKEN not set")

    url = f"https://api.plivo.com/v1/Account/{auth_id}/Call/"
    data = {"to": to_number, "from": from_number, "answer_url": answer_url, "answer_method": "GET"}
    auth = aiohttp.BasicAuth(auth_id, auth_token)

    async with session.post(url, headers={"Content-Type": "application/json"}, json=data, auth=auth) as response:
        text = await response.text()
        if response.status != 201:
            raise Exception(f"Plivo API error ({response.status}): {text}")
        return json.loads(text)


@asynccontextmanager
async def lifespan(app: FastAPI):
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
    return JSONResponse({"ok": True, "service": "zyvor-voice-agent", "phase": 2})


@app.post("/start")
async def initiate_outbound_call(request: Request) -> JSONResponse:
    """Trigger a real outbound call.

    POST {"phone_number": "+91...", "customer_name": "...", "order_id": "#3107",
          "item_name": "...", "item_category": "bracelet", "cod_amount": "799 rupees"}

    Only phone_number is required — the rest fill in this call's order
    context (bot.py's greeting + order_lookup tool). customer_phone for
    order_lookup's own phone-verification is taken from phone_number itself
    (the number we're calling IS the order's phone in every real case).
    """
    data = await request.json()
    phone_number = str(data.get("phone_number") or "")
    if not phone_number:
        raise HTTPException(status_code=400, detail="Missing 'phone_number' in the request body")

    from_number = os.getenv("PLIVO_PHONE_NUMBER")
    if not from_number:
        raise HTTPException(status_code=500, detail="PLIVO_PHONE_NUMBER not set")

    order = {k: data[k] for k in ORDER_FIELDS if data.get(k)}
    order["customer_phone"] = phone_number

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
    order_encoded = urllib.parse.quote(base64.urlsafe_b64encode(json.dumps(order).encode("utf-8")).decode("utf-8"))
    answer_url = f"{protocol}://{host}/answer?order={order_encoded}"

    try:
        call_result = await make_plivo_call(request.app.state.session, phone_number, from_number, answer_url)
    except Exception as e:
        print(f"Error initiating Plivo call: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to initiate call: {e}")

    call_uuid = call_result.get("request_uuid") or call_result.get("message_uuid") or "unknown"
    return JSONResponse({"call_uuid": call_uuid, "status": "call_initiated", "phone_number": phone_number, "order": order})


@app.get("/answer")
async def get_answer_xml(request: Request, order: str = Query(None)) -> HTMLResponse:
    """XML Plivo fetches once the call is answered — opens the media-stream WebSocket, carrying the order data through as a query param."""
    host = request.headers.get("host")
    if not host:
        raise HTTPException(status_code=400, detail="Unable to determine server host")
    ws_url = f"wss://{host}/ws"
    if order:
        # `order` arrived here already percent-decoded once by FastAPI's
        # query-param parsing — re-encode before embedding it in the NEXT
        # URL (the WebSocket URL) so it survives Plivo's second hop intact.
        ws_url = f"{ws_url}?order={urllib.parse.quote(order)}"

    xml_content = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">
        {ws_url}
    </Stream>
</Response>"""
    return HTMLResponse(content=xml_content, media_type="application/xml")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, order: str = Query(None)):
    """Plivo's bidirectional media-stream WebSocket — bridges into bot.py."""
    await websocket.accept()
    print("WebSocket connection accepted for outbound call")

    order_data = {}
    if order:
        try:
            order_data = json.loads(base64.urlsafe_b64decode(order).decode("utf-8"))
        except Exception as e:
            print(f"Error decoding order data: {e}")

    try:
        from pipecat.runner.types import WebSocketRunnerArguments

        from bot import bot

        runner_args = WebSocketRunnerArguments(websocket=websocket, body=order_data)
        await bot(runner_args)
    except Exception as e:
        print(f"Error in WebSocket endpoint: {e}")
        await websocket.close()


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT)
