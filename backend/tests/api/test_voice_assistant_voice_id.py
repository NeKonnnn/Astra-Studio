"""API слепка голоса голосового помощника."""

import io
import wave

import numpy as np
import pytest

from backend.routes.voice_assistant import router
from backend.voice_assistant import voice_id

pytestmark = pytest.mark.unit


def _wav_bytes(seconds: float, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n = int(rate * seconds)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(np.zeros(n, dtype=np.int16).tobytes())
    return buf.getvalue()


async def test_voice_id_enroll_and_forget(tmp_path, monkeypatch, make_client):
    monkeypatch.setattr(voice_id, "ROOT", tmp_path)
    monkeypatch.setattr(voice_id, "MODEL", tmp_path / "model.onnx")
    monkeypatch.setattr(voice_id, "ensure_model", lambda: True)

    def fake_enroll(uid, clips):
        path = voice_id.print_path(uid)
        path.parent.mkdir(parents=True, exist_ok=True)
        np.save(path, np.ones(4, dtype=np.float32))
        voice_id._owner.cache_clear()

    monkeypatch.setattr(voice_id, "enroll", fake_enroll)
    (tmp_path / "model.onnx").write_bytes(b"x")

    client = make_client(router)
    async with client:
        st = await client.get("/api/voice-assistant/voice-id")
        assert st.status_code == 200
        body = st.json()
        assert body["enrolled"] is False
        assert len(body["lines"]) == 3

        short = [("files", ("a.wav", _wav_bytes(0.4), "audio/wav"))] * 3
        bad = await client.post("/api/voice-assistant/voice-id", files=short)
        assert bad.status_code == 400

        good = [("files", (f"{i}.wav", _wav_bytes(1.6), "audio/wav")) for i in range(3)]
        ok = await client.post("/api/voice-assistant/voice-id", files=good)
        assert ok.status_code == 200
        assert ok.json()["enrolled"] is True

        check = await client.post(
            "/api/voice-assistant/voice-id/check?rate=16000",
            content=np.zeros(16000, dtype=np.int16).tobytes(),
            headers={"Content-Type": "application/octet-stream"},
        )
        assert check.status_code == 200
        assert "owner" in check.json()

        gone = await client.delete("/api/voice-assistant/voice-id")
        assert gone.status_code == 200
        assert gone.json()["enrolled"] is False
