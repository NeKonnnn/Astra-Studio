"""Проверка и применение обновлений AstraStudio (admin)."""

from __future__ import annotations

import asyncio
import json
import os
import re
import socket
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

from backend.settings.logging import get_logger

logger = get_logger(__name__)

_DOCKER_SOCK = Path("/var/run/docker.sock")
_UPDATE_HELPER_IMAGE = os.getenv("ASTRA_UPDATE_HELPER_IMAGE", "docker:27-cli")
_WINDOWS_ABS_RE = re.compile(r"^([A-Za-z]):[\\/](.*)$")
_PROBE_CONTAINER = "astra-updater-probe"
_job_lock = threading.Lock()
_job: Dict[str, Any] = {
    "running": False,
    "phase": "idle",
    "message": "",
    "ok": True,
    "started_at": None,
    "finished_at": None,
    "log_tail": "",
}

_remote_cache_lock: Optional[asyncio.Lock] = None
_remote_cache: Optional[Dict[str, Any]] = None
_remote_cache_at = 0.0
_poll_task: Optional[asyncio.Task] = None


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def updates_enabled() -> bool:
    return _env_bool("ASTRA_UPDATES_ENABLED", False)


def update_notify_enabled() -> bool:
    """Фоновая проверка GitHub и уведомление UI. По умолчанию включена."""
    return _env_bool("ASTRA_UPDATE_NOTIFY_ENABLED", True)


def update_check_ttl_sec() -> float:
    try:
        return max(30.0, float(os.getenv("ASTRA_UPDATE_CHECK_TTL_SEC", "600")))
    except ValueError:
        return 600.0


def update_check_interval_sec() -> float:
    try:
        return max(60.0, float(os.getenv("ASTRA_UPDATE_CHECK_INTERVAL_SEC", "900")))
    except ValueError:
        return 900.0


def _cache_lock() -> asyncio.Lock:
    global _remote_cache_lock
    if _remote_cache_lock is None:
        _remote_cache_lock = asyncio.Lock()
    return _remote_cache_lock


def reset_remote_version_cache() -> None:
    """Сброс кэша проверки GitHub (тесты / ручной refresh)."""
    global _remote_cache, _remote_cache_at, _remote_cache_lock
    _remote_cache = None
    _remote_cache_at = 0.0
    _remote_cache_lock = None


def _versions_differ(remote_version: Optional[str], local: str) -> bool:
    return bool(
        remote_version
        and local
        and remote_version != "unknown"
        and local != "unknown"
        and remote_version != local
    )


def _with_runtime_fields(payload: Dict[str, Any]) -> Dict[str, Any]:
    data = dict(payload)
    local = read_local_version()
    data["local_version"] = local
    data["update_available"] = _versions_differ(data.get("remote_version"), local)
    data["enabled"] = updates_enabled()
    data["can_apply"] = _can_apply()
    data["image_tag"] = os.getenv("ASTRA_VERSION", "latest")
    data["notify_enabled"] = update_notify_enabled()
    return data


def read_local_version() -> str:
    candidates = [
        Path(os.getenv("ASTRA_HOST_ROOT", "")) / "VERSION" if os.getenv("ASTRA_HOST_ROOT") else None,
        Path("/astra-host/VERSION"),
        Path(__file__).resolve().parents[2] / "VERSION",
        Path.cwd() / "VERSION",
    ]
    for p in candidates:
        if p and p.is_file():
            return p.read_text(encoding="utf-8").strip()
    return os.getenv("ASTRA_APP_VERSION", "unknown")


def host_root() -> Optional[Path]:
    raw = os.getenv("ASTRA_HOST_ROOT", "").strip()
    if raw:
        p = Path(raw)
        if p.is_dir():
            return p
    p2 = Path("/astra-host")
    return p2 if p2.is_dir() else None


def host_root_on_host() -> str:
    return (
        os.getenv("ASTRA_HOST_ROOT_ON_HOST", "").strip()
        or os.getenv("ASTRA_HOST_ROOT", "").strip()
        or ""
    )


def is_windows_host_path(path: str) -> bool:
    raw = (path or "").strip().strip('"').strip("'")
    return bool(_WINDOWS_ABS_RE.match(raw)) or raw.startswith("\\\\")


def normalize_windows_host_path(path: str) -> str:
    raw = (path or "").strip().strip('"').strip("'")
    match = _WINDOWS_ABS_RE.match(raw)
    if not match:
        return raw.replace("\\", "/")
    drive, rest = match.group(1), match.group(2).replace("\\", "/")
    rest = rest.strip("/")
    return f"{drive.upper()}:/{rest}" if rest else f"{drive.upper()}:/"


def windows_daemon_path_candidates(path: str) -> List[str]:
    """Linux-пути Docker Desktop, которыми демон видит Windows-каталог установки."""
    match = _WINDOWS_ABS_RE.match((path or "").strip().strip('"').strip("'"))
    if not match:
        return []
    drive = match.group(1).lower()
    rest = match.group(2).replace("\\", "/").strip("/")
    rest_variants = [rest]
    if rest and rest.lower() != rest:
        rest_variants.append(rest.lower())
    prefixes = (
        f"/host_mnt/{drive}",
        f"/run/desktop/mnt/host/{drive}",
        f"/mnt/host/{drive}",
        f"/{drive}",
    )
    out: List[str] = []
    for suffix in rest_variants:
        for prefix in prefixes:
            candidate = f"{prefix}/{suffix}" if suffix else prefix
            if candidate not in out:
                out.append(candidate)
    return out


def helper_bind_spec(helper_path: str) -> Tuple[str, str, str]:
    """Источник bind, WorkingDir и путь к update.sh внутри helper-контейнера."""
    path = (helper_path or "").strip().rstrip("/\\")
    if not path.startswith("/"):
        raise RuntimeError(
            f"Updater helper path must be an absolute Linux path, got {helper_path!r}"
        )
    return path, path, f"{path}/scripts/update.sh"


def build_updater_create_body(
    helper_path: str,
    env: List[str],
    image: Optional[str] = None,
) -> Dict[str, Any]:
    bind_src, workdir, script = helper_bind_spec(helper_path)
    quoted_script = script.replace("'", "'\"'\"'")
    return {
        "Image": image or _UPDATE_HELPER_IMAGE,
        "Cmd": [
            "sh",
            "-c",
            "apk add --no-cache git docker-cli-compose >/dev/null 2>&1 || true; "
            f"sh '{quoted_script}'",
        ],
        "Env": env,
        "WorkingDir": workdir,
        "HostConfig": {
            "Binds": [
                f"{bind_src}:{workdir}",
                "/var/run/docker.sock:/var/run/docker.sock",
            ],
            "AutoRemove": True,
        },
    }


def status_file() -> Optional[Path]:
    root = host_root()
    if not root:
        return None
    return root / "data" / "update-status.json"


def read_status_file() -> Optional[Dict[str, Any]]:
    path = status_file()
    if not path or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def get_job_snapshot() -> Dict[str, Any]:
    with _job_lock:
        snap = dict(_job)
    file_status = read_status_file()
    if file_status:
        snap["file_status"] = file_status
        if snap.get("running") and file_status.get("phase"):
            snap["phase"] = file_status.get("phase") or snap["phase"]
            snap["message"] = file_status.get("message") or snap["message"]
            if file_status.get("phase") == "done":
                snap["running"] = False
                snap["ok"] = True
            elif file_status.get("phase") == "failed":
                snap["running"] = False
                snap["ok"] = False
    snap["enabled"] = updates_enabled()
    snap["local_version"] = read_local_version()
    snap["image_tag"] = os.getenv("ASTRA_VERSION", "latest")
    return snap


async def _fetch_remote_version_uncached() -> Dict[str, Any]:
    repo = os.getenv("ASTRA_GITHUB_REPO", "NeKonnnn/Astra-Studio")
    ref = os.getenv("ASTRA_GITHUB_REF", "main")
    local = read_local_version()
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "AstraStudio-Updater",
    }
    token = os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"

    remote_version = None
    latest_release = None
    commit_sha = None
    html_url = f"https://github.com/{repo}"

    async with httpx.AsyncClient(timeout=20.0, headers=headers) as client:
        # Prefer VERSION file on default branch
        ver_url = f"https://raw.githubusercontent.com/{repo}/{ref}/VERSION"
        try:
            r = await client.get(ver_url)
            if r.status_code == 200 and r.text.strip():
                remote_version = r.text.strip()
        except Exception as exc:
            logger.warning("VERSION fetch failed: %s", exc)

        try:
            r = await client.get(f"https://api.github.com/repos/{repo}/releases/latest")
            if r.status_code == 200:
                data = r.json()
                latest_release = data.get("tag_name")
                html_url = data.get("html_url") or html_url
                if not remote_version and latest_release:
                    remote_version = str(latest_release).lstrip("v")
        except Exception as exc:
            logger.warning("releases/latest failed: %s", exc)

        try:
            r = await client.get(f"https://api.github.com/repos/{repo}/commits/{ref}")
            if r.status_code == 200:
                commit_sha = (r.json().get("sha") or "")[:12]
        except Exception as exc:
            logger.warning("commits fetch failed: %s", exc)

    return {
        "local_version": local,
        "remote_version": remote_version,
        "latest_release": latest_release,
        "commit_sha": commit_sha,
        "update_available": _versions_differ(remote_version, local),
        "repo": repo,
        "ref": ref,
        "html_url": html_url,
        "image_tag": os.getenv("ASTRA_VERSION", "latest"),
        "enabled": updates_enabled(),
        "can_apply": _can_apply(),
        "notify_enabled": update_notify_enabled(),
    }


async def fetch_remote_version(*, force: bool = False) -> Dict[str, Any]:
    """Сверка локальной VERSION с GitHub. Повторные вызовы берут кэш, пока не истёк TTL."""
    global _remote_cache, _remote_cache_at

    ttl = update_check_ttl_sec()
    now = time.time()
    if not force and _remote_cache is not None and (now - _remote_cache_at) < ttl:
        return _with_runtime_fields(_remote_cache)

    async with _cache_lock():
        now = time.time()
        if not force and _remote_cache is not None and (now - _remote_cache_at) < ttl:
            return _with_runtime_fields(_remote_cache)
        data = await _fetch_remote_version_uncached()
        _remote_cache = dict(data)
        _remote_cache_at = time.time()
        return data


async def _update_check_loop() -> None:
    # Небольшая пауза после старта, чтобы не конкурировать с инициализацией сервисов.
    await asyncio.sleep(15)
    while True:
        if update_notify_enabled():
            try:
                result = await fetch_remote_version(force=True)
                if result.get("update_available"):
                    logger.info(
                        "Доступно обновление AstraStudio: local=%s remote=%s",
                        result.get("local_version"),
                        result.get("remote_version"),
                    )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Фоновая проверка обновлений не удалась: %s", exc)
        await asyncio.sleep(update_check_interval_sec())


def start_update_check_loop() -> None:
    global _poll_task
    if not update_notify_enabled():
        logger.info("Уведомления об обновлениях выключены (ASTRA_UPDATE_NOTIFY_ENABLED=false)")
        return
    if _poll_task is not None and not _poll_task.done():
        return
    _poll_task = asyncio.create_task(_update_check_loop(), name="astra-update-check")
    logger.info(
        "Запущена фоновая проверка обновлений GitHub (интервал %.0f с)",
        update_check_interval_sec(),
    )


async def stop_update_check_loop() -> None:
    global _poll_task
    task = _poll_task
    _poll_task = None
    if task is None:
        return
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass


def _can_apply() -> bool:
    if not updates_enabled():
        return False
    root = host_root()
    if not root:
        return False
    script = root / "scripts" / "update.sh"
    if not script.is_file():
        return False
    # Host mode (backend not in docker / script runnable locally)
    if not _env_bool("DOCKER_ENV", True):
        return True
    # In-container: need docker.sock + host path for helper
    return _DOCKER_SOCK.exists() and bool(host_root_on_host())


def _set_job(**kwargs: Any) -> None:
    with _job_lock:
        _job.update(kwargs)


async def _docker_api(method: str, path: str, json_body: Any = None) -> httpx.Response:
    transport = httpx.AsyncHTTPTransport(uds=str(_DOCKER_SOCK))
    async with httpx.AsyncClient(
        transport=transport, base_url="http://localhost", timeout=None
    ) as client:
        return await client.request(method, path, json=json_body)


async def _remove_container(name_or_id: str) -> None:
    try:
        await _docker_api("DELETE", f"/containers/{name_or_id}?force=true")
    except Exception as exc:
        logger.debug("remove container %s: %s", name_or_id, exc)


async def _bind_source_has_install(source: str) -> bool:
    """Проверить, что Docker daemon реально видит каталог установки по этому пути."""
    await _remove_container(_PROBE_CONTAINER)
    created = await _docker_api(
        "POST",
        f"/containers/create?name={_PROBE_CONTAINER}",
        json_body={
            "Image": _UPDATE_HELPER_IMAGE,
            "Cmd": ["sh", "-c", "test -f /probe/docker-compose.yml -a -f /probe/scripts/update.sh"],
            "HostConfig": {
                "Binds": [f"{source}:/probe:ro"],
                "AutoRemove": False,
            },
        },
    )
    if created.status_code not in (200, 201):
        logger.info(
            "updater path probe create failed source=%s status=%s body=%s",
            source,
            created.status_code,
            created.text[:200],
        )
        await _remove_container(_PROBE_CONTAINER)
        return False
    cid = (created.json() or {}).get("Id") or _PROBE_CONTAINER
    try:
        started = await _docker_api("POST", f"/containers/{cid}/start")
        if started.status_code not in (204, 200):
            return False
        for _ in range(40):
            insp = await _docker_api("GET", f"/containers/{cid}/json")
            if insp.status_code != 200:
                return False
            state = insp.json().get("State") or {}
            if not state.get("Running"):
                return int(state.get("ExitCode", 1)) == 0
            await asyncio.sleep(0.15)
        return False
    finally:
        await _remove_container(cid)


async def resolve_helper_host_path(host_path: str) -> str:
    """
    Путь, который helper может использовать и как bind, и как WorkingDir.

    На Linux это тот же абсолютный путь, что на хосте. На Windows Docker Desktop
    путь вида D:/AstraStudio нельзя сделать WorkingDir Linux-контейнера, а
    монтировать его в /astra-host нельзя: compose внутри helper тогда отдаст
    демону пути /astra-host/..., и тома станут пустыми. Поэтому ищем Linux-алиас
    каталога (/host_mnt/d/..., /run/desktop/mnt/host/d/..., ...).
    """
    raw = (host_path or "").strip()
    if not raw:
        raise RuntimeError("ASTRA_HOST_ROOT_ON_HOST is not set")
    if raw.startswith("/"):
        return raw.rstrip("/") or raw
    if not is_windows_host_path(raw):
        raise RuntimeError(f"Unsupported install path for updater: {raw}")

    candidates = windows_daemon_path_candidates(raw)
    for candidate in candidates:
        if await _bind_source_has_install(candidate):
            logger.info("Updater helper path resolved: %s -> %s", raw, candidate)
            return candidate
    raise RuntimeError(
        "Cannot resolve Windows install path for Docker helper: "
        f"{normalize_windows_host_path(raw)}. "
        "Tried: " + ", ".join(candidates)
    )


async def current_compose_project_name() -> str:
    cid = (os.getenv("HOSTNAME") or socket.gethostname() or "").strip()
    if not cid:
        return ""
    try:
        insp = await _docker_api("GET", f"/containers/{cid}/json")
        if insp.status_code != 200:
            return ""
        labels = ((insp.json() or {}).get("Config") or {}).get("Labels") or {}
        return str(labels.get("com.docker.compose.project") or "").strip()
    except Exception as exc:
        logger.debug("compose project inspect failed: %s", exc)
        return ""


async def _apply_via_docker_helper() -> None:
    host_path = host_root_on_host()
    if not host_path:
        raise RuntimeError("ASTRA_HOST_ROOT_ON_HOST is not set")

    _set_job(phase="helper", message="Pulling update helper image")
    pull = await _docker_api(
        "POST",
        f"/images/create?fromImage={_UPDATE_HELPER_IMAGE.split(':')[0]}&tag={_UPDATE_HELPER_IMAGE.split(':')[-1]}",
    )
    # pull endpoint streams; accept 200
    if pull.status_code not in (200, 201):
        logger.warning("helper image pull status=%s body=%s", pull.status_code, pull.text[:300])

    helper_path = await resolve_helper_host_path(host_path)
    project_name = await current_compose_project_name()
    env = [
        f"ASTRA_VERSION={os.getenv('ASTRA_VERSION', 'latest')}",
        f"ASTRA_LLM_VARIANT={os.getenv('ASTRA_LLM_VARIANT', 'cuda')}",
        f"ASTRA_PROFILE={os.getenv('ASTRA_PROFILE', 'full')}",
        f"ASTRA_REPO_REF={os.getenv('ASTRA_GITHUB_REF', 'main')}",
    ]
    if project_name:
        env.append(f"COMPOSE_PROJECT_NAME={project_name}")
    create_body = build_updater_create_body(helper_path, env)

    _set_job(phase="create", message="Starting update helper container")
    created = await _docker_api("POST", "/containers/create?name=astra-updater", json_body=create_body)
    if created.status_code == 409:
        # remove stale
        await _docker_api("DELETE", "/containers/astra-updater?force=true")
        created = await _docker_api("POST", "/containers/create?name=astra-updater", json_body=create_body)
    if created.status_code not in (200, 201):
        raise RuntimeError(f"Cannot create updater container: {created.status_code} {created.text[:400]}")

    cid = created.json().get("Id")
    started = await _docker_api("POST", f"/containers/{cid}/start")
    if started.status_code not in (204, 200):
        raise RuntimeError(f"Cannot start updater: {started.status_code} {started.text[:400]}")

    _set_job(phase="running", message="Update is running (services may restart)")
    # Wait until container exits (AutoRemove may make inspect 404)
    for _ in range(360):  # ~30 min
        await asyncio.sleep(5)
        file_status = read_status_file()
        if file_status and file_status.get("phase") in {"done", "failed"}:
            ok = file_status.get("phase") == "done"
            _set_job(
                running=False,
                ok=ok,
                phase=file_status.get("phase"),
                message=file_status.get("message") or "",
                finished_at=time.time(),
            )
            return
        try:
            insp = await _docker_api("GET", f"/containers/{cid}/json")
            if insp.status_code == 200:
                state = insp.json().get("State") or {}
                if not state.get("Running"):
                    code = state.get("ExitCode", 1)
                    _set_job(
                        running=False,
                        ok=(code == 0),
                        phase="done" if code == 0 else "failed",
                        message=f"Updater exited with code {code}",
                        finished_at=time.time(),
                    )
                    return
            elif insp.status_code == 404:
                # AutoRemove finished
                file_status = read_status_file() or {}
                ok = file_status.get("phase") == "done"
                _set_job(
                    running=False,
                    ok=ok if file_status else True,
                    phase=file_status.get("phase") or "done",
                    message=file_status.get("message") or "Updater finished",
                    finished_at=time.time(),
                )
                return
        except Exception as exc:
            logger.warning("wait updater: %s", exc)

    _set_job(
        running=False,
        ok=False,
        phase="failed",
        message="Update timed out",
        finished_at=time.time(),
    )


def _apply_via_local_script() -> None:
    root = host_root()
    if not root:
        raise RuntimeError("ASTRA_HOST_ROOT missing")
    script = root / "scripts" / "update.sh"
    env = os.environ.copy()
    env.setdefault("ASTRA_VERSION", os.getenv("ASTRA_VERSION", "latest"))
    env.setdefault("ASTRA_LLM_VARIANT", os.getenv("ASTRA_LLM_VARIANT", "cuda"))
    env.setdefault("ASTRA_PROFILE", os.getenv("ASTRA_PROFILE", "full"))
    import subprocess

    _set_job(phase="running", message="Running scripts/update.sh on host")
    proc = subprocess.run(
        ["sh", str(script)],
        cwd=str(root),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    tail = ((proc.stdout or "") + "\n" + (proc.stderr or ""))[-4000:]
    file_status = read_status_file() or {}
    ok = proc.returncode == 0 and file_status.get("phase") != "failed"
    _set_job(
        running=False,
        ok=ok,
        phase=file_status.get("phase") or ("done" if ok else "failed"),
        message=file_status.get("message") or (f"exit={proc.returncode}"),
        log_tail=tail,
        finished_at=time.time(),
    )


def start_apply() -> Dict[str, Any]:
    if not updates_enabled():
        raise RuntimeError("Updates are disabled (ASTRA_UPDATES_ENABLED=false)")
    if not _can_apply():
        raise RuntimeError(
            "Cannot apply from UI: need ASTRA_HOST_ROOT (+ docker.sock in container) "
            "or run: sh scripts/update.sh"
        )
    with _job_lock:
        if _job.get("running"):
            return dict(_job)
        _job.update(
            {
                "running": True,
                "phase": "starting",
                "message": "Starting update",
                "ok": True,
                "started_at": time.time(),
                "finished_at": None,
                "log_tail": "",
            }
        )

    def _runner() -> None:
        try:
            if _DOCKER_SOCK.exists() and _env_bool("DOCKER_ENV", True) and host_root_on_host():
                asyncio.run(_apply_via_docker_helper())
            else:
                _apply_via_local_script()
        except Exception as exc:
            logger.exception("update failed")
            _set_job(
                running=False,
                ok=False,
                phase="failed",
                message=str(exc),
                finished_at=time.time(),
            )

    threading.Thread(target=_runner, name="astra-updater", daemon=True).start()
    return get_job_snapshot()
