"""
FuzeKeys Secret Resolver for Agent Sandboxes (Track #2).
Resolves zero-exposure vault secrets via FuzeKeys internal cluster API into sandbox environment variables.
"""

import contextvars
import logging
import os
import re
from typing import Any, Dict, List, Optional

import httpx

try:
    from . import integrations_store
except ImportError:
    import integrations_store

logger = logging.getLogger(__name__)

FUZEKEYS_API_URL = os.getenv(
    "FUZEKEYS_API_URL",
    os.getenv(
        "FUZEKEYS_URL", "http://fuzekeys-backend.fuzekeys.svc.cluster.local:8002"
    ),
)
SERVICE_TOKEN = os.getenv("FUZEFRONT_SECURITY_SERVICE_TOKEN", "")

_USER_EMAIL_PATTERN = re.compile(
    r"^[a-z0-9][a-z0-9._+-]{0,63}@[a-z0-9][a-z0-9.-]{0,252}\.[a-z]{2,63}$"
)
_SECRET_NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")
_SECRET_REF_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/@+-]{0,255}$")
_CONNECTOR_PROVIDER_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")
_CONNECTOR_SANITIZE_PATTERN = re.compile(r"[^a-z0-9._-]+")
_CONNECTOR_PROVIDER_MAP: Dict[str, str] = {
    "claude-oauth-token": "fuzeagent-claude-oauth",
    "anthropic-api-key": "fuzeagent-anthropic-key",
    "github-token": "fuzeagent-github",
}

_LAST_RESOLUTION_SOURCE: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "fuzekeys_last_resolution_source", default=None
)


def build_user_secret_ref(user_email: str, secret_name: str) -> str:
    """Validate and build a canonical per-user FuzeKeys secret reference."""
    safe_email = (user_email or "").strip().lower()
    if (
        not safe_email
        or ".." in safe_email
        or "/" in safe_email
        or "\\" in safe_email
        or not _USER_EMAIL_PATTERN.match(safe_email)
    ):
        raise ValueError("Invalid user_email for FuzeKeys secret reference.")

    safe_name = (secret_name or "").strip().lower()
    if (
        not safe_name
        or ".." in safe_name
        or "/" in safe_name
        or "\\" in safe_name
        or not _SECRET_NAME_PATTERN.match(safe_name)
    ):
        raise ValueError("Invalid secret_name for FuzeKeys secret reference.")

    return f"users/{safe_email}/{safe_name}"


def _validate_secret_ref(secret_ref: str) -> str:
    """Validate an explicit FuzeKeys secret reference against path traversal."""
    cleaned = (secret_ref or "").strip()
    if (
        not cleaned
        or ".." in cleaned
        or "//" in cleaned
        or "\\" in cleaned
        or cleaned.startswith("/")
        or cleaned.endswith("/")
        or not _SECRET_REF_PATTERN.match(cleaned)
    ):
        raise ValueError("Invalid FuzeKeys secret_ref.")
    return cleaned


def _resolve_connector_provider(secret_name: str) -> str:
    """Map a secret name to a valid FuzeKeys connector provider slug."""
    cleaned = (secret_name or "").strip().lower()
    if not cleaned:
        raise ValueError("Invalid secret_name for FuzeKeys connector provider.")
    if cleaned in _CONNECTOR_PROVIDER_MAP:
        return _CONNECTOR_PROVIDER_MAP[cleaned]
    sanitized = _CONNECTOR_SANITIZE_PATTERN.sub("-", cleaned).strip("._-")
    if not sanitized:
        raise ValueError("Invalid secret_name for FuzeKeys connector provider.")
    provider = (
        sanitized if sanitized.startswith("fuzeagent-") else f"fuzeagent-{sanitized}"
    )[:80]
    if not _CONNECTOR_PROVIDER_PATTERN.match(provider):
        raise ValueError("Invalid FuzeKeys connector provider slug.")
    return provider


class FuzeKeysResolver:
    """Queries FuzeKeys Vault and decrypts runtime secrets for sandboxed agent pods."""

    def __init__(
        self, base_url: str = FUZEKEYS_API_URL, service_token: str = SERVICE_TOKEN
    ):
        self.base_url = base_url.rstrip("/")
        self.service_token = service_token

    @staticmethod
    def reset_last_resolution_source() -> None:
        _LAST_RESOLUTION_SOURCE.set(None)

    @staticmethod
    def get_last_resolution_source() -> Optional[str]:
        return _LAST_RESOLUTION_SOURCE.get()

    def _build_headers(
        self,
        org_id: Optional[str] = None,
        user_email: Optional[str] = None,
        delegation_token: Optional[str] = None,
    ) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "X-Caller-Service": "fuzeagent-orchestrator",
        }
        if self.service_token:
            headers["Authorization"] = f"Bearer {self.service_token}"
        if delegation_token and delegation_token.strip():
            raw_delegation = delegation_token.strip()
            if raw_delegation.lower().startswith("bearer "):
                raw_delegation = raw_delegation[7:].strip()
            if raw_delegation:
                headers["X-Fuze-Delegation"] = f"Bearer {raw_delegation}"
        if org_id:
            headers["X-Organization-Id"] = org_id
        if user_email and user_email.strip():
            headers["X-User-Email"] = user_email.strip().lower()
        return headers

    async def store_user_secret(
        self,
        user_email: str,
        secret_name: str,
        secret_value: str,
        org_id: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        delegation_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Store a user-scoped secret in FuzeKeys Vault, falling back gracefully if unreachable."""
        secret_ref = build_user_secret_ref(user_email, secret_name)
        normalized_email = user_email.strip().lower()
        safe_name = secret_name.strip().lower()
        provider = _resolve_connector_provider(safe_name)
        if not secret_value or not str(secret_value).strip():
            raise ValueError("secret_value must not be empty.")

        headers = self._build_headers(
            org_id=org_id,
            user_email=normalized_email,
            delegation_token=delegation_token,
        )
        safe_metadata = (
            {
                k: v
                for k, v in metadata.items()
                if k not in ("secret", "value", "token", "encrypted_secret")
            }
            if isinstance(metadata, dict)
            else {}
        )
        payload: Dict[str, Any] = {
            "credential": {"value": str(secret_value)},
            "identity_email": normalized_email,
            "configuration": safe_metadata,
        }

        url = f"{self.base_url}/api/v1/connectors/{provider}/credential"
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                resp = await client.put(url, headers=headers, json=payload)
            if resp.status_code in (200, 201):
                logger.debug("Stored user credential in FuzeKeys vault")
                return {
                    "stored_in_fuzekeys": True,
                    "secret_ref": secret_ref,
                    "provider": provider,
                    "user_email": normalized_email,
                }
            if resp.status_code == 202:
                logger.info(
                    "FuzeKeys store_user_secret returned HTTP 202 (authorization_pending); "
                    "falling back to integrations_vault"
                )
                return {
                    "stored_in_fuzekeys": False,
                    "authorization_pending": True,
                    "secret_ref": secret_ref,
                    "provider": provider,
                    "user_email": normalized_email,
                    "fallback": "integrations_vault",
                }
            logger.warning(
                "FuzeKeys store_user_secret returned HTTP %s; falling back to integrations_vault",
                resp.status_code,
            )
        except Exception as exc:
            logger.warning(
                "FuzeKeys store_user_secret unreachable (%s); falling back to integrations_vault",
                type(exc).__name__,
            )

        return {
            "stored_in_fuzekeys": False,
            "secret_ref": secret_ref,
            "provider": provider,
            "user_email": normalized_email,
            "fallback": "integrations_vault",
        }

    async def resolve_user_secret(
        self,
        user_email: str,
        secret_name: str,
        key_name: str,
        org_id: Optional[str] = None,
        secret_ref: Optional[str] = None,
        delegation_token: Optional[str] = None,
    ) -> Optional[str]:
        """Resolve a user-scoped secret from FuzeKeys first, then integrations_store, then env."""
        _LAST_RESOLUTION_SOURCE.set(None)
        target_ref = (
            _validate_secret_ref(secret_ref)
            if secret_ref
            else build_user_secret_ref(user_email, secret_name)
        )
        effective_secret_name = (secret_name or "").strip() or target_ref.rsplit(
            "/", 1
        )[-1]
        provider = _resolve_connector_provider(effective_secret_name)
        normalized_email = (user_email or "").strip().lower() or None
        headers = self._build_headers(
            org_id=org_id,
            user_email=normalized_email,
            delegation_token=delegation_token,
        )

        # 1. Query FuzeKeys cluster backend under the user identity
        try:
            url = f"{self.base_url}/api/v1/connectors/{provider}/credential"
            async with httpx.AsyncClient(timeout=4.0) as client:
                resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict):
                    cred_obj = data.get("credential")
                    cred_val = (
                        cred_obj.get("value") if isinstance(cred_obj, dict) else None
                    )
                    val = cred_val or data.get("value") or data.get("secret")
                    if val:
                        _LAST_RESOLUTION_SOURCE.set("fuzekeys")
                        logger.debug("Resolved user credential from FuzeKeys vault")
                        return str(val)
        except Exception as exc:
            logger.warning(
                "FuzeKeys user credential lookup failed (%s)",
                type(exc).__name__,
            )

        # 2. Fallback to encrypted Studio Integrations vault (or cluster env via integrations_store)
        integration_val, integration_source = (
            await self._resolve_from_integrations_store_with_source(
                key_name, org_id or "org_default"
            )
        )
        if integration_val:
            _LAST_RESOLUTION_SOURCE.set(integration_source or "integrations_vault")
            logger.debug(
                "Resolved user secret from %s",
                integration_source or "integrations_vault",
            )
            return integration_val

        # 3. Fallback to process environment
        env_val = (os.getenv(key_name) or "").strip()
        if env_val:
            _LAST_RESOLUTION_SOURCE.set("env")
            logger.debug("Resolved user secret from environment")
            return env_val

        return None

    async def resolve_secrets(
        self,
        secret_bindings: List[Dict[str, Any]],
        org_id: Optional[str] = None,
        user_email: Optional[str] = None,
    ) -> Dict[str, str]:
        """
        Resolves a list of SecretBinding models (keyName, secretRef) into
        plain environment variable key-value pairs.
        """
        resolved: Dict[str, str] = {}
        headers = self._build_headers(org_id=org_id, user_email=user_email)

        async with httpx.AsyncClient(timeout=4.0) as client:
            for binding in secret_bindings:
                key_name = (
                    binding.get("keyName")
                    if isinstance(binding, dict)
                    else getattr(binding, "keyName", None)
                )
                secret_ref = (
                    binding.get("secretRef")
                    if isinstance(binding, dict)
                    else getattr(binding, "secretRef", None)
                )

                if not key_name or not secret_ref:
                    continue

                # 1. Try local process environment override first (e.g. when run in dev or injected via k8s secret)
                env_val = os.getenv(key_name)
                if env_val:
                    resolved[key_name] = env_val
                    logger.debug("Resolved sandbox credential from environment")
                    continue

                # 2. Query FuzeKeys cluster backend
                try:
                    url = f"{self.base_url}/api/v1/secrets/{secret_ref}"
                    resp = await client.get(url, headers=headers)
                    if resp.status_code == 200:
                        data = resp.json()
                        val = (
                            data.get("value") or data.get("secret") or data.get("data")
                        )
                        if val:
                            resolved[key_name] = str(val)
                            logger.debug("Resolved sandbox credential from vault")
                            continue
                except Exception:
                    logger.warning("Sandbox credential lookup failed")

                # 3. Fallback to encrypted Studio Integrations vault
                integration_val = await self._resolve_from_integrations_store(
                    key_name, org_id or "org_default"
                )
                if integration_val:
                    resolved[key_name] = integration_val
                    logger.debug("Resolved sandbox credential from integrations vault")
                    continue

                # Do not launch a sandbox with a fabricated or missing credential.
                raise RuntimeError("Required sandbox credential could not be resolved")

        return resolved

    @staticmethod
    async def _resolve_from_integrations_store_with_source(
        key_name: str,
        organization_id: str,
    ) -> tuple[Optional[str], Optional[str]]:
        """Resolve GitHub / Claude credentials from Studio encrypted integrations store and report source."""
        provider: Optional[str] = None
        if key_name in ("GITHUB_TOKEN", "GH_TOKEN"):
            provider = "github"
        elif key_name in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"):
            provider = "claude"
        else:
            return None, None

        try:
            record = await integrations_store.get_integration_secret(
                organization_id, provider
            )
        except Exception:
            logger.warning("Integrations vault credential lookup failed")
            return None, None

        if not record or not record.get("secret"):
            return None, None

        secret_val = str(record["secret"])
        auth_mode = str(record.get("auth_mode") or "")
        record_source = (
            "env"
            if str(record.get("source") or "") == "cluster_env"
            else "integrations_vault"
        )

        if provider == "github":
            return secret_val, record_source
        if key_name == "ANTHROPIC_API_KEY" and (
            auth_mode == "api_key" or secret_val.startswith("sk-ant-api")
        ):
            return secret_val, record_source
        if key_name == "CLAUDE_CODE_OAUTH_TOKEN" and (
            auth_mode == "oauth_token" or secret_val.startswith("sk-ant-oat")
        ):
            return secret_val, record_source
        return None, None

    @classmethod
    async def _resolve_from_integrations_store(
        cls,
        key_name: str,
        organization_id: str,
    ) -> Optional[str]:
        """Resolve GitHub / Claude credentials from Studio encrypted integrations store."""
        val, _source = await cls._resolve_from_integrations_store_with_source(
            key_name, organization_id
        )
        return val


# Global singleton instance
fuzekeys_resolver = FuzeKeysResolver()
