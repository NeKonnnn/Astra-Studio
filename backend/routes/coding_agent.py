"""HTTP API для coding agent."""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from backend.auth.jwt_handler import get_current_user
from backend.coding_agent.fs_browser import (
    delete_workspace_file,
    list_workspace_entries,
    read_workspace_file,
    resolve_workspace_or_error,
    write_workspace_file,
)
from backend.coding_agent.git_status import (
    get_git_diff,
    get_git_status,
    git_clone,
    git_commit,
    git_pull,
    git_push,
)
from backend.coding_agent.github_creds import (
    delete_github_creds,
    get_github_creds,
    github_status,
    save_github_creds,
)
from backend.coding_agent.plan_policy import PLAN_ALLOWED_TOOLS, MUTATING_TOOLS
from backend.coding_agent.tools import execute_coding_tool, openai_tool_schemas
from backend.coding_agent.workspace import list_workspace_presets, validate_workspace
from backend.settings.config import get_settings

router = APIRouter(prefix="/api/coding-agent", tags=["coding-agent"])


class ValidateWorkspaceBody(BaseModel):
    path: str = Field(..., min_length=1)


class FsWriteBody(BaseModel):
    workspace: str = Field(..., min_length=1)
    path: str = Field(..., min_length=1)
    content: str = Field(default="")


class FsDeleteBody(BaseModel):
    workspace: str = Field(..., min_length=1)
    path: str = Field(..., min_length=1)


class FsExecBody(BaseModel):
    workspace: str = Field(..., min_length=1)
    command: str = Field(..., min_length=1)
    timeout_sec: Optional[int] = Field(default=60, ge=1, le=600)


class GitCommitBody(BaseModel):
    workspace: str = Field(..., min_length=1)
    message: str = Field(..., min_length=1)
    add_all: bool = True


class GitHubConnectBody(BaseModel):
    token: str = Field(..., min_length=8)
    username: str = Field(default="")


class GitHubCloneBody(BaseModel):
    repo_url: str = Field(..., min_length=3)
    target_dir: str = Field(..., min_length=1)


class GitRemoteBody(BaseModel):
    workspace: str = Field(..., min_length=1)


@router.get("/status")
async def coding_agent_status(_user: dict = Depends(get_current_user)) -> Dict[str, Any]:
    cfg = get_settings().coding_agent
    return {
        "enabled": bool(cfg.enabled),
        "max_rounds": cfg.max_rounds,
        "max_tool_calls": cfg.max_tool_calls,
        "bash_timeout_sec": cfg.bash_timeout_sec,
        "allowed_roots": list(cfg.allowed_roots or []),
        "default_workspace": cfg.default_workspace,
        "tools": [t["function"]["name"] for t in openai_tool_schemas()],
        "plan_allowed_tools": sorted(PLAN_ALLOWED_TOOLS),
        "mutating_tools": sorted(MUTATING_TOOLS),
    }


@router.get("/workspaces")
async def coding_agent_workspaces(_user: dict = Depends(get_current_user)) -> Dict[str, Any]:
    """Список workspace-пресетов для UI + проверка существования папок."""
    cfg = get_settings().coding_agent
    presets = list_workspace_presets()
    default_path = str(cfg.default_workspace or "").strip() or None
    if not default_path and presets:
        first_ok = next((p for p in presets if p.get("ok")), None)
        default_path = first_ok["path"] if first_ok else presets[0].get("path")
    return {
        "default_workspace": default_path,
        "presets": presets,
        "path_aliases": dict(cfg.path_aliases or {}),
    }


@router.post("/validate-workspace")
async def coding_agent_validate_workspace(
    body: ValidateWorkspaceBody,
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    result = validate_workspace(body.path)
    return {
        "ok": result.ok,
        "path": result.path,
        "error": result.error,
    }


@router.get("/fs/list")
async def coding_agent_fs_list(
    workspace: str = Query(..., min_length=1),
    path: str = Query("."),
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    resolved = resolve_workspace_or_error(workspace)
    if not resolved.get("ok"):
        return resolved
    return list_workspace_entries(workspace=str(resolved["workspace"]), path=path)


@router.get("/fs/read")
async def coding_agent_fs_read(
    workspace: str = Query(..., min_length=1),
    path: str = Query(..., min_length=1),
    offset: int = Query(1, ge=1),
    limit: Optional[int] = Query(None, ge=1, le=20000),
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    resolved = resolve_workspace_or_error(workspace)
    if not resolved.get("ok"):
        return resolved
    return read_workspace_file(
        workspace=str(resolved["workspace"]),
        path=path,
        offset=offset,
        limit=limit,
    )


@router.post("/fs/write")
async def coding_agent_fs_write(
    body: FsWriteBody,
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    """Явная запись файла (Accept в Review mode)."""
    resolved = resolve_workspace_or_error(body.workspace)
    if not resolved.get("ok"):
        return resolved
    return write_workspace_file(
        workspace=str(resolved["workspace"]),
        path=body.path,
        content=body.content,
    )


@router.post("/fs/delete")
async def coding_agent_fs_delete(
    body: FsDeleteBody,
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    """Явное удаление файла (Accept delete в Review mode)."""
    resolved = resolve_workspace_or_error(body.workspace)
    if not resolved.get("ok"):
        return resolved
    return delete_workspace_file(
        workspace=str(resolved["workspace"]),
        path=body.path,
    )


@router.get("/fs/git-status")
async def coding_agent_git_status(
    workspace: str = Query(..., min_length=1),
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    """Ветка и dirty-count для badge в workspace browser."""
    return await get_git_status(workspace)


@router.get("/fs/git-diff")
async def coding_agent_git_diff(
    workspace: str = Query(..., min_length=1),
    staged: bool = Query(False),
    path: Optional[str] = Query(None),
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    return await get_git_diff(workspace, staged=staged, path=path)


@router.post("/fs/git-commit")
async def coding_agent_git_commit(
    body: GitCommitBody,
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    return await git_commit(body.workspace, message=body.message, add_all=body.add_all)


@router.get("/github/status")
async def coding_agent_github_status(
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    return await github_status(str(user.get("user_id") or user.get("username") or ""))


@router.post("/github/connect")
async def coding_agent_github_connect(
    body: GitHubConnectBody,
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    return await save_github_creds(
        str(user.get("user_id") or user.get("username") or ""),
        token=body.token,
        username=body.username,
    )


@router.delete("/github/connect")
async def coding_agent_github_disconnect(
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    return await delete_github_creds(
        str(user.get("user_id") or user.get("username") or "")
    )


@router.post("/github/clone")
async def coding_agent_github_clone(
    body: GitHubCloneBody,
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    creds = await get_github_creds(str(user.get("user_id") or user.get("username") or ""))
    if not creds or not creds.get("token"):
        return {"ok": False, "error": "Сначала подключите GitHub (PAT) в панели Git."}
    return await git_clone(
        repo_url=body.repo_url,
        target_dir=body.target_dir,
        token=str(creds["token"]),
        username=str(creds.get("username") or "x-access-token"),
    )


@router.post("/fs/git-pull")
async def coding_agent_git_pull(
    body: GitRemoteBody,
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    creds = await get_github_creds(str(user.get("user_id") or user.get("username") or ""))
    if not creds or not creds.get("token"):
        return {"ok": False, "error": "Сначала подключите GitHub (PAT) в панели Git."}
    return await git_pull(
        body.workspace,
        token=str(creds["token"]),
        username=str(creds.get("username") or "x-access-token"),
    )


@router.post("/fs/git-push")
async def coding_agent_git_push(
    body: GitRemoteBody,
    user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    creds = await get_github_creds(str(user.get("user_id") or user.get("username") or ""))
    if not creds or not creds.get("token"):
        return {"ok": False, "error": "Сначала подключите GitHub (PAT) в панели Git."}
    return await git_push(
        body.workspace,
        token=str(creds["token"]),
        username=str(creds.get("username") or "x-access-token"),
    )


@router.post("/fs/exec")
async def coding_agent_fs_exec(
    body: FsExecBody,
    _user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    """Terminal panel: выполнить команду в workspace (без LLM)."""
    resolved = resolve_workspace_or_error(body.workspace)
    if not resolved.get("ok"):
        return resolved
    raw = await execute_coding_tool(
        "bash",
        {"command": body.command, "timeout_sec": body.timeout_sec or 60},
        workspace=str(resolved["workspace"]),
        plan_mode=False,
        review_mode=False,
    )
    return {
        "ok": bool(raw.get("ok")),
        "workspace": resolved["workspace"],
        "command": body.command,
        "exit_code": raw.get("exit_code"),
        "output": raw.get("output") or raw.get("error") or "",
        "error": raw.get("error"),
    }
