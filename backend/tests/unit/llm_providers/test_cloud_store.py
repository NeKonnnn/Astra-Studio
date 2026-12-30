"""llm_providers/cloud_store: ключи из UI, нормализация адреса и сборка конфига."""

import pytest

from backend.llm_providers import cloud_store, secrets

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_CLOUD_STORE_DIR", str(tmp_path))
    monkeypatch.delenv("LLM_PROVIDER_DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("LLM_PROVIDER_OPENAI_API_KEY", raising=False)


def test_normalize_strips_sdk_v1_suffix():
    assert cloud_store.normalize_base_url("https://api.openai.com/v1/") == "https://api.openai.com"
    assert (
        cloud_store.normalize_base_url("https://dashscope.aliyuncs.com/compatible-mode/v1")
        == "https://dashscope.aliyuncs.com/compatible-mode"
    )


def test_normalize_rejects_relative_url():
    with pytest.raises(ValueError):
        cloud_store.normalize_base_url("api.openai.com")


def test_ui_key_is_used_when_env_is_empty(monkeypatch):
    cloud_store.save_ui_api_key("deepseek", "sk-deepseek-secret-value")

    key = secrets.read_api_key(
        api_key_env="LLM_PROVIDER_DEEPSEEK_API_KEY",
        provider_id="deepseek",
        provider_kind="openai-compat",
    )

    assert key == "sk-deepseek-secret-value"


def test_env_key_wins_over_ui_key(monkeypatch):
    cloud_store.save_ui_api_key("openai", "sk-from-ui-0001")
    monkeypatch.setenv("LLM_PROVIDER_OPENAI_API_KEY", "sk-from-env-0002")

    key = secrets.read_api_key(
        api_key_env=None, provider_id="openai", provider_kind="openai"
    )
    status = secrets.describe_secret_status(
        api_key_env=None, provider_id="openai", provider_kind="openai"
    )

    assert key == "sk-from-env-0002"
    assert status["api_key_preview"] == "sk-f…0002"
    assert "sk-from-ui" not in str(status)


def test_saved_provider_enters_registry_only_with_a_key():
    cloud_store.upsert_saved_provider(
        {"id": "deepseek", "base_url": "https://api.deepseek.com", "models": ["deepseek-chat"]}
    )

    assert cloud_store.cloud_provider_configs() == []

    cloud_store.save_ui_api_key("deepseek", "sk-deepseek-secret-value")
    configs = cloud_store.cloud_provider_configs()

    assert [item["id"] for item in configs] == ["deepseek"]
    assert configs[0]["kind"] == "openai-compat"
    assert configs[0]["base_url"] == "https://api.deepseek.com"
    assert configs[0]["extra"]["cloud_api"] is True
    assert configs[0]["extra"]["filter_unhealthy_models"] is False
    assert "sk-deepseek-secret-value" not in str(configs)


def test_delete_removes_key_and_provider():
    cloud_store.save_ui_api_key("kimi", "sk-kimi-secret")
    cloud_store.upsert_saved_provider({"id": "kimi", "base_url": "https://api.moonshot.ai"})

    cloud_store.delete_saved_provider("kimi")

    assert cloud_store.read_ui_api_key("kimi") is None
    assert cloud_store.load_saved_providers() == []
