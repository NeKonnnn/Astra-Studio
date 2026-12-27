"""Сжатие истории tool-результатов."""

from __future__ import annotations

from backend.coding_agent.context_compact import compact_tool_history, total_message_chars


def test_compact_shrinks_old_tool_results():
    messages = [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "go"},
        {"role": "assistant", "content": "", "tool_calls": []},
        {"role": "tool", "name": "ls", "content": "X" * 5000},
        {"role": "tool", "name": "read_file", "content": "Y" * 5000},
        {"role": "tool", "name": "write_file", "content": "recent-ok"},
    ]
    before = total_message_chars(messages)
    out, changed = compact_tool_history(messages, max_chars=2000, keep_recent_tools=1)
    assert changed is True
    after = total_message_chars(out)
    assert after < before
    assert after <= 2000 or "compacted" in (out[3].get("content") or "")
    # последний tool не должен быть полностью вырезан до пустоты
    assert "recent-ok" in (out[-1].get("content") or "")


def test_compact_noop_under_budget():
    messages = [
        {"role": "user", "content": "hi"},
        {"role": "tool", "name": "ls", "content": "ok"},
    ]
    out, changed = compact_tool_history(messages, max_chars=10_000)
    assert changed is False
    assert out == messages
