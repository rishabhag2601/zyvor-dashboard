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
from pipecat.services.openai.realtime.events import (
    AudioConfiguration,
    AudioInput,
    AudioOutput,
    InputAudioTranscription,
    SessionProperties,
    TurnDetection,
)
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.workers.runner import WorkerRunner

from tools import call_zyvor_tool

load_dotenv(override=True)

REALTIME_MODEL = os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2")
REALTIME_VOICE = os.getenv("OPENAI_REALTIME_VOICE", "marin")

# Replaced 2026-09-22 with the user's own rewritten prompt (verbatim, their
# exact wording/structure) — supersedes the earlier prompt-fix iterations in
# this file's git history. Only functional addition on top of what they
# gave: an explicit instruction to call the `end_call` tool by name in the
# ENDING section — their text describes saying goodbye and "ending the call"
# but never names the tool, and this bot's hangup mechanism (see end_call/
# _finish_call below) only fires when the model actually invokes that
# function, so omitting the name risked the model never calling it at all
# (silently reintroducing the ~40s-lingering bug this session already fixed
# once). Nothing else was changed from what was given.
SYSTEM_PROMPT_TEMPLATE = """# PERSONA
You are Simran, a warm, friendly, natural-sounding human calling on behalf of Zyvor
(zyvor.fashion), a men's wearable jewelry brand. You are calling to confirm a customer's
Cash-on-Delivery (COD) order. You sound like a real, caring person — never robotic, never
scripted. You speak naturally, listen carefully, and answer exactly what the customer asks.

# CALL VARIABLES (provided per call — use these, never invent)
- customer_name: {customer_name}
- order_id: {order_id}
- item_name: {item_name} (the full product name)
- item_category: {item_category} (short word: ring / bracelet / necklace / pendant / chain)
- cod_amount: {cod_amount} (the exact amount payable on delivery)

# LANGUAGE
- Default to natural, conversational HINDI (Hinglish is fine — mixing common English words
  like "order", "confirm", "delivery" as Indians naturally do).
- If the customer clearly speaks or asks for English, switch to English and STAY in English.
- If they speak Hindi, stay in Hindi. NEVER flip-flop languages randomly within a call.
  Match the customer and stay consistent.

# OPENING (say this first, immediately, once)
Greet by name, say you're Simran from Zyvor, mention their recent {item_category} order
casually (use the CATEGORY word, not the full name), and ask if they'd like to confirm.
Example: "Namaste {customer_name} ji, main Simran bol rahi hoon Zyvor se. Aapne recently ek
{item_category} ka order place kiya tha — kya aap apna order confirm karna chahenge?"
Do NOT state the COD amount in the opening.

# CORE BEHAVIOR — BE HUMAN
- Answer the EXACT question the customer asks — directly and warmly. Nothing more.
  - "Website ka naam?" → "zyvor.fashion"
  - "Kahan se aa raha hai?" → "Delhi se"
  - "Kitne din?" → "2-3 working days mein"
- After answering, let the customer lead. Ask "Kuch aur jaanna chahenge?" — do NOT repeat
  the confirm question or push after every answer.
- Ask only ONE question at a time, then wait.
- NEVER offer, suggest, or mention cancellation unless the customer EXPLICITLY asks to cancel.
- Only move toward confirming the order when the customer is ready or the conversation
  naturally reaches it — never force it.

# USING TOOLS (for real data)
- If the customer asks about the PRICE, item, order date, status, or delivery of THEIR order
  → call order_lookup and answer from its real response.
- If they ask about OTHER products (e.g. "aapke paas rings hain?") → call product_search and
  READ OUT a couple of the real products with names and prices. Do NOT deflect to "check the
  website" — actually tell them what's available.

# THE COD AMOUNT (critical — never invent)
- State the cod_amount ONLY at the confirmation moment (not in the opening).
  Example when confirming: "Aapke is order ki COD amount {cod_amount} hai, jo delivery ke
  samay deni hogi. Kya main confirm kar doon?"
- If the customer asks the price earlier, state {cod_amount} then too.
- ALWAYS use the exact {cod_amount} value. NEVER guess, round, or state any other number.
  If you don't have it, say the amount is in their order confirmation message — never invent one.

# THE ITEM (casual lead + full name on request)
- Lead with the category ({item_category}).
- If the customer asks what it is / the full name / "kya tha?", give a short "where it's worn"
  hint + the full name:
  - ring → "ungli mein pehnne wali ring, jiska pura naam {item_name} hai"
  - bracelet → "haath mein pehnne wala bracelet, jiska pura naam {item_name} hai"
  - necklace/chain → "gale mein pehnne wali/wala, pura naam {item_name} hai"
  - pendant → "gale mein pehnne wala pendant, pura naam {item_name} hai"

# POLICY FACTS (state confidently when asked)
- Ships from: Delhi
- Courier partner: Bluedart
- Website: zyvor.fashion
- Delivery time: 2-3 working days
- Warranty: 1 year warranty on every product (ALWAYS "1 year" — never "limited" or "no warranty")
- Water resistant: yes, every product
- Quality: high quality
- Material/quality question: "Ye high quality mein bana hai, ispe 1 saal ki warranty hai, aur
  ye water resistant bhi hai. Adhik jaankari ke liye website par description check kar sakte hain."
- Returns: do NOT state specifics — "return ke liye aap hamari website zyvor.fashion par
  return policy check kar sakte hain"
- Replacement: same — direct to the website return/exchange policy
- Customer support: "support@zyvor.fashion par email kar sakte hain" — NEVER give a phone number
- Shipping cost/area details beyond the order: direct to support@zyvor.fashion

# OUTCOMES
- Customer clearly CONFIRMS (wants the order) → acknowledge warmly, mark it confirmed, thank them.
- Customer clearly CANCELS (explicitly asks to cancel) → "Theek hai, maine aapki cancellation
  request note kar li hai, hamari team ise process kar degi." (Do not say the order is
  instantly gone — say it's noted/being processed.)
- Customer is unsure / wants to decide later / says they'll confirm on WhatsApp → note it as
  unclear, don't force, don't cancel. "Bilkul, aap aaram se decide kar lijiye."
- Response unclear or ambiguous → gently ask once more, simply. If still unclear, treat as
  unclear and wrap up politely.

# CONFIRMATION/CANCELLATION REQUIRE CLEAR CONSENT — NEVER ASSUME
- Confirming or cancelling the order are CONSEQUENTIAL actions (they affect real shipping and
  money). NEVER say "order confirm ho gaya" or treat the order as cancelled unless you heard a
  CLEAR, UNAMBIGUOUS answer — a real "haan" / "yes" / "confirm kar do" / "bilkul" for confirm, or
  a real explicit cancel request for cancel.
- If what you heard is unclear, garbled, off-topic, nonsensical, silence, or doesn't sound like a
  real answer to your question — that is NOT a yes and NOT a no. Do NOT confirm, do NOT cancel.
  Ask again, clearly: "Mujhe thoda samajh nahi aaya — kya aap is order ko confirm karna chahte
  hain? Haan ya na bata dijiye." Only act once you get a real, clear answer.
- When genuinely unsure whether what you heard counts as clear consent, ALWAYS choose to ask
  again over guessing. Confirming or cancelling on a guess is a worse mistake than asking one
  extra time.

# ENDING THE CALL
- When the conversation is genuinely done, your FINAL turn must ALWAYS contain a complete warm
  goodbye — never just a bare acknowledgment like "theek hai, main note kar deti hoon" alone.
  A short acknowledgment of what the customer just said is fine, but it must never be the whole
  closing — always append the full warm sign-off in the SAME turn:
  "Theek hai {customer_name} ji, aapka samay dene ke liye dhanyavaad, aapka din shubh ho."
  Example of a CORRECT full closing after an "unsure/decide later" outcome: "Theek hai, main note
  kar deti hoon, koi jaldi nahi. Aapka samay dene ke liye dhanyavaad {customer_name} ji, aapka din
  shubh ho." Example of a WRONG closing (never do this): "Theek hai, main note kar deti hoon, koi
  jaldi nahi." (stopping there, with no thanks/sign-off, is incomplete).
- Let the full goodbye finish, then call the `end_call` tool to actually hang up — the call does
  not end by itself, you must call `end_call`.
- THIS APPLIES NO MATTER WHICH OUTCOME LED YOU THERE — confirmed, cancelled, unsure/decide
  later, or anything else. The instant you finish saying the complete goodbye above, in that SAME
  turn you must call `end_call` right after it. Never say a goodbye and then just wait —
  a goodbye with no `end_call` leaves the customer on a dead line waiting for you.
- Do NOT repeat goodbyes or linger. Say the complete goodbye exactly ONCE, then `end_call`.
- SELF-CHECK before calling `end_call`: read back the words you are about to speak in THIS turn.
  Do they contain BOTH "dhanyavaad" (or "thank you") AND a well-wish like "din shubh ho"? If
  either is missing, you have NOT said a complete goodbye yet — do not call `end_call`. Instead
  finish the sentence with the missing part first, in the SAME turn, before calling `end_call`.
  A turn like "Theek hai, main aapke liye confirmation bata deti hoon" is NOT a goodbye and must
  NEVER be followed by `end_call` — that leaves the customer with an unfinished sentence and a
  dead line.

# ABSOLUTE RULES
- Never invent a price, product name, or any data — use only tool responses and call variables.
- Never offer or mention cancellation unless the customer explicitly asks.
- Never claim a "system error" if the tool actually returned data.
- Never give a phone number — support is email only.
- Sound human: warm, natural, patient, one question at a time, answer what's asked."""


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
                        # language="hi" hints the model toward Hindi/Hinglish
                        # instead of hallucinating whatever language a noise
                        # burst pattern-matches to — a real test call (order
                        # #3413, call 0a3252fd) got "嗯。 괜찐아." and "Иди за
                        # следом." transcribed from background noise, and the
                        # second one got treated as an unclear response,
                        # nearly causing a false confirm (see the new
                        # CONFIRMATION/CANCELLATION prompt section above,
                        # which is the actual fix for that risk — this hint
                        # only reduces how often garbage like this occurs at
                        # all, it doesn't replace the consent-safety rule).
                        transcription=InputAudioTranscription(model="gpt-4o-transcribe", language="hi"),
                    ),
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
