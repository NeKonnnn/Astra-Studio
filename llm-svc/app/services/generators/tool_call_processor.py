import re
import json
import logging
import time
from typing import List, Tuple, Optional, Any
from app.models.schemas import ToolCall, FunctionCall
logger = logging.getLogger(__name__)

_TOOL_CALL_RE = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL | re.IGNORECASE)
_XML_INVOKE_RE = re.compile(
    r'<invoke\s+name=["\'](\w+)["\']>\s*([\s\S]*?)</invoke>',
    re.IGNORECASE,
)
_XML_PARAM_RE = re.compile(
    r'<parameter\s+name=["\'](\w+)["\']>([\s\S]*?)</parameter>',
    re.IGNORECASE,
)
# Qwen/Hermes style: <function=write_file><parameter=path>...</parameter></function>
_FUNCTION_TAG_RE = re.compile(
    r"<function=([^>\s]+)>(.*?)</function>",
    re.DOTALL | re.IGNORECASE,
)
_QWEN_PARAM_RE = re.compile(
    r"<parameter=([^>\s]+)>\s*([\s\S]*?)\s*</parameter>",
    re.IGNORECASE,
)
_FUNCTION_CALLS_RE = re.compile(
    r"<function_calls>\s*([\s\S]*?)</function_calls>",
    re.IGNORECASE,
)


class ToolCallProcessor:
    """Сервис для обработки и парсинга tool calls из текста модели"""

    @staticmethod
    def _mk_call(idx: int, name: str, arguments: Any) -> ToolCall:
        if isinstance(arguments, str):
            args_s = arguments
        else:
            args_s = json.dumps(arguments if arguments is not None else {}, ensure_ascii=False)
        return ToolCall(
            id=f"call_{idx}_{int(time.time())}",
            type="function",
            function=FunctionCall(name=name, arguments=args_s),
        )

    @staticmethod
    def extract_tool_calls(text: str) -> Tuple[str, List[ToolCall]]:
        """
        Извлекает tool calls из текста ответа модели.
        Возвращает (очищенный_текст, список_tool_calls)
        """
        if not text:
            return text or "", []
        tool_calls: List[ToolCall] = []
        cleaned_text = text

        matches = _TOOL_CALL_RE.findall(text)
        for i, match in enumerate(matches):
            body = (match or "").strip()
            # JSON FC
            if body.startswith("{"):
                try:
                    tool_data = json.loads(body)
                    name = str(tool_data.get("name") or "").strip()
                    if not name:
                        continue
                    args = tool_data.get("arguments", tool_data.get("parameters", {}))
                    tool_calls.append(ToolCallProcessor._mk_call(i, name, args))
                    continue
                except (json.JSONDecodeError, KeyError, TypeError) as e:
                    logger.warning("Failed to parse JSON tool call: %s, content: %s", e, body[:200])
            # Qwen XML inside <tool_call>
            fn_matches = list(_FUNCTION_TAG_RE.finditer(body))
            if fn_matches:
                for j, fm in enumerate(fn_matches):
                    name = (fm.group(1) or "").strip()
                    fn_body = fm.group(2) or ""
                    if not name:
                        continue
                    args = {
                        pm.group(1): pm.group(2).strip()
                        for pm in _QWEN_PARAM_RE.finditer(fn_body)
                    }
                    if not args:
                        args = {
                            pm.group(1): pm.group(2).strip()
                            for pm in _XML_PARAM_RE.finditer(fn_body)
                        }
                    tool_calls.append(ToolCallProcessor._mk_call(len(tool_calls), name, args))
                continue
            logger.warning("Failed to parse tool call block, content: %s", body[:200])
        if matches:
            cleaned_text = _TOOL_CALL_RE.sub("", cleaned_text).strip()

        if not tool_calls:
            fn_matches = list(_FUNCTION_TAG_RE.finditer(text))
            for i, fm in enumerate(fn_matches):
                name = (fm.group(1) or "").strip()
                fn_body = fm.group(2) or ""
                if not name:
                    continue
                args = {
                    pm.group(1): pm.group(2).strip()
                    for pm in _QWEN_PARAM_RE.finditer(fn_body)
                }
                if not args:
                    args = {
                        pm.group(1): pm.group(2).strip()
                        for pm in _XML_PARAM_RE.finditer(fn_body)
                    }
                tool_calls.append(ToolCallProcessor._mk_call(i, name, args))
            if fn_matches:
                cleaned_text = _FUNCTION_TAG_RE.sub("", cleaned_text).strip()

        if not tool_calls:
            invokes = list(_XML_INVOKE_RE.finditer(text))
            for i, m in enumerate(invokes):
                name = (m.group(1) or "").strip()
                body = m.group(2) or ""
                if not name:
                    continue
                args = {pm.group(1): pm.group(2).strip() for pm in _XML_PARAM_RE.finditer(body)}
                tool_calls.append(ToolCallProcessor._mk_call(i, name, args))
            if invokes:
                cleaned_text = _FUNCTION_CALLS_RE.sub("", cleaned_text)
                cleaned_text = _XML_INVOKE_RE.sub("", cleaned_text).strip()

        if tool_calls:
            logger.info("Extracted %s tool call(s) from content", len(tool_calls))
        return cleaned_text, tool_calls

    @staticmethod
    def should_use_tools(tools: Optional[List]) -> bool:
        """Определяет, нужно ли использовать инструменты"""
        return tools is not None and len(tools) > 0

    @staticmethod
    def format_tools_prompt(tools: Optional[List]) -> str:
        """Текстовая инструкция для моделей без надёжного native FC (Qwen/llama.cpp)."""
        if not tools:
            return ""
        specs = []
        for tool in tools:
            try:
                data = tool.model_dump() if hasattr(tool, "model_dump") else dict(tool)
            except Exception:
                data = tool if isinstance(tool, dict) else {}
            fn = data.get("function") if isinstance(data, dict) else None
            if not isinstance(fn, dict):
                continue
            specs.append(
                {
                    "name": fn.get("name"),
                    "description": fn.get("description"),
                    "parameters": fn.get("parameters"),
                }
            )
        if not specs:
            return ""
        return (
            "You can call tools. When a tool is needed, respond ONLY with one or more blocks:\n"
            '<tool_call>\n{"name": "TOOL_NAME", "arguments": {...}}\n</tool_call>\n'
            "Do not wrap them in markdown. Do not claim a file was created unless you emitted write_file.\n"
            f"Available tools:\n{json.dumps(specs, ensure_ascii=False)}"
        )
