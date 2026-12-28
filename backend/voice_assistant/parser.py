"""Rule-first + LLM fallback разбор голосовой команды."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, Optional

from backend.settings.logging import get_logger
from backend.voice_assistant.catalog import (
    CONFIRM_PHRASES,
    INTENT_DESCRIPTIONS,
    _norm,
    llm_system_prompt,
    match_rules,
)

_QUESTION_START = re.compile(
    r"^(что|кто|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|чем|куда|откуда)\b"
)
_COMMAND_START = re.compile(
    r"^(открой|открыть|создай|создать|удали|удалить|выбери|включи|выключи|отключи|"
    r"покажи|перейди|напиши|отправь|скажи|найди|поиск|ищи|сбрось|убери|очисти|"
    r"прочитай|озвучь|останови|стоп|прекрати|подключи|используй|поставь|новый|"
    r"закрой|хватит|настройки|инструменты|проект|агент|транскрибатор|конструктор|"
    r"без|disable|enable|send|write|new|delete|stop)\b"
)
_COMPLETE_SHORT = re.compile(
    r"^(стоп|хватит|настройки|инструменты|транскрибатор|конструктор|stop|disable)$"
)
_NEEDS_OBJECT = re.compile(
    r"^(открой|открыть|создай|создать|удали|удалить|выбери|включи|выключи|отключи|"
    r"покажи|перейди|напиши|отправь|скажи|найди|поиск|ищи|сбрось|убери|очисти|"
    r"прочитай|озвучь|останови|прекрати|подключи|используй|поставь|новый|закрой|"
    r"проект|агент|без|enable|send|write|new|delete)$"
)


def looks_like_voice_command(text: str) -> bool:
    """Свободный вопрос не классифицируем вторым LLM-вызовом."""
    from backend.voice_assistant.command_match import (
        catalog_command_hints,
        match_catalog_intent,
        strip_command_fillers,
    )

    cleaned = strip_command_fillers(text) or _norm(text)
    if not cleaned:
        return False
    if _QUESTION_START.search(cleaned):
        return False
    if match_catalog_intent(cleaned):
        return True
    if _COMMAND_START.search(cleaned):
        return True
    words = cleaned.split()
    return len(words) <= 5 and any(hint in cleaned for hint in catalog_command_hints())


def is_incomplete_voice_command(text: str) -> bool:
    """Одно слово-глагол без объекта: LLM-разбор только займёт реплику."""
    from backend.voice_assistant.command_match import strip_command_fillers

    cleaned = strip_command_fillers(text) or _norm(text)
    if not cleaned or " " in cleaned:
        return False
    if _COMPLETE_SHORT.search(cleaned):
        return False
    return bool(_NEEDS_OBJECT.search(cleaned))


logger = get_logger(__name__)

_JSON_RE = re.compile(r"\{[\s\S]*\}")


def _extract_json(raw: str) -> Optional[Dict[str, Any]]:
    if not raw:
        return None
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        data = json.loads(text)
        return data if isinstance(data, dict) else None
    except Exception:
        m = _JSON_RE.search(text)
        if not m:
            return None
        try:
            data = json.loads(m.group(0))
            return data if isinstance(data, dict) else None
        except Exception:
            return None


def _normalize_result(data: Dict[str, Any]) -> Dict[str, Any]:
    intent = str(data.get("intent") or "unknown").strip()
    if intent not in INTENT_DESCRIPTIONS:
        intent = "unknown"
    params = data.get("params") if isinstance(data.get("params"), dict) else {}
    try:
        confidence = float(data.get("confidence", 0.5))
    except (TypeError, ValueError):
        confidence = 0.5
    confirm = data.get("confirm_phrase") or CONFIRM_PHRASES.get(intent, "Готово")
    return {
        "intent": intent,
        "params": params,
        "confidence": max(0.0, min(1.0, confidence)),
        "confirm_phrase": str(confirm),
    }


def parse_voice_intent(text: str, *, ask_agent=None, model_path: Optional[str] = None) -> Dict[str, Any]:
    """Разобрать текст команды в intent.

    Сначала локальные правила (быстро), затем короткий LLM-вызов при необходимости.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        return {
            "intent": "unknown",
            "params": {},
            "confidence": 0.0,
            "confirm_phrase": CONFIRM_PHRASES["unknown"],
        }

    ruled = match_rules(cleaned)
    if ruled:
        return ruled

    if (
        not ask_agent
        or not looks_like_voice_command(cleaned)
        or is_incomplete_voice_command(cleaned)
    ):
        return {
            "intent": "unknown",
            "params": {},
            "confidence": 0.0,
            "confirm_phrase": CONFIRM_PHRASES["unknown"],
        }

    try:
        raw = ask_agent(
            cleaned,
            history=[],
            streaming=False,
            model_path=model_path,
            system_prompt=llm_system_prompt(),
            enable_thinking=False,
            service_call=True,
            max_tokens=256,
        )
        parsed = _extract_json(raw if isinstance(raw, str) else str(raw))
        if parsed:
            return _normalize_result(parsed)
    except Exception:
        logger.exception("voice_assistant LLM parse failed")

    return {
        "intent": "unknown",
        "params": {},
        "confidence": 0.0,
        "confirm_phrase": CONFIRM_PHRASES["unknown"],
    }
