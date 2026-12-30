"""Live-пайплайн голосового помощника: streaming ask + TTS status."""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from backend.settings.logging import get_logger

logger = get_logger(__name__)

ASK_SYSTEM = (
    "Ты голосовой помощник AstraChat. Отвечай кратко вслух: 1–3 предложения, "
    "без markdown, без списков и emoji. Язык ответа — русский."
)

ASK_MCP_SYSTEM = (
    ASK_SYSTEM
    + " Если для ответа нужны инструменты MCP, вызови их. "
    "Итог скажи коротко, одним-тремя предложениями."
)

VOICE_MCP_MAX_TOKENS = 700
VOICE_MCP_HEARTBEAT_SEC = 15
VOICE_MCP_OUTAGE_SPEAK = "Не удалось получить ответ модели. Повторите вопрос."

SILERO_VOICES_RU = ["baya", "xenia", "kseniya", "aidar", "eugene"]


def _tts_base_url() -> Optional[str]:
    url = (os.getenv("SVC_TTS_URL") or "").strip().rstrip("/")
    return url or None


async def fetch_tts_status() -> Dict[str, Any]:
    """Статус Silero TTS + список голосов (для UI голосового помощника)."""
    base = _tts_base_url()
    if not base:
        # fallback через llm client, если env не задан
        try:
            from backend.llm_client import get_llm_service

            service = await get_llm_service()
            base = getattr(getattr(service, "client", None), "tts_url", None)
        except Exception:
            logger.exception("[VA] tts status: cannot resolve TTS URL")
            base = None

    if not base:
        return {
            "available": False,
            "status": "unavailable",
            "engine": "silero",
            "error": "SVC_TTS_URL не задан",
            "voices": {"ru": SILERO_VOICES_RU},
            "blocked": True,
            "hint": "TTS-сервис не сконфигурирован. Будет использован голос браузера.",
        }

    health: Dict[str, Any] = {}
    voices: Dict[str, Any] = {"ru": SILERO_VOICES_RU}
    error: Optional[str] = None
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            # Канонический health в SVC-SPEECH-SYNT: /v1/tts/health
            for path in ("/v1/tts/health", "/v1/health"):
                try:
                    r = await client.get(f"{base}{path}")
                    if r.status_code < 500:
                        health = r.json() if r.headers.get("content-type", "").startswith("application/json") else {
                            "status": "ok" if r.is_success else "unhealthy",
                            "http_status": r.status_code,
                        }
                        if r.is_success:
                            break
                except Exception:
                    continue
            try:
                rv = await client.get(f"{base}/v1/tts/voices")
                if rv.is_success:
                    data = rv.json()
                    if isinstance(data.get("voices"), dict):
                        voices = data["voices"]
            except Exception:
                logger.debug("[VA] tts voices fetch failed", exc_info=True)
    except Exception as e:
        error = str(e)
        logger.warning("[VA] tts status error: %s", e)

    status = str(health.get("status") or ("unhealthy" if error else "unknown"))
    available = status in {"healthy", "ok", "up"} and not error
    blocked = not available

    omnivoice: Dict[str, Any] = {"available": False, "ready": False, "status": "unknown"}
    try:
        from backend.voice_assistant.omnivoice_client import fetch_omnivoice_health

        omnivoice = await fetch_omnivoice_health()
    except Exception:
        logger.debug("[VA] omnivoice status skipped", exc_info=True)

    return {
        "available": available,
        "blocked": blocked,
        "status": status if not error else "unreachable",
        "engine": "silero",
        "health": health,
        "voices": voices,
        "error": error,
        "hint": (
            None
            if available
            else "Silero недоступен или заблокирован. Голосовой помощник будет использовать speechSynthesis браузера."
        ),
        "omnivoice": omnivoice,
    }


def _sse(payload: Dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


async def _iter_mcp_ask_sse(
    text: str,
    *,
    user: Dict[str, Any],
    tool_ids: List[str],
    chat_id: Optional[str],
    model_path: str,
) -> AsyncIterator[str]:
    """MCP agent loop для голосового ask. Пустой генератор — нужен fallback на обычный ask."""
    from backend.mcp.chat_integration import run_mcp_for_chat

    queue: asyncio.Queue = asyncio.Queue()
    loop = asyncio.get_running_loop()
    stop = {"flag": False}
    streamed = {"flag": False}

    def _cb(chunk: str, acc: str, role: str = "content") -> bool:
        if stop["flag"]:
            return False
        if role in {"reasoning", "heartbeat"}:
            return True
        if not chunk:
            return True
        streamed["flag"] = True
        loop.call_soon_threadsafe(queue.put_nowait, ("token", chunk, acc or chunk))
        return True

    async def _run() -> None:
        try:
            result = await run_mcp_for_chat(
                tool_ids=tool_ids,
                user_message=text.strip(),
                history=[],
                system_prompt=ASK_MCP_SYSTEM,
                model_path=model_path,
                user=user,
                chat_id=chat_id,
                temperature=0.4,
                max_tokens=VOICE_MCP_MAX_TOKENS,
                enable_thinking=False,
                should_stop=lambda: stop["flag"],
                stream_callback=_cb,
            )
            if result is None:
                loop.call_soon_threadsafe(queue.put_nowait, ("skip", "", ""))
                return
            content = (result.content or "").strip()
            try:
                from backend.llm_providers.routing import is_llm_outage_text

                if is_llm_outage_text(content):
                    content = VOICE_MCP_OUTAGE_SPEAK
            except Exception:
                logger.debug("[VA] outage text check skipped", exc_info=True)
            # content_streamed=True не значит, что голос получил токены:
            # стрим мог закрыться пустым, а текст остаться только в result.content.
            if content and not streamed["flag"]:
                loop.call_soon_threadsafe(queue.put_nowait, ("token", content, content))
            if not content and not streamed["flag"]:
                if result.tool_calls_executed:
                    content = VOICE_MCP_OUTAGE_SPEAK
                    loop.call_soon_threadsafe(
                        queue.put_nowait, ("token", content, content)
                    )
                else:
                    loop.call_soon_threadsafe(queue.put_nowait, ("skip", "", ""))
                    return
            loop.call_soon_threadsafe(queue.put_nowait, ("done", "", ""))
        except Exception:
            logger.exception("[VA] mcp ask failed")
            # Не уходим в обычный ask: он не видит уже найденные MCP-результаты
            # и отвечает «нет доступа к текущей погоде».
            if streamed["flag"]:
                loop.call_soon_threadsafe(queue.put_nowait, ("done", "", ""))
            else:
                loop.call_soon_threadsafe(
                    queue.put_nowait,
                    ("token", VOICE_MCP_OUTAGE_SPEAK, VOICE_MCP_OUTAGE_SPEAK),
                )
                loop.call_soon_threadsafe(queue.put_nowait, ("done", "", ""))

    task = asyncio.create_task(_run())
    yield _sse({"type": "status", "phase": "executing"})
    produced = False
    getter = None
    try:
        while True:
            getter = asyncio.ensure_future(queue.get())
            while not getter.done():
                finished, _pending = await asyncio.wait(
                    {getter}, timeout=VOICE_MCP_HEARTBEAT_SEC
                )
                if getter not in finished:
                    yield _sse({"type": "status", "phase": "executing"})
            kind, chunk, acc = getter.result()
            getter = None
            if kind == "token":
                produced = True
                yield _sse({"type": "token", "chunk": chunk, "text": acc})
            elif kind == "done":
                produced = True
                yield _sse({"type": "done"})
                break
            elif kind == "skip":
                break
    finally:
        stop["flag"] = True
        if getter is not None and not getter.done():
            getter.cancel()
        if not task.done():
            task.add_done_callback(lambda _f: None)
    if not produced:
        return


async def iter_ask_sse(
    text: str,
    *,
    ask_agent,
    model_path: Optional[str] = None,
    tool_ids: Optional[List[str]] = None,
    user: Optional[Dict[str, Any]] = None,
    chat_id: Optional[str] = None,
) -> AsyncIterator[str]:
    """SSE-события: token / done / error. stream_callback → очередь."""
    ids = [str(x).strip() for x in (tool_ids or []) if str(x).strip()]
    if ids and user and model_path:
        try:
            from backend.auth.agent_platform_roles import user_can_use_mcp

            if user_can_use_mcp(user):
                produced = False
                async for event in _iter_mcp_ask_sse(
                    text,
                    user=user,
                    tool_ids=ids,
                    chat_id=chat_id,
                    model_path=model_path,
                ):
                    if '"type": "token"' in event or '"type": "done"' in event:
                        produced = True
                    yield event
                if produced:
                    return
        except Exception:
            logger.exception("[VA] mcp ask setup failed, fallback to plain ask")

    queue: asyncio.Queue = asyncio.Queue()
    loop = asyncio.get_running_loop()
    stop = {"flag": False}

    def _cb(chunk: str, acc: str, role: str = "content") -> bool:
        if stop["flag"]:
            return False
        if role in {"reasoning", "heartbeat"}:
            return True
        if not chunk:
            return True
        loop.call_soon_threadsafe(queue.put_nowait, ("token", chunk, acc))
        return True

    def _run() -> None:
        try:
            ask_agent(
                text.strip(),
                history=[],
                streaming=True,
                stream_callback=_cb,
                model_path=model_path,
                system_prompt=ASK_SYSTEM,
                max_tokens=256,
                temperature=0.6,
                enable_thinking=False,
                service_call=True,
            )
            loop.call_soon_threadsafe(queue.put_nowait, ("done", "", ""))
        except Exception as e:
            logger.exception("[VA] ask stream failed")
            loop.call_soon_threadsafe(queue.put_nowait, ("error", str(e), ""))

    task = loop.run_in_executor(None, _run)
    try:
        while True:
            kind, chunk, acc = await queue.get()
            if kind == "token":
                payload = {"type": "token", "chunk": chunk, "text": acc}
                yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            elif kind == "done":
                yield f"data: {json.dumps({'type': 'done'}, ensure_ascii=False)}\n\n"
                break
            elif kind == "error":
                yield f"data: {json.dumps({'type': 'error', 'error': chunk}, ensure_ascii=False)}\n\n"
                break
    finally:
        stop["flag"] = True
        # Не блокируем disconnect на долгий LLM — колбэк сам прекратит стрим
        if not task.done():
            task.add_done_callback(lambda _f: None)
