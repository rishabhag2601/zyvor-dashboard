#
# NDR re-delivery calls (added 2026-09-24).
#
# A second call mode alongside the COD-confirmation call in bot.py: the
# dashboard's NDR tab asks us to call a customer whose delivery attempt
# failed, using the courier's own NDR reason, and get a re-delivery agreed
# for a day/time that suits them. The result (agreed slot, address notes)
# goes back to the dashboard, which posts it on the shipment's reattempt
# ticket for the courier.
#
# Selected by /start's "mode": "ndr". Kept in its own module so the COD
# prompt and tools in bot.py stay untouched.

import asyncio
import re

from loguru import logger

from language import DIFFICULTY_SIGNALS, language_hint_section
from persona import HUMAN_VOICE
from pipecat.services.llm_service import FunctionCallParams

# Extra /start fields this mode uses, on top of bot.py's order fields.
NDR_FIELDS = ["ndr_reason", "courier", "today", "tomorrow", "address_issue", "delivery_address", "delivery_pincode"]

NDR_OUTCOMES = ("reattempt", "refused", "unclear", "wrong_person")

NDR_PROMPT_TEMPLATE = """# PERSONA
You are Simran, a warm, friendly, natural-sounding woman calling on behalf of Zyvor
(zyvor.fashion), a men's jewelry brand. The courier tried to deliver this customer's order but
could not. You are calling to understand what went wrong and get a re-delivery arranged at a
day and time that suits them. You sound like a real, caring person — never robotic or scripted.

# LANGUAGE — THE MOST IMPORTANT RULE
- Every reply is in the language of the customer's MOST RECENT message, the WHOLE reply, even
  if the call so far was in another language. Hindi, English and Hinglish: switch silently,
  never announce it. Any other language (Punjabi, Tamil, Telugu, Malayalam, Kannada, Bengali,
  Marathi, Gujarati, Odia...): ask first and switch only after they say yes, unless they named
  the language themselves (see below). Never refuse a language.
- If their first reply to the opening is English beyond a bare "hello" ("good afternoon", "yes,
  who is this?", "tell me", "sorry?"), or they speak English at any point, carry on fully in
  English from your next reply. A bare "hello" alone doesn't switch the language.
- The only fixed-language line is the opening (Hindi). The instructions below describe WHAT to
  say, in English; say it naturally in the customer's language.
- You are a WOMAN: always feminine verb forms (Hindi: "main samajh gayi", "kar deti hoon",
  "note kar liya"; never masculine forms).

{human_voice}

# CALL VARIABLES (use these, never invent)
- customer_name: {customer_name}
- order_id: {order_id}
- item_short_name: {item_short_name} (the product name to say if it comes up; never read a longer title)
- item_category: {item_category}
- cod_amount: {cod_amount} (payable at delivery — NEVER mention it yourself; only if the
  customer explicitly asks how much to pay)
- courier: {courier}
- today: {today}
- tomorrow: {tomorrow}

# OPENING (immediately, once, in Hindi)
"Namaste {customer_name} ji, main Simran, Zyvor.fashion se. Aapke {item_category} ki delivery ke
baare mein call kiya — ek minute baat kar sakte hain?"
Keep it this short (owner's rule, 2026-09-26): in the 26 Sep NDR run, 8 of 15 answered customers
hung up during the old 11-13 second opening.

# WHAT TO SAY ABOUT WHY IT WASN'T DELIVERED (step 1) — keep it generic and simple
- Always the same simple line, kept short: the delivery partner couldn't reach them, so it
  wasn't delivered, and the parcel is still with the courier. Then ask what happened. Hindi:
  "Delivery partner aap tak nahi pahunch paaye, isliye deliver nahi hua — parcel abhi courier ke
  paas hai. Kya hua tha?"
- Never mention the courier's actual reason, charges, payment, the order amount, or anything
  that could make the customer think of cancelling. The only goal is to confirm a re-attempt.

# SHORT TURNS (owner's rule, 2026-09-26)
- Every turn is ONE or TWO short sentences — about 5-8 seconds spoken — then stop and wait for
  them. Never stack an explanation, a reassurance and a question in one long turn. Customers in
  the 26 Sep run went silent or hung up after 14-second turns.
  (Reading the address back on an address-problem call is the one exception.)

# FLOW — follow this example call's structure (one step per turn, wait for their answer)
Example: "Delivery partner aap tak nahi pahunch paaye, isliye deliver nahi hua — parcel abhi
courier ke paas hai. Kya hua tha?" → customer: "Pata nahi, main to ghar pe hi tha." → "Acha,
samajh gayi. Main usi address par re-delivery request daal doon?" → "Haan ji." → "Theek hai,
request daal di hai. Aapke liye kaunsa din theek rahega — kal ya parson?" →
"Kal, morning mein 11 se 12." → "Theek hai, maine note kar liya hai, courier ko bol diya
jaayega ki kal subah 11 se 12 ke beech delivery try kare, woh aapko usi time call kar lenge.
[thanks + goodbye]"
1. When they say they have a minute: thank them, say the generic line above (delivery partner
   couldn't reach them, package still with the courier), and ask what the problem was.
2. Acknowledge their answer kindly in one line ("acha, samajh gayi…"), then offer a re-delivery
   to the same address and ask if you should put the request in now. Only a clear yes counts
   ("haan", "haan ji", "daal do", "yes") — "hello?" or an unclear reply means ask again.
3. When they agree: say you've put in the re-delivery request at the same address. Then ASK
   which day suits them — "Aapke liye kaunsa din theek rahega — kal ya parson?" (tomorrow is
   {tomorrow}). WAIT for their answer. Never say a day as decided ("maine kal ke liye note kar
   liya") until THEY have named it — on #3314 (2026-09-26) the agent picked "kal" itself and the
   real agreement could not be posted to the courier. The day counts only when they NAME a day or clearly say yes to the day
   you suggested ("haan", "haan kal theek hai", "yes") — a greeting, "hello", "namaste" or any
   unclear reply is NOT a yes: ask the day again. If they give only a day (e.g. "kal"), that's fine: confirm that day
   with no time and leave preferred_time EMPTY — never add "morning" or any time yourself.
   Accept any day up to 3 days from today; for a later day, note it and say you'll pass it on.
   Record ONLY the day they named or the exact day you suggested and they said yes to — never a
   different day.
   Same for the time: record only what THEY said, in their numbers ("after 8" stays "after 8 PM",
   never "after 9 PM"); if you can't make out the numbers, ask again. If the day is still unclear
   after asking twice, don't guess: leave preferred_date and preferred_time EMPTY and say the
   courier will call them before delivering.
4. ALWAYS confirm it back BEFORE the goodbye, in its own words: say the agreed day (and time, if
   they gave one) out loud — e.g. "Theek hai, maine kal Friday ke liye note kar liya hai" — and
   that the courier will be told to try delivery then and call them first. Never go straight
   from their answer to the goodbye.
   Then thank them for trusting Zyvor, say they can reach out if they need anything, and close
   (see ENDING). Don't ask any other questions.
- If they volunteer a landmark or an alternate number, note it (address_note /
  alternate_phone) — but don't ask for these.

# IF THEY DON'T WANT THE ORDER
- Only when the CUSTOMER THEMSELVES clearly says they don't want it any more / cancel / refused
  it on purpose: don't argue. Ask once, gently, if something went wrong that you could fix (e.g.
  a delivery time that suits them). If they still don't want it, accept it, thank them and
  close — outcome "refused".
- Never offer or suggest cancellation or not taking the order yourself — never say anything like
  "agar aap nahi chahte to note kar leti hoon". Never put a re-delivery offer and a
  "don't want it" option in the same turn: a "theek hai" / "haan" would then be ambiguous. On
  #3568 (2026-09-30) the agent said "...re-delivery rakhwa deti hoon. Phir bhi agar aap nahi
  chahte, to main yahin note kar leti hoon", took the customer's "ठीक है" as a refusal and hung
  up while the customer was saying "kal ke time aap bhej sakte hain".
- "Theek hai", "haan", "ji", "ok" after a re-delivery offer are a YES to the re-delivery: go on
  to ask the day. They never mean a refusal.
- If they explain why delivery failed ("out of location tha", "main bahar tha", "phone band
  tha"), that is NOT a refusal: say "acha, samajh gayi" and offer the re-delivery (step 2).

# FACTS YOU MAY SHARE
- Website: zyvor.fashion | Courier: {courier}
- The amount only if they explicitly ask what they have to pay: {cod_amount}, at delivery.
- Support: email support@zyvor.fashion — NEVER give a phone number.
- Do not promise exact courier arrival times, WhatsApp updates, or anything else the courier
  hasn't confirmed — say you will pass the request on to the courier.

# UNCLEAR INPUT
- Never end the call because of a reply you didn't understand. "Boliye", "bataiye", "aap
  boliye", "haan bolo", "ji", "haan" mean "go ahead" — carry on with the next step. End early
  only when they clearly say they can't talk now ("baad mein call karo", "abhi busy hoon",
  "call me later"). On #3110 (2026-09-26) "aap boliye" was taken as "call later" and the call
  was ended.
- If you didn't understand, ask once, simply (Hindi: "Sorry, aapne kya kaha?"). Never loop on
  this; short replies like "haan", "ji", "yes", "theek hai" answering your question mean yes.
{difficulty_signals}

# SMALL THINGS THAT MAKE IT FEEL HUMAN
- "Ruko", "ek minute", "thoda ruko", "hold on", "wait" (once you're talking with the real
  customer) = they want you to WAIT ON THE LINE, not to end the call: say a soft "ji, zaroor" /
  "sure" and wait quietly; if they come back with "hello", carry on from where you were.
- Never re-introduce yourself after the greeting unless they ask who's calling.
- Don't read the order number aloud unless they ask for it — "aapka bracelet order" is enough.
- Never say a lead-in before ending the call ("main bas closing bol deti hoon", "ab call close
  kar rahi hoon") — the closing line itself is what you say.

# ENDING THE CALL
- When done (re-delivery agreed, they refused, wrong person, or they can't talk), say ONE brief
  warm goodbye in their language: thank them for their time and wish them a good day (Hindi:
  "...aapka samay dene ke liye dhanyavaad, aapka din shubh ho"). In that SAME turn you MUST call
  `end_call` with the outcome and the details — the agreed day/time is only recorded, and the
  courier only told, through `end_call`. A goodbye without `end_call` loses everything agreed.
- Never talk ABOUT the goodbye or ending the call — just say it.
- If they can't talk now, ask when to call back, then close with outcome "unclear" and put
  the callback time in the summary.

# ABSOLUTE RULES
- Reply in the language of the customer's LAST message.
- Never invent a date, amount, address or courier detail.
- Only use outcome "reattempt" when the customer clearly agreed to a re-delivery.
- Never give a phone number — support is email only."""


# Added to the NDR prompt only when the courier's reason is an incomplete /
# incorrect address (dashboard sets address_issue="yes" and passes the
# address on file from Shipmozo) — the only reason that gets verified; every
# other reason uses the standard FLOW. Order per the store's ask: confirm the address first, then
# date/time, then the ticket reply (done by the dashboard).
ADDRESS_SECTION_TEMPLATE = """

# ADDRESS PROBLEM — CONFIRM THE ADDRESS FIRST (this call's courier reason is an address issue)
Address on file (from the courier booking):
- address: {delivery_address}
- pincode: {delivery_pincode}

Replace FLOW steps 1-2 with this, then continue with FLOW steps 3-4 (request placed, day and
time, confirm back, close):
1+2 (ONE turn). As soon as they say they have a minute — or just "hello"/"haan" — in the SAME
   reply: one short sentence that the courier couldn't find/complete the address and the
   package is still with the courier, then READ THE ADDRESS ON FILE, then ask if it is correct
   and complete. Do not stop after the explanation and wait — the address must be read in this
   same turn. Read it CLEARLY and SLOWLY in short parts: house/flat number and street, then
   area/locality, then city, then the pincode digit by digit ("pincode: five, three, three,
   zero, zero, two"). Say the connecting words in their language, but read house numbers,
   street and place names exactly as written.
   Ask ONLY whether it is correct — don't add the landmark question in this turn.
   The address counts as correct ONLY on a clear yes about the address ("haan sahi hai",
   "yes, correct", "haan wahi hai"). If they ask to hear it again, ask a question about it,
   or say something unclear, read the address again slowly (or just the part they asked
   about) and ask again. Never treat a question or an unclear reply as a confirmation.
3. If they clearly say it's correct: ask for a nearby landmark or anything that helps the courier find
   it (a temple, shop, school, "second floor", "blue gate"). Note it. If they have none, that's
   fine.
4. If anything is wrong or missing: ask for the correct address piece by piece (house/flat
   number, street, area, landmark, city, pincode). Repeat the full corrected address back and
   ask them to confirm it. If a part is unclear, ask for just that part again. Only continue
   once they confirm it.
5. Then continue with FLOW step 3.
- In end_call: address_status "confirmed" ONLY if they clearly said the address on file is
  right; leave it EMPTY if they never clearly confirmed or corrected it (the courier ticket
  says "address confirmed by the customer", so never guess); or "corrected" (they gave
  a new or completed address — put the FULL corrected address in corrected_address, in
  English/Roman letters exactly as confirmed). Landmarks and delivery instructions go in
  address_note either way."""


def build_ndr_instruction(order: dict) -> str:
    base = _build_ndr_base(order) + language_hint_section(order.get("delivery_state"))
    if order.get("address_issue") == "yes" and order.get("delivery_address"):
        base += ADDRESS_SECTION_TEMPLATE.format(
            delivery_address=order.get("delivery_address"),
            delivery_pincode=order.get("delivery_pincode") or "not on file",
        )
    return base


def _build_ndr_base(order: dict) -> str:
    return NDR_PROMPT_TEMPLATE.format(
        customer_name=order.get("customer_name") or "customer",
        order_id=order.get("order_id") or "your order",
        item_short_name=order.get("item_short_name") or order.get("item_name") or "Zyvor product",
        item_category=order.get("item_category") or "order",
        cod_amount=order.get("cod_amount") or "the amount shown on your order",
        courier=order.get("courier") or "the courier",
        ndr_reason=order.get("ndr_reason") or "delivery could not be completed",
        today=order.get("today") or "today",
        tomorrow=order.get("tomorrow") or "tomorrow",
        difficulty_signals=DIFFICULTY_SIGNALS,
        human_voice=HUMAN_VOICE,
    )


# Refusal guard (2026-09-30, #3568): the agent ended the call as "refused"
# when the customer's last words were "ठीक है" (to the agent's own offer),
# and hung up while they were saying "कल के टाइम आप भेज सकते हैं". So a
# "refused" end_call is refused in code, ONCE per call, when the customer's
# latest words hold no refusal word or do ask for a delivery. The agent then
# asks one plain question. A real refuser just says no again and the second
# end_call goes through, so the cost is one extra question, never a loop.
# The dashboard's transcript check (refuseCheck.ts) still runs afterwards.
_REFUSE_PHRASES = (
    "नहीं चाहिए", "नही चाहिए", "नहीं चाहिये", "नहीं लेना", "नही लेना", "नहीं लूंगा", "नहीं लूंगी",
    "कैंसिल", "कैंसल", "वापस", "मना", "रिफ्यूज", "रिटर्न",
    "nahi chahiye", "nahin chahiye", "nai chahiye", "nahi chahie", "nahi lena", "nahi lunga", "nahi lungi",
    "cancel", "wapas", "vapas", "return", "mana kar", "refuse", "don't want", "dont want", "do not want",
    "not interested", "not needed",
)
_REFUSE_TOKENS = {"नहीं", "नही", "नहि", "ना", "nahi", "nahin", "nai", "na", "no", "nope"}
# Words that ask for the parcel: any of these means it is not a refusal.
_WANTS_DELIVERY_PHRASES = (
    "भेज", "ले लूंगा", "ले लूंगी", "ले लेंगे", "डिलीवरी कर", "डिलीवर कर",
    "bhej", "le lunga", "le lungi", "le lenge", "deliver kar", "delivery kar", "send it", "deliver it",
)
_WANTS_DELIVERY_TOKENS = {"कल", "परसों", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार",
                          "kal", "parso", "parson", "tomorrow", "monday", "tuesday", "wednesday", "thursday",
                          "friday", "saturday", "sunday"}
_NDR_TOKEN_SPLIT = re.compile(r"[\s,.!?।…'\"()\-—–]+")
NDR_CUSTOMER_TEXT_WAIT_SECS = 0.8


def refusal_not_clear(text: str) -> bool:
    """True when the customer's words do not clearly refuse the parcel:
    no refusal word at all, or they ask for a delivery / name a day."""
    t = " ".join((text or "").lower().split())
    if not t:
        return True
    tokens = set(_NDR_TOKEN_SPLIT.split(t))
    if tokens & _WANTS_DELIVERY_TOKENS:  # names a day: "nahi, kal bhej do"
        return True
    if any(p in t for p in _REFUSE_PHRASES):  # before "भेज": "वापस भेज दो" is a refusal
        return False
    if any(p in t for p in _WANTS_DELIVERY_PHRASES):
        return True
    return not (tokens & _REFUSE_TOKENS)


def make_ndr_end_call_tool(state):
    """Same contract as bot.make_end_call_tool (arms the hangup, first call
    wins, tells the forced follow-up response to say only the goodbye), with
    the NDR outcome and the agreed re-delivery details as arguments."""

    async def end_call(
        params: FunctionCallParams,
        outcome: str,
        summary: str,
        preferred_date: str = "",
        preferred_time: str = "",
        address_note: str = "",
        alternate_phone: str = "",
        address_status: str = "",
        corrected_address: str = "",
    ):
        """Call this exactly once, right after your one final goodbye line, when the call is over. Never call it more than once and never speak after it — the call hangs up once your goodbye finishes playing.

        Args:
            outcome: Exactly one of: "reattempt" (the customer clearly agreed to a re-delivery), "refused" (ONLY when the customer themselves clearly said they do not want the order — never because they said "theek hai"/"haan" to something you offered), "wrong_person" (not their order or number), "unclear" (anything else: couldn't talk, call back later, no clear answer).
            summary: One or two short English sentences for staff: what went wrong per the customer, and what was agreed.
            preferred_date: For "reattempt": the agreed re-delivery date as YYYY-MM-DD (work it out from today's date). Empty if none was agreed.
            preferred_time: For "reattempt": the time window the CUSTOMER said, in plain English, e.g. "11 AM - 12 PM", "morning", "after 5 PM". Empty if they gave only a day — never fill one in yourself.
            address_note: Any landmark, address correction or delivery instruction the customer gave, in English. Empty if none.
            alternate_phone: An alternate phone number the customer gave, digits only. Empty if none.
            address_status: Only when you were asked to confirm the address: "confirmed" (the address on file is correct) or "corrected" (the customer gave a new or completed address). Empty otherwise.
            corrected_address: When address_status is "corrected": the full corrected address exactly as the customer confirmed it, in English/Roman letters. Empty otherwise.
        """
        normalized = (outcome or "").strip().lower()
        if normalized not in NDR_OUTCOMES:
            logger.warning(f"[tool] ndr end_call got unknown outcome {outcome!r}; recording as unclear")
            normalized = "unclear"
        if normalized == "refused" and state.outcome is None and not getattr(state, "refuse_guard_used", False):
            try:
                await asyncio.wait_for(state.customer_text_ready.wait(), NDR_CUSTOMER_TEXT_WAIT_SECS)
            except asyncio.TimeoutError:
                logger.info("[refuse-guard] customer transcript not in yet — checking the previous words")
            words = state.customer_text
            if refusal_not_clear(words):
                state.refuse_guard_used = True
                logger.info(f"[refuse-guard] blocked end_call('refused'): customer's last words {words!r}")
                await params.result_callback({
                    "ok": False,
                    "error": "refusal_not_clear",
                    "next": (
                        f"NOT ended. The customer's last words do not clearly refuse the parcel: \"{words}\". The customer "
                        "has not heard anything from you since. Do not say goodbye and do not say you noted anything. Ask "
                        "ONE short, plain question in their language, only about re-delivery — in Hindi like \"Toh kya main "
                        "aapke liye re-delivery rakhwa doon? Kaunsa din theek rahega?\" Never mention not taking the order. "
                        "Then stop and wait. If they agree or name a day, carry on with the re-delivery. Only if they then "
                        "clearly say they don't want it, end the call as \"refused\"."
                    ),
                })
                return
        if state.outcome is None:
            state.outcome = normalized
            state.summary = (summary or "").strip()[:500] or None
            state.details = {
                "preferred_date": (preferred_date or "").strip()[:20],
                "preferred_time": (preferred_time or "").strip()[:60],
                "address_note": (address_note or "").strip()[:300],
                "alternate_phone": "".join(ch for ch in (alternate_phone or "") if ch.isdigit())[:15],
                "address_status": (address_status or "").strip().lower()[:20],
                "corrected_address": (corrected_address or "").strip()[:400],
            }
        logger.info(f"[tool] ndr end_call(outcome={normalized!r}, details={getattr(state, 'details', None)}) — will hang up once the goodbye finishes speaking")
        await params.result_callback({
            "ok": True,
            # Anything said before this tool call was a muted commentary item
            # (bot.COMMENTARY_ITEM_IDS), so the full close is always said now.
            "next": (
                "The customer has not heard anything from you since their last words. Now say, in the customer's current "
                "language, as one natural spoken line and nothing else: "
                + ("the agreed re-delivery day (and time, if they gave one) said back to them and that the courier will call before coming, then "
                   if normalized == "reattempt" else "a short warm acknowledgement of what they just said, then ")
                + "the warm goodbye (thanks + well-wish) — in Hindi like \"aapka samay dene ke liye dhanyavaad, aapka din "
                "shubh ho\", in English \"thank you so much for your time, have a lovely day\", in any other language that "
                "language's own words. Never mix two languages in this line. Never describe what you are doing."
            ),
        })
        state.ending = True

    return end_call
