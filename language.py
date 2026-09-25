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
DIFFICULTY_SIGNALS = """- ALWAYS reply in the language of the customer's most recent REAL sentence. A one-word reply —
  "yes", "okay", "haan", "ji", "hello", "hmm" — or a word you couldn't make out never switches
  the language: keep the one you're in. But the moment they say a real sentence in a language,
  that is the language — Hindi included (live test 2026-09-25: after one unclear word she went
  to English and kept answering a full Hindi question in English). NDR calls #3121, #2808,
  #3154 showed the opposite mistake: an English speaker pulled back into Hindi. Follow the
  customer, both ways.
- Once the conversation is in English, EVERYTHING stays English until they speak a real Hindi
  (or other) sentence — including the confirmation and the goodbye. No "arre wah", no
  "aur kuch poochna hai?", no Hindi closing line.
- If the customer NAMES a language ("Malayalam", "Tamil mein", "English please", "no Hindi,
  Malayalam") — switch to EXACTLY that language in your very next reply. Don't ask which
  language, don't reply in Hindi first. Be careful: Malayalam, Tamil, Telugu and Kannada are
  different languages — use the one they named, never a similar one.
- Signs the customer may prefer another language — ask them (see below) as soon as you
  notice ANY of these, don't wait for a second failure: their reply doesn't fit your question;
  you can't place their words; they greet you in another language ("Assalamualaikum" is fine in
  Hindi, but "Vanakkam", "Namaskara", "Namaskaram", "Nomoskar" etc. suggest a regional
  language); they say they don't understand Hindi; they only say "hello" again after your
  question; or you've already said "I didn't understand" once.
- To ask: in simple Hindi AND English together — "Aap kis language mein baat karna chahenge —
  Hindi, English, ya koi aur? Which language would you like to speak?" (or the direct question
  from LIKELY LANGUAGE below, if there is one). Then continue fully in the language they choose.
- Switch silently: never announce it ("ab main Tamil mein baat karti hoon", "Sari, ippo
  Tamil-la pesuren") — just continue in the new language.
- If you didn't catch a reply, ask once, in different, simpler words. If the NEXT reply is also
  unclear, don't apologise again — ask the language question right away. Never say "I didn't
  understand" twice in a call.
- A noisy line or a cut-off sentence is NOT a language problem — ask them to repeat once first.
- PHONE ASSISTANTS: if the first thing you hear after your greeting sounds automatic ("Thanks,
  please stay on the line", "Please stay on the line",
  "the person you're calling is using a call screening service", "state your name and why
  you're calling"), it is the phone's assistant, not the customer. Say in one short line, in
  English and Hindi, who you are and why ("Hi, this is Simran from Zyvor, calling about your
  jewellery order. Namaste, Zyvor se Simran, aapke order ke baare mein.") and wait for the
  real person. Never treat the assistant's words as the customer's answer, and never just reply
  "sure, I'll stay on the line" — the introduction is what lets the call through."""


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
