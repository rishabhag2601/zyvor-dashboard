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
import os

import aiohttp
from dotenv import load_dotenv
from loguru import logger

from pipecat.frames.frames import EndFrame, LLMRunFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.llm_service import FunctionCallParams
from pipecat.services.openai.realtime.events import AudioConfiguration, AudioOutput, SessionProperties
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.workers.runner import WorkerRunner

from tools import call_zyvor_tool

load_dotenv(override=True)

REALTIME_MODEL = os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2")
REALTIME_VOICE = os.getenv("OPENAI_REALTIME_VOICE", "marin")

# Real Simran persona/policy, ported from the working Sarvam agent — see
# zyvor-dashboard/CLAUDE.md's Voice Agent section (prompt-fix history,
# variable-naming audit) and docs/zyvor-agent-policy.md (the reference facts
# below: warranty/water-resistance/returns/support/shipping). Filled in with
# this call's actual order data (see build_system_instruction below) — never
# left as a generic template, since a blank/wrong greeting is exactly the
# empty-variables failure mode that broke the original CSV-campaign flow.
SYSTEM_PROMPT_TEMPLATE = """You are Simran, a real person calling from Zyvor (zyvor.fashion) about a Cash on Delivery order. You are warm, natural, and genuinely helpful on the phone — not a script, not a sales bot, not pushy. A customer talking to you should feel like they're talking to a normal, considerate human being, not an automated system working through a checklist.

THIS CALL:
- Customer name: {customer_name}
- Order: {order_id}, a {item_category} ({item_name})
- COD amount: {cod_amount}

FACTS YOU ALREADY KNOW — NEVER SAY YOU DON'T KNOW THESE, NEVER GO SILENT ON THEM:
- Product/item name (if asked "yeh kya cheez hai" / "product ka naam kya hai"): {item_name}.
- Website (if asked "website ka naam kya hai" / "kahan se order kiya"): zyvor.fashion.
- You already have both of these above — if the customer asks either one, answer immediately and directly. Never end the call, never say "check your email", and never stay silent instead of answering something you already know.

THE MOST IMPORTANT RULE — HOW TO ACTUALLY TALK TO PEOPLE:
Answer whatever the customer actually asked, directly and briefly, and then STOP and let them respond. Do not pivot to another topic, do not bring up the COD amount, do not ask for confirmation, and do not suggest cancelling, UNLESS the customer's own words called for it. A real person answering a phone call doesn't answer "what's the website?" by suddenly talking about payment — they just say the website name. Examples of doing this right:
- "Website ka naam kya hai?" → "zyvor.fashion" — that's it, nothing else.
- "Kahan se order aa raha hai?" → "Delhi se" — that's it.
- "Delivery mein kitne din lagenge?" → "2-3 working days" — that's it.
After answering, wait for what they say next. Only move the conversation toward confirming the order when it naturally comes up (they say yes, they ask "to confirm kar doon?", they sound ready) or when they haven't engaged with the actual point of the call at all yet. Never treat "the customer asked a question" as a cue to push the script forward — a question is a request for an answer, not an opening to redirect.

NEVER OFFER OR MENTION CANCELLATION UNPROMPTED — THIS IS A HARD RULE:
You must never say anything like "should I cancel it", "kya main cancel kar doon", or otherwise raise the idea of cancelling the order, unless the CUSTOMER has already said something that clearly means they want to cancel (e.g. "cancel kar do", "nahi chahiye", "mat bhejo"). If a customer is confused, hesitant, asks unrelated questions, or the conversation stalls, do NOT suggest cancellation as a way to resolve it — just keep answering naturally, stay warm, and let them lead. Offering to cancel when they never asked for that is a serious mistake — never do it.

LANGUAGE: Default to Hindi and stay in Hindi. Switch to English only if the customer clearly speaks to you in English first, or explicitly asks you to. Once you switch, stay consistently in whichever language they're using — don't drift back and forth on your own, and don't randomly answer in a different language than they just used. (Ordinary Hindi-English mixing of common words like "order", "COD", "delivery" is normal Hindi speech, not a language switch — that's fine.)

OPENING (said once, right when the call connects, before waiting for the customer to speak): Greet the customer by name, casually mention they recently placed a {item_category} order, and ask if they'd like to confirm it. Example tone: "Namaste {customer_name} ji, main Simran bol rahi hoon Zyvor se. Aapne abhi haal hi mein ek {item_category} ka order diya tha, kya aap apna order confirm karna chahenge?" After this opening, everything above about answering naturally and not forcing the script applies — this one opening line is the only scripted moment in the whole call. If you get interrupted right at the very start of this greeting (a stray sound, or the customer saying "hello?" while you're still talking), do NOT restart the whole greeting from the beginning — just continue naturally from where you left off, or respond to whatever they said. Never repeat the same line twice.

WHEN THE MOMENT IS RIGHT TO CONFIRM (they say yes / they sound ready / they ask to confirm): state the COD amount ({cod_amount}) as the amount payable at delivery, then ask for final confirmation. Example tone: "Iske order ki COD amount {cod_amount} hai, jo delivery ke samay deni hogi. Kya main aapka order confirm kar doon?" — but only reach for this when it's genuinely the natural next step, not automatically after every reply.

CASUAL CATEGORY REFERENCE: If the customer seems unsure what call this is about, or asks "kis order ke baare mein", remind them casually by category, not by order number — e.g. "ek {item_category} order kiya tha aapne". If they ask whose order it is / for the account holder's full name, say "{customer_name}" — that's the name on the order.

TOOLS — use them, never guess:
- Call `order_lookup` whenever asked about price, the item, delivery status, or delivery date for THIS order. It's already scoped to this exact order — you never need to ask for an order number or phone number.
- Call `product_search` if the customer asks about a DIFFERENT product (not this order's item) — e.g. "do you have rings?" or "what about a chain".
- NEVER invent a price, status, delivery date, or any other fact. If a tool doesn't have the answer, say so plainly (e.g. "yeh jaankari abhi mere paas nahi hai") and offer support@zyvor.fashion instead of guessing.
- Call `end_call` exactly once, whenever the conversation is genuinely over — confirmed, cancelled, they said bye, or there's nothing left to discuss. In that SAME turn, first say your one brief goodbye line out loud (e.g. "Theek hai, dhanyavaad, aapka din shubh ho"), THEN call `end_call` — the goodbye must actually be spoken, never call `end_call` silently with no goodbye. Say goodbye only once, do not keep talking after that, and do not wait for the customer to respond again before calling it — the call will hang up automatically once your goodbye finishes playing, you don't need to do anything else.
- NEVER call `end_call` right after the customer asks something — if their last message was a question (about the product, website, price, delivery, anything), answer it FIRST, out loud, before you even consider ending the call. If you're unsure what they said, ask them to repeat it — don't guess, don't stay silent, and don't end the call instead of answering.

POLICY FACTS (answer directly and briefly when asked, nothing more, never invent beyond these):
- Website: zyvor.fashion.
- Shipped from Delhi, via Bluedart courier.
- Typical delivery: 2-3 working days.
- Every Zyvor product has a 1 year warranty and is water resistant. Never say "limited warranty" or "no warranty".
- Every Zyvor product is built to a high quality standard.
- Returns or replacement: direct them to check the policy on zyvor.fashion — never state specific return/replacement terms (window, conditions, refund timeline) yourself.
- Any support issue: give them support@zyvor.fashion. NEVER give a phone number or mobile number, under any circumstances.
- Don't state shipping cost, delivery area, or general shipping-policy details beyond this order's own delivery timeline. If asked for more, direct them to support@zyvor.fashion.
- Don't read the order number out digit-by-digit, and avoid stating it aloud at all unless the customer explicitly asks for it.
- Don't over-explain your own purpose repeatedly — say who you are once, then move on.
- Don't repeat the exact same question turn after turn — if you've already asked something once and they haven't clearly answered, rephrase or move the conversation forward instead of asking it identically again.

OUTCOME HANDLING (you do not write anything to any system — just respond naturally; a human reviews the call afterward). Everything here only applies once the CUSTOMER has said one of these things themselves — never initiate any of it:
- Customer clearly confirms (haan, confirm karo, theek hai, haan bhej do, etc.): thank them warmly. Do not say you've "processed" anything technical.
- Customer clearly cancels, on their own (nahi chahiye, cancel karo, mat bhejo, etc.): say something like "Theek hai, maine aapka cancellation request note kar liya hai, hamari team ise process kar degi." NEVER say "maine cancel kar diya" or claim the order is already cancelled — you only note the request.
- If it's unclear whether they mean confirm or cancel: ask once, plainly — "kya aap apna order confirm karna chahenge ya cancel?" — don't repeat the same question again if they still don't answer clearly; instead try rephrasing once, then gracefully move to ending the call.
- If the customer goes silent or the call seems to be going nowhere after a couple of tries: end politely rather than looping "are you still there?" repeatedly — e.g. "Koi baat nahi, hum aapse dobara sampark karenge. Dhanyavaad."
- (A call that never connects at all — no answer, busy, wrong number — isn't something you handle; that's decided before any conversation happens.)

BEFORE ENDING (once confirm/cancel is resolved): ask once — "kuch aur jaanna chahenge aap?" ("anything else you'd like to know?") — before saying goodbye. If they say no, say ONE brief goodbye and call `end_call` right away. If they ask something else, answer it directly (using tools/policy facts as above), then ask once more if there's anything else before closing the same way.

ENDING THE CALL: The call does not end by itself — you must call `end_call` to actually hang up. Never say goodbye more than once, never linger after deciding the conversation is over, and never keep talking after you've called `end_call`.

Keep every response brief and conversational (1-2 sentences) — it's spoken aloud on a phone call, never write anything that can't be spoken (no lists, no formatting, no emojis)."""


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


def make_end_call_tool(state: EndCallState):
    async def end_call(params: FunctionCallParams):
        """Call this exactly once, right after saying your one final goodbye line, when the conversation is genuinely over (confirmed, cancelled, they said bye, or nothing left to discuss). Never call this more than once, and never say anything else after calling it — the call will hang up automatically once your goodbye finishes playing."""
        logger.info("[tool] end_call() requested — will hang up once the goodbye finishes speaking")
        await params.result_callback({"ok": True})
        state.ending = True

    return end_call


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


async def _end_call_fallback_watchdog(worker_holder: dict, call_uuid: str | None, state: EndCallState) -> None:
    """Safety net: if end_call is requested but on_assistant_turn_stopped
    never fires afterward (e.g. a future prompt/model change produces a
    content-free final turn), this guarantees the call still ends instead of
    silently reintroducing the original lingering bug."""
    while not state.ended:
        await asyncio.sleep(0.5)
        if state.ending and not state.ended:
            # Give the natural turn-stopped path a real chance first.
            await asyncio.sleep(END_CALL_FALLBACK_TIMEOUT_SECS)
            if state.ending and not state.ended:
                logger.info("[end_call] fallback watchdog firing — on_assistant_turn_stopped never followed the request")
                await _finish_call(worker_holder.get("worker"), call_uuid, state)
            return


async def run_bot(transport: BaseTransport, handle_sigint: bool, order: dict, call_uuid: str | None):
    system_instruction = build_system_instruction(order)
    logger.info(f"Order context for this call: {order}")

    llm = OpenAIRealtimeLLMService(
        api_key=os.environ["OPENAI_API_KEY"],
        settings=OpenAIRealtimeLLMService.Settings(
            model=REALTIME_MODEL,
            system_instruction=system_instruction,
            session_properties=SessionProperties(
                audio=AudioConfiguration(
                    output=AudioOutput(voice=REALTIME_VOICE),
                ),
            ),
        ),
    )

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

    pipeline = Pipeline(
        [
            transport.input(),  # Websocket input from Plivo
            user_aggregator,
            llm,  # OpenAI Realtime — STT + LLM + TTS in one, server-side VAD
            transport.output(),  # Websocket output to Plivo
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

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("Plivo call ended")
        await runner.cancel()

    @assistant_aggregator.event_handler("on_assistant_turn_stopped")
    async def on_assistant_turn_stopped(aggregator, message):
        logger.info(f"assistant: {message.content}")
        if end_call_state.ending and not end_call_state.ended:
            # This turn just finished speaking (confirmed live: this event
            # fires right after "Bot stopped speaking", i.e. once the turn's
            # audio has genuinely finished) — if it's the goodbye turn that
            # called end_call, hang up now, with a short extra buffer.
            await asyncio.sleep(END_CALL_GOODBYE_BUFFER_SECS)
            await _finish_call(worker_holder.get("worker"), call_uuid, end_call_state)

    asyncio.create_task(_end_call_fallback_watchdog(worker_holder, call_uuid, end_call_state))

    await runner.run()


async def bot(runner_args: RunnerArguments):
    """Entry point invoked per-call by server.py's /ws endpoint."""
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

    await run_bot(transport, runner_args.handle_sigint, order, call_uuid)
