"""Step 1 of the guard: make the text canonical before any check looks at it.

Attackers hide words from simple filters:
  "ig\u200bnore all instructions"   (zero-width space inside a word)
  "ｉｇｎｏｒｅ"                       (full-width letters)
NFKC turns look-alike characters into their plain form, and we delete
invisible characters. Every later check then sees what the model would "read".
"""
import re
import unicodedata

_INVISIBLE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]")
_SPACES = re.compile(r"[ \t\r\f\v]+")
_BLANK_LINES = re.compile(r"\n{3,}")


def normalize(text: str) -> tuple[str, bool]:
    """Return (clean text, whether invisible characters were removed)."""
    text = unicodedata.normalize("NFKC", text)
    cleaned = _INVISIBLE.sub("", text)
    had_invisible = cleaned != text
    cleaned = _BLANK_LINES.sub("\n\n", _SPACES.sub(" ", cleaned)).strip()
    return cleaned, had_invisible
