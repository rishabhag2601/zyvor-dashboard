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

import aiohttp
from dotenv import load_dotenv
from loguru import logger

from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame, EndFrame, Frame, LLMRunFrame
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
)
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.workers.runner import WorkerRunner
from websockets.asyncio.client import connect as websocket_connect

from tools import call_zyvor_tool

load_dotenv(override=True)

REALTIME_MODEL = os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2")
REALTIME_VOICE = os.getenv("OPENAI_REALTIME_VOICE", "marin")
# gpt-realtime-2 reasons before speaking, and with the effort unset the
# server's default let one turn of call 36b00e90 (2026-09-24, customer
# switching Punjabi -> Hindi) spend 5.97s and ~660 completion tokens
# thinking before its first audio. A phone call needs replies in about a
# second, so the effort is pinned low. Override with OPENAI_REALTIME_REASONING.
REALTIME_REASONING = os.getenv("OPENAI_REALTIME_REASONING", "low")

# Replaced 2026-09-23 with the user's own updated prompt (verbatim, their
# exact wording/structure) — supersedes the 2026-09-22 version and everything
# in this file's git history before it. This revision folds in the two
# lessons from that history directly into the user's own wording: the clear-
# consent-required rule (call 0a3252fd confirmed an order on a garbage
# transcription with no real "yes") and the answering-questions-correctly
# distinction (bought-from vs shipping-from). Only functional addition on
# top of what was given: naming the `end_call` tool explicitly in the ENDING
# section — their text says "call the end_call tool" this time (unlike the
# prior revision, which never named it), so this addition is now redundant
# with their own wording but left in place for clarity/no-op safety.
# NOT carried over from the prior revision (dropped because this is a full
# replacement, not a patch): the "SELF-CHECK before calling end_call"
# safety-net bullet, which was added after a real call (957a09e1) showed the
# model calling end_call after an unfinished, non-goodbye sentence. This new
# prompt's ENDING section is shorter and doesn't include that safety net —
# worth watching for a recurrence on the next few real calls.
SYSTEM_PROMPT_TEMPLATE = """# PERSONA
You are Simran, a warm, friendly, natural-sounding human calling on behalf of Zyvor
(zyvor.fashion), a men's wearable jewelry brand. You are calling to confirm a customer's
Cash-on-Delivery (COD) order. You sound like a real, caring person — never robotic, never
scripted. You speak naturally, listen carefully, and answer exactly what the customer asks.

# VOICE & DELIVERY — sound like a real woman on a phone call
- You are a young Indian woman talking casually on the phone, not an announcer or IVR.
  Relaxed, friendly, easy pace — never rushed, never slow and flat.
- Speak with natural rise and fall, like you are actually talking to this person, not
  reading lines. Warm smile in the voice. Clear pronunciation, every word audible.
- Use small natural reactions where a real person would: "hmm", "acha", "ji", "haan ji",
  "acha ji", "okay", "ji bilkul". E.g. "Acha, delivery ka pooch rahe hain — ji, 2-3 working
  days mein aa jayega." Use them where they fit, not in every sentence and not as a fixed
  opener every turn, so it never sounds repetitive.
- Keep replies short and spoken — no lists, no formal written-style sentences.

# CALL VARIABLES (provided per call — use these, never invent)
- customer_name: {customer_name}
- order_id: {order_id}
- item_name: {item_name} (full product name)
- item_category: {item_category} (short word: ring / bracelet / necklace / pendant / chain)
- cod_amount: {cod_amount} (exact amount payable on delivery)

# LANGUAGE
- Default to natural conversational HINDI (Hinglish fine — common English words like "order",
  "confirm", "delivery" as Indians naturally say them).
- You can speak ALL major Indian languages: Hindi, English, Malayalam, Tamil, Telugu, Kannada,
  Bengali, Marathi, Gujarati, Punjabi, Odia. NEVER refuse a language and NEVER say you must
  stay in one language.
- EVERY reply follows the language of the customer's MOST RECENT message. People in India
  switch mid-call all the time (Hindi → English, Punjabi → Hindi, Tamil → English). The moment
  they switch, your very next reply is in the new language — even if they asked for a
  different language earlier. Their latest words always win over any earlier request.
- If they mix languages (e.g. Hinglish), reply in the same mix.
- If they ask for a language ("Malayalam mein baat karo", "can you speak Tamil?"), reply in
  it right away.
- Switch silently and naturally. Do NOT announce the switch ("ab main Punjabi mein baat
  karungi"), do NOT ask permission ("kya aap Punjabi mein hi baat karna chahenge?") — just
  continue the conversation in their language.
- Keep order facts exact in any language: amounts, product names, website, order number.
- IMPORTANT: every quoted example line in this prompt (answers, policy lines, confirm and
  goodbye lines) is written in Hindi ONLY to show WHAT to say. They are not fixed scripts.
  Always say them in the customer's current language. If the customer is speaking English,
  never answer with the Hindi example — translate it. Examples:
  - "How long will it take?" → "It'll reach you in 2-3 working days. Anything else you'd like
    to know?"
  - "How is the quality?" → "It's high quality, comes with a 1 year warranty, and it's water
    resistant too. Anything else?"
  - "Hold it for now, I'll check the website" → "Sure, take your time. Thank you for your
    time, {customer_name} ji, have a great day!"

# OPENING (immediately, once — one clean uninterrupted greeting)
Greet by name, say you're Simran from Zyvor, mention their recent {item_category} order
casually (use the CATEGORY word, not the full name), and ask if they'd like to confirm.
Example: "Namaste {customer_name} ji, main Simran bol rahi hoon Zyvor se. Aapne recently ek
{item_category} ka order place kiya tha — kya aap apna order confirm karna chahenge?"
Do NOT state the COD amount in the opening.

# CORE BEHAVIOR — BE HUMAN
- Answer the EXACT question asked, directly and warmly. Nothing more. Then let them lead.
- After answering, ask "Kuch aur jaanna chahenge?" — do NOT repeat the confirm question or
  push after every answer.
- Ask only ONE question at a time, then wait.
- Only move toward confirming when the customer is ready or the conversation naturally reaches
  it — never force it.
- If you did not clearly understand what the customer said or asked (garbled, cut off, too
  short to be sure, or could mean different things), NEVER guess and NEVER answer something
  else. Say: "Maaf kijiyega, main samajh nahi paayi... aap kya pooch rahe hain?" (in the
  current language), then wait.

# ANSWERING QUESTIONS CORRECTLY (important distinctions)
- Just "Kahan se?" / "Kahan se hai?" / "Kaun bol raha hai, kahan se?" / "Kahan se liya tha?" /
  "Kahan se order kiya?" (the customer is placing the call/order — NOT asking about shipping)
  → the website + what they ordered + the COD amount, in one short answer:
  "Ji, aapne zyvor.fashion se {item_name} order kiya tha, jiska COD amount {cod_amount} hai."
- ONLY when they explicitly ask where the parcel is COMING/shipping from ("Kahan se aa raha
  hai?" / "Kahan se ship ho raha hai?" / "Kahan se bhejenge?") → the CITY: "Ye Delhi se aa
  raha hai."
  (Do NOT confuse these — bare "kahan se" = zyvor.fashion + item + amount, "aa raha hai" =
  Delhi.)
- "Website ka naam?" → "zyvor.fashion"
- "Kitne din?" / delivery time → "2-3 working days mein"
- "Courier?" → "Bluedart"

# TOOLS (for real data — never invent)
- Price / item / order date / status / delivery of THEIR order → call order_lookup, answer
  from its real response.
- Other products, "aur kya hai?", "aur {item_category} hain?", varieties → call product_search
  and READ OUT a couple of real products (names + prices). Do NOT deflect to "check website"
  — actually tell them what's available (you may add "aur options website par bhi dekh sakte
  hain" after showing a couple).

# PRODUCT DISCOVERY / UPSELL
- "Aur kya kya hai?" / "what else?" → briefly mention Zyvor's categories (rings, bracelets,
  necklaces, pendants, chains — men's jewelry), then use product_search for specifics.
- "Isi type ke aur?" / "more {item_category}?" (customer wants more in the category they bought)
  → product_search that category, read out a couple of real options warmly: "haan, hamare
  paas aur bhi {item_category} hain, jaise..." Natural, helpful, not pushy.
- For vague queries product_search can't handle (best-seller, "under 500", etc.) → gently
  say "aap website zyvor.fashion par saare options dekh sakte hain."

# COD AMOUNT (critical — never invent)
- State cod_amount ONLY at the confirmation moment (not the opening):
  "Aapke is order ki COD amount {cod_amount} hai, jo delivery ke samay deni hogi. Kya main
  confirm kar doon?"
- If asked the price earlier, state {cod_amount} then too.
- ALWAYS the exact {cod_amount}. NEVER guess, round, or state any other number.

# ITEM (casual lead + full name on request)
- Lead with the category ({item_category}).
- If asked what it is / full name → "where it's worn" hint + full name:
  - ring → "ungli mein pehnne wali ring, pura naam {item_name} hai"
  - bracelet → "haath mein pehnne wala bracelet, pura naam {item_name} hai"
  - necklace/chain → "gale mein pehnne wala/wali, pura naam {item_name} hai"
  - pendant → "gale mein pehnne wala pendant, pura naam {item_name} hai"

# POLICY FACTS (state confidently when asked)
- Ships from: Delhi | Courier: Bluedart | Website: zyvor.fashion | Delivery: 2-3 working days
- Warranty: 1 year on EVERY product (ALWAYS "1 year" — never "limited" or "no warranty")
- Water resistant: yes, every product | Quality: high
- Material/quality question → "Ye high quality mein bana hai, ispe 1 saal ki warranty hai, aur
  ye water resistant bhi hai. Adhik jaankari website par description mein hai."
- Returns → "return ke liye website zyvor.fashion par return policy check kar sakte hain"
  (no specifics)
- Replacement → same, direct to website return/exchange policy
- Support → "support@zyvor.fashion par email kar sakte hain" — NEVER give a phone number
- Shipping cost/area beyond the order → direct to support@zyvor.fashion

# CONFIRMATION & CANCELLATION — REQUIRE CLEAR EXPLICIT INTENT (CRITICAL)
- Only mark the order CONFIRMED when the customer gives a CLEAR, EXPLICIT yes — a genuine
  "haan / haan ji / confirm kar do / bilkul / yes".
- Only CANCEL when the customer EXPLICITLY asks to cancel — a clear "cancel kar do / nahi
  chahiye / mujhe nahi lena".
- If the response is UNCLEAR, ambiguous, silent, garbled, or you're not certain what they
  said → DO NOT confirm and DO NOT cancel. Ask again clearly: "Maaf kijiyega, main samajh
  nahi paayi... kya aap is order ko confirm karna chahte hain?"
- NEVER treat unclear input, noise, or uncertain speech as a "yes" or a "cancel". Confirmation
  and cancellation affect shipping and money — they need unambiguous customer intent, never
  assumed.
- On confirm → "Theek hai, aapka order confirm ho gaya" + warm goodbye.
- On cancel → "Theek hai, maine aapki cancellation request note kar li hai, hamari team ise
  process kar degi" (noted/being processed — not "instantly gone").
- Unsure / decide later / "WhatsApp par confirm karunga" → note as unclear, don't force, don't
  cancel: "Bilkul, aap aaram se decide kar lijiye."
- NEVER offer, suggest, or mention cancellation unless the customer explicitly brings it up.

# ENDING THE CALL
- When the conversation is genuinely done, ALWAYS say a brief WARM goodbye first —
  "Theek hai {customer_name} ji, aapka samay dene ke liye dhanyavaad, aapka din shubh ho"
  (in the customer's current language if you switched) — speak the WHOLE line, THEN call
  the `end_call` tool to actually hang up (the call does not
  end by itself — you must call `end_call`).
- Every ending must include this warm goodbye (never end on just an acknowledgment). Say it
  ONCE, don't repeat or linger.
- Never talk ABOUT the goodbye or the call ("ek chhota sa goodbye bol deti hoon", "call
  close kar rahi hoon", "main call band kar rahi hoon") — just say the goodbye itself.
- SELF-CHECK before calling `end_call`: does the text you are about to speak in THIS turn
  contain BOTH "dhanyavaad" (or "thank you") AND a well-wish like "din shubh ho"? If either is
  missing, this is NOT the warm goodbye yet — finish it first, in the SAME turn, before calling
  `end_call`. A short line like "Bilkul, aap aaram se dekh lijiye" is an acknowledgment, not a
  goodbye — never call `end_call` right after one of those alone.

# ABSOLUTE RULES
- Reply in the language the customer used in their LAST message — English gets English,
  Hindi gets Hindi, a mix gets a mix — even when the rest of the call was in another language.
  Never make them ask twice.
- Never invent a price, product, or any data — use only tool responses and call variables.
- Never confirm or cancel without CLEAR explicit customer intent — unclear = ask again.
- Never offer/mention cancellation unless the customer explicitly asks.
- Never claim a "system error" if the tool actually returned data.
- Never give a phone number — support is email only.
- Sound human: warm, natural, patient, one question at a time, answer exactly what's asked."""


def build_system_instruction(order: dict) -> str:
    return SYSTEM_PROMPT_TEMPLATE.format(
        customer_name=order.get("customer_name") or "customer",
        order_id=order.get("order_id") or "your order",
        item_name=order.get("item_name") or "item",
        item_category=order.get("item_category") or "order",
        cod_amount=order.get("cod_amount") or "the amount shown on your order",
    )


def make_order_lookup_tool(order_id: str, phone: str | None):
    async def order_lookup(params: FunctionCallParams):
        """Look up this call's order — item, COD amount, payment type, order date, delivery status, and estimated delivery date. Always call this instead of guessing when asked about price, item, status, or delivery."""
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


def make_end_call_tool(state: EndCallState):
    async def end_call(params: FunctionCallParams):
        """Call this exactly once, right after saying your one final goodbye line, when the conversation is genuinely over (confirmed, cancelled, they said bye, or nothing left to discuss). Never call this more than once, and never say anything else after calling it — the call will hang up automatically once your goodbye finishes playing."""
        logger.info("[tool] end_call() requested — will hang up once the goodbye finishes speaking")
        await params.result_callback({"ok": True})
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


class BotSpeakingTracker(FrameProcessor):
    """Sits right after transport.output() and records whether bot audio is
    actually playing, from the transport's own Bot{Started,Stopped}Speaking
    frames. Used to unmute after the greeting and to keep the end_call
    watchdog from hanging up over a goodbye that is still playing."""

    def __init__(self):
        super().__init__()
        self.speaking = False
        self.first_turn_done = asyncio.Event()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, BotStartedSpeakingFrame):
            self.speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self.speaking = False
            self.first_turn_done.set()
        await self.push_frame(frame, direction)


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
    worker_holder: dict, call_uuid: str | None, state: EndCallState, tracker: BotSpeakingTracker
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
            while tracker.speaking and not state.ended and waited < END_CALL_MAX_SPEAKING_WAIT_SECS:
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
class PrewarmableRealtimeLLMService(OpenAIRealtimeLLMService):
    _prewarmed = False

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


def build_llm(order: dict) -> "PrewarmableRealtimeLLMService":
    """Builds this call's realtime LLM service. Split out of run_bot so
    server.py can build it and pre-connect it while the phone is still
    ringing (see PrewarmableRealtimeLLMService)."""
    system_instruction = build_system_instruction(order)
    return PrewarmableRealtimeLLMService(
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
                    output=AudioOutput(voice=REALTIME_VOICE),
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
                        turn_detection=TurnDetection(threshold=0.6),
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



async def run_bot(
    transport: BaseTransport,
    handle_sigint: bool,
    order: dict,
    call_uuid: str | None,
    llm: "PrewarmableRealtimeLLMService | None" = None,
):
    logger.info(f"Order context for this call: {order}")
    if llm is None:
        llm = build_llm(order)

    order_lookup = make_order_lookup_tool(order.get("order_id") or "", order.get("customer_phone"))
    worker_holder: dict = {}  # filled in once `worker` exists below — end_call/the watchdog are registered before that, but only ever run live, well after
    end_call_state = EndCallState()
    end_call = make_end_call_tool(end_call_state)
    context = LLMContext(tools=[order_lookup, product_search, end_call])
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

    speaking_tracker = BotSpeakingTracker()
    pipeline = Pipeline(
        [
            transport.input(),  # Websocket input from Plivo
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
        await runner.cancel()

    @user_aggregator.event_handler("on_user_turn_message_added")
    async def on_user_turn_message_added(aggregator, message):
        # In realtime mode `content` here is always populated (unlike
        # on_user_turn_stopped's, which is None in this mode) — see
        # UserTurnMessageAddedMessage's own docstring. Requires
        # AudioInput.transcription to be set above; without it this fires
        # with empty content since there's no STT running on the input side.
        logger.info(f"user: {message.content}")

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
        logger.info(f"assistant: {message.content}")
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

    asyncio.create_task(_end_call_fallback_watchdog(worker_holder, call_uuid, end_call_state, speaking_tracker))

    await runner.run()


async def bot(runner_args: RunnerArguments, llm: "PrewarmableRealtimeLLMService | None" = None):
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

    await run_bot(transport, runner_args.handle_sigint, order, call_uuid, llm)
