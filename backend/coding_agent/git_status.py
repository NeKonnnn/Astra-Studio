"""Git status helpers for coding workspace UI."""

from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse, urlunparse

from backend.coding_agent.workspace import validate_workspace, _allowed_roots, _is_under_any
from backend.settings.logging import get_logger

log = get_logger(__name__)


async def _run_git(
    workspace: str,
    *args: str,
    timeout: float = 8.0,
    env_extra: Optional[Dict[str, str]] = None,
) -> tuple[int, str, str]:
    env = os.environ.copy()
    env["GIT_OPTIONAL_LOCKS"] = "0"
    env["LC_ALL"] = "C"
    env["GIT_TERMINAL_PROMPT"] = "0"
    if env_extra:
        env.update(env_extra)
    try:
        proc = await asyncio.create_subprocess_exec(
            "git",
            *args,
            cwd=workspace,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        return 127, "", "git not found"
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        return 124, "", "git timed out"
    return (
        int(proc.returncode or 0),
        out_b.decode("utf-8", errors="replace"),
        err_b.decode("utf-8", errors="replace"),
    )


def _authed_https_url(url: str, *, token: str, username: str = "x-access-token") -> str:
    """Embed token into https GitHub URL without echoing token in logs elsewhere."""
    raw = (url or "").strip()
    if not raw:
        return raw
    if raw.endswith(".git") is False and "github.com" in raw and "/" in raw.rstrip("/").split("github.com/", 1)[-1]:
        # allow owner/repo shorthand
        pass
    parsed = urlparse(raw)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        user = quote(username or "x-access-token", safe="")
        tok = quote(token, safe="")
        netloc = f"{user}:{tok}@{parsed.hostname}"
        if parsed.port:
            netloc += f":{parsed.port}"
        return urlunparse(
            (parsed.scheme, netloc, parsed.path, parsed.params, parsed.query, parsed.fragment)
        )
    # owner/repo or git@github.com:owner/repo.git
    m = re.match(
        r"^(?:git@github\.com:|https?://github\.com/)?([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
        raw,
    )
    if m:
        owner, repo = m.group(1), m.group(2)
        user = quote(username or "x-access-token", safe="")
        tok = quote(token, safe="")
        return f"https://{user}:{tok}@github.com/{owner}/{repo}.git"
    return raw


def _clean_github_url(url: str) -> str:
    raw = (url or "").strip()
    m = re.match(
        r"^(?:git@github\.com:|https?://github\.com/)?([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
        raw,
    )
    if m:
        return f"https://github.com/{m.group(1)}/{m.group(2)}.git"
    parsed = urlparse(raw)
    if parsed.scheme in ("http", "https") and parsed.path:
        return urlunparse(("https", parsed.hostname or "github.com", parsed.path, "", "", ""))
    return raw


def _sanitize_git_output(text: str, token: str = "") -> str:
    out = text or ""
    if token:
        out = out.replace(token, "***")
        out = out.replace(quote(token, safe=""), "***")
    return out


def _parse_porcelain(text: str) -> List[str]:
    lines = []
    for raw in text.splitlines():
        line = raw.rstrip("\n")
        if not line.strip():
            continue
        # porcelain v1: XY PATH or XY ORIG -> PATH
        path = line[3:] if len(line) > 3 else line
        if " -> " in path:
            path = path.split(" -> ", 1)[-1]
        path = path.strip().strip('"')
        if path:
            lines.append(path)
    return lines


async def get_git_diff(
    raw_workspace: str,
    *,
    staged: bool = False,
    path: Optional[str] = None,
) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace"}
    workspace = validation.path
    args = ["diff", "--no-color"]
    if staged:
        args.append("--cached")
    if path:
        args.extend(["--", str(path)])
    code, out, err = await _run_git(workspace, *args, timeout=20.0)
    if code not in (0, 1):  # 1 = differences
        return {"ok": False, "error": (err or out or "git diff failed").strip(), "workspace": workspace}
    return {
        "ok": True,
        "workspace": workspace,
        "staged": staged,
        "path": path,
        "diff": out,
    }


async def git_commit(
    raw_workspace: str,
    *,
    message: str,
    add_all: bool = True,
) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace"}
    workspace = validation.path
    msg = str(message or "").strip()
    if not msg:
        return {"ok": False, "error": "Пустое сообщение коммита", "workspace": workspace}

    if add_all:
        a_code, _a_out, a_err = await _run_git(workspace, "add", "-A")
        if a_code != 0:
            return {"ok": False, "error": (a_err or "git add failed").strip(), "workspace": workspace}

    code, out, err = await _run_git(workspace, "commit", "-m", msg, timeout=30.0)
    if code != 0:
        log.warning("git commit failed workspace=%s err=%s", workspace, (err or out)[:300])
        return {
            "ok": False,
            "error": (err or out or "git commit failed").strip(),
            "workspace": workspace,
        }
    log.info("git commit ok workspace=%s msg_len=%s", workspace, len(msg))
    return {"ok": True, "workspace": workspace, "output": (out or err).strip()}


async def get_git_status(raw_workspace: str) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace", "is_repo": False}

    workspace = validation.path
    code, out, err = await _run_git(workspace, "rev-parse", "--is-inside-work-tree")
    if code != 0 or out.strip().lower() != "true":
        return {
            "ok": True,
            "is_repo": False,
            "workspace": workspace,
            "branch": None,
            "dirty_count": 0,
            "dirty_paths": [],
        }

    branch = None
    b_code, b_out, _ = await _run_git(workspace, "rev-parse", "--abbrev-ref", "HEAD")
    if b_code == 0:
        branch = b_out.strip() or None
    if not branch:
        # detached HEAD → short sha
        s_code, s_out, _ = await _run_git(workspace, "rev-parse", "--short", "HEAD")
        if s_code == 0 and s_out.strip():
            branch = f"detached:{s_out.strip()}"

    p_code, p_out, p_err = await _run_git(workspace, "status", "--porcelain")
    if p_code != 0:
        return {
            "ok": False,
            "is_repo": True,
            "workspace": workspace,
            "branch": branch,
            "error": (p_err or p_out or "git status failed").strip(),
            "dirty_count": 0,
            "dirty_paths": [],
        }

    dirty_paths = _parse_porcelain(p_out)
    remote = None
    r_code, r_out, _ = await _run_git(workspace, "remote", "get-url", "origin")
    if r_code == 0 and r_out.strip():
        remote = re.sub(r"://[^@]+@", "://***@", r_out.strip())
    return {
        "ok": True,
        "is_repo": True,
        "workspace": workspace,
        "branch": branch,
        "dirty_count": len(dirty_paths),
        "dirty_paths": dirty_paths[:20],
        "remote": remote,
        "root": str(Path(workspace).resolve(strict=False)),
    }


async def _with_authed_origin(
    workspace: str,
    *,
    token: str,
    username: str,
    args: List[str],
    timeout: float,
) -> tuple[int, str, str, str]:
    """Temporarily set origin URL with token, run git args, restore clean URL."""
    r_code, r_out, r_err = await _run_git(workspace, "remote", "get-url", "origin")
    if r_code != 0:
        return r_code, "", (r_err or r_out or "origin remote missing"), ""
    origin = r_out.strip()
    clean = _clean_github_url(origin) if "github.com" in origin else re.sub(r"://[^@]+@", "://", origin)
    authed = _authed_https_url(origin, token=token, username=username or "x-access-token")
    await _run_git(workspace, "remote", "set-url", "origin", authed)
    try:
        code, out, err = await _run_git(workspace, *args, timeout=timeout)
    finally:
        await _run_git(workspace, "remote", "set-url", "origin", clean)
    return code, out, err, clean


async def git_pull(
    raw_workspace: str,
    *,
    token: str,
    username: str = "x-access-token",
) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace"}
    workspace = validation.path
    tok = str(token or "").strip()
    if not tok:
        return {"ok": False, "error": "GitHub token не задан. Подключите GitHub в панели Git."}

    code, out, err, _ = await _with_authed_origin(
        workspace,
        token=tok,
        username=username or "x-access-token",
        args=["pull", "--rebase", "origin"],
        timeout=120.0,
    )
    text = _sanitize_git_output((out or err).strip(), tok)
    if code != 0:
        log.warning("git pull failed workspace=%s err=%s", workspace, text[:300])
        return {"ok": False, "error": text or "git pull failed", "workspace": workspace}
    log.info("git pull ok workspace=%s", workspace)
    return {"ok": True, "workspace": workspace, "output": text}


async def git_push(
    raw_workspace: str,
    *,
    token: str,
    username: str = "x-access-token",
    set_upstream: bool = True,
) -> Dict[str, Any]:
    validation = validate_workspace(raw_workspace)
    if not validation.ok or not validation.path:
        return {"ok": False, "error": validation.error or "Некорректный workspace"}
    workspace = validation.path
    tok = str(token or "").strip()
    if not tok:
        return {"ok": False, "error": "GitHub token не задан. Подключите GitHub в панели Git."}

    b_code, b_out, _ = await _run_git(workspace, "rev-parse", "--abbrev-ref", "HEAD")
    branch = (b_out or "").strip() or "HEAD"
    args = ["push", "-u", "origin", branch] if set_upstream else ["push", "origin", branch]
    code, out, err, _ = await _with_authed_origin(
        workspace,
        token=tok,
        username=username or "x-access-token",
        args=args,
        timeout=180.0,
    )
    text = _sanitize_git_output((out or err).strip(), tok)
    if code != 0:
        log.warning("git push failed workspace=%s branch=%s err=%s", workspace, branch, text[:300])
        return {"ok": False, "error": text or "git push failed", "workspace": workspace}
    log.info("git push ok workspace=%s branch=%s", workspace, branch)
    return {"ok": True, "workspace": workspace, "output": text, "branch": branch}


async def git_clone(
    *,
    repo_url: str,
    target_dir: str,
    token: str,
    username: str = "x-access-token",
) -> Dict[str, Any]:
    tok = str(token or "").strip()
    if not tok:
        return {"ok": False, "error": "GitHub token не задан. Подключите GitHub в панели Git."}
    url = str(repo_url or "").strip()
    if not url:
        return {"ok": False, "error": "Укажите URL репозитория (owner/repo или https://github.com/...)"}

    target = Path(str(target_dir or "").strip()).expanduser()
    try:
        target = target.resolve(strict=False)
    except (OSError, RuntimeError) as exc:
        return {"ok": False, "error": f"Некорректный путь: {exc}"}

    roots = _allowed_roots()
    if roots and not _is_under_any(target if target.exists() else target.parent, roots):
        # allow creating new folder under allowed root
        if not _is_under_any(target.parent, roots):
            return {"ok": False, "error": "Путь clone вне allowed_roots"}

    if target.exists() and any(target.iterdir()):
        return {"ok": False, "error": f"Папка не пуста: {target}"}

    target.parent.mkdir(parents=True, exist_ok=True)
    authed = _authed_https_url(url, token=tok, username=username or "x-access-token")
    code, out, err = await _run_git(
        str(target.parent),
        "clone",
        authed,
        str(target.name),
        timeout=300.0,
    )
    text = _sanitize_git_output((out or err).strip(), tok)
    if code != 0:
        log.warning("git clone failed target=%s err=%s", target, text[:300])
        return {"ok": False, "error": text or "git clone failed"}

    clean_url = _clean_github_url(url)
    await _run_git(str(target), "remote", "set-url", "origin", clean_url)
    log.info("git clone ok workspace=%s remote=%s", target, clean_url)
    return {
        "ok": True,
        "workspace": str(target),
        "remote": clean_url,
        "output": text or "cloned",
    }
