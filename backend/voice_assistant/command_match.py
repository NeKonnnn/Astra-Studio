"""Локальный разбор команд по каталогу: синонимы, слоты и узкий Левенштейн."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_SLOT_RE = re.compile(r"\{([a-zA-Z]+)\}")
_CATALOG_PATH = Path(__file__).with_name("command_catalog.json")


def _norm(text: str) -> str:
    t = (text or "").lower().replace("ё", "е")
    t = re.sub(r"[^\w\s]+", " ", t, flags=re.UNICODE)
    return re.sub(r"\s+", " ", t).strip()


@lru_cache(maxsize=1)
def load_catalog() -> Dict[str, Any]:
    return json.loads(_CATALOG_PATH.read_text(encoding="utf-8"))


def strip_command_fillers(raw: str) -> str:
    fillers = set(load_catalog().get("fillers") or [])
    inline = {"пожалуйста", "прошу"}
    words = [w for w in _norm(raw).split(" ") if w and w not in inline]
    while words and words[0] in fillers:
        words.pop(0)
    while words and words[-1] in fillers:
        words.pop()
    return " ".join(words)


def catalog_command_hints() -> List[str]:
    return list(load_catalog().get("commandHints") or [])


def _levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(cur[-1] + 1, prev[j] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _max_distance(length: int) -> int:
    if length < 8:
        return 0
    if length < 18:
        return 1
    return 2


def _close_enough(said: str, phrase: str) -> Optional[int]:
    distance = _levenshtein(said, phrase)
    limit = _max_distance(max(len(said), len(phrase)))
    if distance > limit:
        return None
    if distance / max(len(said), len(phrase), 1) > 0.2:
        return None
    return distance


def _hit(intent: Dict[str, Any], params: Dict[str, Any], text: str, confidence: float) -> Dict[str, Any]:
    return {
        "intent": intent["id"],
        "params": params,
        "confidence": confidence,
        "confirm_phrase": intent.get("confirmPhrase") or "Готово",
        "raw_text": text,
    }


def _match_exact(text: str) -> Optional[Dict[str, Any]]:
    for intent in load_catalog().get("intents") or []:
        for phrase in intent.get("phrases") or []:
            if _norm(phrase.get("text") or "") == text:
                return _hit(intent, dict(phrase.get("params") or {}), text, 0.96)
    return None


def _split_slot(template: str) -> Optional[Tuple[str, str]]:
    match = _SLOT_RE.search(template or "")
    if not match:
        return None
    return _norm(template[: match.start()]), match.group(1)


def _match_slots(text: str, fuzzy: bool) -> Optional[Dict[str, Any]]:
    best: Optional[Tuple[Dict[str, Any], Dict[str, Any], int]] = None
    tie = False
    for intent in load_catalog().get("intents") or []:
        for phrase in intent.get("slots") or []:
            parsed = _split_slot(phrase.get("text") or "")
            if not parsed or not parsed[0]:
                continue
            prefix, slot = parsed
            distance = 0
            rest = ""
            if text == prefix:
                continue
            if text.startswith(prefix + " "):
                rest = text[len(prefix) :].strip()
            elif fuzzy and not intent.get("strict"):
                window = " ".join(text.split(" ")[: len(prefix.split(" "))])
                scored = _close_enough(window, prefix)
                if scored is None:
                    continue
                distance = scored
                rest = text[len(window) :].strip()
            else:
                continue
            if not rest:
                continue
            params = dict(phrase.get("params") or {})
            params[slot] = rest
            if best is None or distance < best[2]:
                best = (intent, params, distance)
                tie = False
            elif best is not None and distance == best[2] and best[0]["id"] != intent["id"]:
                tie = True
    if best is None or tie:
        return None
    return _hit(best[0], best[1], text, 0.84 if fuzzy else 0.93)


def _match_fuzzy(text: str) -> Optional[Dict[str, Any]]:
    best: Optional[Tuple[Dict[str, Any], Dict[str, Any], int]] = None
    tie = False
    for intent in load_catalog().get("intents") or []:
        if intent.get("strict"):
            continue
        for phrase in intent.get("phrases") or []:
            normalized = _norm(phrase.get("text") or "")
            distance = _close_enough(text, normalized)
            if distance is None or distance == 0:
                continue
            if best is None or distance < best[2]:
                best = (intent, phrase, distance)
                tie = False
            elif best is not None and distance == best[2] and best[0]["id"] != intent["id"]:
                tie = True
    if best is None or tie:
        return None
    return _hit(best[0], dict(best[1].get("params") or {}), text, 0.8)


def match_catalog_intent(raw_text: str) -> Optional[Dict[str, Any]]:
    text = strip_command_fillers(raw_text)
    if not text:
        return None
    return (
        _match_exact(text)
        or _match_slots(text, False)
        or _match_fuzzy(text)
        or _match_slots(text, True)
    )
