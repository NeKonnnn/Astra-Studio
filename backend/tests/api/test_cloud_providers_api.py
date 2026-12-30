"""routes/llm_providers: сохранение облачных API-ключей из UI без утечки секрета."""

import pytest

from backend.routes import llm_providers as module
from backend.tests.api.conftest import ADMIN, ALICE

pytestmark = pytest.mark.unit

BASE = "/api/llm-providers/cloud"
SECRET = "sk-live-cloud-SECRET-9876"


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_CLOUD_STORE_DIR", str(tmp_path))
    for name in (
        "LLM_PROVIDER_OPENAI_API_KEY",
        "LLM_PROVIDER_DEEPSEEK_API_KEY",
        "LLM_PROVIDER_CUSTOM_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)

    async def _noop():
        return None

    monkeypatch.setattr(module, "reload_registry", _noop)
    monkeypatch.setattr(module, "invalidate_models_available_cache", lambda: None)


async def test_non_admin_cannot_save_key(make_client):
    response = await make_client(module.router, user=ALICE).put(
        BASE + "/openai",
        json={"api_key": SECRET, "base_url": "https://api.openai.com"},
    )

    assert response.status_code == 403
    assert SECRET not in response.text


async def test_admin_save_returns_mask_not_the_key(make_client):
    client = make_client(module.router, user=ADMIN)

    saved = await client.put(
        BASE + "/openai",
        json={"api_key": SECRET, "base_url": "https://api.openai.com/v1"},
    )
    listing = await client.get(BASE)

    assert saved.status_code == 200
    assert SECRET not in saved.text
    assert SECRET not in listing.text
    body = saved.json()
    assert body["api_key_set"] is True
    assert body["api_key_preview"] == "sk-l…9876"
    assert body["base_url"] == "https://api.openai.com"
    openai = next(item for item in listing.json()["presets"] if item["id"] == "openai")
    assert openai["enabled"] is True
    assert listing.json()["can_edit"] is True


async def test_save_without_key_is_rejected(make_client):
    response = await make_client(module.router, user=ADMIN).put(
        BASE + "/deepseek",
        json={"base_url": "https://api.deepseek.com"},
    )

    assert response.status_code == 400


async def test_custom_provider_requires_base_url(make_client):
    response = await make_client(module.router, user=ADMIN).put(
        BASE + "/my-gateway",
        json={"api_key": SECRET},
    )

    assert response.status_code == 400


async def test_delete_removes_saved_key(make_client):
    client = make_client(module.router, user=ADMIN)
    await client.put(BASE + "/openai", json={"api_key": SECRET})

    deleted = await client.delete(BASE + "/openai")
    listing = await client.get(BASE)

    assert deleted.status_code == 200
    openai = next(item for item in listing.json()["presets"] if item["id"] == "openai")
    assert openai["api_key_set"] is False
    assert openai["enabled"] is False
    assert SECRET not in listing.text
