"""Robust JSON extraction from LLM responses.

LLMs wrap JSON in markdown fences, add prose, or emit malformed output.
``extract_json`` tolerates all of that and falls back to a known-good payload
instead of crashing the pipeline with an unhandled ``json.JSONDecodeError``.
"""

import json
import re
from typing import Optional


def extract_json(raw: str, fallback: Optional[str] = None) -> dict:
    """Return a dict parsed from an LLM response.

    Strategy: strip markdown fences, then try to parse the whole string; if that
    fails, parse the first balanced ``{...}`` object found. On total failure,
    parse ``fallback`` if provided, otherwise re-raise.
    """
    text = (raw or "").strip()

    # Strip a leading ```/```json fence and any trailing fence.
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()

    for candidate in _json_candidates(text):
        try:
            return json.loads(candidate)
        except (json.JSONDecodeError, ValueError):
            continue

    if fallback is not None:
        return json.loads(fallback)

    raise ValueError(f"Could not extract JSON from LLM response: {text[:200]!r}")


def _json_candidates(text: str):
    """Yield progressively more permissive parse candidates."""
    if text:
        yield text

    # First balanced {...} block (handles prose before/after the JSON).
    start = text.find("{")
    if start != -1:
        depth = 0
        for i in range(start, len(text)):
            ch = text[i]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    yield text[start : i + 1]
                    break
