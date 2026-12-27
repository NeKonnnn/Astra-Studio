import asyncio
import pytest
from unittest.mock import MagicMock

from app.services.llama_handler import LlamaHandler, _Slot
from app.models.schemas import UserMessage


@pytest.fixture
def llama_handler():
    return LlamaHandler()


@pytest.mark.asyncio
async def test_generate_response_not_loaded(llama_handler):
    with pytest.raises(ValueError, match="Model not loaded"):
        await llama_handler.generate_response([UserMessage(content="Hello")])


@pytest.mark.asyncio
async def test_cleanup(llama_handler):
    mock_llama = MagicMock()
    llama_handler._model_slots["test-model"] = [_Slot(mock_llama, "/tmp/test.gguf")]
    llama_handler._primary_model_id = "test-model"
    llama_handler.is_initialized = True

    await llama_handler.cleanup()

    assert not llama_handler._model_slots
    assert llama_handler.is_initialized is False


def test_is_loaded(llama_handler):
    assert llama_handler.is_loaded() is False

    llama_handler._model_slots["x"] = [_Slot(MagicMock(), "/p/x.gguf")]
    assert llama_handler.is_loaded() is True


@pytest.mark.asyncio
async def test_acquire_replica_allows_parallel_slots(llama_handler):
    a = _Slot(MagicMock(), "/p/m.gguf")
    b = _Slot(MagicMock(), "/p/m.gguf")
    llama_handler._model_slots["m"] = [a, b]
    llama_handler._primary_model_id = "m"

    first = await llama_handler._acquire_replica("m")
    second = await llama_handler._acquire_replica("m")
    assert first is not second
    assert first.gen_lock.locked()
    assert second.gen_lock.locked()
    first.gen_lock.release()
    second.gen_lock.release()


@pytest.mark.asyncio
async def test_acquire_replica_waits_when_all_busy(llama_handler):
    only = _Slot(MagicMock(), "/p/m.gguf")
    llama_handler._model_slots["m"] = [only]
    llama_handler._primary_model_id = "m"
    await only.gen_lock.acquire()

    async def release_later():
        await asyncio.sleep(0.05)
        only.gen_lock.release()

    releaser = asyncio.create_task(release_later())
    try:
        got = await asyncio.wait_for(llama_handler._acquire_replica("m"), timeout=2.0)
        assert got is only
    finally:
        await releaser
        if only.gen_lock.locked():
            only.gen_lock.release()


@pytest.mark.asyncio
async def test_unload_model_removes_slot(llama_handler):
    mock_llama = MagicMock()
    llama_handler._model_slots["m"] = [_Slot(mock_llama, "/p/m.gguf")]
    llama_handler._primary_model_id = "m"
    llama_handler._last_used["m"] = 1.0
    llama_handler.is_initialized = True

    ok = await llama_handler.unload_model("m")
    assert ok is True
    assert "m" not in llama_handler._model_slots
    assert llama_handler.is_initialized is False


@pytest.mark.asyncio
async def test_stream_releases_replica_before_done(llama_handler):
    """Клиент останавливается на [DONE] и может не закрыть генератор."""
    slot = _Slot(MagicMock(), "/p/m.gguf")
    llama_handler._model_slots["m"] = [slot]
    llama_handler._primary_model_id = "m"
    llama_handler.is_initialized = True
    llama_handler._get_llama_n_ctx = lambda _llama: 4096
    llama_handler._count_prompt_tokens = lambda _llama, _msgs: 8
    llama_handler._fit_messages_to_context = lambda _llama, messages, _max, _slot: messages
    llama_handler._clamp_max_tokens_for_request = (
        lambda _llama, _messages, max_tokens, _slot: max_tokens
    )

    async def fake_completion(*_a, **_k):
        return iter([{"choices": [{"delta": {"content": "Привет"}, "finish_reason": None}]}])

    llama_handler._try_create_completion = fake_completion

    gen = await llama_handler.generate_response(
        [UserMessage(content="привет")],
        max_tokens=16,
        stream=True,
        chat_model_id="m",
    )
    saw_done = False
    async for line in gen:
        if "[DONE]" in line:
            saw_done = True
            break
    assert saw_done
    assert slot.gen_lock.locked() is False
    await gen.aclose()


def test_touch_lru_updates_last_used(llama_handler):
    llama_handler._model_slots["m"] = [_Slot(MagicMock(), "/p/m.gguf")]
    llama_handler._touch_lru("m")
    assert "m" in llama_handler._last_used
    assert llama_handler.n_threads >= 1
    assert llama_handler.n_threads_batch >= 1
