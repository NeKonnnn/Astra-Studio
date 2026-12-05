"""Per-user GitHub PAT storage for coding agent clone/push/pull."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional

from cryptography.fernet import Fernet, InvalidToken

from backend.settings.logging import get_logger

log = get_logger(__name__)

COLLECTION_NAME = "user_coding_github"
SERVER_ID = "coding_github"
_FILE_DIR = Path(
    os.getenv("CODING_GITHUB_CREDS_DIR")
    or os.path.join("data", "coding_github_creds")
)


def _fernet() -> Fernet:
    raw = (
        os.getenv("CODING_GITHUB_ENCRYPTION_KEY")
        or os.getenv("MCP_CREDENTIALS_ENCRYPTION_KEY")
        or os.getenv("JWT_SECRET")
        or "astra-coding-github-dev-key"
    ).encode("utf-8")
    key = base64.urlsafe_b64encode(hashlib.sha256(raw).digest())
    return Fernet(key)


def _encrypt(payload: Dict[str, Any]) -> bytes:
    return _fernet().encrypt(json.dumps(payload, ensure_ascii=False).encode("utf-8"))


def _decrypt(blob: bytes) -> Dict[str, Any]:
    try:
        data = json.loads(_fernet().decrypt(blob).decode("utf-8"))
        return data if isinstance(data, dict) else {}
    except (InvalidToken, json.JSONDecodeError, TypeError) as exc:
        raise RuntimeError("Failed to decrypt GitHub credentials") from exc


def _get_collection():
    try:
        from backend.database.init_db import get_mongodb_connection

        conn = get_mongodb_connection()
        if conn is None:
            return None
        return conn.get_collection(COLLECTION_NAME)
    except Exception as exc:
        log.debug("MongoDB unavailable for coding GitHub creds: %s", exc)
        return None


def _file_path(user_id: str) -> Path:
    safe = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:40]
    return _FILE_DIR / f"{safe}.bin"


def _mask_token(token: str) -> str:
    t = (token or "").strip()
    if len(t) <= 8:
        return "****"
    return f"{t[:4]}…{t[-4:]}"


async def get_github_creds(user_id: str) -> Optional[Dict[str, Any]]:
    uid = str(user_id or "").strip()
    if not uid:
        return None
    collection = _get_collection()
    if collection is not None:
        try:
            doc = await collection.find_one({"user_id": uid, "server_id": SERVER_ID})
            if doc and doc.get("encrypted_payload"):
                return _decrypt(doc["encrypted_payload"])
        except Exception as exc:
            log.warning("GitHub creds mongo read failed: %s", exc)
    path = _file_path(uid)
    if path.is_file():
        try:
            return _decrypt(path.read_bytes())
        except Exception as exc:
            log.warning("GitHub creds file read failed: %s", exc)
    return None


async def save_github_creds(
    user_id: str,
    *,
    token: str,
    username: str = "",
) -> Dict[str, Any]:
    uid = str(user_id or "").strip()
    tok = str(token or "").strip()
    if not uid:
        return {"ok": False, "error": "user_id required"}
    if not tok:
        return {"ok": False, "error": "GitHub token required"}
    user = str(username or "").strip()
    if not user:
        # Try resolve login via API
        try:
            import httpx

            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.get(
                    "https://api.github.com/user",
                    headers={
                        "Authorization": f"Bearer {tok}",
                        "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28",
                    },
                )
                if resp.is_success:
                    user = str((resp.json() or {}).get("login") or "").strip()
                else:
                    return {
                        "ok": False,
                        "error": f"GitHub token invalid ({resp.status_code})",
                    }
        except Exception as exc:
            return {"ok": False, "error": f"GitHub validation failed: {exc}"}

    payload = {
        "token": tok,
        "username": user,
        "updated_at": datetime.utcnow().isoformat() + "Z",
    }
    encrypted = _encrypt(payload)
    collection = _get_collection()
    if collection is not None:
        try:
            now = datetime.utcnow()
            await collection.update_one(
                {"user_id": uid, "server_id": SERVER_ID},
                {
                    "$set": {
                        "encrypted_payload": encrypted,
                        "username": user,
                        "updated_at": now,
                    },
                    "$setOnInsert": {"created_at": now},
                },
                upsert=True,
            )
            return {
                "ok": True,
                "connected": True,
                "username": user,
                "token_masked": _mask_token(tok),
            }
        except Exception as exc:
            log.warning("GitHub creds mongo write failed, fallback to file: %s", exc)

    try:
        _FILE_DIR.mkdir(parents=True, exist_ok=True)
        _file_path(uid).write_bytes(encrypted)
        return {
            "ok": True,
            "connected": True,
            "username": user,
            "token_masked": _mask_token(tok),
        }
    except Exception as exc:
        return {"ok": False, "error": f"Failed to store credentials: {exc}"}


async def delete_github_creds(user_id: str) -> Dict[str, Any]:
    uid = str(user_id or "").strip()
    if not uid:
        return {"ok": False, "error": "user_id required"}
    collection = _get_collection()
    if collection is not None:
        try:
            await collection.delete_one({"user_id": uid, "server_id": SERVER_ID})
        except Exception as exc:
            log.warning("GitHub creds mongo delete failed: %s", exc)
    path = _file_path(uid)
    try:
        if path.is_file():
            path.unlink()
    except OSError as exc:
        log.warning("GitHub creds file delete failed: %s", exc)
    return {"ok": True, "connected": False}


async def github_status(user_id: str) -> Dict[str, Any]:
    creds = await get_github_creds(user_id)
    if not creds or not creds.get("token"):
        return {"ok": True, "connected": False, "username": None, "token_masked": None}
    token = str(creds.get("token") or "")
    return {
        "ok": True,
        "connected": True,
        "username": creds.get("username") or None,
        "token_masked": _mask_token(token),
    }
