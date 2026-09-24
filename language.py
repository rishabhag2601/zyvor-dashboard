#
# Language hint from the delivery state (added 2026-09-24).
#
# Calls always OPEN in Hindi (Zyvor delivers pan-India, owner's rule). But in
# a non-Hindi state the agent is told which regional language is likely, so
# when the customer struggles it can ask one direct yes/no question ("Kya aap
# Malayalam mein baat karna chahenge?") instead of looping on "samajh nahi
# paayi" (order #3441, a Kerala customer, was cancelled after exactly that).
# Shared by the COD prompt (bot.py) and the NDR prompt (ndr.py).

# Lower-cased state name (as Shipmozo / our Shipment.consigneeState spell it)
# -> the language to offer. Hindi-belt states are deliberately absent: no hint.
_STATE_LANGUAGE = {
    "kerala": "Malayalam",
    "lakshadweep": "Malayalam",
    "tamil nadu": "Tamil",
    "puducherry": "Tamil",
    "pondicherry": "Tamil",
    "karnataka": "Kannada",
    "andhra pradesh": "Telugu",
    "telangana": "Telugu",
    "west bengal": "Bengali",
    "tripura": "Bengali",
    "odisha": "Odia",
    "orissa": "Odia",
    "maharashtra": "Marathi",
    "goa": "Konkani or Marathi",
    "gujarat": "Gujarati",
    "dadra and nagar haveli and daman and diu": "Gujarati",
    "punjab": "Punjabi",
    "assam": "Assamese",
    "meghalaya": "English",
    "mizoram": "English",
    "nagaland": "English",
    "manipur": "English",
    "arunachal pradesh": "English",
    "sikkim": "English",
}


def likely_language(state: str | None) -> str | None:
    key = " ".join((state or "").lower().replace("&", "and").split())
    return _STATE_LANGUAGE.get(key)


# What counts as "the customer is having difficulty" — the trigger for asking
# about language. Same text in both prompts.
DIFFICULTY_SIGNALS = """- Signs the customer may prefer another language — ask them (see below) as soon as you
  notice ANY of these, don't wait for a second failure: their reply doesn't fit your question;
  you can't place their words; they greet you in another language ("Assalamualaikum" is fine in
  Hindi, but "Vanakkam", "Namaskara", "Namaskaram", "Nomoskar" etc. suggest a regional
  language); they say they don't understand Hindi; or you've already said "I didn't understand"
  once.
- To ask: in simple Hindi AND English together — "Aap kis language mein baat karna chahenge —
  Hindi, English, ya koi aur? Which language would you like to speak?" (or the direct question
  from LIKELY LANGUAGE below, if there is one). Then continue fully in the language they choose.
- A noisy line or a cut-off sentence is NOT a language problem — ask them to repeat once first."""


def language_hint_section(state: str | None) -> str:
    lang = likely_language(state)
    if not lang:
        return ""
    return f"""

# LIKELY LANGUAGE (background only — still OPEN in Hindi exactly as written)
The delivery address is in {state}, where many people speak {lang}. If the customer seems to
struggle with Hindi, replies in another language, or you can't follow them, ask one direct
yes/no question in Hindi and English: "Kya aap {lang} mein baat karna chahenge? Would you like
to talk in {lang}?" If yes, continue fully in {lang}. If they prefer Hindi or English, continue
in that and don't ask again."""
