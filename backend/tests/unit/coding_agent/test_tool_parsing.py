"""Unit tests for coding tool call parsing from model text."""

from __future__ import annotations

from backend.coding_agent.tool_parsing import extract_tool_calls_from_content, parse_tool_blocks


def test_parse_tool_call_json_block():
    text = (
        'prefix\n<tool_call>\n'
        '{"name": "write_file", "arguments": {"path": "a.py", "content": "x"}}\n'
        "</tool_call>\n"
    )
    calls = extract_tool_calls_from_content(text)
    assert len(calls) == 1
    assert calls[0].name == "write_file"
    assert calls[0].arguments["path"] == "a.py"


def test_parse_xml_invoke_write_file():
    text = (
        "<function_calls>\n"
        '<invoke name="write_file">\n'
        '<parameter name="path">main.py</parameter>\n'
        '<parameter name="content">print(1)</parameter>\n'
        "</invoke>\n"
        "</function_calls>"
    )
    calls = extract_tool_calls_from_content(text)
    assert len(calls) == 1
    assert calls[0].name == "write_file"
    assert calls[0].arguments["path"] == "main.py"
    assert "print(1)" in calls[0].arguments["content"]


def test_parse_bracket_tool_call():
    text = '[TOOL_CALL] {"name": "ls", "arguments": {"path": "."}} [/TOOL_CALL]'
    calls = extract_tool_calls_from_content(text)
    assert len(calls) == 1
    assert calls[0].name == "ls"


def test_parse_fenced_write_file():
    text = '```write_file\n{"path": "f.txt", "content": "hi"}\n```'
    blocks = parse_tool_blocks(text)
    assert blocks and blocks[0].tool_type == "write_file"
    calls = extract_tool_calls_from_content(text)
    assert calls and calls[0].name == "write_file"


def test_parse_empty_returns_nothing():
    assert extract_tool_calls_from_content("") == []
    assert extract_tool_calls_from_content("просто текст без tools") == []


def test_parse_qwen_function_parameter_write_file():
    text = (
        "<tool_call>\n"
        "<function=write_file>\n"
        "<parameter=path>\nsnake_game.py\n</parameter>\n"
        "<parameter=content>\nprint('hi')\n</parameter>\n"
        "</function>\n"
        "</tool_call>"
    )
    calls = extract_tool_calls_from_content(text)
    assert len(calls) == 1
    assert calls[0].name == "write_file"
    assert calls[0].arguments["path"] == "snake_game.py"
    assert "print('hi')" in calls[0].arguments["content"]
