"""Разбор голосовых команд: вопрос без LLM, служебный вызов с выключенным мышлением."""

import pytest

from backend.voice_assistant.parser import (
    is_incomplete_voice_command,
    looks_like_voice_command,
    parse_voice_intent,
)

pytestmark = pytest.mark.unit


def test_looks_like_voice_command():
    assert looks_like_voice_command("какая погода") is False
    assert looks_like_voice_command("что такое RAG") is False
    assert looks_like_voice_command("открой пожалуйста настройки чатов") is True
    assert looks_like_voice_command("создай новый диалог") is True


def test_incomplete_bare_verb_skips_llm():
    called = []

    def fake_ask(*_a, **_k):
        called.append(True)
        return '{"intent":"unknown","params":{},"confidence":0.0,"confirm_phrase":"..."}'

    assert is_incomplete_voice_command("открой") is True
    assert is_incomplete_voice_command("открой настройки") is False
    result = parse_voice_intent("открой", ask_agent=fake_ask)
    assert result["intent"] == "unknown"
    assert called == []


def test_parse_skips_llm_for_free_question():
    called = []

    def fake_ask(*_a, **_k):
        called.append(True)
        return '{"intent":"newChat","params":{},"confidence":0.9,"confirm_phrase":"Создаю чат"}'

    result = parse_voice_intent("какая погода в москве", ask_agent=fake_ask)
    assert result["intent"] == "unknown"
    assert called == []


def test_parse_llm_disables_thinking_for_command():
    captured = {}

    def fake_ask(prompt, **kwargs):
        captured["prompt"] = prompt
        captured.update(kwargs)
        return '{"intent":"openSettings","params":{},"confidence":0.8,"confirm_phrase":"Открываю настройки"}'

    result = parse_voice_intent("открой пожалуйста настройки чатов", ask_agent=fake_ask)
    assert result["intent"] == "openSettings"
    assert captured.get("enable_thinking") is False
    assert captured.get("service_call") is True
    assert captured.get("streaming") is False
