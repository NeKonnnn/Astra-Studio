"""Идентификация голоса владельца для голосового помощника.

Как в OpenUltron: после записи нескольких фраз хранится слепок (средний speaker
embedding). Каждая реплика сравнивается с ним; чужие голоса, ТВ и эхо колонок
отбрасываются. Пока слепка нет, помощник слышит любой голос.

Модель: WeSpeaker ResNet34 (VoxCeleb, CC BY 4.0), инференс через onnxruntime.
Признаки — 80 полос log-mel в стиле Kaldi, считаются на numpy.
"""

from __future__ import annotations

import hashlib
import io
import os
import wave
from functools import lru_cache
from pathlib import Path
from typing import Optional

import numpy as np

from backend.settings.logging import get_logger

logger = get_logger(__name__)

_default_root = Path(__file__).resolve().parents[2] / "uploads" / "voice_id"
ROOT = Path(os.getenv("VOICE_ID_DIR", str(_default_root)))
MODEL = ROOT / "voxceleb_resnet34_LM.onnx"

URL = (
    "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM"
    "/resolve/main/voxceleb_resnet34_LM.onnx"
)
SHA256 = "7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068"

THRESHOLD = float(os.getenv("VOICE_ASSISTANT_VOICE_ID", "0.3"))
MIN_SECONDS = 0.8
SR = 16000
LINES = [
    "Астра, какая сегодня погода и какие у меня встречи?",
    "Астра, открой новый чат и найди вчерашнее обсуждение.",
    "Астра, поставь таймер на десять минут и напомни размяться.",
]


def _safe_user(user_id: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in str(user_id))[:64]


def print_path(user_id: str) -> Path:
    return ROOT / _safe_user(user_id) / "owner.npy"


@lru_cache(maxsize=1)
def _mel_bank() -> np.ndarray:
    """80 треугольных мел-фильтров Kaldi по 256 бинам FFT (20 Гц … 8 кГц)."""

    def mel(f):
        return 1127.0 * np.log(1.0 + np.asarray(f) / 700.0)

    edges = np.linspace(mel(20.0), mel(SR / 2), 82)
    bins = mel(np.arange(256) * SR / 512)
    lo, mid, hi = edges[:-2, None], edges[1:-1, None], edges[2:, None]
    up = (bins - lo) / (mid - lo)
    down = (hi - bins) / (hi - mid)
    return np.maximum(0.0, np.minimum(up, down))


def fbank(audio: np.ndarray) -> np.ndarray:
    """(frames, 80) log-mel, mean-normalized, как Kaldi/WeSpeaker."""
    x = audio.astype(np.float64) * 32768.0
    if len(x) < 400:
        x = np.pad(x, (0, 400 - len(x)))
    n = 1 + (len(x) - 400) // 160
    frames = x[np.arange(400)[None, :] + 160 * np.arange(n)[:, None]]
    frames = frames - frames.mean(axis=1, keepdims=True)
    frames[:, 1:] -= 0.97 * frames[:, :-1].copy()
    frames[:, 0] *= 0.03
    window = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(400) / 399)) ** 0.85
    power = np.abs(np.fft.rfft(frames * window, 512)) ** 2
    feats = np.log(np.maximum(power[:, :256] @ _mel_bank().T, 1.19e-7))
    return (feats - feats.mean(axis=0)).astype(np.float32)


def ensure_model() -> bool:
    """Скачать модель и сверить SHA-256. False — модель недоступна."""
    import httpx

    try:
        if MODEL.exists():
            if hashlib.sha256(MODEL.read_bytes()).hexdigest() == SHA256:
                return True
            logger.warning("[VA] voice-id model checksum mismatch; re-downloading")
            MODEL.unlink()

        ROOT.mkdir(parents=True, exist_ok=True)
        tmp = MODEL.with_suffix(".part")
        r = httpx.get(URL, follow_redirects=True, timeout=120)
        r.raise_for_status()
        tmp.write_bytes(r.content)
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != SHA256:
            tmp.unlink(missing_ok=True)
            logger.warning("[VA] voice-id model download checksum mismatch")
            return False
        tmp.replace(MODEL)
        _session.cache_clear()
        return True
    except Exception as exc:
        logger.warning("[VA] voice-id model download failed: %s", exc)
        return False


@lru_cache(maxsize=1)
def _session():
    import onnxruntime as ort

    return ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])


def embed(audio: np.ndarray) -> np.ndarray:
    out = _session().run(None, {"feats": fbank(audio)[None]})[0][0]
    return out / np.linalg.norm(out)


def enroll(user_id: str, clips: list[np.ndarray]) -> None:
    mean = np.mean([embed(c) for c in clips], axis=0)
    path = print_path(user_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.save(path, mean / np.linalg.norm(mean))
    _owner.cache_clear()


def forget(user_id: str) -> bool:
    path = print_path(user_id)
    had = path.exists()
    path.unlink(missing_ok=True)
    _owner.cache_clear()
    return had


@lru_cache(maxsize=64)
def _owner(user_id: str) -> Optional[np.ndarray]:
    path = print_path(user_id)
    return np.load(path) if path.exists() else None


def enrolled(user_id: str) -> bool:
    return print_path(user_id).exists()


def active(user_id: str) -> bool:
    return MODEL.exists() and enrolled(user_id)


def _speech_seconds(audio: np.ndarray) -> float:
    """Секунды реальной речи: короткое «да» в длинной тишине нельзя судить по тишине."""
    frames = audio[: len(audio) // 320 * 320].reshape(-1, 320)
    if not len(frames):
        return 0.0
    rms = np.sqrt((frames.astype(np.float64) ** 2).mean(axis=1))
    return float((rms > 0.15 * rms.max()).sum() * 0.02) if rms.max() > 0 else 0.0


def score(user_id: str, audio: np.ndarray) -> float | None:
    if not active(user_id) or _speech_seconds(audio) < MIN_SECONDS:
        return None
    owner = _owner(user_id)
    if owner is None:
        return None
    return float(embed(audio) @ owner)


def is_owner(user_id: str, audio: np.ndarray) -> bool:
    """True, пока слепка нет или клип слишком короткий; иначе score ≥ порога."""
    try:
        s = score(user_id, audio)
    except Exception as exc:
        logger.warning("[VA] voice-id failed: %s", exc)
        return True
    if s is not None:
        logger.info("[VA] voice-id score %.2f (threshold %.2f)", s, THRESHOLD)
    return s is None or s >= THRESHOLD


def resample_to_16k(pcm: np.ndarray, rate: int) -> np.ndarray:
    if rate == SR or len(pcm) == 0:
        return pcm.astype(np.float32)
    n = int(round(len(pcm) * SR / rate))
    if n <= 0:
        return np.zeros(0, np.float32)
    x_old = np.linspace(0.0, 1.0, num=len(pcm), endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=n, endpoint=False)
    return np.interp(x_new, x_old, pcm.astype(np.float32)).astype(np.float32)


def decode_wav_bytes(data: bytes) -> np.ndarray:
    """WAV (PCM 16-bit) → float32 16 кГц mono."""
    with wave.open(io.BytesIO(data), "rb") as wf:
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if width != 2:
        raise ValueError("Нужен 16-bit WAV")
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    return resample_to_16k(pcm, rate)


def pcm16_bytes_to_float(data: bytes, rate: int) -> np.ndarray:
    pcm = np.frombuffer(data[: len(data) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
    return resample_to_16k(pcm, rate)
