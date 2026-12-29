"""Пути образцов голоса должны попадать в постоянный каталог uploads."""

from pathlib import Path

from backend.voice_assistant import storage


def test_uploads_dir_prefers_existing_configured_or_repo(tmp_path, monkeypatch):
    monkeypatch.delenv("UPLOAD_DIR", raising=False)
    monkeypatch.delenv("DOCKER_ENV", raising=False)
    monkeypatch.setattr(storage, "uploads_dir", storage.uploads_dir)
    root = storage.uploads_dir()
    assert root.name == "uploads" or root == Path("/app/uploads")


def test_voice_roots_honor_env(tmp_path, monkeypatch):
    profiles = tmp_path / "profiles"
    prints = tmp_path / "prints"
    monkeypatch.setenv("VOICE_PROFILES_DIR", str(profiles))
    monkeypatch.setenv("VOICE_ID_DIR", str(prints))
    assert storage.voice_profiles_root() == profiles
    assert storage.voice_id_root() == prints
    assert profiles.is_dir()
    assert prints.is_dir()


def test_voice_roots_live_under_uploads(tmp_path, monkeypatch):
    monkeypatch.delenv("VOICE_PROFILES_DIR", raising=False)
    monkeypatch.delenv("VOICE_ID_DIR", raising=False)
    monkeypatch.setattr(storage, "uploads_dir", lambda: tmp_path)
    assert storage.voice_profiles_root() == tmp_path / "voice_profiles"
    assert storage.voice_id_root() == tmp_path / "voice_id"
