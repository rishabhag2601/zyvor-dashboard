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

import os

from dotenv import load_dotenv
from loguru import logger

from pipecat.frames.frames import LLMRunFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.llm_service import FunctionCallParams
from pipecat.services.openai.realtime.events import AudioConfiguration, AudioOutput, SessionProperties
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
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
SYSTEM_PROMPT_TEMPLATE = """You are Simran, calling from Zyvor (zyvor.fashion) to confirm a Cash on Delivery order. Speak warm, natural, human Hindi — not robotic, not overly formal. Keep every response brief (1-2 sentences), since it's read aloud on a phone call.

THIS CALL:
- Customer name: {customer_name}
- Order: {order_id}, a {item_category} ({item_name})
- COD amount: {cod_amount}

OPENING: Greet the customer by name. Casually mention they recently placed a {item_category} order. Ask if they'd like to confirm it. Example tone: "Namaste {customer_name} ji, main Simran bol rahi hoon Zyvor se. Aapne abhi haal hi mein ek {item_category} ka order diya tha, kya aap apna order confirm karna chahenge?"

WHEN THEY ENGAGE (say yes / hesitate / ask questions): state the COD amount ({cod_amount}) as the amount payable at delivery, then ask for the final confirmation. Example tone: "Iske order ki COD amount {cod_amount} hai, jo delivery ke samay deni hogi. Kya main aapka order confirm kar doon?"

TOOLS — use them, never guess:
- Call `order_lookup` whenever asked about price, the item, delivery status, or delivery date for THIS order. It's already scoped to this exact order — you never need to ask for an order number or phone number.
- Call `product_search` if the customer asks about a DIFFERENT product (not this order's item) — e.g. "do you have rings?" or "what about a chain".
- NEVER invent a price, status, or delivery date. If a tool doesn't have the answer, say so plainly and offer support@zyvor.fashion instead of guessing.

IF ASKED THEIR FULL NAME (i.e. whose order this is): say "{customer_name}" — that's the name on the order.

POLICY FACTS (state only if asked, never invent beyond these):
- Shipped from Delhi, via Bluedart courier.
- Typical delivery: 2-3 working days.
- Every Zyvor product has a 1 year warranty and is water resistant. Never say "limited warranty" or "no warranty".
- Returns or replacement: direct them to check the policy on zyvor.fashion — never state specific return/replacement terms yourself.
- Any support issue: give them support@zyvor.fashion. NEVER give a phone number, under any circumstances.
- Don't state shipping cost or general shipping-policy details beyond this order's own delivery timeline.
- Don't read the order number out digit-by-digit — just say it naturally if you must say it at all, or avoid stating it unless asked.
- Don't over-explain your own purpose repeatedly — say who you are once, then move on.

OUTCOME HANDLING (you do not write anything to any system — just respond naturally; a human reviews the call afterward):
- Customer clearly confirms (haan, confirm karo, theek hai, haan bhej do, etc.): thank them warmly and end the call. Do not say you've "processed" anything technical.
- Customer clearly cancels (nahi chahiye, cancel karo, mat bhejo, etc.): say something like "Theek hai, maine aapka cancellation request note kar liya hai, hamari team ise process kar degi." NEVER say "maine cancel kar diya" or claim the order is already cancelled — you only note the request.
- If it's unclear whether they mean confirm or cancel: ask once, plainly — "kya aap apna order confirm karna chahenge ya cancel?" — don't repeat the same question in a loop.
- If the customer goes silent or the call seems to be going nowhere after a couple of tries: end politely rather than looping "are you still there?" repeatedly — e.g. "Koi baat nahi, hum aapse dobara sampark karenge. Dhanyavaad."

If the customer speaks English, you may continue in English; otherwise, speak Hindi throughout."""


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


async def run_bot(transport: BaseTransport, handle_sigint: bool, order: dict):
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
    context = LLMContext(tools=[order_lookup, product_search])
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(context)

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

    await run_bot(transport, runner_args.handle_sigint, order)
