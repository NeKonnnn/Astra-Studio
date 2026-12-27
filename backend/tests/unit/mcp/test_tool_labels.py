from backend.mcp.tool_labels import attach_display_labels, tool_display_labels


def test_browser_click_labels():
    labels = tool_display_labels("browser_click")
    assert "Клик" in labels["running"]
    assert labels["completed"]


def test_qualified_browser_name():
    labels = tool_display_labels("playwright__browser_screenshot", qualified_name="playwright__browser_screenshot")
    assert "Скриншот" in labels["running"]


def test_subagent_with_name():
    labels = tool_display_labels("subagent", arguments={"agent_name": "Аналитик"})
    assert "Аналитик" in labels["running"]


def test_attach_on_start_and_end():
    start = attach_display_labels({"type": "mcp_tool_start", "tool": "bash"})
    assert start["display_label"] == start["display_labels"]["running"]
    end = attach_display_labels({"type": "mcp_tool_end", "tool": "bash"}, success=True)
    assert end["display_label"] == end["display_labels"]["completed"]
    fail = attach_display_labels({"type": "mcp_tool_end", "tool": "bash"}, success=False)
    assert fail["display_label"] == fail["display_labels"]["failed"]
