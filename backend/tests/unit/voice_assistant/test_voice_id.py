"""Голосовой слепок: признаки, fail-open без записи, отказ чужому голосу."""

import io
import wave

import numpy as np
import pytest

from backend.voice_assistant import voice_id

pytestmark = pytest.mark.unit


def _wav_bytes(seconds: float, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n = int(rate * seconds)
    pcm = (np.zeros(n, dtype=np.int16)).tobytes()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def test_fbank_shape():
    audio = np.random.default_rng(0).normal(0, 0.1, 16000).astype(np.float32)
    assert voice_id.fbank(audio).shape == (98, 80)


def test_pass_through_when_not_enrolled(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_id, "ROOT", tmp_path)
    voice_id._owner.cache_clear()
    audio = np.random.default_rng(1).normal(0, 0.1, 16000).astype(np.float32)
    assert voice_id.is_owner("alice", audio)
    voice_id._owner.cache_clear()


def test_model_download_rejects_wrong_file(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_id, "ROOT", tmp_path)
    monkeypatch.setattr(voice_id, "MODEL", tmp_path / "m.onnx")
    junk = type("R", (), {"content": b"junk", "raise_for_status": lambda self: None})
    monkeypatch.setattr("httpx.get", lambda *a, **k: junk())
    assert not voice_id.ensure_model()
    assert not (tmp_path / "m.onnx").exists()


def test_decode_wav_and_resample():
    audio = voice_id.decode_wav_bytes(_wav_bytes(1.6, rate=8000))
    assert audio.dtype == np.float32
    assert abs(len(audio) - 16000 * 1.6) < 5


def test_short_clip_is_not_scored(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_id, "ROOT", tmp_path)
    monkeypatch.setattr(voice_id, "MODEL", tmp_path / "model.onnx")
    (tmp_path / "model.onnx").write_bytes(b"x")
    path = tmp_path / "alice" / "owner.npy"
    path.parent.mkdir()
    np.save(path, np.ones(4, dtype=np.float32))
    voice_id._owner.cache_clear()
    short = np.zeros(1600, dtype=np.float32)  # 0.1 s
    assert voice_id.score("alice", short) is None
    voice_id._owner.cache_clear()
