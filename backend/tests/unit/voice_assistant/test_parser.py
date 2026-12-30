"""Разбор голосовых команд: вопрос без LLM, служебный вызов с выключенным мышлением."""

import pytest

from backend.voice_assistant.catalog import match_rules
from backend.voice_assistant.parser import (
    is_incomplete_voice_command,
    looks_like_voice_command,
    parse_voice_intent,
)

pytestmark = pytest.mark.unit


def test_catalog_understands_synonyms_fillers_and_typos():
    assert match_rules("покажи список агентов")["params"]["path"] == "/gallery?tab=agents"
    assert match_rules("пожалуйста открой галерею агентов")["params"]["path"] == "/gallery?tab=agents"
    assert match_rules("открой галерею агентоф")["params"]["path"] == "/gallery?tab=agents"
    assert match_rules("открой пожалуйста настройки чатов")["params"]["section"] == "chats"
    assert match_rules("стол") is None
    assert match_rules("какая погода в москве") is None


def test_mcp_list_and_use_phrases():
    assert match_rules("покажи mcp")["intent"] == "listMcp"
    assert match_rules("какие mcp подключены")["intent"] == "listMcp"
    assert match_rules("список mcp")["intent"] == "listMcp"
    assert match_rules("используй mcp")["intent"] == "listMcp"
    used = match_rules("используй mcp jira")
    assert used["intent"] == "toggleMcp"
    assert used["params"]["server"] == "jira"
    assert used["params"]["enabled"] is True
    assert match_rules("открой mcp")["intent"] == "openToolsPanel"
    assert match_rules("сделай задачу создать тикет с помощью mcp jira") is None


def test_gallery_navigation_uses_gallery_tabs():
    assert match_rules("открой галерею агентов")["params"]["path"] == "/gallery?tab=agents"
    assert match_rules("открой галерею скиллов")["params"]["path"] == "/gallery?tab=skills"
    assert match_rules("открой галерею плагинов")["params"]["path"] == "/gallery?tab=plugins"
    assert match_rules("открой галерею базы знаний")["params"]["path"] == "/gallery?tab=knowledge-bases"
    assert match_rules("открой страницу навыков")["params"]["path"] == "/gallery?tab=skills"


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

    local = parse_voice_intent("открой пожалуйста настройки чатов", ask_agent=fake_ask)
    assert local["intent"] == "openSettings"
    assert local["params"]["section"] == "chats"
    assert captured == {}

    result = parse_voice_intent("открой боковую панель настроек", ask_agent=fake_ask)
    assert result["intent"] == "openSettings"
    assert captured.get("enable_thinking") is False
    assert captured.get("service_call") is True
    assert captured.get("streaming") is False
