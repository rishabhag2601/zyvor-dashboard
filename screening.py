# Call screening assistants (added 2026-09-26, dashboard orders #3521 and
# #3285). Some phones answer with an assistant: "Hi, if you record your name
# and reason for calling, I'll see if this person is available ... Thanks,
# <name>. Please stay on the line", then ring the real person. The prompt
# alone could not keep Simran quiet on hold: the realtime model answers the
# audio ~1s after it ends ("Sure, I'll stay on the line", #3521 call 2), and
# when the real person said "hello" she carried on ("Ji, main yahin hoon")
# without introducing herself, so they hung up (#3521 call 1, #3285 twice).
#
# So this is enforced in code. On a hold phrase the call goes ON HOLD: OpenAI
# auto-replies are switched off, the reply in progress is cancelled, and any
# audio or tool call is dropped (bot.py's PrewarmableRealtimeLLMService). The
# next real voice releases the hold and Simran says her full opening again.

import re

from loguru import logger

# "Please stay on the line" and friends: the assistant is ringing the person.
# Kept narrow: a real customer's "please hold it" means "hold the order"
# (seen in the logs), so plain "please hold" is not a hold phrase.
HOLD_RE = re.compile(
    r"stay on the line|hold the line|please hold while|"
    r"see if (this|the) person is available|i'?ll see if .{0,30}available|"
    r"connecting your call",
    re.IGNORECASE,
)
# The assistant asking who is calling. Not a hold: Simran answers it (the
# prompt's PHONE ASSISTANTS step 1), so the message it records is clear.
ASKS_NAME_RE = re.compile(
    r"record your name|state your name|say your name|your name and (the )?reason|reason for (your )?call",
    re.IGNORECASE,
)
# The assistant giving up: nobody is coming.
UNAVAILABLE_RE = re.compile(
    r"not available|unavailable|leave (a|your) message|after the (tone|beep)|voice ?mail|mailbox",
    re.IGNORECASE,
)

def regreet_note(instructions: str) -> str:
    """Instruction for the re-greeting, with the call's own opening line
    quoted. Pointing at "your OPENING line" was not enough: on #2952
    (2026-09-26) the model followed the screener's English instead ("Thanks.
    The delivery partner tried...") and the customer never heard who was
    calling."""
    m = re.search(r"# OPENING[^\n]*\n\s*\"(.+?)\"", instructions, re.S)
    opening = " ".join(m.group(1).split()) if m else None
    say = f'exactly this, in Hindi, and nothing else: "{opening}"' if opening else \
        "your OPENING line, in full, word for word, in Hindi, and nothing else"
    return (
        "\n\n# RIGHT NOW\nThe phone assistant has put the call through: the REAL customer has just picked up. "
        f"They have heard NOTHING from you so far. Ignore the assistant's English. Say {say}"
    )
UNAVAILABLE_NOTE = (
    "\n\n# RIGHT NOW\nThe phone assistant says the customer is not available (or asks for a message). Say one "
    "short goodbye, in English, and call `end_call` with outcome \"unclear\"."
)


class ScreeningController:
    """Decides, from each customer transcript, whether to put the call on
    hold or release it. `llm` provides async screening_hold() and
    screening_release(note)."""

    def __init__(self, llm):
        self.llm = llm
        self.on_hold = False
        self.seen = False  # a screening assistant was on this call

    async def on_customer_text(self, text: str) -> str:
        """Returns what happened, for logs and tests: none | hold | still_hold | regreet | unavailable."""
        text = (text or "").strip()
        if not text:
            return "none"
        if not self.on_hold:
            if HOLD_RE.search(text) and not ASKS_NAME_RE.search(text):
                self.on_hold = self.seen = True
                logger.info(f"[screening] phone assistant detected ({text!r}) — call on hold, Simran muted")
                await self.llm.screening_hold()
                return "hold"
            return "none"
        if UNAVAILABLE_RE.search(text):
            self.on_hold = False
            logger.info(f"[screening] assistant says not available ({text!r}) — goodbye")
            await self.llm.screening_release(UNAVAILABLE_NOTE)
            return "unavailable"
        if HOLD_RE.search(text) or ASKS_NAME_RE.search(text):
            logger.info(f"[screening] still on hold ({text!r})")
            return "still_hold"
        self.on_hold = False
        logger.info(f"[screening] real person picked up ({text!r}) — saying the opening again")
        await self.llm.screening_release(regreet_note(self.llm.base_instructions))
        return "regreet"

    async def on_speech_stopped(self) -> str:
        """Someone finished speaking. On hold, that is almost always the real
        person's "hello": release right away. Waiting for the transcript cost
        #3434 the call (2026-09-26): "hello" at 32.6s, transcript only at
        45.3s after two more hellos, and the customer hung up at 46.6s."""
        if not self.on_hold:
            return "none"
        self.on_hold = False
        logger.info("[screening] voice on the line during hold — real person picked up, saying the opening again")
        await self.llm.screening_release(regreet_note(self.llm.base_instructions))
        return "regreet"
