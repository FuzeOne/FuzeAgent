"""
Autonomous Claude SDK Coding & GitHub PR Pipeline Router.

Exports two FastAPI routers:
- ``router`` (prefix ``/api/coding``): mounted behind standard app authentication
  for launching, inspecting, listing, and cancelling autonomous coding runs.
- ``coding_callback_router`` (prefix ``/api/coding``): exposes ONLY
  ``POST /api/coding/runs/{run_id}/callback`` verified via constant-time
  ``hmac.compare_digest`` against a per-run cryptographic ``callback_token`` so
  ephemeral Kubernetes sandbox pods can stream live status and PR outputs back
  to the orchestrator.

Persistence:
- PostgreSQL table ``studio_coding_runs`` using static literal SQL strings only,
  with graceful in-memory fallback when PostgreSQL is unavailable.
"""

from __future__ import annotations

import asyncio
import copy
import hmac
import importlib.util
import json
import logging
import os
import re
import secrets
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType
from typing import Any, Dict, List, Literal, Optional, Tuple

import httpx
from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

try:
    from .database import get_db_connection
except ImportError:
    from database import get_db_connection

try:
    from .kubernetes_sandbox_driver import k8s_sandbox_driver
except ImportError:
    from kubernetes_sandbox_driver import k8s_sandbox_driver

try:
    from .fuzekeys_resolver import build_user_secret_ref, fuzekeys_resolver
except ImportError:
    from fuzekeys_resolver import build_user_secret_ref, fuzekeys_resolver

try:
    from . import integrations_store
except ImportError:
    try:
        import integrations_store
    except ImportError:  # pragma: no cover - optional fallback
        integrations_store = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Routers
# ---------------------------------------------------------------------------

router = APIRouter(prefix="/api/coding", tags=["autonomous-coding"])
coding_callback_router = APIRouter(
    prefix="/api/coding", tags=["autonomous-coding-callback"]
)

# ---------------------------------------------------------------------------
# Constants & Validation Patterns
# ---------------------------------------------------------------------------

DEFAULT_ORG_ID = "org_default"
DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-20250514"
DEFAULT_PYTHON_RUNNER_IMAGE = (
    "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
)
DEFAULT_REACT_RUNNER_IMAGE = "ghcr.io/fuzeone/fuzeagent/claude-runner-react-dev:latest"

REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
REPO_SEGMENT_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+$")
COMMIT_SHA_PATTERN = re.compile(r"^[0-9a-fA-F]{7,64}$")
BRANCH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]+$")
SLUG_CLEAN_PATTERN = re.compile(r"[^a-z0-9]+")
GITHUB_API_BASE = "https://api.github.com"
MAX_PATCH_PREVIEW_CHARS = 4000

TERMINAL_STATUSES = frozenset({"pr_opened", "failed", "cancelled"})
MAX_STORED_LOG_LINES = 500
_DB_COOLDOWN_SECONDS = 30.0
_POD_WATCH_POLL_SECONDS = 5.0
_POD_WATCH_MAX_SECONDS = 1900.0

# ---------------------------------------------------------------------------
# Static Literal SQL Statements (0 dynamic SQL)
# ---------------------------------------------------------------------------

_SQL_CREATE_CODING_RUNS_TABLE = """
CREATE TABLE IF NOT EXISTS studio_coding_runs (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
"""

_SQL_CREATE_CODING_RUNS_ORG_INDEX = """
CREATE INDEX IF NOT EXISTS idx_studio_coding_runs_org_updated
ON studio_coding_runs (organization_id, updated_at DESC)
"""

_SQL_UPSERT_CODING_RUN = """
INSERT INTO studio_coding_runs (id, organization_id, payload, updated_at)
VALUES ($1, $2, $3::jsonb, NOW())
ON CONFLICT (id) DO UPDATE SET
    organization_id = EXCLUDED.organization_id,
    payload = EXCLUDED.payload,
    updated_at = NOW()
"""

_SQL_LIST_CODING_RUNS_BY_ORG = """
SELECT payload
FROM studio_coding_runs
WHERE organization_id = $1
ORDER BY updated_at DESC
"""

_SQL_SELECT_CODING_RUN_BY_ID = """
SELECT payload
FROM studio_coding_runs
WHERE id = $1
"""

# ---------------------------------------------------------------------------
# Module State & In-Memory Fallback
# ---------------------------------------------------------------------------

_tables_ready: bool = False
_db_unavailable_until: float = 0.0
_last_storage_mode: str = "memory"

_MEM_CODING_RUNS: Dict[str, Dict[str, Any]] = {}
_ACTIVE_TASKS: Dict[str, asyncio.Task[Any]] = {}
_RUNNER_MODULE_CACHE: Optional[ModuleType] = None


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _slugify(value: str, max_len: int = 32) -> str:
    cleaned = SLUG_CLEAN_PATTERN.sub("-", (value or "").lower()).strip("-")
    if not cleaned:
        return "task"
    return cleaned[:max_len].strip("-") or "task"


def _decode_payload(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return copy.deepcopy(raw)
    if isinstance(raw, str):
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _public_run_view(record: Dict[str, Any]) -> Dict[str, Any]:
    """Return a sanitized copy of a coding run that NEVER exposes callback_token."""
    safe = copy.deepcopy(record)
    safe.pop("callback_token", None)
    return safe


def _append_log_lines(
    existing_logs: List[str],
    new_lines: List[str],
    *,
    timestamped: bool = False,
) -> List[str]:
    logs = list(existing_logs or [])
    ts = datetime.now(timezone.utc).strftime("%H:%M:%S")
    for line in new_lines:
        clean = str(line or "").strip()
        if not clean:
            continue
        logs.append(f"[{ts}] {clean}" if timestamped else clean)
    if len(logs) > MAX_STORED_LOG_LINES:
        logs = logs[-MAX_STORED_LOG_LINES:]
    return logs


def _should_try_db() -> bool:
    return time.monotonic() >= _db_unavailable_until


def _mark_db_unavailable(exc: Exception) -> None:
    global _db_unavailable_until, _last_storage_mode
    _db_unavailable_until = time.monotonic() + _DB_COOLDOWN_SECONDS
    _last_storage_mode = "memory"
    logger.warning(
        "Coding pipeline store PostgreSQL unavailable (%s); using in-memory fallback",
        type(exc).__name__,
    )


async def _ensure_coding_runs_table(conn: Any) -> None:
    global _tables_ready
    if _tables_ready:
        return
    await conn.execute(_SQL_CREATE_CODING_RUNS_TABLE)
    await conn.execute(_SQL_CREATE_CODING_RUNS_ORG_INDEX)
    _tables_ready = True


def reset_in_memory_runs(reset_db_probe: bool = False) -> None:
    """Clear in-memory coding runs & active task references (for unit tests)."""
    global _tables_ready, _db_unavailable_until, _last_storage_mode
    _MEM_CODING_RUNS.clear()
    for task in list(_ACTIVE_TASKS.values()):
        if not task.done():
            task.cancel()
    _ACTIVE_TASKS.clear()
    if reset_db_probe:
        _tables_ready = False
        _db_unavailable_until = 0.0
        _last_storage_mode = "memory"


# ---------------------------------------------------------------------------
# Persistence Helpers (PostgreSQL + In-Memory Fallback)
# ---------------------------------------------------------------------------


async def _save_run(record: Dict[str, Any]) -> Dict[str, Any]:
    global _last_storage_mode
    run_id = str(record["id"])
    org_id = str(record.get("organization_id") or DEFAULT_ORG_ID)
    stored = copy.deepcopy(record)
    stored["updated_at"] = _utc_now_iso()

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_coding_runs_table(conn)
                await conn.execute(_SQL_UPSERT_CODING_RUN, run_id, org_id, stored)
                _last_storage_mode = "postgresql"
                _MEM_CODING_RUNS[run_id] = copy.deepcopy(stored)
                return stored
        except Exception as exc:
            _mark_db_unavailable(exc)

    _MEM_CODING_RUNS[run_id] = copy.deepcopy(stored)
    return stored


async def _get_run(run_id: str) -> Optional[Dict[str, Any]]:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_coding_runs_table(conn)
                row = await conn.fetchrow(_SQL_SELECT_CODING_RUN_BY_ID, run_id)
                _last_storage_mode = "postgresql"
                if row:
                    return _decode_payload(row["payload"])
                return None
        except Exception as exc:
            _mark_db_unavailable(exc)

    mem = _MEM_CODING_RUNS.get(run_id)
    return copy.deepcopy(mem) if mem else None


async def _list_runs(organization_id: str = DEFAULT_ORG_ID) -> List[Dict[str, Any]]:
    global _last_storage_mode
    org_id = organization_id or DEFAULT_ORG_ID
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_coding_runs_table(conn)
                rows = await conn.fetch(_SQL_LIST_CODING_RUNS_BY_ORG, org_id)
                _last_storage_mode = "postgresql"
                return [_decode_payload(r["payload"]) for r in rows]
        except Exception as exc:
            _mark_db_unavailable(exc)

    matches = [
        copy.deepcopy(r)
        for r in _MEM_CODING_RUNS.values()
        if (r.get("organization_id") or DEFAULT_ORG_ID) == org_id
    ]
    matches.sort(
        key=lambda item: str(item.get("updated_at") or item.get("created_at") or ""),
        reverse=True,
    )
    return matches


async def _apply_run_update(
    run_id: str,
    updates: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    existing = await _get_run(run_id)
    if existing is None:
        return None

    updated = copy.deepcopy(existing)
    new_logs: List[str] = []
    if updates.get("log_line"):
        new_logs.append(str(updates["log_line"]))
    if isinstance(updates.get("log_lines"), list):
        new_logs.extend(str(item) for item in updates["log_lines"] if item)
    if new_logs:
        updated["logs"] = _append_log_lines(updated.get("logs", []), new_logs)

    for key in (
        "status",
        "step",
        "branch",
        "commit_sha",
        "pr_url",
        "pr_number",
        "files_changed",
        "diff_stat",
        "error",
        "pod_name",
        "secret_name",
        "network_policy_name",
        "execution_mode",
        "image",
    ):
        val = updates.get(key)
        if val is not None:
            updated[key] = val

    if updated.get("status") in TERMINAL_STATUSES and not updated.get("completed_at"):
        updated["completed_at"] = _utc_now_iso()

    return await _save_run(updated)


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------


class CodingRunCreateRequest(BaseModel):
    repo: str = Field(..., description="Target GitHub repository in owner/name format")
    base_branch: str = Field(default="main", description="Base branch to branch from")
    title: str = Field(
        ..., min_length=1, max_length=250, description="Pull Request title"
    )
    prompt: str = Field(
        ...,
        min_length=1,
        max_length=32000,
        description="Autonomous engineering task prompt for Claude SDK",
    )
    agent_id: str = Field(default="python-dev", description="Studio agent identifier")
    model: str = Field(
        default=DEFAULT_CLAUDE_MODEL, description="Claude model identifier"
    )
    execution_target: Literal["k8s-sandbox", "orchestrator-worker"] = Field(
        default="k8s-sandbox",
        description="Execution backend: ephemeral K8s sandbox pod or orchestrator worker",
    )
    test_command: Optional[str] = Field(
        default=None, description="Optional verification command to run before PR"
    )
    organization_id: str = Field(default=DEFAULT_ORG_ID)
    project_id: Optional[str] = Field(
        default=None, description="Optional Studio project identifier"
    )
    user_email: Optional[str] = Field(
        default=None,
        description="Optional user identity email for FuzeKeys vault secret resolution",
    )
    fuzekeys_secret_ref: Optional[str] = Field(
        default=None,
        description="Optional explicit FuzeKeys secret reference for Claude OAuth token",
    )

    @field_validator("repo")
    @classmethod
    def _validate_repo(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not REPO_PATTERN.match(cleaned) or ".." in cleaned:
            raise ValueError(
                "Repository must match 'owner/repo' with alphanumeric, '.', '_', or '-' characters only."
            )
        return cleaned

    @field_validator("base_branch")
    @classmethod
    def _validate_base_branch(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if (
            not cleaned
            or not BRANCH_PATTERN.match(cleaned)
            or ".." in cleaned
            or cleaned.startswith("-")
            or cleaned.startswith("/")
            or cleaned.endswith("/")
            or cleaned.endswith(".lock")
        ):
            raise ValueError("Invalid base_branch name.")
        return cleaned


class CodingRunRetryRequest(BaseModel):
    """Optional overrides when retrying an existing autonomous coding run."""

    title: Optional[str] = Field(default=None, min_length=1, max_length=250)
    prompt: Optional[str] = Field(default=None, min_length=1, max_length=32000)
    base_branch: Optional[str] = Field(default=None)
    model: Optional[str] = Field(default=None)
    execution_target: Optional[Literal["k8s-sandbox", "orchestrator-worker"]] = Field(
        default=None
    )
    test_command: Optional[str] = Field(default=None)


class CodingRunCallbackPayload(BaseModel):
    status: Optional[str] = None
    step: Optional[str] = None
    log_line: Optional[str] = None
    log_lines: Optional[List[str]] = None
    branch: Optional[str] = None
    commit_sha: Optional[str] = None
    pr_url: Optional[str] = None
    pr_number: Optional[int] = None
    files_changed: Optional[List[str]] = None
    diff_stat: Optional[str] = None
    error: Optional[str] = None


# ---------------------------------------------------------------------------
# Credential Resolution & Runner Loading
# ---------------------------------------------------------------------------


def _extract_claude_creds(
    record: Optional[Dict[str, Any]],
) -> Tuple[str, str]:
    """Extract (claude_code_oauth_token, anthropic_api_key) from an integration record."""
    if not record:
        return "", ""
    secret = str(record.get("secret") or "").strip()
    if not secret:
        return "", ""
    auth_mode = str(record.get("auth_mode") or "").strip().lower()
    if auth_mode in ("oauth_token", "oauth") or secret.startswith("sk-ant-oat"):
        return secret, ""
    return "", secret


async def _resolve_github_token(organization_id: str) -> str:
    """Resolve GitHub token from integrations_store with environment fallback."""
    github_token = ""
    if integrations_store is not None:
        try:
            gh_record = await integrations_store.get_integration_secret(
                organization_id, "github"
            )
            if isinstance(gh_record, dict):
                github_token = str(gh_record.get("secret") or "").strip()
            elif isinstance(gh_record, str):
                github_token = gh_record.strip()
        except Exception as exc:
            logger.warning(
                "Failed to load GitHub integration secret (%s)", type(exc).__name__
            )
    if not github_token:
        github_token = (
            os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or ""
        ).strip()
    return github_token


def _parse_validated_repo(repo: str) -> Tuple[str, str]:
    cleaned = (repo or "").strip()
    if not REPO_PATTERN.match(cleaned) or ".." in cleaned:
        raise HTTPException(status_code=400, detail="Invalid repository identifier.")
    owner, repo_name = cleaned.split("/", 1)
    if not REPO_SEGMENT_PATTERN.match(owner) or not REPO_SEGMENT_PATTERN.match(
        repo_name
    ):
        raise HTTPException(status_code=400, detail="Invalid repository identifier.")
    return owner, repo_name


async def _fetch_github_pr_status(
    repo: str,
    pr_number: int,
    github_token: str,
) -> Dict[str, Any]:
    """Fetch live GitHub PR metadata, CI check-runs, and changed files."""
    owner, repo_name = _parse_validated_repo(repo)
    if pr_number <= 0:
        raise HTTPException(status_code=400, detail="Invalid pull request number.")

    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {github_token}",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "FuzeAgent-Studio/3.0",
    }

    async with httpx.AsyncClient(
        base_url=GITHUB_API_BASE,
        headers=headers,
        timeout=15.0,
    ) as client:
        pr_resp = await client.get(f"/repos/{owner}/{repo_name}/pulls/{pr_number}")
        if pr_resp.status_code == 404:
            raise HTTPException(
                status_code=404,
                detail=f"Pull request #{pr_number} not found in {owner}/{repo_name}.",
            )
        if pr_resp.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail=f"GitHub API returned HTTP {pr_resp.status_code} fetching PR #{pr_number}.",
            )
        pr_data = pr_resp.json()

        head_info = pr_data.get("head") or {}
        base_info = pr_data.get("base") or {}
        head_sha = str(head_info.get("sha") or "").strip()

        files_resp = await client.get(
            f"/repos/{owner}/{repo_name}/pulls/{pr_number}/files",
            params={"per_page": 30},
        )
        files_list: List[Dict[str, Any]] = []
        if files_resp.status_code == 200 and isinstance(files_resp.json(), list):
            for item in files_resp.json():
                patch_raw = item.get("patch")
                patch_preview: Optional[str] = None
                patch_truncated = False
                if isinstance(patch_raw, str):
                    if len(patch_raw) > MAX_PATCH_PREVIEW_CHARS:
                        patch_preview = patch_raw[:MAX_PATCH_PREVIEW_CHARS]
                        patch_truncated = True
                    else:
                        patch_preview = patch_raw
                files_list.append(
                    {
                        "filename": str(item.get("filename") or ""),
                        "status": str(item.get("status") or "modified"),
                        "additions": int(item.get("additions") or 0),
                        "deletions": int(item.get("deletions") or 0),
                        "changes": int(item.get("changes") or 0),
                        "patch": patch_preview,
                        "patch_truncated": patch_truncated,
                    }
                )

        checks_list: List[Dict[str, Any]] = []
        if head_sha and COMMIT_SHA_PATTERN.match(head_sha):
            checks_resp = await client.get(
                f"/repos/{owner}/{repo_name}/commits/{head_sha}/check-runs",
                params={"per_page": 50},
            )
            if checks_resp.status_code == 200:
                raw_checks = checks_resp.json().get("check_runs") or []
                for chk in raw_checks:
                    checks_list.append(
                        {
                            "name": str(chk.get("name") or ""),
                            "status": str(chk.get("status") or "queued"),
                            "conclusion": chk.get("conclusion"),
                            "html_url": chk.get("html_url"),
                            "started_at": chk.get("started_at"),
                            "completed_at": chk.get("completed_at"),
                        }
                    )

    passed = sum(
        1 for c in checks_list if c["conclusion"] in ("success", "neutral", "skipped")
    )
    failed = sum(
        1
        for c in checks_list
        if c["conclusion"] in ("failure", "timed_out", "cancelled", "action_required")
    )
    pending = max(0, len(checks_list) - passed - failed)

    pr_state = (
        "merged" if pr_data.get("merged") else str(pr_data.get("state") or "open")
    )
    return {
        "repo": f"{owner}/{repo_name}",
        "pr_number": pr_number,
        "title": str(pr_data.get("title") or ""),
        "html_url": str(pr_data.get("html_url") or ""),
        "state": pr_state,
        "draft": bool(pr_data.get("draft", False)),
        "merged": bool(pr_data.get("merged", False)),
        "mergeable": pr_data.get("mergeable"),
        "mergeable_state": str(pr_data.get("mergeable_state") or "unknown"),
        "head_ref": str(head_info.get("ref") or ""),
        "head_sha": head_sha,
        "base_ref": str(base_info.get("ref") or ""),
        "additions": int(pr_data.get("additions") or 0),
        "deletions": int(pr_data.get("deletions") or 0),
        "changed_files": int(pr_data.get("changed_files") or len(files_list)),
        "updated_at": pr_data.get("updated_at"),
        "checks_summary": {
            "total": len(checks_list),
            "passed": passed,
            "failed": failed,
            "pending": pending,
        },
        "checks": checks_list,
        "files": files_list,
    }


async def _resolve_coding_credentials(
    organization_id: str,
    user_email: Optional[str] = None,
    fuzekeys_secret_ref: Optional[str] = None,
    delegation_token: Optional[str] = None,
) -> Dict[str, str]:
    """Resolve GitHub + Claude credentials from FuzeKeys, integrations_store, and env fallbacks."""
    github_token = ""
    claude_oauth_token = ""
    anthropic_api_key = ""
    claude_credential_source = ""

    normalized_email = (user_email or "").strip().lower()
    explicit_ref = (fuzekeys_secret_ref or "").strip() or None

    if normalized_email or explicit_ref:
        fuzekeys_resolver.reset_last_resolution_source()
        try:
            resolved_user_token = await fuzekeys_resolver.resolve_user_secret(
                user_email=normalized_email,
                secret_name="claude-oauth-token",
                key_name="CLAUDE_CODE_OAUTH_TOKEN",
                org_id=organization_id,
                secret_ref=explicit_ref,
                delegation_token=delegation_token,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            logger.warning(
                "FuzeKeys user Claude credential resolution failed (%s)",
                type(exc).__name__,
            )
            resolved_user_token = None

        if resolved_user_token and str(resolved_user_token).strip():
            claude_oauth_token = str(resolved_user_token).strip()
            claude_credential_source = (
                fuzekeys_resolver.get_last_resolution_source() or "fuzekeys"
            )

    if integrations_store is not None:
        try:
            gh_record = await integrations_store.get_integration_secret(
                organization_id, "github"
            )
            if isinstance(gh_record, dict):
                github_token = str(gh_record.get("secret") or "").strip()
            elif isinstance(gh_record, str):
                github_token = gh_record.strip()
        except Exception as exc:
            logger.warning(
                "Failed to load GitHub integration secret (%s)", type(exc).__name__
            )

        if not claude_oauth_token and not anthropic_api_key:
            try:
                claude_record = await integrations_store.get_integration_secret(
                    organization_id, "claude"
                )
                if isinstance(claude_record, dict):
                    claude_oauth_token, anthropic_api_key = _extract_claude_creds(
                        claude_record
                    )
                elif isinstance(claude_record, str) and claude_record.strip():
                    val = claude_record.strip()
                    if val.startswith("sk-ant-oat"):
                        claude_oauth_token = val
                    else:
                        anthropic_api_key = val
                if claude_oauth_token or anthropic_api_key:
                    record_src = (
                        str(claude_record.get("source") or "")
                        if isinstance(claude_record, dict)
                        else ""
                    )
                    claude_credential_source = (
                        "env" if record_src == "cluster_env" else "integrations_vault"
                    )
            except Exception as exc:
                logger.warning(
                    "Failed to load Claude integration secret (%s)", type(exc).__name__
                )

    if not github_token:
        github_token = (
            os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or ""
        ).strip()
    if not claude_oauth_token:
        env_oauth = (os.getenv("CLAUDE_CODE_OAUTH_TOKEN") or "").strip()
        if env_oauth:
            claude_oauth_token = env_oauth
            if not claude_credential_source:
                claude_credential_source = "env"
    if not anthropic_api_key:
        env_api_key = (os.getenv("ANTHROPIC_API_KEY") or "").strip()
        if env_api_key:
            anthropic_api_key = env_api_key
            if not claude_credential_source:
                claude_credential_source = "env"

    missing: List[str] = []
    if not github_token:
        missing.append("GitHub (OAuth or Personal Access Token)")
    if not claude_oauth_token and not anthropic_api_key:
        missing.append("Claude (OAuth token or Anthropic API key)")

    if missing:
        missing_str = " and ".join(missing)
        raise HTTPException(
            status_code=400,
            detail=(
                f"Missing required integration credential(s): {missing_str}. "
                "Please connect them in FuzeAgent Studio -> Integrations before "
                "launching an autonomous coding run."
            ),
        )

    return {
        "github_token": github_token,
        "claude_code_oauth_token": claude_oauth_token,
        "anthropic_api_key": anthropic_api_key,
        "claude_credential_source": claude_credential_source or "env",
    }


def _select_runner_image(agent_id: str) -> str:
    if (agent_id or "").strip().lower() == "react-dev":
        return os.getenv("CLAUDE_RUNNER_REACT_IMAGE", DEFAULT_REACT_RUNNER_IMAGE)
    return os.getenv("CLAUDE_RUNNER_PYTHON_IMAGE", DEFAULT_PYTHON_RUNNER_IMAGE)


def _build_callback_url(run_id: str) -> str:
    base = (
        os.getenv("CODING_CALLBACK_BASE_URL")
        or f"http://orchestrator.{k8s_sandbox_driver.namespace}.svc.cluster.local:8000"
    ).rstrip("/")
    return f"{base}/api/coding/runs/{run_id}/callback"


def _code_pr_runner_candidates(module_path: Optional[Path] = None) -> List[Path]:
    """Return workspace and packaged runner paths for local and image layouts."""
    here = Path(module_path or __file__).resolve()
    candidates: List[Path] = []
    if len(here.parents) > 2:
        candidates.append(
            here.parents[2]
            / "containers"
            / "claude-runner-base"
            / "fuze-code-pr-runner.py"
        )
    candidates.extend(
        [
            Path("/usr/local/bin/fuze-code-pr-runner.py"),
            here.parent / "fuze-code-pr-runner.py",
        ]
    )
    return candidates


def _load_code_pr_runner_module() -> ModuleType:
    """Dynamically load `fuze-code-pr-runner.py` for orchestrator-worker mode."""
    global _RUNNER_MODULE_CACHE
    if _RUNNER_MODULE_CACHE is not None:
        return _RUNNER_MODULE_CACHE

    for path in _code_pr_runner_candidates():
        if path.exists() and path.is_file():
            spec = importlib.util.spec_from_file_location(
                "fuze_code_pr_runner", str(path)
            )
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                sys.modules["fuze_code_pr_runner"] = module
                spec.loader.exec_module(module)
                _RUNNER_MODULE_CACHE = module
                return module

    raise RuntimeError(
        "fuze-code-pr-runner.py not found in workspace or container; "
        "use execution_target='k8s-sandbox' to run inside a claude-runner pod."
    )


# ---------------------------------------------------------------------------
# Background Execution Workers (K8s Pod Watcher & Orchestrator Worker)
# ---------------------------------------------------------------------------


async def _watch_k8s_coding_pod(
    run_id: str,
    pod_name: str,
    secret_name: Optional[str],
    netpol_name: Optional[str],
) -> None:
    """Watch a K8s coding pod until terminal state, then clean up ephemeral resources."""
    deadline = time.monotonic() + _POD_WATCH_MAX_SECONDS
    try:
        while time.monotonic() < deadline:
            await asyncio.sleep(_POD_WATCH_POLL_SECONDS)
            current = await _get_run(run_id)
            if not current:
                return
            if current.get("status") in TERMINAL_STATUSES:
                break

            pod_status = await k8s_sandbox_driver.get_pod_status(pod_name)
            phase = str(pod_status.get("phase") or "Unknown")

            if phase in ("Succeeded", "Failed", "NotFound"):
                # Re-check run state in case the final callback landed just before phase flip
                await asyncio.sleep(1.0)
                latest = await _get_run(run_id)
                if latest and latest.get("status") not in TERMINAL_STATUSES:
                    pod_logs = await k8s_sandbox_driver.get_sandbox_logs(
                        pod_name, tail_lines=80
                    )
                    log_lines = [
                        line for line in (pod_logs or "").splitlines() if line.strip()
                    ][-40:]
                    reason = pod_status.get("reason") or phase
                    exit_code = pod_status.get("exitCode")
                    err_msg = (
                        f"Sandbox pod {pod_name} exited unexpectedly "
                        f"(phase={phase}, reason={reason}, exit_code={exit_code})."
                    )
                    await _apply_run_update(
                        run_id,
                        {
                            "status": "failed",
                            "step": "pod_exited",
                            "error": err_msg,
                            "log_lines": log_lines,
                        },
                    )
                break
    except asyncio.CancelledError:
        return
    except Exception as exc:
        logger.warning(
            "Pod watcher error for run %s (%s): %s",
            run_id,
            pod_name,
            type(exc).__name__,
        )
    finally:
        _ACTIVE_TASKS.pop(run_id, None)
        try:
            await k8s_sandbox_driver.terminate_sandbox_pod(
                pod_name=pod_name,
                secret_name=secret_name,
                netpol_name=netpol_name,
            )
        except Exception as exc:
            logger.debug(
                "Cleanup after coding pod %s raised %s", pod_name, type(exc).__name__
            )


async def _execute_in_orchestrator_worker(
    run_id: str,
    req: CodingRunCreateRequest,
    feature_branch: str,
    creds: Dict[str, str],
) -> None:
    """Execute `fuze-code-pr-runner.py` directly in an isolated temp workspace."""
    loop = asyncio.get_running_loop()

    def _on_progress_sync(update: Dict[str, Any]) -> None:
        fut = asyncio.run_coroutine_threadsafe(_apply_run_update(run_id, update), loop)
        try:
            fut.result(timeout=10.0)
        except Exception as exc:  # pragma: no cover - defensive
            logger.debug("Progress update persistence warning: %s", type(exc).__name__)

    try:
        runner_mod = _load_code_pr_runner_module()
        config = runner_mod.CodingRunConfig(
            target_repo=req.repo,
            base_branch=req.base_branch,
            feature_branch=feature_branch,
            pr_title=req.title,
            task_prompt=req.prompt,
            claude_model=req.model,
            test_command=req.test_command,
            run_id=run_id,
            agent_id=req.agent_id,
            github_token=creds["github_token"],
            claude_code_oauth_token=creds["claude_code_oauth_token"],
            anthropic_api_key=creds["anthropic_api_key"],
            callback_url="",
            callback_token="",
        )
        result = await asyncio.to_thread(
            runner_mod.run_coding_pipeline, config, _on_progress_sync
        )
        final_update: Dict[str, Any] = {
            "status": result.status,
            "step": "completed" if result.status == "pr_opened" else "failed",
            "branch": result.branch or feature_branch,
            "commit_sha": result.commit_sha,
            "pr_url": result.pr_url,
            "pr_number": result.pr_number,
            "files_changed": result.files_changed,
            "diff_stat": result.diff_stat,
            "error": result.error,
        }
        await _apply_run_update(run_id, final_update)
    except asyncio.CancelledError:
        await _apply_run_update(
            run_id,
            {
                "status": "cancelled",
                "step": "cancelled",
                "log_line": "Orchestrator worker execution cancelled.",
            },
        )
        raise
    except Exception as exc:
        logger.error(
            "Orchestrator worker coding run %s failed: %s",
            run_id,
            type(exc).__name__,
        )
        await _apply_run_update(
            run_id,
            {
                "status": "failed",
                "step": "failed",
                "error": "Autonomous coding execution failed. Inspect orchestrator logs for diagnostics.",
                "log_line": f"Worker execution failed ({type(exc).__name__}).",
            },
        )
    finally:
        _ACTIVE_TASKS.pop(run_id, None)


# ---------------------------------------------------------------------------
# Authenticated Endpoints (`router`)
# ---------------------------------------------------------------------------


@router.post("/runs")
async def create_coding_run(
    req: CodingRunCreateRequest,
    x_fuze_delegation: Optional[str] = Header(default=None, alias="X-Fuze-Delegation"),
) -> Dict[str, Any]:
    """Launch a new autonomous Claude SDK coding + GitHub PR run."""
    org_id = req.organization_id or DEFAULT_ORG_ID
    effective_user_email = (req.user_email or "").strip().lower() or None
    effective_secret_ref = (req.fuzekeys_secret_ref or "").strip() or None
    delegation = x_fuze_delegation if isinstance(x_fuze_delegation, str) else None
    creds = await _resolve_coding_credentials(
        org_id,
        user_email=effective_user_email,
        fuzekeys_secret_ref=effective_secret_ref,
        delegation_token=delegation,
    )
    if not effective_secret_ref and effective_user_email:
        effective_secret_ref = build_user_secret_ref(
            effective_user_email, "claude-oauth-token"
        )

    run_id = f"run-{secrets.token_hex(6)}"
    slug = _slugify(req.title)
    feature_branch = f"fuzeagent/{slug}-{run_id[-6:]}"
    callback_token = secrets.token_urlsafe(32)
    now_iso = _utc_now_iso()

    use_k8s = (
        req.execution_target == "k8s-sandbox"
        and k8s_sandbox_driver.k8s_core_api is not None
    )
    execution_mode = "k8s-sandbox" if use_k8s else "orchestrator-worker"

    initial_run: Dict[str, Any] = {
        "id": run_id,
        "organization_id": org_id,
        "project_id": req.project_id,
        "user_email": effective_user_email,
        "fuzekeys_secret_ref": effective_secret_ref,
        "claude_credential_source": creds.get("claude_credential_source"),
        "repo": req.repo,
        "base_branch": req.base_branch,
        "branch": feature_branch,
        "title": req.title,
        "prompt": req.prompt,
        "agent_id": req.agent_id,
        "model": req.model,
        "execution_target": req.execution_target,
        "execution_mode": execution_mode,
        "test_command": req.test_command,
        "status": "queued",
        "step": "queued",
        "logs": _append_log_lines(
            [],
            [
                f"Queued autonomous coding run {run_id} for {req.repo} "
                f"(branch: {feature_branch}, mode: {execution_mode})."
            ],
            timestamped=True,
        ),
        "commit_sha": None,
        "pr_url": None,
        "pr_number": None,
        "files_changed": [],
        "diff_stat": None,
        "error": None,
        "pod_name": None,
        "secret_name": None,
        "network_policy_name": None,
        "image": None,
        "callback_token": callback_token,
        "created_at": now_iso,
        "updated_at": now_iso,
        "completed_at": None,
    }
    await _save_run(initial_run)

    if use_k8s:
        image = _select_runner_image(req.agent_id)
        callback_url = _build_callback_url(run_id)
        pod_secrets: Dict[str, str] = {
            "GITHUB_TOKEN": creds["github_token"],
            "CALLBACK_TOKEN": callback_token,
        }
        if creds["claude_code_oauth_token"]:
            pod_secrets["CLAUDE_CODE_OAUTH_TOKEN"] = creds["claude_code_oauth_token"]
        if creds["anthropic_api_key"]:
            pod_secrets["ANTHROPIC_API_KEY"] = creds["anthropic_api_key"]

        pod_env: Dict[str, str] = {
            "TARGET_REPO": req.repo,
            "BASE_BRANCH": req.base_branch,
            "FEATURE_BRANCH": feature_branch,
            "PR_TITLE": req.title,
            "TASK_PROMPT": req.prompt,
            "CLAUDE_MODEL": req.model,
            "RUN_ID": run_id,
            "AGENT_ID": req.agent_id,
            "CALLBACK_URL": callback_url,
        }
        if req.test_command:
            pod_env["TEST_COMMAND"] = req.test_command

        spawn_res = await k8s_sandbox_driver.spawn_sandbox_pod(
            template_id=f"code-{req.agent_id}",
            image=image,
            env_vars=pod_env,
            secrets=pod_secrets,
            network_isolation="outbound-only",
            timeout_seconds=1800,
            command=["/usr/local/bin/fuze-code-pr-runner"],
            agent_id=req.agent_id,
        )

        if spawn_res.get("error"):
            updated = await _apply_run_update(
                run_id,
                {
                    "status": "failed",
                    "step": "pod_spawn_failed",
                    "error": f"Failed to spawn Kubernetes sandbox pod: {spawn_res['error']}",
                    "pod_name": spawn_res.get("podName"),
                    "secret_name": spawn_res.get("secretName"),
                    "network_policy_name": spawn_res.get("networkPolicyName"),
                    "image": spawn_res.get("image") or image,
                    "log_line": f"Failed to spawn K8s pod: {spawn_res['error']}",
                },
            )
            return _public_run_view(updated or initial_run)

        updated = await _apply_run_update(
            run_id,
            {
                "status": "running",
                "step": "pod_spawned",
                "pod_name": spawn_res.get("podName"),
                "secret_name": spawn_res.get("secretName"),
                "network_policy_name": spawn_res.get("networkPolicyName"),
                "image": spawn_res.get("image") or image,
                "log_line": (
                    f"Spawned K8s sandbox pod {spawn_res.get('podName')} "
                    f"with image {spawn_res.get('image') or image}."
                ),
            },
        )

        watcher = asyncio.create_task(
            _watch_k8s_coding_pod(
                run_id=run_id,
                pod_name=str(spawn_res.get("podName") or ""),
                secret_name=spawn_res.get("secretName"),
                netpol_name=spawn_res.get("networkPolicyName"),
            )
        )
        _ACTIVE_TASKS[run_id] = watcher
        return _public_run_view(updated or initial_run)

    # Orchestrator-worker mode (explicitly requested or K8s cluster unavailable)
    updated = await _apply_run_update(
        run_id,
        {
            "status": "running",
            "step": "worker_started",
            "execution_mode": "orchestrator-worker",
            "log_line": "Launching autonomous coding pipeline in orchestrator worker...",
        },
    )
    worker_task = asyncio.create_task(
        _execute_in_orchestrator_worker(
            run_id=run_id,
            req=req,
            feature_branch=feature_branch,
            creds=creds,
        )
    )
    _ACTIVE_TASKS[run_id] = worker_task
    return _public_run_view(updated or initial_run)


@router.get("/runs")
async def list_coding_runs(
    organization_id: str = Query(default=DEFAULT_ORG_ID),
) -> Dict[str, Any]:
    """List autonomous coding runs for an organization (newest first)."""
    runs = await _list_runs(organization_id)
    public_runs = [_public_run_view(r) for r in runs]
    return {
        "organization_id": organization_id,
        "runs": public_runs,
        "total": len(public_runs),
    }


@router.get("/runs/{run_id}")
async def get_coding_run(run_id: str) -> Dict[str, Any]:
    """Return details for a single autonomous coding run."""
    run = await _get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Coding run '{run_id}' not found.")

    view = _public_run_view(run)
    pod_name = view.get("pod_name")
    if (
        pod_name
        and k8s_sandbox_driver.k8s_core_api is not None
        and len(view.get("logs") or []) < 5
    ):
        pod_logs = await k8s_sandbox_driver.get_sandbox_logs(pod_name, tail_lines=80)
        if pod_logs and not pod_logs.startswith("Unable to fetch logs"):
            view["pod_logs"] = pod_logs
            extra_lines = [line for line in pod_logs.splitlines() if line.strip()][-40:]
            if extra_lines:
                view["logs"] = _append_log_lines(view.get("logs") or [], extra_lines)

    return view


@router.post("/runs/{run_id}/cancel")
async def cancel_coding_run(run_id: str) -> Dict[str, Any]:
    """Cancel an in-progress autonomous coding run and terminate its sandbox pod."""
    run = await _get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Coding run '{run_id}' not found.")

    task = _ACTIVE_TASKS.pop(run_id, None)
    if task is not None and not task.done():
        task.cancel()

    pod_name = run.get("pod_name")
    if pod_name:
        await k8s_sandbox_driver.terminate_sandbox_pod(
            pod_name=str(pod_name),
            secret_name=run.get("secret_name"),
            netpol_name=run.get("network_policy_name"),
        )

    updated = await _apply_run_update(
        run_id,
        {
            "status": "cancelled",
            "step": "cancelled",
            "log_line": "Coding run cancelled by user.",
        },
    )
    return _public_run_view(updated or run)


@router.post("/runs/{run_id}/retry")
async def retry_coding_run(
    run_id: str,
    overrides: Optional[CodingRunRetryRequest] = None,
    x_fuze_delegation: Optional[str] = Header(default=None, alias="X-Fuze-Delegation"),
) -> Dict[str, Any]:
    """Clone and relaunch an existing autonomous coding run on a fresh branch."""
    existing = await _get_run(run_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"Coding run '{run_id}' not found.")

    ov = overrides or CodingRunRetryRequest()
    retry_req = CodingRunCreateRequest(
        repo=str(existing.get("repo") or ""),
        base_branch=ov.base_branch or str(existing.get("base_branch") or "main"),
        title=ov.title or str(existing.get("title") or "Retry autonomous coding run"),
        prompt=ov.prompt or str(existing.get("prompt") or ""),
        agent_id=str(existing.get("agent_id") or "python-dev"),
        model=ov.model or str(existing.get("model") or DEFAULT_CLAUDE_MODEL),
        execution_target=ov.execution_target
        or existing.get("execution_target")
        or "k8s-sandbox",
        test_command=(
            ov.test_command
            if ov.test_command is not None
            else existing.get("test_command")
        ),
        organization_id=str(existing.get("organization_id") or DEFAULT_ORG_ID),
        project_id=existing.get("project_id"),
        user_email=existing.get("user_email"),
        fuzekeys_secret_ref=existing.get("fuzekeys_secret_ref"),
    )

    delegation = x_fuze_delegation if isinstance(x_fuze_delegation, str) else None
    new_run = await create_coding_run(retry_req, x_fuze_delegation=delegation)
    new_run_id = str(new_run.get("id") or "")
    if new_run_id:
        await _apply_run_update(
            new_run_id,
            {
                "log_line": f"Retried from previous run {run_id}.",
            },
        )
        refreshed = await _get_run(new_run_id)
        if refreshed is not None:
            refreshed["retried_from_run_id"] = run_id
            await _save_run(refreshed)
            return _public_run_view(refreshed)
    new_run["retried_from_run_id"] = run_id
    return new_run


@router.get("/runs/{run_id}/pr-status")
async def get_coding_run_pr_status(run_id: str) -> Dict[str, Any]:
    """Fetch live GitHub PR state, CI check-runs, and changed files for a coding run."""
    run = await _get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Coding run '{run_id}' not found.")

    pr_number = run.get("pr_number")
    if not isinstance(pr_number, int) or pr_number <= 0:
        raise HTTPException(
            status_code=400,
            detail=f"Coding run '{run_id}' does not have an opened pull request yet.",
        )

    org_id = str(run.get("organization_id") or DEFAULT_ORG_ID)
    github_token = await _resolve_github_token(org_id)
    if not github_token:
        raise HTTPException(
            status_code=400,
            detail="Missing GitHub credential. Connect GitHub in FuzeAgent Studio -> Integrations.",
        )

    status_payload = await _fetch_github_pr_status(
        repo=str(run.get("repo") or ""),
        pr_number=pr_number,
        github_token=github_token,
    )
    status_payload["run_id"] = run_id
    return status_payload


# ---------------------------------------------------------------------------
# Per-Run Token Authenticated Pod Callback Endpoint (`coding_callback_router`)
# ---------------------------------------------------------------------------


@coding_callback_router.post("/runs/{run_id}/callback")
async def coding_run_callback(
    run_id: str,
    payload: CodingRunCallbackPayload,
    x_fuze_callback_token: Optional[str] = Header(
        default=None, alias="X-Fuze-Callback-Token"
    ),
) -> Dict[str, Any]:
    """Receive live status, logs, and PR metadata from a running sandbox pod."""
    run = await _get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Coding run '{run_id}' not found.")

    expected_token = str(run.get("callback_token") or "")
    provided_token = str(x_fuze_callback_token or "")
    if not expected_token or not provided_token:
        raise HTTPException(status_code=401, detail="Missing callback token.")
    if not hmac.compare_digest(expected_token, provided_token):
        raise HTTPException(status_code=401, detail="Invalid callback token.")

    updated = await _apply_run_update(run_id, payload.model_dump(exclude_none=True))
    return {
        "ok": True,
        "run": _public_run_view(updated or run),
    }
