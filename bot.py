#
# Zyvor voice agent — Phase 1: prove Plivo + OpenAI Realtime end-to-end.
#
# No tools, no dashboard wiring, no order data yet — this bot just answers
# a Plivo call and lets OpenAI's Realtime API (gpt-realtime-2, "marin" voice)
# have a short natural conversation in Hindi. See README.md for the full
# phase plan and how this differs from the existing Sarvam-based voice agent
# (a completely separate system, see the Next.js dashboard's own
# lib/voiceAgent/ — this Pipecat service does not touch it).
#
# Structure and API usage adapted from pipecat-ai's own maintained examples:
#   - pipecat-examples/plivo-chatbot/outbound (transport/server wiring)
#   - pipecat/examples/update-settings/llm/llm-openai-realtime.py (LLM service usage)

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
from pipecat.services.openai.realtime.events import AudioConfiguration, AudioOutput, SessionProperties
from pipecat.services.openai.realtime.llm import OpenAIRealtimeLLMService
from pipecat.transports.base_transport import BaseTransport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams
from pipecat.workers.runner import WorkerRunner

load_dotenv(override=True)

REALTIME_MODEL = os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime-2")
REALTIME_VOICE = os.getenv("OPENAI_REALTIME_VOICE", "marin")

# Phase-1 prompt only — full agent behavior (order lookup, confirm/cancel,
# tools) comes in a later phase, same as the existing Sarvam agent's own
# staged build history. Explicit "respond only in Hindi" line, since the
# Realtime API has no separate language field — language is steered entirely
# through the system instructions.
SYSTEM_PROMPT = (
    "You are Simran, a warm and friendly caller from Zyvor. "
    "Greet the person in Hindi and have a short, natural conversation. "
    "Respond only in Hindi for the whole call, unless the person clearly "
    "switches to English first. "
    "This is a test call — you can mention that if asked, but otherwise just "
    "have a natural, friendly chat. "
    "Keep your responses brief and conversational, since they will be spoken "
    "aloud. Avoid emojis, bullet points, or any formatting that can't be spoken."
)


async def run_bot(transport: BaseTransport, handle_sigint: bool):
    llm = OpenAIRealtimeLLMService(
        api_key=os.environ["OPENAI_API_KEY"],
        settings=OpenAIRealtimeLLMService.Settings(
            model=REALTIME_MODEL,
            system_instruction=SYSTEM_PROMPT,
            session_properties=SessionProperties(
                audio=AudioConfiguration(
                    output=AudioOutput(voice=REALTIME_VOICE),
                ),
            ),
        ),
    )

    context = LLMContext()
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
        logger.info(f"Plivo call connected — model={REALTIME_MODEL} voice={REALTIME_VOICE}")
        # Outbound call: WE called THEM, so Simran must speak first — the
        # customer shouldn't have to say anything before hearing a greeting.
        # LLMRunFrame with no prior user message triggers a response purely
        # from SYSTEM_PROMPT's "Greet the person in Hindi" instruction (same
        # pattern pipecat's own llm-openai-realtime.py example uses to make
        # a realtime bot speak first).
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

    await run_bot(transport, runner_args.handle_sigint)
