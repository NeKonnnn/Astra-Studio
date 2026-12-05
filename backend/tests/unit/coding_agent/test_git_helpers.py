"""Unit tests for coding git URL helpers and porcelain parsing."""

from __future__ import annotations

from backend.coding_agent.git_status import (
    _authed_https_url,
    _clean_github_url,
    _parse_porcelain,
    _sanitize_git_output,
)


def test_clean_github_url_variants():
    assert _clean_github_url("owner/repo") == "https://github.com/owner/repo.git"
    assert _clean_github_url("https://github.com/owner/repo") == "https://github.com/owner/repo.git"
    assert (
        _clean_github_url("git@github.com:owner/repo.git")
        == "https://github.com/owner/repo.git"
    )


def test_authed_https_url_embeds_token():
    url = _authed_https_url("owner/repo", token="ghp_secret123", username="octocat")
    assert "ghp_secret123" in url
    assert "octocat" in url
    assert "github.com/owner/repo.git" in url
    assert url.startswith("https://")


def test_authed_https_url_from_https():
    url = _authed_https_url(
        "https://github.com/a/b.git",
        token="tok",
        username="x-access-token",
    )
    assert "tok@" in url or ":tok@" in url
    assert url.endswith("/a/b.git")


def test_sanitize_git_output_redacts_token():
    text = "fatal: Authentication failed for https://x:ghp_abc@github.com/a/b.git"
    out = _sanitize_git_output(text, token="ghp_abc")
    assert "ghp_abc" not in out
    assert "***" in out


def test_parse_porcelain_paths():
    raw = " M src/a.py\n?? new.txt\nR  old.py -> moved.py\n"
    paths = _parse_porcelain(raw)
    assert "src/a.py" in paths
    assert "new.txt" in paths
    assert "moved.py" in paths
