"""Проверки binary/sensitive paths для coding file-tools."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Optional

_SENSITIVE_NAME_RE = re.compile(
    r"(^|/)("
    r"\.env(\..+)?|"
    r"\.git/|"
    r"id_rsa|"
    r"id_ed25519|"
    r".*\.pem$|"
    r".*\.p12$|"
    r".*\.pfx$|"
    r"credentials\.json$|"
    r"service[_-]?account.*\.json$|"
    r"secrets?\.(ya?ml|json|toml)$|"
    r"\.aws/|"
    r"\.ssh/"
    r")",
    re.IGNORECASE,
)

_BINARY_EXTENSIONS = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".ico",
        ".pdf",
        ".zip",
        ".gz",
        ".tar",
        ".7z",
        ".rar",
        ".exe",
        ".dll",
        ".so",
        ".dylib",
        ".bin",
        ".wasm",
        ".pyc",
        ".pyo",
        ".class",
        ".o",
        ".a",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
        ".mp3",
        ".mp4",
        ".mov",
        ".avi",
        ".sqlite",
        ".db",
        ".parquet",
    }
)


def normalize_rel_path(path: str) -> str:
    p = str(path or "").replace("\\", "/").strip()
    while p.startswith("./"):
        p = p[2:]
    return p.lstrip("/")


def is_sensitive_rel_path(rel: str) -> bool:
    p = normalize_rel_path(rel)
    if not p:
        return False
    return bool(_SENSITIVE_NAME_RE.search(p))


def sensitive_path_error(rel: str) -> str:
    return (
        f"Refused: `{normalize_rel_path(rel)}` looks like a sensitive path "
        "(.env, keys, credentials). Use a safer path or edit outside the agent."
    )


def looks_binary_by_extension(path: str | Path) -> bool:
    suffix = Path(str(path)).suffix.lower()
    return suffix in _BINARY_EXTENSIONS


def looks_binary_bytes(sample: bytes) -> bool:
    if not sample:
        return False
    if b"\x00" in sample:
        return True
    # High ratio of non-text control bytes → binary
    textish = sum(1 for b in sample if b in (9, 10, 13) or 32 <= b <= 126)
    return (textish / max(1, len(sample))) < 0.75


def read_file_binary_check(path: Path) -> Optional[str]:
    """Вернуть сообщение об ошибке, если файл бинарный; иначе None."""
    if looks_binary_by_extension(path):
        return (
            f"Refused: `{path.name}` looks binary ({path.suffix or 'no ext'}). "
            "Coding agent reads text files only."
        )
    try:
        with path.open("rb") as fh:
            sample = fh.read(8192)
    except OSError as exc:
        return str(exc)
    if looks_binary_bytes(sample):
        return (
            f"Refused: `{path.name}` appears to contain binary data. "
            "Coding agent reads text files only."
        )
    return None
