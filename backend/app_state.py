"""
app_state.py - централизованное хранилище сервисов и глобальных переменных
Все роутеры делают:
    from backend.app_state import ask_agent, rag_client, ... и т.д.
"""

import json
import os
import tempfile
import threading

from backend.settings import get_settings
from backend.settings.logging import get_logger

logger = get_logger(__name__)

try:
    from backend.agent_llm_svc import (
        ask_agent,
        get_model_info,
        initialize_model,
        model_settings,
        reload_model_by_path,
        update_model_settings,
    )
    from backend.context_prompts import context_prompt_manager

    logger.info("agent_llm_svc импортирован успешно")
except Exception:
    logger.exception("Ошибка импорта agent_llm_svc")
    ask_agent = None
    model_settings = None
    update_model_settings = None
    reload_model_by_path = None
    get_model_info = None
    initialize_model = None
    context_prompt_manager = None
try:
    from backend.database.memory_service import (
        clear_dialog_history,
        get_or_create_conversation_id,
        get_recent_dialog_history,
        load_dialog_history,
        remove_last_user_message,
        reset_conversation,
        save_assistant_response,
        save_dialog_entry,
        set_current_conversation_id,
        verify_conversation_owner,
    )

    logger.info("memory_service импортирован успешно")
except Exception:
    logger.exception("Ошибка импорта memory_service")
    save_dialog_entry = None
    save_assistant_response = None
    load_dialog_history = None
    clear_dialog_history = None
    get_recent_dialog_history = None
    reset_conversation = None
    get_or_create_conversation_id = None
    remove_last_user_message = None
    set_current_conversation_id = None
    verify_conversation_owner = None
try:
    from backend.transcription.voice import (
        check_stt_available,
        recognize_speech,
        recognize_speech_from_file,
        speak_text,
    )

    logger.info("voice импортирован успешно")
except Exception:
    logger.exception("Ошибка импорта voice")
    speak_text = None
    recognize_speech = None
    recognize_speech_from_file = None
    check_stt_available = None
try:
    from backend.database.minio import get_minio_client

    minio_client = get_minio_client()
    logger.info("MinIO клиент инициализирован" if minio_client else "MinIO недоступен")
except Exception:
    logger.exception("MinIO недоступен")
    minio_client = None
try:
    from backend.settings.rag_client import get_rag_client

    rag_client = get_rag_client()
    logger.info(f"RagClient инициализирован, base_url={rag_client.base_url}")
except Exception:
    logger.exception("RagClient недоступен")
    rag_client = None
try:
    from backend.settings.rag_models_client import get_rag_models_client

    rag_models_client = get_rag_models_client()
    logger.info(f"RagModelsClient инициализирован, base_url={rag_models_client.base_url}")
except Exception:
    logger.exception("RagModelsClient недоступен")
    rag_models_client = None
try:
    from backend.transcription.universal_transcriber import UniversalTranscriber

    transcriber = UniversalTranscriber(engine="whisperx")
    logger.info("UniversalTranscriber инициализирован")
except Exception:
    logger.exception("Ошибка инициализации UniversalTranscriber")
    UniversalTranscriber = None
    transcriber = None

try:
    from backend.database.init_db import (
        close_databases,
        get_conversation_repository,
        get_document_repository,
        get_vector_repository,
        init_databases,
    )

    database_available = True
    logger.info("Database модуль импортирован")
except Exception:
    logger.exception("Database модуль недоступен")
    init_databases = None
    close_databases = None
    get_conversation_repository = None
    get_document_repository = None
    get_vector_repository = None
    database_available = False

settings = get_settings()


def get_mcp_platform_service():
    from backend.mcp.platform import get_mcp_platform

    return get_mcp_platform()


stop_generation_flags: dict = {}
stop_transcription_flags: dict = {}
voice_chat_stop_flag: bool = False
current_transcription_engine: str = "whisperx"
current_transcription_language: str = "ru"
current_rag_strategy: str = "auto"
agentic_rag_enabled: bool = True
agentic_max_iterations: int = 2
memory_max_messages: int = 20
memory_include_system_prompts: bool = True
memory_clear_on_restart: bool = False
memory_unlimited: bool = False


def memory_history_limit() -> int | None:
    """Сколько последних сообщений брать в контекст. None — без ограничения."""
    if memory_unlimited:
        return None
    return memory_max_messages


def _env_rag_pipeline_bool(name: str, default: bool = False) -> bool:
    v = os.getenv(name, "").strip().lower()
    if not v:
        return default
    return v not in ("0", "false", "no", "off")


rag_query_fix_typos: bool = _env_rag_pipeline_bool("RAG_QUERY_FIX_TYPOS", False)
rag_multi_query_enabled: bool = _env_rag_pipeline_bool("RAG_MULTI_QUERY_ENABLED", False)
rag_hyde_enabled: bool = _env_rag_pipeline_bool("RAG_HYDE_ENABLED", False)
rag_chunking_strategy: str = "hierarchical"
rag_chunk_size: int = max(200, min(int(os.getenv("RAG_CHUNK_SIZE", "1000") or 1000), 8000))
rag_chunk_overlap: int = max(0, int(os.getenv("RAG_CHUNK_OVERLAP", "200") or 200))
try:
    _rst = float(os.getenv("RAG_MIN_SIMILARITY", "0"))
except ValueError:
    _rst = 0.0
rag_similarity_threshold: float = max(0.0, min(_rst, 1.0))
# Reranker включён по умолчанию: SVC-RAG (config.yml use_reranking=true) умеет
# cross-encoder, но backend раньше слал use_reranking=False и ГАСИЛ его — из-за
# чего первый релевантный чанк часто оказывался не на 1-2 месте (низкий MRR,
# "случайные" ответы). Дефолт True приводит поведение backend в соответствие
# с конфигом SVC-RAG. Отключается через RAG_USE_RERANKING=0.
rag_reranking_enabled: bool = _env_rag_pipeline_bool("RAG_USE_RERANKING", True)
# Сколько чанков оставить ПОСЛЕ реранка. Дефолт синхронизирован с RAG_CHAT_TOP_K
# (12), а не 5: раньше при выключенном реранке усечения не было, а включение
# реранка с top_n=5 внезапно резало контекст с 12 до 5 чанков и порождало
# ложные "Не знаю"/неполные ответы. Реранкер должен ПЕРЕУПОРЯДОЧИВАТЬ, а не
# выбрасывать половину найденного. Уменьшайте осознанно через RAG_RERANK_TOP_N.
try:
    _rtn = int(os.getenv("RAG_RERANK_TOP_N", "12"))
except ValueError:
    _rtn = 12
rag_rerank_top_n: int = max(1, min(_rtn, 64))
rag_embedding_model_path: str = ""
rag_reranker_model_path: str = ""
rag_system_prompt: str = ""
try:
    _rk = int(os.getenv("RAG_CHAT_TOP_K", "12"))
except ValueError:
    _rk = 12
rag_chat_top_k: int = max(1, min(_rk, 64))
_model_comparison_models: list[str] = []
_model_comparison_models_lock = threading.Lock()


def get_library_chunk_index_params() -> dict:
    """Чанкинг Memory/Библиотеки: только env RAG_MEMORY_* (не UI)."""
    from backend.services.memory_rag_env import get_memory_chunk_index_params

    return get_memory_chunk_index_params()


def get_rag_chunk_index_params() -> dict:
    """Параметры нарезки для project-rag и agent KB: size/overlap + UI-стратегия."""
    try:
        size = int(rag_chunk_size)
    except (TypeError, ValueError):
        size = 1000
    try:
        overlap = int(rag_chunk_overlap)
    except (TypeError, ValueError):
        overlap = 200
    strategy = str(rag_chunking_strategy or "hierarchical").strip().lower()
    if strategy not in {"hierarchical", "fixed", "markdown", "separators", "semantic", "universal"}:
        strategy = "hierarchical"
    return {
        "chunk_size": max(200, min(size, 8000)),
        "chunk_overlap": max(0, min(overlap, 2000)),
        "chunking_strategy": strategy,
    }


def get_rag_chat_top_k(scope: str = None) -> int:
    """Сколько чанков запрашивать у SVC-RAG (чат, агент, API с документами).

    ```scope``` — стор, по которому идёт поиск: "agent" или "project". У каждого
    агента и проекта свой rag_chat_top_k, поэтому без скоупа значение возьмётся
    не от той сущности: снимки привязаны к запросу раздельно.
    Без скоупа — дефолт кластера.
    """
    try:
        from backend.services.user_rag_settings import runtime_rag_top_k

        return runtime_rag_top_k(scope)
    except Exception:
        pass
    try:
        v = int(rag_chat_top_k)
    except (TypeError, ValueError):
        v = 12
    return max(1, min(v, 64))


def set_model_comparison_models(models: list[str]) -> list[str]:
    """Сохраняет список моделей для сравнения (глобально для backend процесса)."""
    normalized = []
    seen = set()
    for raw in models or []:
        name = str(raw or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        normalized.append(name)
    with _model_comparison_models_lock:
        _model_comparison_models.clear()
        _model_comparison_models.extend(normalized)
        return list(_model_comparison_models)


def get_model_comparison_models() -> list[str]:
    """Возвращает сохранённый список моделей для сравнения."""
    with _model_comparison_models_lock:
        return list(_model_comparison_models)


_THIS_DIR = os.path.dirname(os.path.abspath(__file__))


def _resolve_settings_file() -> str:
    """
    Выбирает writable-путь для settings.json без привязки к '..' от __file__.
    Порядок: APP_SETTINGS_PATH -> /app/settings.json -> рядом с модулем -> cwd/settings.json.
    """
    candidates: list[str] = []
    env_path = os.getenv("APP_SETTINGS_PATH", "").strip()
    if env_path:
        candidates.append(env_path)
    candidates.extend(
        ["/app/settings.json", os.path.join(_THIS_DIR, "settings.json"), os.path.join(os.getcwd(), "settings.json")]
    )
    for path in candidates:
        abs_path = os.path.abspath(path)
        parent = os.path.dirname(abs_path) or "."
        if os.path.exists(abs_path):
            if os.access(abs_path, os.W_OK):
                return abs_path
            continue
        if os.path.isdir(parent) and os.access(parent, os.W_OK):
            return abs_path
    return os.path.abspath(os.path.join(os.getcwd(), "settings.json"))


def _settings_file_fallbacks(primary_path: str) -> list[str]:
    cands = [os.path.abspath(primary_path)]
    for p in (
        os.path.join(tempfile.gettempdir(), "astrachat-settings.json"),
        os.path.join(os.getcwd(), "settings.json"),
    ):
        ap = os.path.abspath(p)
        if ap not in cands:
            cands.append(ap)
    return cands


SETTINGS_FILE = _resolve_settings_file()


def load_app_settings() -> dict:
    """Загрузить настройки приложения из файла"""
    global current_transcription_engine, current_transcription_language
    global memory_max_messages, memory_include_system_prompts, memory_clear_on_restart, memory_unlimited
    global current_rag_strategy, agentic_rag_enabled, agentic_max_iterations
    global rag_query_fix_typos, rag_multi_query_enabled, rag_hyde_enabled, rag_chat_top_k
    global rag_chunking_strategy, rag_chunk_size, rag_chunk_overlap, rag_similarity_threshold
    global rag_reranking_enabled, rag_rerank_top_n, rag_system_prompt
    global rag_embedding_model_path, rag_reranker_model_path
    try:
        if os.path.exists(SETTINGS_FILE):
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            _eng = data.get("transcription_engine", "whisperx")
            current_transcription_engine = "whisperx" if _eng == "vosk" else _eng
            current_transcription_language = data.get("transcription_language", "ru")
            memory_max_messages = data.get("memory_max_messages", 20)
            memory_include_system_prompts = data.get("memory_include_system_prompts", True)
            memory_clear_on_restart = data.get("memory_clear_on_restart", False)
            memory_unlimited = bool(data.get("memory_unlimited", False))
            current_rag_strategy = data.get("rag_strategy", "auto")
            if current_rag_strategy == "reranking":
                current_rag_strategy = "hybrid"
                data["rag_strategy"] = "hybrid"
                save_app_settings({"rag_strategy": "hybrid"})
            elif current_rag_strategy == "standard":
                current_rag_strategy = "vector"
                data["rag_strategy"] = "vector"
                save_app_settings({"rag_strategy": "vector"})
            if "agentic_rag_enabled" in data:
                agentic_rag_enabled = bool(data["agentic_rag_enabled"])
            try:
                ami = int(data.get("agentic_max_iterations", 2))
                agentic_max_iterations = max(1, min(ami, 5))
            except (TypeError, ValueError):
                agentic_max_iterations = 2
            if "rag_query_fix_typos" in data:
                rag_query_fix_typos = bool(data["rag_query_fix_typos"])
            if "rag_multi_query_enabled" in data:
                rag_multi_query_enabled = bool(data["rag_multi_query_enabled"])
            if "rag_hyde_enabled" in data:
                rag_hyde_enabled = bool(data["rag_hyde_enabled"])
            if "rag_chat_top_k" in data:
                try:
                    rag_chat_top_k = max(1, min(int(data["rag_chat_top_k"]), 64))
                except (TypeError, ValueError):
                    pass
            if "rag_chunking_strategy" in data:
                v = str(data.get("rag_chunking_strategy") or "").strip().lower()
                if v in {"hierarchical", "fixed", "markdown", "separators", "semantic"}:
                    rag_chunking_strategy = v
            if "rag_chunk_overlap" in data:
                try:
                    rag_chunk_overlap = max(0, min(int(data["rag_chunk_overlap"]), 2000))
                except (TypeError, ValueError):
                    pass
            if "rag_chunk_size" in data:
                try:
                    rag_chunk_size = max(200, min(int(data["rag_chunk_size"]), 8000))
                except (TypeError, ValueError):
                    pass
            if "rag_similarity_threshold" in data:
                try:
                    rag_similarity_threshold = max(0.0, min(float(data["rag_similarity_threshold"]), 1.0))
                except (TypeError, ValueError):
                    pass
            if "rag_reranking_enabled" in data:
                rag_reranking_enabled = bool(data["rag_reranking_enabled"])
            if "rag_rerank_top_n" in data:
                try:
                    rag_rerank_top_n = max(1, min(int(data["rag_rerank_top_n"]), 64))
                except (TypeError, ValueError):
                    pass
            if "rag_system_prompt" in data:
                rag_system_prompt = str(data.get("rag_system_prompt") or "").strip()
            if "rag_embedding_model_path" in data:
                rag_embedding_model_path = str(data.get("rag_embedding_model_path") or "").strip()
            if "rag_reranker_model_path" in data:
                rag_reranker_model_path = str(data.get("rag_reranker_model_path") or "").strip()
            logger.debug(f"Настройки загружены из %s", SETTINGS_FILE)
            logger.debug(
                "[RAG-CFG] Эффективные настройки RAG после загрузки: strategy=%s, "
                "chunking=%s, chunk_size=%s, chunk_overlap=%s, similarity_threshold=%s, "
                "reranking=%s, rerank_top_n=%s, top_k=%s, fix_typos=%s, multi_query=%s, "
                "hyde=%s, embedding=%r, reranker=%r",
                current_rag_strategy,
                rag_chunking_strategy,
                rag_chunk_size,
                rag_chunk_overlap,
                rag_similarity_threshold,
                rag_reranking_enabled,
                rag_rerank_top_n,
                rag_chat_top_k,
                rag_query_fix_typos,
                rag_multi_query_enabled,
                rag_hyde_enabled,
                rag_embedding_model_path,
                rag_reranker_model_path,
            )
            return data
    except Exception:
        logger.exception("Ошибка загрузки настроек")
    return {
        "transcription_engine": current_transcription_engine,
        "transcription_language": current_transcription_language,
        "memory_max_messages": memory_max_messages,
        "memory_include_system_prompts": memory_include_system_prompts,
        "memory_clear_on_restart": memory_clear_on_restart,
        "memory_unlimited": memory_unlimited,
        "rag_strategy": current_rag_strategy,
        "agentic_rag_enabled": agentic_rag_enabled,
        "agentic_max_iterations": agentic_max_iterations,
        "rag_chunking_strategy": rag_chunking_strategy,
        "rag_chunk_size": rag_chunk_size,
        "rag_chunk_overlap": rag_chunk_overlap,
        "rag_similarity_threshold": rag_similarity_threshold,
        "rag_reranking_enabled": rag_reranking_enabled,
        "rag_rerank_top_n": rag_rerank_top_n,
        "rag_system_prompt": rag_system_prompt,
        "rag_embedding_model_path": rag_embedding_model_path,
        "rag_reranker_model_path": rag_reranker_model_path,
        "current_model_path": None,
    }


def save_app_settings(updates: dict) -> bool:
    """Сохранить/обновить настройки приложения"""
    global SETTINGS_FILE
    try:
        existing: dict = {}
        if os.path.exists(SETTINGS_FILE):
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                existing = json.load(f)
        existing.update(updates)
        for target in _settings_file_fallbacks(SETTINGS_FILE):
            try:
                parent = os.path.dirname(target) or "."
                os.makedirs(parent, exist_ok=True)
                with open(target, "w", encoding="utf-8") as f:
                    json.dump(existing, f, ensure_ascii=False, indent=2)
                if target != SETTINGS_FILE:
                    logger.warning(f"Переключение settings.json на fallback путь: {target}")
                    SETTINGS_FILE = target
                logger.debug(f"Настройки сохранены: {updates}")
                return True
            except Exception:
                logger.exception("Ошибка операции")
                continue
        msg = f"Не удалось сохранить settings ни в один путь: {_settings_file_fallbacks(SETTINGS_FILE)}"
        raise OSError(msg)
    except Exception:
        logger.exception("Ошибка сохранения настроек")
        return False


def get_current_model_path() -> str | None:
    """Получить путь к текущей загруженной модели"""
    try:
        default_provider = str(getattr(settings, "default_llm_provider", "") or "").strip()
        default_model = str(getattr(getattr(settings, "llm_service", None), "default_model", "") or "").strip()

        def _normalize_model_path(path_value: str | None) -> str | None:
            raw = str(path_value or "").strip()
            if not raw:
                return None
            if raw.lower() in {"llm-svc", "llm-svc://", "local", "default"}:
                if default_provider and default_model:
                    return f"{default_provider}/{default_model}"
                return None
            return raw

        if get_model_info:
            result = get_model_info()
            if result and "path" in result:
                return _normalize_model_path(result["path"])
        return _normalize_model_path(load_app_settings().get("current_model_path"))
    except Exception:
        logger.exception("Ошибка получения пути модели")
        return None


load_app_settings()
