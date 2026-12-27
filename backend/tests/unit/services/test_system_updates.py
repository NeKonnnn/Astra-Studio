"""services/system_updates: сверка VERSION с GitHub, кэш и флаг update_available."""

from __future__ import annotations

import pytest

from backend.services import system_updates as su

pytestmark = pytest.mark.unit


class _FakeResp:
    def __init__(self, status_code: int, text: str = "", payload: dict | None = None):
        self.status_code = status_code
        self.text = text
        self._payload = payload or {}

    def json(self):
        return self._payload


class _FakeClient:
    calls: list[str] = []
    remote_version = "2.3.0"

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url: str):
        type(self).calls.append(url)
        if "raw.githubusercontent.com" in url:
            return _FakeResp(200, text=f"{type(self).remote_version}\n")
        if url.endswith("/releases/latest"):
            return _FakeResp(
                200,
                payload={
                    "tag_name": f"v{type(self).remote_version}",
                    "html_url": "https://github.com/NeKonnnn/Astra-Studio/releases/latest",
                },
            )
        if "/commits/" in url:
            return _FakeResp(200, payload={"sha": "abcdef1234567890"})
        return _FakeResp(404)


@pytest.fixture(autouse=True)
def _isolate(monkeypatch):
    su.reset_remote_version_cache()
    _FakeClient.calls = []
    _FakeClient.remote_version = "2.3.0"
    monkeypatch.setattr(su.httpx, "AsyncClient", _FakeClient)
    monkeypatch.setattr(su, "read_local_version", lambda: "2.2.7.7")
    monkeypatch.delenv("ASTRA_UPDATE_CHECK_TTL_SEC", raising=False)
    yield
    su.reset_remote_version_cache()


async def test_update_available_when_github_version_is_newer():
    data = await su.fetch_remote_version(force=True)
    assert data["local_version"] == "2.2.7.7"
    assert data["remote_version"] == "2.3.0"
    assert data["update_available"] is True
    assert data["commit_sha"] == "abcdef123456"
    assert _FakeClient.calls


async def test_same_version_is_not_an_update(monkeypatch):
    monkeypatch.setattr(su, "read_local_version", lambda: "2.3.0")
    data = await su.fetch_remote_version(force=True)
    assert data["update_available"] is False


async def test_cached_check_does_not_hit_github_again():
    first = await su.fetch_remote_version(force=True)
    calls_after_first = len(_FakeClient.calls)
    second = await su.fetch_remote_version(force=False)
    assert second["remote_version"] == first["remote_version"]
    assert len(_FakeClient.calls) == calls_after_first


async def test_force_refresh_hits_github_again():
    await su.fetch_remote_version(force=True)
    calls_after_first = len(_FakeClient.calls)
    _FakeClient.remote_version = "2.4.0"
    data = await su.fetch_remote_version(force=True)
    assert data["remote_version"] == "2.4.0"
    assert len(_FakeClient.calls) > calls_after_first


async def test_cached_payload_recomputes_local_version(monkeypatch):
    await su.fetch_remote_version(force=True)
    monkeypatch.setattr(su, "read_local_version", lambda: "2.3.0")
    data = await su.fetch_remote_version(force=False)
    assert data["local_version"] == "2.3.0"
    assert data["update_available"] is False
