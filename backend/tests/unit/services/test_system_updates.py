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


def test_windows_daemon_path_candidates_cover_docker_desktop_aliases():
    got = su.windows_daemon_path_candidates(r"D:\AstraStudio")
    assert got[0] == "/host_mnt/d/AstraStudio"
    assert "/run/desktop/mnt/host/d/AstraStudio" in got
    assert "/mnt/host/d/AstraStudio" in got
    assert "/d/AstraStudio" in got
    assert "/host_mnt/d/astrastudio" in got


def test_linux_helper_create_body_keeps_same_path_on_both_sides():
    body = su.build_updater_create_body("/home/user/astrastudio", ["ASTRA_VERSION=latest"])
    assert body["WorkingDir"] == "/home/user/astrastudio"
    assert body["HostConfig"]["Binds"][0] == "/home/user/astrastudio:/home/user/astrastudio"
    assert "/home/user/astrastudio/scripts/update.sh" in body["Cmd"][2]


def test_windows_helper_create_body_uses_linux_daemon_path():
    body = su.build_updater_create_body("/host_mnt/d/AstraStudio", ["ASTRA_VERSION=latest"])
    assert body["WorkingDir"] == "/host_mnt/d/AstraStudio"
    assert body["WorkingDir"].startswith("/")
    assert body["HostConfig"]["Binds"][0] == "/host_mnt/d/AstraStudio:/host_mnt/d/AstraStudio"
    assert "D:/AstraStudio" not in body["WorkingDir"]
    assert all("D:" not in bind for bind in body["HostConfig"]["Binds"])


def test_helper_create_body_rejects_windows_working_dir():
    with pytest.raises(RuntimeError, match="absolute Linux path"):
        su.build_updater_create_body("D:/AstraStudio", [])


async def test_resolve_helper_host_path_keeps_linux_path():
    assert await su.resolve_helper_host_path("/home/user/astrastudio") == "/home/user/astrastudio"


async def test_resolve_helper_host_path_picks_first_working_windows_alias(monkeypatch):
    probed: list[str] = []

    async def _probe(source: str) -> bool:
        probed.append(source)
        return source == "/run/desktop/mnt/host/d/AstraStudio"

    monkeypatch.setattr(su, "_bind_source_has_install", _probe)
    resolved = await su.resolve_helper_host_path("D:/AstraStudio")
    assert resolved == "/run/desktop/mnt/host/d/AstraStudio"
    assert probed[0] == "/host_mnt/d/AstraStudio"
