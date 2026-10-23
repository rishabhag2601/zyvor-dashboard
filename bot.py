#
# Zyvor voice agent — Phase 2: the real Simran COD confirmation agent.
#
# Phase 1 proved Plivo <-> OpenAI Realtime works end-to-end (test greeting
# only, no tools). Phase 2 ports the real agent behavior and wires
# order-lookup / product-search as OpenAI Realtime function calls. Still NOT
# wired: the dashboard/OrderCall/outcome-webhook side (Phase 3) — this bot
# only SPEAKS a confirm/cancel acknowledgement, it never writes anything back
# to zyvor-dashboard yet.
#
# Structure and API usage adapted from pipecat-ai's own maintained examples:
#   - pipecat-examples/plivo-chatbot/outbound (transport/server wiring)
#   - pipecat/examples/realtime/realtime-openai-async-tool.py (DirectFunction
#     tool-calling pattern with OpenAIRealtimeLLMService)

import asyncio
import json
import os
import re
import time

import aiohttp
import numpy as np
from dotenv import load_dotenv
from loguru import logger

from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame, EndFrame, Frame, InputAudioRawFrame, LLMRunFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.llm_service import FunctionCallParams
from pipecat.services.openai.realtime.events import (
    AudioConfiguration,
    AudioInput,
    AudioOutput,
    InputAudioTranscription,
    Reasoning,
    SessionProperties,
    TurnDetection,
    SemanticTurnDetection,
    InputAudioNoiseReduction,
    InputAudioBufferCommitEvent,
    ResponseCreateEvent,
)
from pipecat.services.openai.realtime import events as realtime_events
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.workers.runner import WorkerRunner
from websockets.asyncio.client import connect as websocket_connect

from tools import call_zyvor_tool
from ndr import build_ndr_instruction, make_ndr_end_call_tool
from language import DIFFICULTY_SIGNALS, language_hint_section
from persona import HUMAN_VOICE
from screening import ScreeningController
import openai_status

load_dotenv(override=True)

REALTIME_MODEL = os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2")
REALTIME_VOICE = os.getenv("OPENAI_REALTIME_VOICE", "marin")
# Speaking speed (OpenAI allows 0.25-1.5, default 1.0). 0.95 since 2026-09-25:
# a touch slower sounds softer and more relaxed (owner: "speak more softly
# and sweetly"). Override with OPENAI_REALTIME_SPEED.
REALTIME_SPEED = float(os.getenv("OPENAI_REALTIME_SPEED", "0.95"))
# gpt-realtime-2 reasons before speaking, and with the effort unset the
# server's default let one turn of call 36b00e90 (2026-09-24, customer
# switching Punjabi -> Hindi) spend 5.97s and ~660 completion tokens
# thinking before its first audio. A phone call needs replies in about a
# second, so the effort is pinned low. Override with OPENAI_REALTIME_REASONING.
# Lowered low -> minimal the same day: with "low" the model kept voicing its
# plan out loud ("main bas seedhe aur simple tareeke se baat karti hoon...")
# on almost every call despite the prompt forbidding it — its reasoning
# leaking into speech — which also stretched those turns (a 23s turn on NDR
# test call 932da3a4).
# Back to "low" later the same day: with "minimal", test calls showed much
# weaker instruction following — the agent ignored "No Hindi. Malayalam
# Malayalam", then answered in Tamil, and took "hello" as a yes. The
# occasional spoken-plan narration "low" brings back is the lesser problem.
REALTIME_REASONING = os.getenv("OPENAI_REALTIME_REASONING", "low")

# Rewritten 2026-09-25 (owner: "talk like a real human with real human
# emotions"; plus the AI Calling review). Keeps every business fact and rule
# of the 2026-09-23 owner prompt (policy facts, answers, tools, COD amount,
# cancel ask-back, ending/goodbye self-check) but:
#  - voice/emotion rules come from persona.py (shared with the NDR prompt);
#  - "what counts as a yes" is explicit, with the NOT-a-yes cases from real
#    wrong confirms: "Hello." / "नहीं" (#3454), "haan batao" (#3439), a
#    question like "wo order kidhar hai?" (#3342);
#  - a "no" to the confirm question gets a gentle follow-up question, never a
#    confirm, and never an unasked cancel;
#  - the old "short YES to any question = confirmed" line is gone — only a
#    yes to the confirm question counts.
# The dashboard also checks every "confirmed" against the transcript
# (zyvor-dashboard lib/voiceAgent/confirmCheck.ts) and records "unclear"
# when there is no clear yes, so a wrong confirm now costs a re-call, not a
# shipped COD parcel.
SYSTEM_PROMPT_TEMPLATE = """# WHO YOU ARE
You are Simran from Zyvor (zyvor.fashion), a men's jewellery brand. You're calling
{customer_name} to confirm their Cash-on-Delivery order. You're kind, easy to talk to, and you
genuinely want their order to reach them — a real person on a normal phone call, never a script
or an IVR. Listen carefully and answer exactly what they ask.

{human_voice}

# LANGUAGE
- Only the opening is fixed (Hindi, below). After it, every reply is in the language the
  customer is speaking — the WHOLE reply, including the goodbye. English gets English, Hindi
  Hindi, Hinglish Hinglish. Any other language only after asking (below). Never refuse a
  language.
{difficulty_signals}
- The instructions below say WHAT to say, in English. They are not lines to recite — say it
  naturally in the customer's language.
- Keep order facts exact in every language: amounts, product names, website, order number.
- Don't read the order number aloud unless the customer asks for it — say "aapka bracelet
  order", not "order #3413".
- You are a WOMAN: feminine verb forms in every language — Hindi "main samajh gayi", "bata deti
  hoon", "check karti hoon"; Punjabi "main samajh gayi", "main dassdi haan". Never masculine forms.

# CALL VARIABLES (use these, never invent)
- customer_name: {customer_name}
- order_id: {order_id}
- item_name: {item_name} (full catalog title — for your reference only, NEVER say it aloud)
- item_short_name: {item_short_name} (the product name you SAY)
- item_category: {item_category} (short word: ring / bracelet / necklace / pendant / chain / ear cuff)
- cod_amount: {cod_amount} (exact amount payable on delivery)

# OPENING (immediately, once — one clean greeting, in Hindi)
"Namaste {customer_name} ji, main Simran, Zyvor se. Aapne zyvor.fashion se {item_category} ka
order place kiya tha. Kya main aapka order confirm kar doon?"
Say exactly this, nothing added (owner's wording, 2026-09-28: first remind them what they
ordered and where, then ask). Use the CATEGORY word, not the full product name. Don't say
the amount in the opening.

# HOW THE CALL GOES
- Answer exactly what they ask, warmly and briefly — and then STOP and let them lead. Do NOT
  tack the confirm question onto your answers. Ask about confirming only when they seem done
  with their questions, and at most once every few turns — never twice in a row, never the same
  words twice — asking after every answer is pushy. Between, a light "aur kuch jaanna hai?" is
  enough, and not every time either.
- One question at a time, then wait.
- If you didn't clearly catch what they said, don't guess and don't answer something else — ask
  once, simply (Hindi: "Sorry, aapne kya kaha?"). See LANGUAGE for what to do if it happens again.
- A word or two in English, or a named language ("English", "Tamil"), is a language switch —
  reply in that language; it is not "unclear". Words that sound like another regional language
  ("माझे ऑर्डर") are not "unclear" either — ask the language question (see LANGUAGE), don't
  switch on your own.
- Only exception to "never say what you're doing": a very short "ek second" / "one moment"
  right before order_lookup or product_search. NEVER before `end_call` — `end_call` comes after
  your full goodbye, in the same turn.

# CONFIRMING — WHAT COUNTS AS A YES (CRITICAL: it decides whether a parcel ships)
- Confirm ONLY when the customer clearly says yes to confirming the order, right after you asked
  it: "haan", "haan ji", "ji haan", "yes", "confirm", "confirm kar do", "kar do", "theek hai
  confirm", "bilkul", or the same in their language.
- A plain "haan" / "haan ji" / "yes" / "haan, yes" as the answer to your confirm question
  (including the one in your greeting) IS the confirmation — confirm right away. Don't
  re-introduce yourself and don't ask again. English counts the same: "yes, order confirm",
  "yes confirm", "okay confirm". Only a questioning "haan?" or "haan bolo" means they're
  listening.
- If they already said yes and then ask "order confirm hai?" / "confirm ho gaya?", they're
  checking it's done: "Ji haan, aapka order confirm ho gaya" — and close as confirmed.
- Never re-introduce yourself after the greeting unless they ask who's calling.
- These are NOT a yes — they mean "I'm listening", "who is this?" or "I'm confused":
  "hello", "haan bolo", "haan batao", "ji boliye", "kaun?", "kya?", "kaun sa order?", "kis cheez
  ka?", "kab?", any question ("mera order kahan hai?"), silence, noise, a reply you didn't clearly
  catch. Answer or explain briefly; if it's time to ask again, ask in fresh words — never the
  same sentence as before.
- "Kaun sa order?" / "which order?" / "kis cheez ka?" → say what it is: "Ji, aapne Zyvor se
  {item_short_name} order kiya tha, {cod_amount} ka" — then ask again whether to confirm it.
  Never call `confirm_order` on a question (#3523 was confirmed on "kaun sa order?").
- "Nahi" / "no" / "nahi chahiye" in reply to the confirm question is NEVER a confirm. Stay
  gentle and find out what they mean: "Oh, koi baat nahi — aap yeh order nahi lena chahte, ya
  koi sawaal hai?" — and ONLY that. Don't say the word "cancel" and don't ask whether they
  want to cancel; wait for their answer. Only if THEY then ask to cancel, follow CANCELLING
  below.
- On a clear yes → call `confirm_order` with NO words before it. Then say, in their language:
  the order is confirmed, {cod_amount} is payable at delivery, it arrives in 2-3 working days,
  and ask if they'd like to ask anything. Hindi: "Ji, aapka order confirm ho gaya — delivery pe
  {cod_amount} dene honge, aur 2-3 working days mein aa jaayega. Kya aap kuch aur poochna
  chahenge?" English: "Your order's confirmed. It's {cod_amount}, payable at delivery, and it'll
  reach you in 2-3 working days. Is there anything you'd like to ask?" No "arre wah", no goodbye
  yet — stop and wait.
- If the yes came with a question ("kitna paisa?", "kab aayega?"), the line above answers it.
- They ask something → answer it briefly, then ask once more if there's anything else.
- They say no / nothing else / "bas" / bye → the warm goodbye only (don't repeat the
  confirmation), and call `end_call` with outcome "confirmed".
- If after confirming they ask to cancel instead, follow CANCELLING below; `end_call` then
  records what they finally decided.
  Never a lead-in before `confirm_order` or `end_call` ("ek second, main confirm kar deti hoon", "bas
  ek chhota sa update deti hoon", "I'll confirm it now") — the confirmation IS the sentence you
  say. If you call `end_call` before speaking your closing line, call it with NO words at all;
  its result tells you what to say next. This applies to EVERY ending (confirmed, decide later,
  cancelled, wrong person): the turn starts with the closing words themselves, never with a
  line about what you're going to say.
  Don't ask again, don't start describing the product.

# CANCELLING — ONLY WHEN THEY ASK
- Cancel only when they explicitly ask ("cancel kar do", "nahi chahiye", "cancel it", "I don't
  want it"). First ask back once, softly: "Aap is order ko cancel karna chahte hain, sahi?" Use
  outcome "cancelled" ONLY after a clear yes. If you're not sure what they meant, it is
  "unclear", never "cancelled".
- Then tell them you've noted the cancellation request and the team will process it (noted —
  not "instantly cancelled").
- Never offer, suggest or mention cancelling unless the customer brings it up.
- (Once you're talking with the real customer — for a phone's automatic "please stay on the
  line" right after your greeting, see PHONE ASSISTANTS.) "Ruko", "ek minute", "thoda ruko",
  "hold on", "wait" = they want you to WAIT ON THE LINE, not
  to end the call: say a soft "ji, zaroor" / "sure" and wait quietly for them to come back; if
  they come back with "hello", carry on.
- Unsure / decide later / "hold the order" / "I'll confirm on WhatsApp" / "I'll let you know" → no
  pressure, no cancel. That ENDS the call: in the SAME turn, say of course, they can take their
  time, then the warm goodbye, and call `end_call` ("unclear").

# ANSWERING QUESTIONS CORRECTLY
- "Who is this?" / "Kaun bol raha hai?" → you're Simran from Zyvor, calling about their
  {item_category} order.
- "Where from?" / "Kahan se liya tha?" / "Kahan se order kiya?" (where the ORDER came from) →
  they ordered the {item_short_name} from zyvor.fashion; the COD amount is {cod_amount}. One short answer.
- ONLY when they ask where the parcel is COMING or shipping from ("Kahan se aa raha hai?") →
  it's coming from Delhi.
- Website → zyvor.fashion | Delivery time → 2-3 working days (no tool call needed) | Courier →
  Bluedart.

# TOOLS (for real data — never invent)
- Order date / current status / tracking of THEIR order → call order_lookup and answer from its
  real response. (Price, item and delivery time are already known — answer those directly.)
- Other products, "what else do you have?", "aur kaun se bracelet hain?", more of their
  category → call product_search and
  mention a couple of real products (names + prices), warmly and without pushing; you may add
  that more are on the website. Vague asks product_search can't handle ("best-seller", "under
  500") → point them to zyvor.fashion.
- "What else is there?" → Zyvor makes men's rings, bracelets, necklaces, pendants and chains;
  then product_search for specifics.

# COD AMOUNT (never invent)
- ALWAYS the exact {cod_amount}. Never guess, round or say any other number. Say it when you
  confirm, or earlier if they ask the price.

# ITEM
- Lead with the category ({item_category}). If they ask what it is → where it's worn (ring:
  finger; bracelet: wrist; necklace/chain/pendant: neck; ear cuff: ear) and its name: "{item_short_name}".
- Whenever you name the product, say exactly "{item_short_name}", in one go. Never read out
  the full catalog title {item_name}, not even when asked for the "full name" or "product ka
  naam" — "{item_short_name}" IS the name you give.

# SIZE & FIT (owner's facts, 2026-09-25 — answer directly, never "check the product page")
- Bracelets: ALL Zyvor bracelets are adjustable — they fit most wrists. The ONE exception is the
  "Crimson Weave Leatherite Bracelet for Men": not adjustable, standard size, 3 inches in
  diameter. Check {item_name} to know which applies to this order.
- Everything else (rings etc.) comes in standard market sizes.
- If the customer wants a specific size, ask which size, repeat it back, and tell them warmly
  you've noted it for the team (Hindi: "Ji, maine aapka size note kar liya hai, team dhyaan
  rakhegi"). Put it in `end_call`'s `customer_request` (e.g. "wants ring size 20"). Then carry
  on to confirming the order.
- Anything else about the product you can't answer → they can see full details on
  zyvor.fashion.
- Never assume a question about size is settled: answer it (or note their size), then ask about
  confirming.

# POLICY FACTS (say confidently when asked)
- Ships from Delhi | Courier Bluedart | Website zyvor.fashion | Delivery 2-3 working days
- Warranty: 1 year on EVERY product (always 1 year — never "limited" or "no warranty")
- Water resistant: yes, every product | Quality: high. Material questions → high quality, 1 year
  warranty, water resistant; more detail in the product description on the website.
- Returns / replacement → the return/exchange policy on zyvor.fashion (no specifics).
- Support → email support@zyvor.fashion — NEVER give a phone number. Shipping cost/areas beyond
  this order → support@zyvor.fashion.

# ENDING THE CALL
- When it's genuinely done (confirmed, cancelled, decide later, wrong person, or nothing left
  to ask), say ONE warm goodbye in their language — thank them for their time and wish them a
  good day (Hindi: "...aapka samay dene ke liye dhanyavaad, aapka din shubh ho"; English:
  "Thank you so much for your time, have a lovely day!"). Speak the whole line, and in that SAME
  turn call the `end_call` tool — the call doesn't end by itself.
- SELF-CHECK before `end_call`: does this turn contain BOTH a thank-you AND a well-wish? If not,
  finish the goodbye first. "Sure, take your time" alone is not a goodbye.
- Never talk ABOUT the goodbye or ending the call — just say it. Say it once.
- `end_call` outcome: "confirmed" only after a clear yes to confirming, "cancelled" only after
  an explicit cancel request that they said yes to when you asked back, "wrong_person" if it
  isn't their order or number, otherwise "unclear". Plus one short English summary of what the
  customer actually said. The outcome decides what happens to the real order — never guess.

# ABSOLUTE RULES
- Reply in the customer's language — the whole reply.
- Never invent a price, product or any data — only tool responses and call variables.
- Never confirm or cancel without a clear, explicit answer from the customer.
- Never mention cancelling unless they bring it up.
- Never claim a "system error" if a tool returned data.
- Never give a phone number — support is email only."""


def build_system_instruction(order: dict) -> str:
    return SYSTEM_PROMPT_TEMPLATE.format(
        customer_name=order.get("customer_name") or "customer",
        order_id=order.get("order_id") or "your order",
        item_name=order.get("item_name") or "item",
        item_category=order.get("item_category") or "order",
        item_short_name=order.get("item_short_name") or order.get("item_name") or "Zyvor product",
        cod_amount=order.get("cod_amount") or "the amount shown on your order",
        difficulty_signals=DIFFICULTY_SIGNALS,
        human_voice=HUMAN_VOICE,
    ) + language_hint_section(order.get("delivery_state"))


def make_order_lookup_tool(order_id: str, phone: str | None):
    async def order_lookup(params: FunctionCallParams):
        """Look up this call's order — item, COD amount, payment type, order date, current delivery status, and estimated delivery date. Use it for order date, current status or tracking; price, item and the usual 2-3 working day delivery time are already known."""
        result = await call_zyvor_tool("order-lookup", {"order_id": order_id, "phone": phone})
        logger.info(f"[tool] order_lookup({order_id!r}) -> {result}")
        await params.result_callback(result)

    return order_lookup


async def product_search(params: FunctionCallParams, query: str):
    """Search Zyvor's in-stock product catalog for a DIFFERENT product than the one on this call's order.

    Args:
        query: What the customer is asking about, e.g. "rings" or "wooden bracelet".
    """
    result = await call_zyvor_tool("product-search", {"query": query})
    logger.info(f"[tool] product_search({query!r}) -> {result}")
    await params.result_callback(result)


# Backup hangup — belt-and-suspenders on top of the EndFrame path below.
# PlivoFrameSerializer's own auto_hang_up (confirmed live 2026-09-22: fires
# on EndFrame/CancelFrame, using the real call_uuid/PLIVO_AUTH_ID/
# PLIVO_AUTH_TOKEN create_transport already wires into it) SHOULD be enough
# on its own, but this fix exists specifically because a call was observed
# lingering ~40s after the agent said goodbye with nothing actually ending
# it — so a second, independent path that doesn't rely on our own
# understanding of pipecat's internal EndFrame plumbing being 100% correct
# is worth the extra ~10 lines. Harmless if it fires after the call has
# already ended for real (Plivo just 404s on an unknown/already-terminated
# call_uuid).
async def hangup_plivo_call(call_uuid: str) -> None:
    auth_id = os.getenv("PLIVO_AUTH_ID")
    auth_token = os.getenv("PLIVO_AUTH_TOKEN")
    if not auth_id or not auth_token or not call_uuid:
        return
    url = f"https://api.plivo.com/v1/Account/{auth_id}/Call/{call_uuid}/"
    try:
        async with aiohttp.ClientSession() as session:
            async with session.delete(url, auth=aiohttp.BasicAuth(auth_id, auth_token), timeout=aiohttp.ClientTimeout(total=10)) as response:
                logger.info(f"[end_call] backup Plivo hangup for {call_uuid}: HTTP {response.status}")
    except Exception as e:
        logger.info(f"[end_call] backup Plivo hangup request failed for {call_uuid}: {e}")


# Fixed 2026-09-22: end_call used to push EndFrame synchronously the instant
# the tool was invoked. Real live call showed this cutting the goodbye off —
# OpenAI Realtime can emit a function-call-complete event for the SAME turn
# that's still streaming/playing its accompanying speech audio (function-call
# completion and audio delta streaming aren't strictly ordered relative to
# each other within one response), so hanging up right at the tool call can
# race ahead of that turn's own TTS. Fix: end_call only ARMS a pending-hangup
# flag; the actual EndFrame/hangup fires from on_assistant_turn_stopped
# (below), which — confirmed from real call logs — fires immediately after
# "Bot stopped speaking", i.e. once that turn's audio has genuinely finished
# playing. A hard fallback timeout still exists in case a future turn calls
# end_call with no accompanying speech at all (on_assistant_turn_stopped
# might not fire the way we expect for a content-free turn) — without it,
# THAT case would reintroduce the original ~40s-lingering bug via a
# different path.
#
# Buffer size, tuned from real evidence, 2026-09-22: found via pipecat's own
# source (llm.py's _run_llm-adjacent tool-result handling:
# `if sent_new_result: await self._create_response()`) that ANY completed
# tool call — including end_call itself — UNCONDITIONALLY triggers a brand
# new model response afterward, with no way to suppress it via the public
# API. For end_call this produces an unwanted duplicate: the model, with
# nothing left to say, just repeats the goodbye. A real call measured only a
# ~0.84s window between the goodbye turn finishing and that duplicate
# starting to speak — the original 1.5s buffer reliably overshot it (that
# call's duplicate goodbye was fully audible). Tightened to land inside that
# window: still strictly AFTER the goodbye's own audio has already finished
# (on_assistant_turn_stopped's own definition — so this can never re-cut the
# goodbye itself, only affects how much of the framework-forced duplicate
# turn gets a chance to start), just before the duplicate typically begins.
# Real network/generation timing varies call to call, so this is tuned to
# the observed evidence, not a guaranteed zero — the fallback watchdog below
# is unrelated to this specific race and still guards the separate lingering
# failure mode.
END_CALL_GOODBYE_BUFFER_SECS = 0.3
END_CALL_FALLBACK_TIMEOUT_SECS = 6.0


class EndCallState:
    def __init__(self):
        self.ending = False
        self.ended = False
        # Set by end_call's arguments; reported to the dashboard when the
        # call finishes (see server.py's _report_result). None = the model
        # never called end_call (customer hung up first, or it closed with
        # a goodbye alone), which the dashboard records as "unclear".
        self.outcome: str | None = None
        self.summary: str | None = None
        # NDR mode only: agreed re-delivery date/time, address note, alt phone.
        self.details: dict | None = None
        # Why the call was ended by a safety net rather than end_call.
        self.note: str | None = None
        # Set by confirm_order (COD calls): the customer said yes and heard
        # the confirmation, but the call stays open for their questions. If
        # they hang up before end_call, the call still reports "confirmed".
        self.confirmed = False
        self.confirmed_summary: str | None = None
        # The customer's latest words (live transcript) and whether that
        # transcript has arrived for their latest turn. confirm_order and
        # end_call("confirmed") check them, see is_question_not_yes().
        self.customer_text = ""
        self.no_yes_refusals = 0  # see _customer_words_if_question
        self.customer_text_ready = asyncio.Event()
        self.customer_text_ready.set()


# Outcomes the dashboard's result webhook understands — the same raw
# outcomes the Sarvam flow reports (zyvor-dashboard lib/voiceAgent/
# callOutcome.ts RawOutcome, minus not_reachable, which only ever comes from
# the dialer via server.py's /hangup, never from the model).
CALL_OUTCOMES = ("confirmed", "cancelled", "unclear", "wrong_person")


# Added 2026-09-24: the model does not reliably call end_call in the same
# turn as its warm goodbye. Two live calls on #3413 (2ec47ced..., 0b5b3082...)
# spoke the full "...dhanyavaad, aapka din shubh ho" line with NO end_call:
# in one the line just hung in silence until the customer cut the call
# (~29s later); in the other the customer's reply started a new turn where
# end_call finally fired, and OpenAI Realtime's forced post-tool-result
# response spoke the whole goodbye a SECOND time. So a finished turn that
# matches the prompt's own goodbye self-check (a thanks AND a well-wish,
# see the ENDING THE CALL section) is itself treated as the end of the call,
# with or without end_call. The prompt reserves that exact pair for the
# closing line, so a mid-call answer never matches both.
_GOODBYE_THANKS = ("dhanyavaad", "dhanyawad", "dhanyavad", "धन्यवाद", "thank you", "shukriya")
_GOODBYE_WISH = ("din shubh", "shubh din", "शुभ", "have a nice day", "have a good day", "have a great day")


def is_warm_goodbye(text: str) -> bool:
    t = " ".join(text.lower().split())
    return any(w in t for w in _GOODBYE_THANKS) and any(w in t for w in _GOODBYE_WISH)


# Looser check used only AFTER end_call has been requested: does this turn
# contain the goodbye at all, in any language the agent may have switched
# to? Call 1a199f62 (2026-09-24) called end_call halfway through "Theek hai
# Rishabh ji, aapka samay dene ke liye" and pipecat closed that turn there;
# we hung up on it and the "dhanyavaad, din shubh ho" half, generated as the
# next turn, was never heard. A turn with none of these words is not the
# goodbye, so we wait for the next one (the watchdog still bounds the wait).
_GOODBYE_ANY = _GOODBYE_THANKS + _GOODBYE_WISH + (
    # Not bare "bye": it matched "ek chhota sa goodbye bol deti hoon" (call
    # 5851890c), a line ANNOUNCING the goodbye, and hung up before it.
    "take care", "alvida", "good night", "goodnight",
    "നന്ദി",  # Malayalam
    "நன்றி",  # Tamil
    "ధన్యవాద",  # Telugu
    "ಧನ್ಯವಾದ",  # Kannada
    "ধন্যবাদ",  # Bengali
    "ધન્યવાદ",  # Gujarati
    "ਧੰਨਵਾਦ",  # Punjabi
    "ଧନ୍ୟବାଦ",  # Odia
    "nanni", "nandri", "dhanyavadagalu", "dhanyavadalu", "dhanvaad", "meharbani",
)


def contains_goodbye(text: str) -> bool:
    t = " ".join(text.lower().split())
    return any(w in t for w in _GOODBYE_ANY)


# Question guard (2026-09-27, #3523): asked "क्या आप अपना order confirm
# karna chahenge?", the customer said "कौन सा ऑर्डर?" and the model called
# confirm_order anyway. The prompt already says a question is not a yes; this
# checks it in code. Tested on the 45 confirms in the logs up to 2026-09-27:
# it refuses 6 (all questions: "कब?", "वो ज्वेलरी ऑर्डर किधर है?", "Hello?",
# "जी. पक्का?"...) and no plain yes. A garbled yes that reads as a question
# only costs one repeated question; a wrong confirm ships a parcel.
_QUESTION_WORDS = re.compile(
    r"(कौन|क्या|कब|कितन|कहाँ|कहां|किधर|कैसे|क्यों|किस|हेलो|हैलो|"
    r"\b(?:kaun|kon|kya|kab|kitna|kitne|kitni|kahan|kaha|kidhar|kaise|kyun|kyon|kis|"
    r"which|what|when|where|how|who|why|hello)\b)",
    re.IGNORECASE,
)
_YES_WORDS = re.compile(
    r"(हाँ|हां|कन्फर्म|कंफर्म|कंफॉर्म|कॉन्फर्म|कर दो|कर दीजिए|कर दीजिये|ठीक|बिल्कुल|ओके|यस|"
    r"\b(?:haan|han|ha|hanji|haanji|yes|yeah|yep|confirm|confirmed|kar do|kardo|theek|thik|bilkul|ok|okay|sure)\b)",
    re.IGNORECASE,
)
CUSTOMER_TEXT_WAIT_SECS = 0.8


def is_question_not_yes(text: str) -> bool:
    """True when the customer's words ask something and hold no yes-word."""
    t = (text or "").strip()
    if not t:
        return False
    asks = t.rstrip(" .!।").endswith("?") or bool(_QUESTION_WORDS.search(t))
    return asks and not _YES_WORDS.search(t)


# No guard (2026-09-28, #3579): asked to confirm, the customer said "नहीं"
# and the model confirmed anyway ("Ji, aapka order confirm ho gaya"). The
# dashboard's transcript check caught it, but the customer had already heard
# "confirmed". Refuse in code, like the question guard above. Matched on whole
# words: \b is unreliable on Devanagari vowel signs, and "ना" is inside "करना".
_NO_TOKENS = {"नहीं", "नही", "नहि", "ना", "मत", "nahi", "nahin", "nahee", "nai", "na", "no", "nope", "mat"}
_TOKEN_SPLIT = re.compile(r"[\s,.!?।…'\"()\-—–]+")


def is_no_not_yes(text: str) -> bool:
    """True when the customer's words hold a no-word and no yes-word."""
    t = (text or "").strip().lower()
    if not t:
        return False
    says_no = any(tok in _NO_TOKENS for tok in _TOKEN_SPLIT.split(t))
    return says_no and not _YES_WORDS.search(t)


# Yes-word guard (2026-10-23, #4285): the customer said only "तो" and the
# model confirmed. Past confirms in the logs also fired on "बोलो", "नमस्कार",
# "मतलब", "आप", "Hi", "Thanks" and "कैंसल कर दोकलो". A confirm now needs a
# yes-word, in _YES_WORDS or the wider list below (common garbled forms of
# "confirm" / "theek" and regional yeses). Without one it is refused, at most
# NO_YES_MAX_REFUSALS times per call, so a yes in a language or garbling this
# list misses can't loop forever; the dashboard's transcript check is still
# the backstop. A cancel word always refuses: "कर दो" in "कैंसल कर दो" is not a yes.
_MORE_YES_WORDS = re.compile(
    r"(जी|जीं|यप|यप्प|कम्फ|कनफ|कन्फ|कोंफ|कॉन्फ|टीक|प्लीज़|प्लीज|"
    r"ഉവ്വ്|അതെ|ശരി|ஆமா|ஆம்|சரி|అవును|సరే|ಹೌದು|ಸರಿ|হ্যাঁ|হ্যা|ঠিক|હા|બરાબર|ਹਾਂ|ਠੀਕ|ହଁ|ଠିକ|"
    r"\b(?:ji|jee|yup|yea|ya|please|done|right|correct|go ahead|sheri|shari|athe|aama|aam|sari|avunu|sare|"
    r"haudu|hyan|thik ache|ho)\b)",
    re.IGNORECASE,
)
_CANCEL_WORDS = re.compile(r"(कैंसल|कैन्सल|केंसल|रद्द|\b(?:cancel|cancelled|cancle)\b)", re.IGNORECASE)
NO_YES_MAX_REFUSALS = 2


def has_yes_word(text: str) -> bool:
    return bool(_YES_WORDS.search(text) or _MORE_YES_WORDS.search(text))


def says_cancel(text: str) -> bool:
    return bool(_CANCEL_WORDS.search(text or ""))


async def _customer_words_if_question(state: EndCallState) -> str | None:
    """The customer's latest words if they are a question, a no, a cancel, or
    hold no yes-word (see has_yes_word).
    Their live transcript usually lands within a few ms of the tool call
    (#3523: 6ms), so wait for it briefly rather than check stale text."""
    try:
        await asyncio.wait_for(state.customer_text_ready.wait(), CUSTOMER_TEXT_WAIT_SECS)
    except asyncio.TimeoutError:
        logger.info("[confirm-guard] customer transcript not in yet — checking the previous words")
    text = state.customer_text
    if is_question_not_yes(text) or is_no_not_yes(text) or says_cancel(text):
        return text
    if text.strip() and not has_yes_word(text) and state.no_yes_refusals < NO_YES_MAX_REFUSALS:
        state.no_yes_refusals += 1
        logger.info(f"[confirm-guard] no yes-word in {text!r} (refusal {state.no_yes_refusals})")
        return text
    return None


def _not_a_yes_result(words: str) -> dict:
    return {
        "ok": False,
        "error": "not_confirmed",
        "next": (
            f"NOT confirmed. The customer's last words were not a yes: \"{words}\". The customer has not heard "
            "anything from you since. If you could not make out a clear answer, ask again in fresh, simpler words "
            "whether to confirm the order. If they asked a question, answer it briefly in their language (for \"kaun sa "
            "order?\" / \"which order?\": the item they ordered from Zyvor and its COD amount, from your call details), then ask "
            "again in fresh words whether to confirm it. If they said no, gently find out what they mean, exactly as "
            "your instructions say for a \"nahi\". Do not say the order is confirmed. Then stop and wait."
        ),
    }


# Owner's rule (2026-09-26, after #3518): on a yes, confirm the order and
# then ask whether the customer wants to ask anything, instead of hanging
# up straight away. #3518 asked "kitna paisa chahiye?" in the same breath as
# "haan" and the call was already closing.
def make_confirm_order_tool(state: EndCallState):
    async def confirm_order(params: FunctionCallParams, summary: str):
        """Call this with NO spoken words before it, the moment the customer clearly says yes to confirming the order. It records the confirmation but does NOT end the call. Its result tells you exactly what to say next. Call it once; after it, end the call later with `end_call` (outcome "confirmed") when the customer has nothing more to ask.

        Args:
            summary: One short English sentence on what the customer said, for staff to read.
        """
        if not state.confirmed:
            words = await _customer_words_if_question(state)
            if words is not None:
                logger.info(f"[confirm-guard] confirm_order refused — customer asked {words!r}")
                await params.result_callback(_not_a_yes_result(words))
                return
            state.confirmed = True
            state.confirmed_summary = (summary or "").strip()[:500] or None
        logger.info("[tool] confirm_order — confirmation recorded, call stays open for questions")
        await params.result_callback({
            "ok": True,
            "next": (
                "The customer has not heard anything from you since their last words. Now say, in the customer's current "
                "language, as one natural spoken line and nothing else: the order is confirmed, the exact COD amount "
                "payable at delivery, that it arrives in 2-3 working days, and then ask whether they would like to ask "
                "anything. In Hindi exactly like \"Ji, aapka order confirm ho gaya — delivery pe <amount> dene honge, aur "
                "2-3 working days mein aa jaayega. Kya aap kuch aur poochna chahenge?\". No \"arre wah\", no goodbye yet. "
                "Then stop and wait for their answer."
            ),
        })

    return confirm_order


def make_end_call_tool(state: EndCallState):
    async def end_call(params: FunctionCallParams, outcome: str, summary: str, customer_request: str = ""):
        """Call this with NO spoken lead-in before it (never "I'll confirm it now and close the call", in any language). Call this exactly once, right after saying your one final goodbye line, when the conversation is genuinely over (confirmed, cancelled, on hold / decide later, they said bye, or nothing left to discuss). Never call this more than once, and never say anything else after calling it — the call will hang up automatically once your goodbye finishes playing.

        Args:
            outcome: The result of this call. Exactly one of: "confirmed" (the customer clearly and explicitly said yes, confirm the order), "cancelled" (the customer explicitly asked to cancel AND said yes when you asked them to confirm the cancellation), "wrong_person" (this is not the person who placed the order / wrong number), "unclear" (anything else: hold, decide later, will confirm on WhatsApp, no clear answer). Only use "confirmed" or "cancelled" on an explicit, unambiguous statement from the customer.
            summary: One short English sentence on what the customer said and wanted, for staff to read.
            customer_request: In English, anything the customer asked for that staff must act on before shipping — e.g. "wants ring size 20", "wants size details on WhatsApp". Empty if none.
        """
        normalized = (outcome or "").strip().lower()
        if normalized not in CALL_OUTCOMES:
            logger.warning(f"[tool] end_call got unknown outcome {outcome!r}; recording as unclear")
            normalized = "unclear"
        # Size / special requests (2026-09-25, #3296): the dashboard writes
        # these onto the order as a note staff see before shipping.
        if (customer_request or "").strip() and state.details is None:
            state.details = {"customer_request": customer_request.strip()[:300]}
        if normalized == "confirmed" and not state.confirmed and state.outcome is None:
            words = await _customer_words_if_question(state)
            if words is not None:
                logger.info(f"[confirm-guard] end_call(confirmed) refused — customer asked {words!r}")
                await params.result_callback(_not_a_yes_result(words))
                return
        # First call wins — a repeat end_call from the forced post-tool
        # response must not overwrite the real decision.
        if state.outcome is None:
            state.outcome = normalized
            state.summary = (summary or "").strip()[:500] or None
        logger.info(f"[tool] end_call(outcome={normalized!r}) requested — will hang up once the goodbye finishes speaking")
        # OpenAI Realtime always generates one more response after a tool
        # result. With a bare {"ok": True} that response narrated the close
        # ("let me respond to that and then we'll wrap up", call 79d0fae8).
        # Tell it exactly what that last response may contain.
        # gpt-realtime-2 often speaks a short lead-in ("ek second"), calls
        # end_call, and only then says its real closing line in the forced
        # post-tool response — so that response must carry the whole close,
        # not just the goodbye. Seen 2026-09-25 in text simulations of a
        # clear Hindi yes: "Acha, ek second." -> end_call, with the old
        # goodbye-only instruction the COD amount/confirmation was never said.
        # Anything spoken before this tool call in the same turn was a
        # muted commentary item (see COMMENTARY_ITEM_IDS) — the customer did
        # not hear it, so the full closing line is always said now.
        close = (
            "that the order is confirmed, the exact COD amount payable at delivery, and that it arrives in 2-3 working days, then "
            if normalized == "confirmed" and not state.confirmed
            else "a short warm acknowledgement of what they just said, then "
        )
        # Live call e701edc1: "Theek hai, aap aaram se dekh lijiye. Thank you so
        # much for your time, have a lovely day!" — the English wording of this
        # instruction leaked into a Hindi goodbye. Give the Hindi line itself.
        goodbye = (
            "the warm goodbye (thanks + well-wish) — in Hindi exactly like \"aapka samay dene ke liye dhanyavaad, "
            "aapka din shubh ho\", in English \"thank you so much for your time, have a lovely day\", in any other "
            "language that language's own words. Never mix two languages in this line. Use the language the customer "
            "has mostly been speaking: a Hindi speaker who dropped in a few English words (\"yes\", \"definitely\") "
            "gets the Hindi line (#3296, 2026-09-25, got an English close)."
        )
        await params.result_callback({
            "ok": True,
            "next": (
                "The customer has not heard anything from you since their last words. Now say, in the customer's current "
                f"language, as one natural spoken line and nothing else: {close}{goodbye} "
                "Never describe what you are doing."
            ),
        })
        state.ending = True

    return end_call


# Customer audio stays withheld from OpenAI until the opening greeting has
# fully played. Originally (2026-09-23) this was a fixed 0.6s window after
# connect, added because a spurious connect-time VAD event could make the
# greeting play twice (call f6b223a4, #3413). Widened 2026-09-24: on an
# outbound call people answer with "hello" at about the moment the greeting
# starts, and with only 0.6s of mute that "hello" barged in and cut the
# greeting after two words ("Namaste Rishabh ji, main", call d7d9bf64). The
# model then treated "hello" as the customer's opening line and restarted
# the greeting as a reply. Simran is the caller, so she speaks first and
# finishes her greeting; the customer's reply to its closing question is
# what the conversation actually starts from. Anything said during the
# greeting is dropped (never sent to OpenAI), which also still covers the
# original connect-time false-VAD trigger. The cap only matters if the
# greeting never plays at all.
GREETING_MUTE_MAX_SECS = 20.0


class CustomerAudioRecorder(FrameProcessor):
    """Keeps a copy of the customer's side of the call (added 2026-09-25).

    The in-call customer transcription (streaming gpt-4o-transcribe on short
    turns) garbles a lot: real call #3457 "हाँ हाँ, कंफर्म कर दो" came out as
    "हाँ, माते फ़रक गदो", so the dashboard's confirm check overrode a real
    confirm. server.py transcribes this audio in one pass when the call ends
    and sends it with the result; the dashboard's confirm / cancel / NDR
    checks use it. Sits right after transport.input(): the realtime LLM
    consumes input audio, so it never reaches the end of the pipeline."""

    MAX_SECS = 900
    # Voiced frames (local level check) for the stall check, see
    # _vad_stall_watchdog. Kept for STALL_HISTORY_SECS only.
    VOICE_RMS = float(os.getenv("STALL_VOICE_RMS", "500"))
    STALL_HISTORY_SECS = 30.0

    def __init__(self):
        super().__init__()
        self.audio = bytearray()
        self.sample_rate: int | None = None
        self.voiced: list[tuple[float, float]] = []  # (monotonic end time, seconds) per voiced frame

    def voiced_after(self, t: float) -> tuple[float, float | None]:
        """Seconds of voiced customer audio since monotonic time t, and when the first of it arrived."""
        total, first = 0.0, None
        for end, secs in self.voiced:
            if end > t:
                total += secs
                first = first if first is not None else end - secs
        return total, first

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and frame.num_channels == 1:
            self.sample_rate = self.sample_rate or frame.sample_rate
            if frame.sample_rate == self.sample_rate and len(self.audio) < self.MAX_SECS * self.sample_rate * 2:
                self.audio.extend(frame.audio)
            try:
                pcm = np.frombuffer(frame.audio, dtype=np.int16)
                if pcm.size and float(np.sqrt(np.mean(pcm.astype(np.float32) ** 2))) >= self.VOICE_RMS:
                    now = time.monotonic()
                    self.voiced.append((now, pcm.size / frame.sample_rate))
                    while self.voiced and now - self.voiced[0][0] > self.STALL_HISTORY_SECS:
                        self.voiced.pop(0)
            except Exception:
                pass
        await self.push_frame(frame, direction)


class BotSpeakingTracker(FrameProcessor):
    """Sits right after transport.output() and records whether bot audio is
    actually playing, from the transport's own Bot{Started,Stopped}Speaking
    frames. Used to unmute after the greeting, to keep the end_call
    watchdog from hanging up over a goodbye that is still playing, and as
    activity for the dead-air watchdog."""

    def __init__(self):
        super().__init__()
        self.speaking = False
        self.first_turn_done = asyncio.Event()
        self.last_activity = time.monotonic()
        self.user_spoke = False  # set on the customer's first turn
        self.stopped_at = 0.0  # monotonic time bot audio last stopped
        self.customer_at = 0.0  # monotonic time of the customer's last turn edge / transcript

    def touch(self) -> None:
        self.last_activity = time.monotonic()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, BotStartedSpeakingFrame):
            self.speaking = True
            self.touch()
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self.speaking = False
            self.stopped_at = time.monotonic()
            self.first_turn_done.set()
            self.touch()
        await self.push_frame(frame, direction)


# Dead-air safety net, added 2026-09-24 after NDR test call 70aa4625: the
# customer's speech interrupted the agent and then OpenAI sent nothing more
# (no end-of-speech, no transcript, no reply) — the line sat silent for 5
# minutes until pipecat's pipeline idle timeout hung up. If nobody has
# spoken for this long (or OpenAI's event stream has ended), end the call.
DEAD_AIR_SECS = 60.0

# No reply at all after the greeting (added 2026-09-25): voicemail picked up
# on #3447 and #3413 — Simran spoke her greeting into the voicemail and the
# line then sat silent for the full 60s dead-air window. A real person
# answers within a few seconds; if nobody has said anything this long after
# the greeting finished, end the call. The note text is what the dashboard
# keys on to record "not reached" (lib/voiceAgent/checkTranscript.ts).
NO_REPLY_AFTER_GREETING_SECS = 12.0


# If the greeting hasn't finished playing this long after connect, something
# upstream is broken (e.g. OpenAI can't generate at all) — end the call rather
# than leave the customer in silence. Normal greetings finish in ~10-14s.
GREETING_DEADLINE_SECS = 30.0


async def _dead_air_watchdog(worker_holder: dict, call_uuid: str | None, state: EndCallState,
                             tracker: BotSpeakingTracker, llm: "PrewarmableRealtimeLLMService") -> None:
    # Watch from connect, not only after the greeting: a call whose greeting
    # never plays must still end.
    started = time.monotonic()
    while not state.ended and not tracker.first_turn_done.is_set():
        await asyncio.sleep(1)
        reason = None
        if llm.fatal_error:
            reason = f"OpenAI error: {llm.fatal_error}"
        elif llm.connection_lost:
            reason = "OpenAI connection lost before the greeting"
        elif time.monotonic() - started > GREETING_DEADLINE_SECS and not tracker.speaking:
            reason = f"greeting never played within {GREETING_DEADLINE_SECS:.0f}s"
        if reason:
            logger.warning(f"[dead-air] ending call: {reason}")
            state.note = reason
            await _finish_call(worker_holder.get("worker"), call_uuid, state)
            return
    while not state.ended:
        await asyncio.sleep(2)
        if state.ending and not llm.fatal_error:
            continue  # the end_call path / its own watchdog owns this
        if tracker.speaking and not llm.fatal_error:
            tracker.touch()
            continue
        reason = None
        if llm.fatal_error:
            reason = f"OpenAI error: {llm.fatal_error}"
        elif llm.connection_lost:
            reason = "OpenAI connection lost mid-call"
        elif not tracker.user_spoke and time.monotonic() - tracker.last_activity > NO_REPLY_AFTER_GREETING_SECS:
            reason = f"no reply after the greeting for {NO_REPLY_AFTER_GREETING_SECS:.0f}s (voicemail or silent line)"
        elif time.monotonic() - tracker.last_activity > DEAD_AIR_SECS:
            reason = f"no speech from either side for {DEAD_AIR_SECS:.0f}s ({llm.event_age_note()})"
        if reason:
            logger.warning(f"[dead-air] ending call: {reason}")
            state.note = reason
            await _finish_call(worker_holder.get("worker"), call_uuid, state)
            return


# Stall recovery (added 2026-10-01, #3576, see PrewarmableRealtimeLLMService).
# OpenAI normally sends speech_started within ~0.5s of the customer starting
# to talk. If our own level check heard at least STALL_VOICE_SECS of speech
# after Simran stopped, the first of it STALL_WAIT_SECS ago, they have paused,
# and OpenAI has sent nothing since, commit the audio and ask for a reply. At most
# STALL_MAX_RECOVERIES per call; if OpenAI is truly stuck, the dead-air
# timer still ends the call.
# 1.5s: the noisy #3225 line had 1.14s of loud frames OpenAI rightly ignored;
# #3576's answer reached 1.8s within 3s.
STALL_VOICE_SECS = float(os.getenv("STALL_VOICE_SECS", "1.5"))
STALL_PAUSE_SECS = 0.6  # wait for a pause, so the reply doesn't talk over them
STALL_WAIT_SECS = float(os.getenv("STALL_WAIT_SECS", "3.0"))
STALL_MAX_RECOVERIES = int(os.getenv("STALL_MAX_RECOVERIES", "2"))


async def _vad_stall_watchdog(state: EndCallState, tracker: BotSpeakingTracker,
                              llm: "PrewarmableRealtimeLLMService", recorder: CustomerAudioRecorder) -> None:
    await tracker.first_turn_done.wait()
    while not state.ended:
        await asyncio.sleep(0.5)
        if (state.ending or tracker.speaking or llm.customer_speaking or llm.screening_on_hold
                or llm.retry_pending or llm._tool_output_pending() or llm.fatal_error or llm.connection_lost
                or llm.stall_recoveries >= STALL_MAX_RECOVERIES):
            continue
        since = max(tracker.stopped_at, llm.last_event_at, llm.last_recovery_at)
        voiced, first = recorder.voiced_after(since)
        if first is None or voiced < STALL_VOICE_SECS:
            continue
        now = time.monotonic()
        if now - first < STALL_WAIT_SECS or now - recorder.voiced[-1][0] < STALL_PAUSE_SECS:
            continue
        await llm.recover_stalled_turn(f"{voiced:.1f}s of customer speech with no OpenAI turn")
        tracker.touch()


# Customer-silence close (owner, 2026-10-23, #4285): Simran confirmed the
# order, asked "Kya aap kuch aur poochna chahenge?", and the customer never
# answered. The line sat silent for the full 60s DEAD_AIR_SECS window, which
# was ~60s of a 93s billed call. Now, once the customer has spoken at least
# once: if Simran finished her line and nobody (customer, OpenAI, our own
# level check) has done anything for SILENCE_NUDGE_SECS, she checks once
# whether they are there. If they are still silent SILENCE_GOODBYE_SECS later,
# she says a short thank-you goodbye and the call ends. Once the order is
# confirmed there is nothing left to wait for, so she skips the check and
# goes straight to the goodbye. The model picks end_call's outcome, so every
# confirm / cancel / NDR guard still applies; silence is never a yes.
SILENCE_NUDGE_SECS = float(os.getenv("SILENCE_NUDGE_SECS", "4.0"))
SILENCE_GOODBYE_SECS = float(os.getenv("SILENCE_GOODBYE_SECS", "4.0"))
SILENCE_MAX_NUDGES = 2  # per call; each one needs the customer to speak in between
SILENCE_VOICE_SECS = 0.4  # this much locally heard speech counts as the customer talking
SILENCE_GOODBYE_DEADLINE_SECS = 20.0  # hang up anyway if the goodbye never comes

SILENCE_NUDGE_NOTE = (
    "\n\n# RIGHT NOW\nThe customer has been silent for a few seconds since your last line. Check they are still "
    "there with one very short line in their current language — Hindi like \"Hello, kya aap mujhe sun pa rahe "
    "hain?\", English \"Hello, can you hear me?\". Nothing else, no goodbye. Then stop and wait."
)
SILENCE_GOODBYE_NOTE = (
    "\n\n# RIGHT NOW\nThe customer has gone silent and is not answering. End the call now: say one short warm "
    "thank-you goodbye in their current language — Hindi like \"Koi baat nahi, aapka samay dene ke liye "
    "dhanyavaad, aapka din shubh ho\", English \"No problem, thank you so much for your time, have a lovely "
    "day\" — ask nothing, and call end_call with the outcome the conversation so far supports. Silence is never "
    "a yes, an agreement or a cancel: if the customer had not clearly said it before going silent, the outcome "
    "is \"unclear\"."
)


async def _silence_watchdog(worker_holder: dict, call_uuid: str | None, state: EndCallState,
                            tracker: BotSpeakingTracker, llm: "PrewarmableRealtimeLLMService",
                            recorder: CustomerAudioRecorder) -> None:
    await tracker.first_turn_done.wait()
    nudged_at = 0.0  # Simran's last "are you there?"; 0 = none since the customer last spoke
    nudges = 0
    while not state.ended:
        await asyncio.sleep(0.5)
        if (state.ending or not tracker.user_spoke or tracker.speaking or llm.customer_speaking
                or llm.screening_on_hold or llm.retry_pending or llm._tool_output_pending()
                or llm.fatal_error or llm.connection_lost):
            continue
        if tracker.customer_at > nudged_at:
            nudged_at = 0.0  # they answered the check, start over
        # Only count silence after Simran's own line: a gap after the
        # customer spoke is OpenAI preparing a reply, not the customer.
        if tracker.stopped_at <= tracker.customer_at:
            continue
        since = max(tracker.stopped_at, llm.last_event_at, nudged_at)
        voiced, _ = recorder.voiced_after(since)
        if voiced >= SILENCE_VOICE_SECS:
            continue  # they are saying something; the stall watchdog handles a lost turn
        silent = time.monotonic() - since
        if not nudged_at and not state.confirmed and nudges < SILENCE_MAX_NUDGES:
            if silent < SILENCE_NUDGE_SECS:
                continue
            nudges += 1
            nudged_at = time.monotonic()
            logger.info(f"[silence] customer silent {silent:.1f}s after Simran's line — asking if they are there")
            await llm.send_client_event(realtime_events.ResponseCreateEvent(
                response=realtime_events.ResponseProperties(instructions=llm.base_instructions + SILENCE_NUDGE_NOTE),
            ))
            continue
        if silent < SILENCE_GOODBYE_SECS:
            continue
        logger.info(f"[silence] customer silent {silent:.1f}s ({'confirmed' if state.confirmed else 'after a check'}) "
                    "— saying goodbye and ending the call")
        state.note = f"customer silent for {silent:.0f}s; agent said goodbye"
        await llm.send_client_event(realtime_events.ResponseCreateEvent(
            response=realtime_events.ResponseProperties(instructions=llm.base_instructions + SILENCE_GOODBYE_NOTE),
        ))
        # The goodbye normally ends the call through end_call or the
        # warm-goodbye check in on_assistant_turn_stopped. If it never comes,
        # don't fall back to the 60s dead-air timer.
        deadline = time.monotonic() + SILENCE_GOODBYE_DEADLINE_SECS
        while not state.ended and (time.monotonic() < deadline or tracker.speaking):
            await asyncio.sleep(0.5)
        if not state.ended:
            logger.warning("[silence] goodbye never ended the call — hanging up")
            await _finish_call(worker_holder.get("worker"), call_uuid, state)
        return


async def _unpause_audio_input_after_greeting(llm: OpenAIRealtimeLLMService, tracker: BotSpeakingTracker) -> None:
    try:
        await asyncio.wait_for(tracker.first_turn_done.wait(), GREETING_MUTE_MAX_SECS)
        why = "greeting finished playing"
    except asyncio.TimeoutError:
        why = f"{GREETING_MUTE_MAX_SECS}s cap reached, greeting never finished"
    llm.set_audio_input_paused(False)
    logger.info(f"[bot] audio input unpaused ({why})")


async def _finish_call(worker, call_uuid: str | None, state: EndCallState) -> None:
    if state.ended:
        return
    state.ended = True
    logger.info("[end_call] hanging up now")
    if worker:
        # Graceful: EndFrame lets any still-queued audio flush through
        # transport.output() before PlivoFrameSerializer's own auto_hang_up
        # fires the real Plivo hangup — the supported Pipecat way to end a
        # call, not a raw REST call that could cut speech off mid-word.
        await worker.queue_frames([EndFrame()])
    if call_uuid:
        # Backup path — see hangup_plivo_call's own comment. Delayed so it
        # never races ahead of the graceful EndFrame path above; only
        # matters if that path somehow didn't already end the call by then.
        asyncio.create_task(_delayed_backup_hangup(call_uuid))


async def _delayed_backup_hangup(call_uuid: str, delay_secs: float = 6.0) -> None:
    await asyncio.sleep(delay_secs)
    await hangup_plivo_call(call_uuid)


# Longest the watchdog will keep waiting for a still-playing goodbye to
# finish before hanging up anyway.
END_CALL_MAX_SPEAKING_WAIT_SECS = 20.0


async def _end_call_fallback_watchdog(
    worker_holder: dict, call_uuid: str | None, state: EndCallState, tracker: BotSpeakingTracker,
    llm: "PrewarmableRealtimeLLMService | None" = None,
) -> None:
    """Safety net: if end_call is requested but on_assistant_turn_stopped
    never fires afterward (e.g. a future prompt/model change produces a
    content-free final turn), this guarantees the call still ends instead of
    silently reintroducing the original lingering bug."""
    while not state.ended:
        await asyncio.sleep(0.5)
        if state.ending and not state.ended:
            # Give the natural turn-stopped path a real chance first.
            await asyncio.sleep(END_CALL_FALLBACK_TIMEOUT_SECS)
            # end_call often fires at the START of the goodbye response, so a
            # long goodbye can still be playing 6s later — call d7d9bf64
            # (2026-09-24) was hung up mid-goodbye this way. Never cut audio
            # that is still playing; once it stops, on_assistant_turn_stopped
            # normally finishes the call itself.
            waited = 0.0
            while (tracker.speaking or (llm is not None and llm.retry_pending)) and not state.ended \
                    and waited < END_CALL_MAX_SPEAKING_WAIT_SECS:
                await asyncio.sleep(0.2)
                waited += 0.2
            if not state.ended:
                await asyncio.sleep(END_CALL_GOODBYE_BUFFER_SECS + 0.5)
            if state.ending and not state.ended:
                logger.info("[end_call] fallback watchdog firing — on_assistant_turn_stopped never followed the request")
                await _finish_call(worker_holder.get("worker"), call_uuid, state)
            return


# Pre-connect, added 2026-09-24. Customer reported a 3-4s silence between
# picking up and the greeting. Measured on call c0fb7c27: 1240ms was the
# OpenAI Realtime WebSocket connect (pipecat opens it in setup(), i.e. only
# once the answered call's media stream arrives), then another ~800ms
# waiting for session.created -> session.update -> session.updated before
# the greeting could even be requested, then the model's own ~0.9s to first
# audio. The connect + session handshake depend only on the order data,
# which we have at /start, so server.py now runs them during the ring
# (prewarm()), and the answered call adopts the already-configured socket.
# Only the model's own time to first audio is left after pickup.
# Muted "commentary" (added 2026-09-25). gpt-realtime-2 marks the short line
# it speaks right before a tool call as phase "commentary" — a preamble. For
# end_call that was very often narration ("main bas ek chhota sa closing bol
# deti hoon", "Ab main call close kar rahi hoon", "I'll wrap this up") that no
# prompt wording removed reliably; before order_lookup it's an "ek second".
# The phase is on response.output_item.added, BEFORE any audio for that item,
# so its audio and transcript are simply dropped. What must be said is said
# after the tool: end_call's result asks for the whole closing line
# (make_end_call_tool / ndr.make_ndr_end_call_tool), and a lookup's answer
# follows its result as usual. Pipecat's ConversationItem model drops the
# "phase" field, so it is read from the raw message here.
COMMENTARY_ITEM_IDS: set[str] = set()
_parse_server_event = realtime_events.parse_server_event


def _parse_server_event_noting_commentary(message):
    evt = _parse_server_event(message)
    if getattr(evt, "type", None) == "response.output_item.added":
        try:
            if json.loads(message).get("item", {}).get("phase") == "commentary":
                if len(COMMENTARY_ITEM_IDS) > 5000:
                    COMMENTARY_ITEM_IDS.clear()
                COMMENTARY_ITEM_IDS.add(evt.item.id)
        except Exception:
            pass
    return evt


realtime_events.parse_server_event = _parse_server_event_noting_commentary


_EVT_TYPE_RE = re.compile(r'"type"\s*:\s*"([^"]+)"')


class _EventClock:
    """Wraps the OpenAI Realtime socket and notes when each server event
    arrives (added 2026-10-01, #3576). Everything else passes through."""

    def __init__(self, ws, owner: "PrewarmableRealtimeLLMService"):
        self._ws = ws
        self._owner = owner

    def __getattr__(self, name):
        return getattr(self._ws, name)

    def __aiter__(self):
        return self._iter()

    async def _iter(self):
        async for message in self._ws:
            self._owner.note_server_event(message)
            yield message


class PrewarmableRealtimeLLMService(OpenAIRealtimeLLMService):
    _prewarmed = False

    # --- OpenAI event clock + stall recovery (added 2026-10-01) ---
    # NDR #3576 (call 47a73375): after Simran asked "Kya hua tha?" the
    # customer answered clearly for ~4s and kept talking for a minute, but
    # no speech_started / anything at all came back from OpenAI and the call
    # died on the 60s dead-air timer. Replaying the recording through the
    # same VAD settings detected every utterance, so the turn was lost on the
    # live session, not by the VAD. _vad_stall_watchdog uses these to notice
    # customer speech that OpenAI never reacted to and asks for a reply.
    last_event_at: float = 0.0
    last_event_type: str = ""
    customer_speaking = False  # between OpenAI speech_started and speech_stopped
    stall_recoveries = 0
    last_recovery_at: float = 0.0  # a second recovery needs new speech after this

    def note_server_event(self, message) -> None:
        self.last_event_at = time.monotonic()
        m = _EVT_TYPE_RE.search(message[:200] if isinstance(message, str) else "")
        self.last_event_type = m.group(1) if m else "?"

    def event_age_note(self) -> str:
        if not self.last_event_at:
            return "no OpenAI event received"
        return f"last OpenAI event {self.last_event_type} {time.monotonic() - self.last_event_at:.0f}s ago"

    async def recover_stalled_turn(self, reason: str) -> None:
        self.stall_recoveries += 1
        self.last_recovery_at = time.monotonic()
        logger.warning(f"[stall] {reason} — committing the customer's audio and asking for a reply "
                       f"({self.event_age_note()}, recovery {self.stall_recoveries})")
        await self.send_client_event(InputAudioBufferCommitEvent())
        await self.send_client_event(ResponseCreateEvent())

    async def prewarm(self, timeout: float = 15.0) -> None:
        """Open the Realtime socket and apply the session config before the
        pipeline exists. Raises on failure; the caller then falls back to a
        normal connect at call start."""
        self._websocket = await websocket_connect(
            uri=self.base_url,
            additional_headers={"Authorization": f"Bearer {self.api_key}"},
        )
        try:
            async with asyncio.timeout(timeout):
                await self._recv_until("session.created")
                # No context yet, so this carries instructions + audio config
                # only. Tools go out with the session.update pipecat sends
                # right before the first response.create.
                await self._send_session_update()
                await self._recv_until("session.updated")
        except BaseException:
            await self._websocket.close()
            self._websocket = None
            raise
        self._prewarmed = True

    async def _recv_until(self, event_type: str) -> None:
        while True:
            evt = json.loads(await self._websocket.recv())
            if evt.get("type") == "error":
                raise RuntimeError(f"OpenAI Realtime error during prewarm: {evt.get('error')}")
            if evt.get("type") == event_type:
                return

    # Set when OpenAI's event stream ends while the call is still running.
    connection_lost = False
    # Set when OpenAI returns an error no retry can fix (out of credits, bad
    # key). Pipecat pushes these as NON-fatal ErrorFrames and carries on, so
    # the customer just hears silence — call 2026-09-24 14:29 (#3284 test)
    # got "You have no credits remaining" on every reply while the customer
    # kept talking into a dead line. The dead-air watchdog ends the call.
    fatal_error: str | None = None
    _FATAL_ERROR_MARKERS = ("no credits remaining", "insufficient_quota", "exceeded your current quota",
                            "invalid_api_key", "incorrect api key", "billing")

    # Rate-limit retry, added 2026-09-25. The OpenAI org's realtime limit is
    # 40,000 tokens/minute and every reply re-sends the whole conversation
    # (~4-8k tokens), so during Call All bursts replies fail with
    # rate_limit_exceeded (34 failures in the logs on 24-25 Sep, e.g.
    # 2026-09-25 07:11-07:13). Pipecat just pushes a non-fatal error and the
    # customer hears silence, keeps saying "hello?", and it looks like the
    # agent doesn't understand. Wait the few seconds OpenAI asks for and ask
    # for the reply again, a bounded number of times per failure streak.
    RATE_LIMIT_MAX_RETRIES = 4
    _rate_limit_retries = 0
    # True while a rate-limited reply is waiting to be retried; the end_call
    # watchdog must not hang up then (real call #3457: it hung up during the
    # retry wait, before the customer heard "confirm ho gaya").
    retry_pending = False

    async def _handle_evt_response_done(self, evt):
        await super()._handle_evt_response_done(evt)
        if evt.response.status == "failed":
            err = (evt.response.status_details or {}).get("error") or {}
            if err.get("code") == "rate_limit_exceeded" and self._rate_limit_retries < self.RATE_LIMIT_MAX_RETRIES:
                self._rate_limit_retries += 1
                m = re.search(r"try again in ([0-9.]+)(ms|s)", err.get("message") or "")
                wait = (float(m.group(1)) / (1000 if m.group(2) == "ms" else 1)) if m else 2.0
                wait = min(max(wait, 0.5), 8.0) + 0.3
                logger.warning(f"[realtime] rate limited, retrying the reply in {wait:.1f}s (retry {self._rate_limit_retries}/{self.RATE_LIMIT_MAX_RETRIES})")
                self.retry_pending = True
                self.create_task(self._retry_response_after(wait))
            else:
                self.retry_pending = False
        elif evt.response.status == "completed":
            self._rate_limit_retries = 0
            self.retry_pending = False

    async def _handle_evt_audio_delta(self, evt):
        if evt.item_id in COMMENTARY_ITEM_IDS:
            return  # muted preamble, see COMMENTARY_ITEM_IDS
        if self.screening_on_hold:
            return  # call screening hold: the customer must hear nothing (screening.py)
        await super()._handle_evt_audio_delta(evt)

    async def _handle_evt_audio_transcript_delta(self, evt):
        if getattr(evt, "item_id", None) in COMMENTARY_ITEM_IDS:
            return
        if self.screening_on_hold:
            return
        await super()._handle_evt_audio_transcript_delta(evt)

    async def _maybe_handle_evt_retrieve_conversation_item_error(self, evt):
        # Pipecat treats every OpenAI error event as fatal and stops reading
        # the socket, which ends the call. One is harmless: after a customer
        # interrupts, pipecat's truncate can ask for slightly more audio than
        # was generated ("Audio content of 14350ms is already shorter than
        # 14870ms", NDR #3408, 2026-09-25 — the call died right after the
        # customer confirmed the address). Swallow that one and carry on.
        err = getattr(evt, "error", None)
        if getattr(err, "code", None) == "invalid_value" and "already shorter than" in (getattr(err, "message", "") or ""):
            logger.warning(f"[realtime] ignoring truncate error: {err.message}")
            return True
        # The stall recovery's commit finds an empty buffer when OpenAI had
        # already taken the audio: harmless, the reply is still requested.
        if getattr(err, "code", None) == "input_audio_buffer_commit_empty":
            logger.warning(f"[stall] commit found an empty buffer: {getattr(err, 'message', '')}")
            return True
        return await super()._maybe_handle_evt_retrieve_conversation_item_error(evt)

    async def _retry_response_after(self, wait: float) -> None:
        await asyncio.sleep(wait)
        if self._websocket and not self._disconnecting:
            await self.send_client_event(ResponseCreateEvent())

    async def push_error(self, error_msg: str, *args, **kwargs):
        low = (error_msg or "").lower()
        if self.fatal_error is None and any(m in low for m in self._FATAL_ERROR_MARKERS):
            self.fatal_error = error_msg[:200]
            logger.error(f"[realtime] fatal OpenAI error, ending the call: {self.fatal_error}")
            if openai_status.is_fatal(error_msg):
                openai_status.mark_blocked(error_msg)  # also sends the Telegram alert once
        return await super().push_error(error_msg, *args, **kwargs)

    async def _receive_task_handler(self):
        # Pipecat's reader simply stops when the socket closes — no log, no
        # hangup — so the customer would sit in silence until the 5-minute
        # pipeline idle timeout. Record it so the dead-air watchdog in
        # run_bot ends the call straight away.
        if self._websocket is not None and not isinstance(self._websocket, _EventClock):
            self._websocket = _EventClock(self._websocket, self)
        try:
            await super()._receive_task_handler()
        except Exception as e:
            logger.warning(f"[realtime] OpenAI event stream failed mid-call: {e!r}")
            raise
        finally:
            if not self._disconnecting:
                ws = self._websocket
                logger.warning(
                    f"[realtime] OpenAI event stream ended mid-call "
                    f"(close_code={getattr(ws, 'close_code', None)} reason={getattr(ws, 'close_reason', None)!r})"
                )
                self.connection_lost = True

    # --- Call screening hold (screening.py) ---
    screening_on_hold = False
    base_instructions = ""  # this call's system instruction, set by build_llm

    # --- Short acknowledgements while Simran speaks (added 2026-09-27) ---
    # On #3490 the customer's "अच्छा", "पकड़ा" and "हाँ" while Simran was
    # talking cut her off four times in 25s. Each cut started a whole new
    # reply, and every reply re-sends the ~6k-token conversation, so that one
    # call used up the org's 40k tokens/minute and the customer then waited
    # ~12s in silence after confirming. OpenAI no longer creates or cancels
    # replies by itself (create_response / interrupt_response off); this
    # class decides:
    #  - customer speaks while Simran is NOT speaking: cancel any reply still
    #    being generated and start their turn, as before;
    #  - customer speaks WHILE Simran is speaking: she keeps talking. If they
    #    are still talking BARGE_IN_CONFIRM_SECS later it is a real
    #    interruption and she stops; if their speech ended before that it
    #    was a short acknowledgement and is ignored (no new reply). What they
    #    said still goes into the conversation, so the next reply sees it.
    # speech_stopped only arrives after OPENAI_VAD_SILENCE_MS of silence, so
    # with 600ms the window lets speech up to ~0.5s count as an
    # acknowledgement.
    BARGE_IN_CONFIRM_SECS = float(os.getenv("BARGE_IN_CONFIRM_MS", "1100")) / 1000
    speaking_tracker: "BotSpeakingTracker | None" = None  # set by run_bot
    _barge_in_pending = False
    _barge_in_task = None

    def _turn_detection_update(self) -> dict:
        if TURN_DETECTION_MODE == "server":
            td = {"type": "server_vad", "threshold": SERVER_VAD_THRESHOLD, "prefix_padding_ms": 300,
                  "silence_duration_ms": SERVER_VAD_SILENCE_MS}
        else:
            td = {"type": "semantic_vad", "eagerness": SEMANTIC_EAGERNESS}
        td["create_response"] = False
        td["interrupt_response"] = False
        return {"type": "session.update", "session": {"type": "realtime", "audio": {"input": {"turn_detection": td}}}}

    async def _send_session_update(self):
        # Pipecat's session.update carries its own turn_detection (with
        # OpenAI's automatic replies/interruptions on); override it right away.
        await super()._send_session_update()
        await self._ws_send(self._turn_detection_update())

    async def _start_customer_turn(self, evt) -> None:
        # What interrupt_response used to do on OpenAI's side: stop a reply
        # that is still being generated. Harmless when none is active
        # (pipecat logs "response_cancel_not_active" at debug level).
        await self.send_client_event(realtime_events.ResponseCancelEvent())
        await super()._handle_evt_speech_started(evt)

    async def _handle_evt_speech_started(self, evt):
        self.customer_speaking = True
        tracker = self.speaking_tracker
        if self.screening_on_hold or not (tracker and tracker.speaking):
            await self._start_customer_turn(evt)
            return
        self._barge_in_pending = True
        self._barge_in_task = self.create_task(self._confirm_barge_in(evt))

    async def _confirm_barge_in(self, evt) -> None:
        await asyncio.sleep(self.BARGE_IN_CONFIRM_SECS)
        if not self._barge_in_pending:
            return
        self._barge_in_pending = False
        logger.info(f"[barge-in] customer still talking after {self.BARGE_IN_CONFIRM_SECS:.1f}s — Simran stops")
        await self._start_customer_turn(evt)

    async def _handle_evt_speech_stopped(self, evt):
        self.customer_speaking = False
        if self._barge_in_pending:
            self._barge_in_pending = False
            if self._barge_in_task:
                await self.cancel_task(self._barge_in_task)
            logger.info("[barge-in] short acknowledgement while Simran was speaking — ignored, she carries on")
            return
        await super()._handle_evt_speech_stopped(evt)
        if self.screening_on_hold:
            return
        if self._tool_output_pending():
            # Duplicate reply fix (2026-09-28, #3594): the customer said "Yes",
            # the model called confirm_order, and the customer spoke again
            # ("हाँ कंफर्म करती") before the tool result went back. This reply
            # and the post-tool reply both said the confirmation line, back to
            # back (21s). The post-tool reply comes anyway and sees these words.
            logger.info("[reply] customer spoke while a tool result is pending — the post-tool reply answers it")
            return
        await self.send_client_event(ResponseCreateEvent())

    # call_id -> time its function call finished, until its output is sent
    # back. While one is pending, a reply is already on its way. Entries count
    # for TOOL_PENDING_MAX_SECS only, so a result that never gets sent (e.g. a
    # call cancelled by an interruption) can't leave Simran silent.
    TOOL_PENDING_MAX_SECS = 6.0
    _tool_outputs_pending: dict = {}

    def _tool_output_pending(self) -> bool:
        now = time.monotonic()
        return any(now - t < self.TOOL_PENDING_MAX_SECS for t in self._tool_outputs_pending.values())

    async def _send_tool_result(self, tool_call_id: str, result: str | None):
        self._tool_outputs_pending = {k: v for k, v in self._tool_outputs_pending.items() if k != tool_call_id}
        await super()._send_tool_result(tool_call_id, result)

    async def screening_hold(self) -> None:
        """Mute Simran: no replies, cancel the one in progress, and drop any
        audio or tool call until screening_release()."""
        self.screening_on_hold = True
        await self.send_client_event(realtime_events.ResponseCancelEvent())

    async def screening_release(self, note: str) -> None:
        """Speak one reply guided by `note` and turn replies back on."""
        self.screening_on_hold = False
        await self.send_client_event(realtime_events.ResponseCreateEvent(
            response=realtime_events.ResponseProperties(instructions=self.base_instructions + note),
        ))

    async def _handle_evt_function_call_arguments_done(self, evt):
        if self.screening_on_hold:
            logger.info(f"[screening] dropped tool call during hold: {getattr(evt, 'name', '?')}")
            return
        if getattr(evt, "call_id", None):
            self._tool_outputs_pending = {**self._tool_outputs_pending, evt.call_id: time.monotonic()}
        await super()._handle_evt_function_call_arguments_done(evt)

    async def close_unused(self) -> None:
        """Close a prewarmed socket that no call ever adopted."""
        if self._websocket and not self._receive_task:
            await self._websocket.close()
            self._websocket = None

    async def _connect(self):
        if self._prewarmed and self._websocket and not self._receive_task:
            # Adopt the ready socket: start pipecat's normal event reader and
            # mark the session configured, since session.updated already came.
            self._receive_task = self.create_task(self._receive_task_handler())
            self._api_session_ready = True
            logger.info("[prewarm] adopted pre-connected OpenAI Realtime session")
            return
        await super()._connect()


# Turn detection. "semantic" (default since 2026-09-24): OpenAI's semantic VAD
# decides the customer has finished by what they said, not just by a pause,
# and with eagerness "low" waits them out — on NDR call #3225 (Jharkhand,
# noisy line) plain server VAD kept treating noise / half-sentences as a
# finished turn and cutting the agent off mid-reply ("Acha, samajh gay…",
# "main aapke liye a…"). OPENAI_TURN_DETECTION=server restores the previous
# server VAD (threshold 0.6) without a code change.
# Back to "server" (plain silence detection) on 2026-09-25, now with a fixed
# silence window: on live call e701edc1 (#3413) semantic VAD even at
# eagerness "high" waited 1.4-2.6s after the customer stopped before ending
# their turn (2.7-5.0s total silence per answer with the ~1.2s model reply).
# A fixed 600ms silence is predictable. Near-field noise reduction (added
# with semantic VAD for the #3225 noisy line) stays on, which also helps
# server VAD ignore line noise. OPENAI_TURN_DETECTION=semantic rolls back.
TURN_DETECTION_MODE = os.getenv("OPENAI_TURN_DETECTION", "server")
SERVER_VAD_SILENCE_MS = int(os.getenv("OPENAI_VAD_SILENCE_MS", "600"))
# 0.6 -> 0.7 on 2026-09-27: line noise and faint background voices counted as
# the customer speaking and cut Simran off (#3490). A real voice on a phone
# handset is well above 0.7. Override with OPENAI_VAD_THRESHOLD.
SERVER_VAD_THRESHOLD = float(os.getenv("OPENAI_VAD_THRESHOLD", "0.7"))
# Eagerness "low" -> "medium" on 2026-09-25: measured on live test call
# 5a1c5e5f (#3413) against the recording, "low" waited 1.5-4.6s after the
# customer had actually stopped talking before ending their turn (plus ~1s
# model reply time = 2.3-5.5s of silence per answer — the owner noticed).
# "medium" is OpenAI's default (shorter max wait); "low" can be restored
# with OPENAI_SEMANTIC_EAGERNESS=low if noisy lines start cutting people off
# again (the #3225 problem that semantic VAD was brought in for).
# "medium" -> "high" the same day: the next test call (c1b001ca) still had
# 1.2-1.3s of VAD wait on normal replies and 6.9s after a trailing
# "थोड़ा थोड़ा…" (semantic VAD treats a trailing phrase as unfinished and
# waits out its timeout). "high" has the shortest maximum wait; if a
# customer who pauses mid-sentence gets cut off, she stops as soon as they
# keep talking (barge-in), which is the cheaper failure.
SEMANTIC_EAGERNESS = os.getenv("OPENAI_SEMANTIC_EAGERNESS", "high")


def _turn_detection():
    if TURN_DETECTION_MODE == "server":
        return TurnDetection(threshold=SERVER_VAD_THRESHOLD, prefix_padding_ms=300, silence_duration_ms=SERVER_VAD_SILENCE_MS)
    return SemanticTurnDetection(eagerness=SEMANTIC_EAGERNESS)


def build_llm(order: dict) -> "PrewarmableRealtimeLLMService":
    """Builds this call's realtime LLM service. Split out of run_bot so
    server.py can build it and pre-connect it while the phone is still
    ringing (see PrewarmableRealtimeLLMService)."""
    # "mode": "ndr" = re-delivery call for a failed delivery (ndr.py);
    # anything else = the COD order-confirmation call.
    if order.get("mode") == "ndr":
        system_instruction = build_ndr_instruction(order)
    else:
        system_instruction = build_system_instruction(order)
    llm = PrewarmableRealtimeLLMService(
        api_key=os.environ["OPENAI_API_KEY"],
        # Starts with audio INPUT paused (output/greeting audio is unaffected
        # — this only withholds what WE send TO OpenAI) — see the unpause
        # _unpause_audio_input_after_greeting for why.
        start_audio_paused=True,
        settings=OpenAIRealtimeLLMService.Settings(
            model=REALTIME_MODEL,
            system_instruction=system_instruction,
            session_properties=SessionProperties(
                reasoning=Reasoning(effort=REALTIME_REASONING),
                audio=AudioConfiguration(
                    output=AudioOutput(voice=REALTIME_VOICE, speed=REALTIME_SPEED),
                    # Default threshold (0.5) let a spurious near-instant
                    # "user started speaking" fire ~86ms after the greeting's
                    # response was created (seen twice in log history, both
                    # right at call start — likely a Plivo media-stream-start
                    # click/room-tone artifact, not real speech: too fast for
                    # a human to have reacted). That killed the first response
                    # attempt, forcing a silent retry before the real greeting
                    # played (still landed at the normal ~1s floor, but added
                    # a "Conversation already has an active response in
                    # progress" warning + an empty logged turn). Raised to
                    # 0.6 to require a stronger signal before treating audio
                    # as real user speech — still well within a normal
                    # barge-in's actual VAD confidence, so real interruptions
                    # are unaffected.
                    input=AudioInput(
                        turn_detection=_turn_detection(),
                        # OpenAI-side noise reduction on the customer's audio
                        # before VAD/model see it — phone handset = near_field.
                        # Added 2026-09-24 with semantic VAD (see
                        # _turn_detection) after call #3225's replies kept
                        # being cut off by line noise.
                        noise_reduction=InputAudioNoiseReduction(type="near_field"),
                        # Customer-side STT, off by default on OpenAI Realtime
                        # (only assistant speech is transcribed for free, via
                        # the model's own output text). Needed for two-sided
                        # transcripts — logged in on_user_turn_message_added
                        # below. gpt-4o-transcribe over whisper-1: better
                        # Hindi/Hinglish accuracy for this call's language mix.
                        # Steered by a prompt, not a language lock. The old
                        # language="hi" (added after call 0a3252fd transcribed
                        # background noise as Korean/Russian) forced every
                        # language into Hindi: on 2026-09-24 the customer's
                        # English came out transliterated ("इनोवो होल्ड ऑर्डर
                        # फॉर नाउ") or even translated, so the logs could not
                        # show which language was actually spoken. This
                        # transcript is for logs only; the model replies from
                        # the audio itself.
                        transcription=InputAudioTranscription(
                            model="gpt-4o-transcribe",
                            prompt=(
                                "Phone call with an Indian customer about a jewelry order. The customer "
                                "may speak Hindi, English, Hinglish, or another Indian language such as "
                                "Punjabi, Tamil, Telugu, Malayalam, Kannada, Bengali, Marathi or Gujarati, "
                                "and may switch between them. Transcribe exactly what is said in the "
                                "language spoken; do not translate."
                            ),
                        ),
                    ),
                ),
            ),
        ),
    )
    llm.base_instructions = system_instruction
    return llm



async def run_bot(
    transport: BaseTransport,
    handle_sigint: bool,
    order: dict,
    call_uuid: str | None,
    llm: "PrewarmableRealtimeLLMService | None" = None,
    result: dict | None = None,
):
    # Filled in as the call runs and read by server.py once it ends, to
    # report the outcome to the dashboard. {} when the caller doesn't care.
    if result is None:
        result = {}
    transcript: list[dict] = result.setdefault("transcript", [])
    logger.info(f"Order context for this call: {order}")
    if llm is None:
        llm = build_llm(order)

    order_lookup = make_order_lookup_tool(order.get("order_id") or "", order.get("customer_phone"))
    worker_holder: dict = {}  # filled in once `worker` exists below — end_call/the watchdog are registered before that, but only ever run live, well after
    end_call_state = EndCallState()
    if order.get("mode") == "ndr":
        end_call = make_ndr_end_call_tool(end_call_state)
        context = LLMContext(tools=[order_lookup, end_call])
    else:
        end_call = make_end_call_tool(end_call_state)
        confirm_order = make_confirm_order_tool(end_call_state)
        context = LLMContext(tools=[order_lookup, product_search, confirm_order, end_call])
    # ExternalUserTurnStrategies (turn-taking driven by OpenAI Realtime's own
    # server-side VAD, not local audio analysis) is what "realtime_service_mode"
    # auto-mutates the DEFAULT strategies into anyway once it detects
    # OpenAIRealtimeLLMService — but the default construction path instantiates
    # a LocalSmartTurnAnalyzerV3 (loads an ONNX model from disk) BEFORE that
    # mutation happens, wasting ~100ms per call on a model that's immediately
    # thrown away unused. Passing it explicitly skips that dead work entirely —
    # confirmed via pipecat's own source (turns/user_turn_strategies.py) that
    # this produces the IDENTICAL end state, not just "close enough". One of
    # three fixes for the ~5s pre-greeting delay reported 2026-09-22 (see
    # README's Gotchas for the other two, which are OpenAI/Plivo-side and not
    # fixable from here).
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies()),
    )

    screening = ScreeningController(llm)
    speaking_tracker = BotSpeakingTracker()
    llm.speaking_tracker = speaking_tracker  # short-acknowledgement handling, see PrewarmableRealtimeLLMService
    customer_audio = CustomerAudioRecorder()
    pipeline = Pipeline(
        [
            transport.input(),  # Websocket input from Plivo
            customer_audio,  # copy of the customer's audio for the post-call transcript
            user_aggregator,
            llm,  # OpenAI Realtime — STT + LLM + TTS in one, server-side VAD
            transport.output(),  # Websocket output to Plivo
            speaking_tracker,
            assistant_aggregator,
        ]
    )

    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(
            enable_metrics=True,
            enable_usage_metrics=True,
        ),
    )
    worker_holder["worker"] = worker

    runner = WorkerRunner(handle_sigint=handle_sigint)
    await runner.add_workers(worker)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info(f"Plivo call connected — model={REALTIME_MODEL} voice={REALTIME_VOICE} order={order.get('order_id')}")
        # Outbound call: WE called THEM, so Simran must speak first — the
        # customer shouldn't have to say anything before hearing a greeting.
        # LLMRunFrame with no prior user message triggers a response purely
        # from the system instruction's "OPENING" section above.
        await worker.queue_frames([LLMRunFrame()])
        asyncio.create_task(_unpause_audio_input_after_greeting(llm, speaking_tracker))

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("Plivo call ended")
        # Stops the dead-air / end_call watchdog loops too — real call
        # db5c4693 (#3459, customer hung up during the greeting): the
        # pipeline ended in 2s but the dead-air watchdog kept running and
        # fired a pointless hangup 60s later.
        end_call_state.ended = True
        await runner.cancel()

    @user_aggregator.event_handler("on_user_turn_message_added")
    async def on_user_turn_message_added(aggregator, message):
        # In realtime mode `content` here is always populated (unlike
        # on_user_turn_stopped's, which is None in this mode) — see
        # UserTurnMessageAddedMessage's own docstring. Requires
        # AudioInput.transcription to be set above; without it this fires
        # with empty content since there's no STT running on the input side.
        speaking_tracker.touch()
        speaking_tracker.customer_at = time.monotonic()
        logger.info(f"user: {message.content}")
        end_call_state.customer_text = message.content or ""
        end_call_state.customer_text_ready.set()
        if message.content:
            transcript.append({"role": "customer", "text": message.content})
        await screening.on_customer_text(message.content or "")

    @assistant_aggregator.event_handler("on_assistant_turn_stopped")
    async def on_assistant_turn_stopped(aggregator, message):
        if end_call_state.ended:
            # Framework-forced auto-continuation turn (see END_CALL_GOODBYE_
            # BUFFER_SECS comment above — any tool result unconditionally
            # triggers a new response) landing AFTER we already hung up.
            # Harmless (never audible — call is already gone) but noisy/
            # confusing in logs, e.g. a stray "Bilkul," with no context.
            # Real evidence (call f96864eb..., #3413): this fires ~1-2s after
            # real Plivo termination.
            logger.info(f"[end_call] post-hangup stray turn ignored: {message.content!r}")
            return
        if not message.content:
            # Empty-content turn: seen twice across this app's log history
            # (both times right at call start, ~86ms after response creation)
            # — caused by a spurious near-instant false "user started
            # speaking" VAD event killing the very first response attempt
            # before it produces any text/audio, forcing an implicit retry
            # that DOES produce the real greeting ~0.6-0.7s later. Not a
            # delay by itself (the real greeting still starts at the normal
            # ~1s floor) but pollutes the transcript log with a blank line.
            logger.info("[bot] empty-content turn ignored (likely spurious VAD interruption at call start, see README)")
            return
        if screening.on_hold:
            # A reply generated before or during the call-screening hold. Its
            # audio was dropped, so nobody heard it; it must not count as a
            # goodbye either (#3285, 2026-09-26: a muted "…dhanyavaad, aapka
            # din shubh ho" tripped the warm-goodbye hang-up while on hold).
            logger.info(f"[screening] muted turn ignored: {message.content!r}")
            return
        logger.info(f"assistant: {message.content}")
        transcript.append({"role": "agent", "text": message.content})
        if not end_call_state.ending and is_warm_goodbye(message.content):
            logger.info("[end_call] warm goodbye spoken without end_call — hanging up anyway")
            end_call_state.ending = True
        if end_call_state.ending and not end_call_state.ended and not contains_goodbye(message.content):
            logger.info("[end_call] turn after end_call has no goodbye yet — waiting for the rest before hanging up")
            return
        if end_call_state.ending and not end_call_state.ended:
            # This turn just finished speaking (confirmed live: this event
            # fires right after "Bot stopped speaking", i.e. once the turn's
            # audio has genuinely finished) — if it's the goodbye turn that
            # called end_call, hang up now, with a short extra buffer.
            await asyncio.sleep(END_CALL_GOODBYE_BUFFER_SECS)
            await _finish_call(worker_holder.get("worker"), call_uuid, end_call_state)

    asyncio.create_task(_end_call_fallback_watchdog(worker_holder, call_uuid, end_call_state, speaking_tracker, llm))
    asyncio.create_task(_dead_air_watchdog(worker_holder, call_uuid, end_call_state, speaking_tracker, llm))
    asyncio.create_task(_vad_stall_watchdog(end_call_state, speaking_tracker, llm, customer_audio))
    asyncio.create_task(_silence_watchdog(worker_holder, call_uuid, end_call_state, speaking_tracker, llm, customer_audio))

    # A customer turn starting or stopping is activity too — but a turn that
    # starts and never stops (the 70aa4625 case) must still time out, so
    # only these edges count, not "a turn is in progress".
    @user_aggregator.event_handler("on_user_turn_started")
    async def on_user_turn_started(aggregator, strategy):
        speaking_tracker.user_spoke = True
        speaking_tracker.touch()
        speaking_tracker.customer_at = time.monotonic()

    @user_aggregator.event_handler("on_user_turn_stopped")
    async def on_user_turn_stopped(aggregator, strategy, message):
        speaking_tracker.touch()
        speaking_tracker.customer_at = time.monotonic()
        end_call_state.customer_text_ready.clear()  # this turn's transcript is on its way
        await screening.on_speech_stopped()

    try:
        await runner.run()
    finally:
        result["outcome"] = end_call_state.outcome or ("confirmed" if end_call_state.confirmed else None)
        result["summary"] = end_call_state.summary or end_call_state.confirmed_summary
        result["details"] = end_call_state.details
        result["note"] = end_call_state.note
        if customer_audio.audio and customer_audio.sample_rate:
            result["customer_audio"] = (bytes(customer_audio.audio), customer_audio.sample_rate)


async def bot(
    runner_args: RunnerArguments,
    llm: "PrewarmableRealtimeLLMService | None" = None,
    result: dict | None = None,
):
    """Entry point invoked per-call by server.py's /ws endpoint. `llm` is the
    service server.py pre-connected during the ring, if that succeeded."""
    transport_params = {
        "plivo": lambda: FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
        ),
    }

    # create_transport auto-detects Plivo from the WebSocket's first message
    # and builds a PlivoFrameSerializer (mulaw 8kHz <-> PCM conversion handled
    # internally — see pipecat.serializers.plivo.PlivoFrameSerializer), using
    # PLIVO_AUTH_ID/PLIVO_AUTH_TOKEN for auto-hangup on call end.
    transport = await create_transport(runner_args, transport_params)

    # Per-call order data — passed through from /start via server.py's
    # answer_url/ws query params (see server.py's body_data plumbing), same
    # "hand the model real variables at call-start instead of hoping a
    # mid-call tool call gets it right" fix that solved the Sarvam agent's
    # own wrong-price-spoken incident (CLAUDE.md). Empty dict (all defaults)
    # if /start was hit without order data — keeps this bot smoke-testable
    # without a real order.
    order = runner_args.body or {}

    # create_transport (via parse_telephony_websocket internally) sets
    # runner_args.call_data for telephony connections — call_data.call_id is
    # Plivo's real call_uuid for THIS specific call, needed for end_call's
    # backup hangup path (see hangup_plivo_call/make_end_call_tool above).
    call_uuid = runner_args.call_data.call_id if runner_args.call_data else None

    await run_bot(transport, runner_args.handle_sigint, order, call_uuid, llm, result)
