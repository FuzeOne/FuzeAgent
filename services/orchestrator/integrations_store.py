"""
Encrypted Studio 3.0 Integrations Store (GitHub OAuth/PAT & Claude OAuth/API Key).

Persists Fernet-encrypted integration credentials per (organization_id, provider)
in PostgreSQL table ``studio_integrations``, with a deterministic in-memory
fallback when PostgreSQL is offline (matching ``studio_store.py``).

Security invariants:
- Static literal SQL strings only (no string interpolation or concatenation).
- All secrets encrypted at rest using ``cryptography.fernet.Fernet``.
- Raw secret values are never logged and never returned by status or save APIs.
- OAuth CSRF state tokens use ``secrets.token_urlsafe(32)`` with single-use
  consumption and a 10-minute TTL.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import logging
import os
import secrets
import time
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Tuple

from cryptography.fernet import Fernet, InvalidToken

try:
    from .database import get_db_connection
except ImportError:
    from database import get_db_connection

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

DEFAULT_ORG_ID = "org_default"
DEFAULT_PUBLIC_BASE_URL = "https://app.fuzefront.com/apps/fuzeagent"
DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-20250514"
DEFAULT_OPENROUTER_MODEL = "openrouter/free"
SUPPORTED_PROVIDERS = ("github", "claude", "openrouter")

_DB_COOLDOWN_SECONDS = 30.0
_OAUTH_STATE_TTL_SECONDS = 600.0
_DEV_FALLBACK_KEY_SEED = (
    "fuzeagent-dev-ephemeral-key"  # nosec B105 -- dev-only fallback seed
)
_SENSITIVE_META_KEYS = frozenset(
    {
        "secret",
        "token",
        "access_token",
        "refresh_token",
        "api_key",
        "encrypted_secret",
        "client_secret",
    }
)

# ---------------------------------------------------------------------------
# Static Literal SQL Statements (0 dynamic SQL)
# ---------------------------------------------------------------------------

_SQL_CREATE_INTEGRATIONS_TABLE = """
CREATE TABLE IF NOT EXISTS studio_integrations (
    organization_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    auth_mode TEXT NOT NULL,
    encrypted_secret TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (organization_id, provider)
)
"""

_SQL_UPSERT_INTEGRATION = """
INSERT INTO studio_integrations (
    organization_id,
    provider,
    auth_mode,
    encrypted_secret,
    metadata,
    updated_at
)
VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
ON CONFLICT (organization_id, provider) DO UPDATE SET
    auth_mode = EXCLUDED.auth_mode,
    encrypted_secret = EXCLUDED.encrypted_secret,
    metadata = EXCLUDED.metadata,
    updated_at = NOW()
RETURNING updated_at
"""

_SQL_SELECT_INTEGRATION = """
SELECT auth_mode, encrypted_secret, metadata, updated_at
FROM studio_integrations
WHERE organization_id = $1 AND provider = $2
"""

_SQL_DELETE_INTEGRATION = """
DELETE FROM studio_integrations
WHERE organization_id = $1 AND provider = $2
"""

# ---------------------------------------------------------------------------
# Module State & In-Memory Fallback
# ---------------------------------------------------------------------------

_tables_ready: bool = False
_db_unavailable_until: float = 0.0
_last_storage_mode: str = "memory"

# Keyed by (organization_id, provider) -> encrypted record dict
_MEM_INTEGRATIONS: Dict[Tuple[str, str], Dict[str, Any]] = {}

# Keyed by opaque CSRF state nonce -> metadata + expiry monotonic timestamp
_OAUTH_STATES: Dict[str, Dict[str, Any]] = {}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _format_timestamp(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    return str(value)


def _decode_metadata(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return copy.deepcopy(raw)
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return {}


def _sanitize_metadata(metadata: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not isinstance(metadata, dict):
        return {}
    return {
        str(k): copy.deepcopy(v)
        for k, v in metadata.items()
        if str(k).lower() not in _SENSITIVE_META_KEYS
    }


def _validate_provider(provider: str) -> str:
    normalized = (provider or "").strip().lower()
    if normalized not in SUPPORTED_PROVIDERS:
        raise ValueError(f"Unsupported integration provider: {provider!r}")
    return normalized


# ---------------------------------------------------------------------------
# Encryption & Secret Masking
# ---------------------------------------------------------------------------


def _derive_fernet_key() -> bytes:
    seed = (
        os.getenv("ENCRYPTION_KEY")
        or os.getenv("FUZE_ENCRYPTION_KEY")
        or os.getenv("JWT_SECRET")
        or _DEV_FALLBACK_KEY_SEED
    )
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest)


def _get_fernet() -> Fernet:
    return Fernet(_derive_fernet_key())


def encrypt_secret(secret_value: str) -> str:
    """Encrypt a plaintext secret with Fernet and return ASCII ciphertext."""
    if not isinstance(secret_value, str) or not secret_value:
        raise ValueError("Secret value must be a non-empty string")
    return _get_fernet().encrypt(secret_value.encode("utf-8")).decode("ascii")


def decrypt_secret(encrypted_value: str) -> str:
    """Decrypt a Fernet ciphertext back into plaintext (internal use only)."""
    return _get_fernet().decrypt(encrypted_value.encode("ascii")).decode("utf-8")


def mask_secret(value: str) -> str:
    """Return a non-reversible display mask such as ``ghp_...1a2b`` or ``sk-ant-...9f0e``."""
    raw = (value or "").strip()
    if not raw:
        return ""
    if len(raw) <= 4:
        return "****"
    if len(raw) <= 8:
        return f"{raw[:2]}...{raw[-2:]}"

    for prefix in (
        "sk-ant-",
        "github_pat_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "sk-or-",
    ):
        if raw.startswith(prefix) and len(raw) > len(prefix) + 4:
            return f"{prefix}...{raw[-4:]}"

    return f"{raw[:4]}...{raw[-4:]}"


# ---------------------------------------------------------------------------
# OAuth CSRF State Store (10-minute single-use nonce)
# ---------------------------------------------------------------------------


def _prune_expired_states(now: Optional[float] = None) -> None:
    current = time.monotonic() if now is None else now
    expired = [
        key
        for key, entry in _OAUTH_STATES.items()
        if float(entry.get("expires_at", 0.0)) <= current
    ]
    for key in expired:
        _OAUTH_STATES.pop(key, None)


def create_oauth_state(
    organization_id: str,
    provider: str,
    redirect_uri: str,
) -> str:
    """Generate and store a single-use cryptographic OAuth CSRF state nonce."""
    normalized_provider = _validate_provider(provider)
    now = time.monotonic()
    _prune_expired_states(now)
    state = secrets.token_urlsafe(32)
    _OAUTH_STATES[state] = {
        "organization_id": organization_id or DEFAULT_ORG_ID,
        "provider": normalized_provider,
        "redirect_uri": redirect_uri,
        "expires_at": now + _OAUTH_STATE_TTL_SECONDS,
    }
    return state


def consume_oauth_state(state: str) -> Optional[Dict[str, Any]]:
    """Atomically consume a valid, non-expired OAuth CSRF state nonce."""
    if not state or not isinstance(state, str):
        return None
    now = time.monotonic()
    _prune_expired_states(now)
    entry = _OAUTH_STATES.pop(state, None)
    if not entry or float(entry.get("expires_at", 0.0)) <= now:
        return None
    return {
        "organization_id": entry["organization_id"],
        "provider": entry["provider"],
        "redirect_uri": entry["redirect_uri"],
    }


# ---------------------------------------------------------------------------
# PostgreSQL Connectivity & Cooldown Helpers (matches studio_store.py)
# ---------------------------------------------------------------------------


def _should_try_db() -> bool:
    return time.monotonic() >= _db_unavailable_until


def _mark_db_unavailable(exc: Exception) -> None:
    global _db_unavailable_until, _last_storage_mode
    _db_unavailable_until = time.monotonic() + _DB_COOLDOWN_SECONDS
    _last_storage_mode = "memory"
    logger.warning(
        "Integrations store PostgreSQL unavailable (%s); using in-memory fallback",
        type(exc).__name__,
    )


async def _ensure_integrations_table(conn: Any) -> None:
    global _tables_ready
    if _tables_ready:
        return
    await conn.execute(_SQL_CREATE_INTEGRATIONS_TABLE)
    _tables_ready = True


def reset_in_memory_store(reset_db_probe: bool = False) -> None:
    """Reset in-memory integrations and OAuth state (primarily for unit tests)."""
    global _tables_ready, _db_unavailable_until, _last_storage_mode
    _MEM_INTEGRATIONS.clear()
    _OAUTH_STATES.clear()
    if reset_db_probe:
        _tables_ready = False
        _db_unavailable_until = 0.0
        _last_storage_mode = "memory"


# ---------------------------------------------------------------------------
# Internal Storage Accessors
# ---------------------------------------------------------------------------


async def _fetch_stored_record(
    organization_id: str,
    provider: str,
) -> Optional[Dict[str, Any]]:
    global _last_storage_mode
    org_id = organization_id or DEFAULT_ORG_ID
    normalized = _validate_provider(provider)

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_integrations_table(conn)
                row = await conn.fetchrow(_SQL_SELECT_INTEGRATION, org_id, normalized)
                _last_storage_mode = "postgresql"
                if not row:
                    return None
                return {
                    "auth_mode": str(row["auth_mode"]),
                    "encrypted_secret": str(row["encrypted_secret"]),
                    "metadata": _decode_metadata(row["metadata"]),
                    "updated_at": _format_timestamp(row["updated_at"]),
                }
        except Exception as exc:
            _mark_db_unavailable(exc)

    mem_row = _MEM_INTEGRATIONS.get((org_id, normalized))
    if not mem_row:
        return None
    return copy.deepcopy(mem_row)


def _get_cluster_env_fallback(provider: str) -> Optional[Dict[str, Any]]:
    if provider == "github":
        token = (os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or "").strip()
        if not token:
            return None
        auth_mode = "oauth" if token.startswith("gho_") else "pat"
        return {
            "provider": "github",
            "auth_mode": auth_mode,
            "secret": token,
            "metadata": {"via": "cluster_env"},
            "updated_at": None,
            "source": "cluster_env",
        }

    if provider == "claude":
        oauth_token = (os.getenv("CLAUDE_CODE_OAUTH_TOKEN") or "").strip()
        default_model = (
            os.getenv("CLAUDE_MODEL") or DEFAULT_CLAUDE_MODEL
        ).strip() or DEFAULT_CLAUDE_MODEL
        if oauth_token:
            return {
                "provider": "claude",
                "auth_mode": "oauth_token",
                "secret": oauth_token,
                "metadata": {"model": default_model, "via": "cluster_env"},
                "updated_at": None,
                "source": "cluster_env",
            }
        api_key = (os.getenv("ANTHROPIC_API_KEY") or "").strip()
        if api_key:
            auth_mode = "oauth_token" if api_key.startswith("sk-ant-oat") else "api_key"
            return {
                "provider": "claude",
                "auth_mode": auth_mode,
                "secret": api_key,
                "metadata": {"model": default_model, "via": "cluster_env"},
                "updated_at": None,
                "source": "cluster_env",
            }
        return None

    if provider == "openrouter":
        api_key = (os.getenv("OPENROUTER_API_KEY") or "").strip()
        if api_key:
            return {
                "provider": "openrouter",
                "auth_mode": "api_key",
                "secret": api_key,
                "metadata": {"model": DEFAULT_OPENROUTER_MODEL, "via": "cluster_env"},
                "updated_at": None,
                "source": "cluster_env",
            }
        return None

    return None


# ---------------------------------------------------------------------------
# Public Async API
# ---------------------------------------------------------------------------


async def save_integration(
    organization_id: str,
    provider: str,
    auth_mode: str,
    secret_value: str,
    metadata: Dict[str, Any],
) -> Dict[str, Any]:
    """Encrypt and persist an integration credential; returns masked summary only."""
    global _last_storage_mode
    org_id = organization_id or DEFAULT_ORG_ID
    normalized = _validate_provider(provider)
    clean_secret = (secret_value or "").strip()
    if not clean_secret:
        raise ValueError("Integration secret value must not be empty")

    encrypted = encrypt_secret(clean_secret)
    masked = mask_secret(clean_secret)
    clean_meta = _sanitize_metadata(metadata)
    clean_meta["masked_token"] = masked
    updated_at_iso = _utc_now_iso()

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_integrations_table(conn)
                row_updated = await conn.fetchval(
                    _SQL_UPSERT_INTEGRATION,
                    org_id,
                    normalized,
                    auth_mode,
                    encrypted,
                    clean_meta,
                )
                _last_storage_mode = "postgresql"
                updated_at_iso = _format_timestamp(row_updated) or updated_at_iso
                return {
                    "provider": normalized,
                    "connected": True,
                    "source": "vault",
                    "auth_mode": auth_mode,
                    "masked_token": masked,
                    "metadata": {
                        k: v for k, v in clean_meta.items() if k != "masked_token"
                    },
                    "updated_at": updated_at_iso,
                }
        except Exception as exc:
            _mark_db_unavailable(exc)

    _MEM_INTEGRATIONS[(org_id, normalized)] = {
        "auth_mode": auth_mode,
        "encrypted_secret": encrypted,
        "metadata": copy.deepcopy(clean_meta),
        "updated_at": updated_at_iso,
    }
    return {
        "provider": normalized,
        "connected": True,
        "source": "vault",
        "auth_mode": auth_mode,
        "masked_token": masked,
        "metadata": {k: v for k, v in clean_meta.items() if k != "masked_token"},
        "updated_at": updated_at_iso,
    }


async def get_integration_secret(
    organization_id: str,
    provider: str,
) -> Optional[Dict[str, Any]]:
    """
    Retrieve the decrypted secret for internal backend use ONLY.

    Falls back to cluster environment variables (``GITHUB_TOKEN`` for ``github``,
    ``CLAUDE_CODE_OAUTH_TOKEN`` or ``ANTHROPIC_API_KEY`` for ``claude``) when no
    explicit vault entry is stored for the organization.
    """
    org_id = organization_id or DEFAULT_ORG_ID
    normalized = _validate_provider(provider)

    stored = await _fetch_stored_record(org_id, normalized)
    if stored is not None:
        try:
            plaintext = decrypt_secret(stored["encrypted_secret"])
        except InvalidToken:
            logger.warning(
                "Stored integration credential could not be decrypted for provider=%s",
                normalized,
            )
            return None
        meta = {
            k: v
            for k, v in _sanitize_metadata(stored.get("metadata")).items()
            if k != "masked_token"
        }
        return {
            "provider": normalized,
            "auth_mode": stored["auth_mode"],
            "secret": plaintext,
            "metadata": meta,
            "updated_at": stored.get("updated_at"),
            "source": "vault",
        }

    return _get_cluster_env_fallback(normalized)


async def get_integration_status(
    organization_id: str,
    provider: str,
) -> Dict[str, Any]:
    """Return masked integration connection status (never exposes raw secrets)."""
    org_id = organization_id or DEFAULT_ORG_ID
    normalized = _validate_provider(provider)

    stored = await _fetch_stored_record(org_id, normalized)
    if stored is not None:
        raw_meta = _sanitize_metadata(stored.get("metadata"))
        fallback_mask = str(raw_meta.pop("masked_token", "") or "")
        try:
            plaintext = decrypt_secret(stored["encrypted_secret"])
            masked = mask_secret(plaintext)
        except InvalidToken:
            masked = fallback_mask or "****"
        return {
            "provider": normalized,
            "connected": True,
            "source": "vault",
            "auth_mode": stored["auth_mode"],
            "masked_token": masked,
            "metadata": raw_meta,
            "updated_at": stored.get("updated_at"),
        }

    env_record = _get_cluster_env_fallback(normalized)
    if env_record is not None:
        return {
            "provider": normalized,
            "connected": True,
            "source": "cluster_env",
            "auth_mode": env_record["auth_mode"],
            "masked_token": mask_secret(env_record["secret"]),
            "metadata": copy.deepcopy(env_record["metadata"]),
            "updated_at": None,
        }

    return {
        "provider": normalized,
        "connected": False,
        "source": "none",
        "auth_mode": None,
        "masked_token": None,
        "metadata": {},
        "updated_at": None,
    }


async def delete_integration(organization_id: str, provider: str) -> bool:
    """Delete an explicitly stored integration credential for an organization."""
    global _last_storage_mode
    org_id = organization_id or DEFAULT_ORG_ID
    normalized = _validate_provider(provider)

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_integrations_table(conn)
                result = await conn.execute(_SQL_DELETE_INTEGRATION, org_id, normalized)
                _last_storage_mode = "postgresql"
                return isinstance(result, str) and result.endswith("1")
        except Exception as exc:
            _mark_db_unavailable(exc)

    return _MEM_INTEGRATIONS.pop((org_id, normalized), None) is not None


async def get_all_integrations_status(
    organization_id: str = DEFAULT_ORG_ID,
) -> Dict[str, Any]:
    """Return masked GitHub, Claude, and OpenRouter statuses plus OAuth configuration."""
    org_id = organization_id or DEFAULT_ORG_ID
    github_status = await get_integration_status(org_id, "github")
    claude_status = await get_integration_status(org_id, "claude")
    openrouter_status = await get_integration_status(org_id, "openrouter")

    github_client_id = (os.getenv("GITHUB_OAUTH_CLIENT_ID") or "").strip() or None
    public_base_url = (
        os.getenv("FUZEAGENT_PUBLIC_URL") or DEFAULT_PUBLIC_BASE_URL
    ).strip().rstrip("/") or DEFAULT_PUBLIC_BASE_URL

    return {
        "organization_id": org_id,
        "github": github_status,
        "claude": claude_status,
        "openrouter": openrouter_status,
        "oauth_config": {
            "github_oauth_configured": bool(github_client_id),
            "github_client_id": github_client_id,
            "public_base_url": public_base_url,
        },
    }
