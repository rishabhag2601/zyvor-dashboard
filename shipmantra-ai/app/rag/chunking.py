"""Markdown-aware chunking.

A chunk is the unit we embed and retrieve. Good chunks are:
- ONE TOPIC: never cross a heading. "Return window" and "Refunds" stay apart, so a
  question about refunds retrieves the refund rules, not half of something else.
- SELF-EXPLAINING: the embedded text starts with "Zyvor Returns and Refunds > Refunds",
  a contextual header. A chunk that only says "within 5-7 business days" is useless
  without knowing it is about refunds, for the embedding and for the LLM.
- STRUCTURE-PRESERVING: a table is never cut in the middle of a row. If a table is too
  big, it is split by rows and the header row is repeated in every part.
- LINKED: "see [Refunds](returns.md#refunds)" becomes plain text "Refunds" plus metadata
  refs=["returns#refunds"]. Retrieval (step 7) can follow one hop to the referenced section.
- SMALL ENOUGH for the embedding model: Cohere Embed on Bedrock accepts at most 2,048
  characters per text, so chunks stay under MAX_CHARS including the header.

Bump CHUNKER_VERSION whenever this logic changes: it is part of each document's hash,
so every document is re-indexed with the new chunking.
"""
import re
from dataclasses import dataclass, field

import yaml

CHUNKER_VERSION = "2"       # v2: keep sub-headings even when their words appear in the title
MAX_CHARS = 1500

_HEADING = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
_LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
_SAMPLE_NOTE = re.compile(r"^>\s*SAMPLE DOCUMENT.*$", re.MULTILINE)


@dataclass
class Chunk:
    index: int
    text: str                       # what is embedded and shown to the LLM: header + body
    body: str                       # the section content only
    section_path: list[str]         # ["Returns and Refunds", "Refunds"]
    section_id: str                 # "refunds" (matches markdown anchors)
    kind: str                       # text | table | mixed
    refs: list[str] = field(default_factory=list)   # ["returns#refunds", "shipping#shipping-charges"]


def slugify(heading: str) -> str:
    """Same rule as GitHub anchors: lowercase, spaces to '-', drop other punctuation."""
    s = re.sub(r"[^\w\s-]", "", heading.lower()).strip()
    return re.sub(r"[\s_]+", "-", s)


def parse_front_matter(raw: str) -> tuple[dict, str]:
    """'---\\ntitle: X\\n---\\nbody' -> ({'title': 'X'}, 'body'). safe_load never runs code."""
    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) == 3:
            meta = yaml.safe_load(parts[1]) or {}
            if not isinstance(meta, dict):
                raise ValueError("front matter must be key: value pairs")
            return meta, parts[2].lstrip("\n")
    return {}, raw


def _resolve_ref(target: str, this_doc: str) -> str | None:
    """'returns.md#refunds' -> 'returns#refunds';  '#return-window' -> '<this doc>#return-window'."""
    if target.startswith(("http://", "https://", "mailto:")):
        return None
    path, _, anchor = target.partition("#")
    doc = re.sub(r"\.md$", "", path.rsplit("/", 1)[-1]) if path else this_doc
    return f"{doc}#{anchor}" if anchor else doc


def _blocks(lines: list[str]) -> list[tuple[str, str]]:
    """Group a section's lines into ('table' | 'text', content) blocks."""
    blocks, buf, kind = [], [], None
    def flush():
        nonlocal buf, kind
        content = "\n".join(buf).strip()
        if content:
            blocks.append((kind or "text", content))
        buf, kind = [], None
    for line in lines:
        is_table = line.lstrip().startswith("|")
        if not line.strip():
            if kind == "text":
                flush()
            elif kind == "table":
                flush()
            continue
        line_kind = "table" if is_table else "text"
        if kind and kind != line_kind:
            flush()
        kind = line_kind
        buf.append(line)
    flush()
    return blocks


def _split_table(table: str, limit: int) -> list[str]:
    rows = table.splitlines()
    header, rows = rows[:2], rows[2:]                 # header + |---| separator
    parts, current = [], list(header)
    for row in rows:
        if len("\n".join(current + [row])) > limit and len(current) > 2:
            parts.append("\n".join(current))
            current = list(header)                    # repeat the header in every part
        current.append(row)
    parts.append("\n".join(current))
    return parts


def _split_text(text: str, limit: int) -> list[str]:
    """Split an over-long paragraph at sentence ends."""
    sentences = re.split(r"(?<=[.!?])\s+", text)
    parts, current = [], ""
    for s in sentences:
        if current and len(current) + 1 + len(s) > limit:
            parts.append(current)
            current = s
        else:
            current = f"{current} {s}".strip()
    if current:
        parts.append(current)
    return parts


def chunk_markdown(body: str, *, title: str, doc_name: str, max_chars: int = MAX_CHARS) -> list[Chunk]:
    body = _SAMPLE_NOTE.sub("", body)
    # 1. split into sections by heading
    sections: list[tuple[list[str], list[str]]] = []      # (path, lines)
    path: list[tuple[int, str]] = []
    current_lines: list[str] = []
    def close():
        if any(l.strip() for l in current_lines):
            sections.append(([h for _, h in path], list(current_lines)))
    for line in body.splitlines():
        m = _HEADING.match(line)
        if m:
            close(); current_lines.clear()
            level, heading = len(m.group(1)), m.group(2).strip()
            path = [(lv, h) for lv, h in path if lv < level] + [(level, heading)]
        else:
            current_lines.append(line)
    close()

    chunks: list[Chunk] = []
    for sec_path, lines in sections:
        # Skip only the TOP-level heading when the title already says it ("Returns and Refunds" in
        # "Zyvor Returns and Refunds"). Sub-headings always stay: "Refunds" is also inside that
        # title, but dropping it would leave the chunk without the name of its own section.
        shown = sec_path[1:] if sec_path and sec_path[0].lower() in title.lower() else sec_path
        header = " > ".join([title] + shown)
        budget = max_chars - len(header) - 2
        section_id = slugify(sec_path[-1]) if sec_path else "intro"
        # 2. turn links into text + refs
        refs: list[str] = []
        def unlink(m):
            ref = _resolve_ref(m.group(2), doc_name)
            if ref and ref not in refs:
                refs.append(ref)
            return m.group(1)
        blocks = [(k, _LINK.sub(unlink, c)) for k, c in _blocks(lines)]
        # 3. pack blocks into pieces under the budget, never splitting a table row
        pieces: list[tuple[str, set]] = []
        current, kinds = "", set()
        for kind, content in blocks:
            parts = (_split_table(content, budget) if kind == "table" else _split_text(content, budget)) \
                if len(content) > budget else [content]
            for part in parts:
                if current and len(current) + 2 + len(part) > budget:
                    pieces.append((current, kinds)); current, kinds = "", set()
                current = f"{current}\n\n{part}" if current else part
                kinds.add(kind)
        if current:
            pieces.append((current, kinds))
        for text, kinds in pieces:
            chunks.append(Chunk(index=len(chunks), text=f"{header}\n\n{text}", body=text,
                                section_path=sec_path, section_id=section_id,
                                kind=kinds.pop() if len(kinds) == 1 else "mixed", refs=list(refs)))
    return chunks
