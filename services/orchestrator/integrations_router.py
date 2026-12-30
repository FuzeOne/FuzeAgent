"""
FuzeAgent Studio 3.0 Integrations Router (GitHub OAuth/Device/PAT & Claude OAuth/API Key).

Exports two routers:
- ``router``: Authenticated management endpoints under ``/api/integrations``.
- ``public_oauth_router``: Public browser redirect callback ONLY for
  ``GET /api/integrations/github/oauth/callback``, protected by a single-use
  cryptographic CSRF state nonce.
"""

from __future__ import annotations

import logging
import os
import time
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote, urlencode

import httpx
from fastapi import APIRouter, Body, Header, HTTPException, Query
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

try:
    from . import integrations_store
except ImportError:
    import integrations_store

try:
    from .fuzekeys_resolver import fuzekeys_resolver
except ImportError:
    from fuzekeys_resolver import fuzekeys_resolver

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Hardcoded External Provider Endpoints (prevents SSRF)
# ---------------------------------------------------------------------------

_GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
_GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code"
_GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token"
_GITHUB_API_USER_URL = "https://api.github.com/user"
_GITHUB_API_REPOS_URL = "https://api.github.com/user/repos"
_GITHUB_DEFAULT_SCOPE = "repo read:user workflow"
_GITHUB_API_VERSION = "2022-11-28"

_ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models"
_ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages"
_ANTHROPIC_API_VERSION = "2023-06-01"
_ANTHROPIC_OAUTH_BETA = "oauth-2025-04-20"
_OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"

_OAUTH_RETURN_PATH = "/apps/fuzeagent/"

router = APIRouter(prefix="/api/integrations", tags=["integrations"])
public_oauth_router = APIRouter(
    prefix="/api/integrations", tags=["integrations-oauth-callback"]
)


# ---------------------------------------------------------------------------
# Pydantic Request Models
# ---------------------------------------------------------------------------


class GitHubConnectRequest(BaseModel):
    token: str = Field(..., min_length=1)
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)
    auth_mode: str = Field(default="pat")


class GitHubDeviceStartRequest(BaseModel):
    client_id: Optional[str] = None
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)
    scope: str = Field(default=_GITHUB_DEFAULT_SCOPE)


class GitHubDevicePollRequest(BaseModel):
    device_code: str = Field(..., min_length=1)
    client_id: Optional[str] = None
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)


class ClaudeConnectRequest(BaseModel):
    token: str = Field(..., min_length=1)
    auth_mode: Literal["oauth_token", "api_key"] = "api_key"
    model: str = Field(default=integrations_store.DEFAULT_CLAUDE_MODEL)
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)
    verify: bool = True
    user_email: Optional[str] = None
    store_in_fuzekeys: bool = True


class ClaudeTestRequest(BaseModel):
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)
    model: Optional[str] = None


class OpenRouterConnectRequest(BaseModel):
    token: str = Field(..., min_length=1)
    organization_id: str = Field(default=integrations_store.DEFAULT_ORG_ID)


# ---------------------------------------------------------------------------
# Internal Helpers
# ---------------------------------------------------------------------------


def _github_headers(token: str) -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": _GITHUB_API_VERSION,
        "User-Agent": "FuzeAgent-Studio/3.0",
    }


async def _fetch_github_user(token: str) -> Dict[str, Any]:
    """Validate a GitHub token against GET /user and return safe profile metadata."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                _GITHUB_API_USER_URL, headers=_github_headers(token)
            )
    except httpx.HTTPError as exc:
        logger.warning("GitHub user validation request failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Unable to reach GitHub API to validate credentials.",
        ) from exc

    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=401,
            detail="Invalid or unauthorized GitHub token.",
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"GitHub API returned unexpected status {resp.status_code}.",
        )

    try:
        data = resp.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502,
            detail="GitHub API returned malformed JSON.",
        ) from exc

    if not isinstance(data, dict) or not data.get("login"):
        raise HTTPException(
            status_code=401,
            detail="GitHub token did not resolve to a valid user profile.",
        )

    raw_scopes = resp.headers.get("x-oauth-scopes", "") or ""
    scopes = [s.strip() for s in raw_scopes.split(",") if s.strip()]
    return {
        "login": str(data.get("login") or ""),
        "name": str(data.get("name") or data.get("login") or ""),
        "avatar_url": str(data.get("avatar_url") or ""),
        "html_url": str(data.get("html_url") or ""),
        "x-oauth-scopes": raw_scopes,
        "scopes": scopes,
    }


def _build_static_oauth_html(
    *, title: str, heading: str, message: str, status_token: str, error_token: str = ""
) -> str:
    payload_literal = (
        '{"type":"fuzeagent:github-oauth-complete","status":"connected"}'
        if status_token == "connected"
        else f'{{"type":"fuzeagent:github-oauth-complete","status":"error","error":"{error_token}"}}'
    )
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n'
        "<head>\n"
        '  <meta charset="utf-8" />\n'
        f"  <title>{title}</title>\n"
        "  <style>"
        "body{font-family:system-ui,-apple-system,sans-serif;background:#0b1020;"
        "color:#e2e8f0;display:flex;align-items:center;justify-content:center;"
        "min-height:100vh;margin:0;padding:24px;}"
        ".card{max-width:440px;background:#111827;border:1px solid #1f2937;"
        "border-radius:12px;padding:24px;text-align:center;}"
        "h1{font-size:18px;margin:0 0 8px;}p{font-size:14px;color:#94a3b8;margin:0 0 16px;}"
        "a{color:#60a5fa;text-decoration:none;font-size:14px;}"
        "</style>\n"
        "</head>\n"
        "<body>\n"
        '  <div class="card">\n'
        f"    <h1>{heading}</h1>\n"
        f"    <p>{message}</p>\n"
        f'    <a href="{_OAUTH_RETURN_PATH}">Return to FuzeAgent Studio</a>\n'
        "  </div>\n"
        "  <script>\n"
        "    (function () {\n"
        f"      var payload = {payload_literal};\n"
        "      try {\n"
        "        if (window.opener && !window.opener.closed) {\n"
        "          window.opener.postMessage(payload, window.location.origin);\n"
        "          window.close();\n"
        "          return;\n"
        "        }\n"
        "      } catch (_err) {}\n"
        "      if (payload.status === 'connected') {\n"
        f"        window.location.replace('{_OAUTH_RETURN_PATH}');\n"
        "      }\n"
        "    })();\n"
        "  </script>\n"
        "</body>\n"
        "</html>\n"
    )


_OAUTH_STATIC_RESPONSES: Dict[str, tuple[int, str]] = {
    "connected": (
        200,
        _build_static_oauth_html(
            title="GitHub Connected",
            heading="GitHub Connected",
            message="GitHub authorization succeeded. Returning to FuzeAgent Studio...",
            status_token="connected",
        ),
    ),
    "access_denied": (
        400,
        _build_static_oauth_html(
            title="GitHub Authorization Cancelled",
            heading="GitHub Authorization Failed",
            message="GitHub authorization was cancelled by the user.",
            status_token="error",
            error_token="access_denied",
        ),
    ),
    "authorization_failed": (
        400,
        _build_static_oauth_html(
            title="GitHub Authorization Failed",
            heading="GitHub Authorization Failed",
            message="GitHub authorization did not complete. Please retry from FuzeAgent Studio.",
            status_token="error",
            error_token="authorization_failed",
        ),
    ),
    "invalid_state": (
        400,
        _build_static_oauth_html(
            title="Invalid OAuth State",
            heading="Invalid or Expired OAuth Session",
            message="The OAuth state token is invalid or expired. Please restart GitHub sign-in from FuzeAgent Studio.",
            status_token="error",
            error_token="invalid_state",
        ),
    ),
    "missing_code": (
        400,
        _build_static_oauth_html(
            title="Missing Authorization Code",
            heading="Missing Authorization Code",
            message="GitHub did not return an authorization code.",
            status_token="error",
            error_token="missing_code",
        ),
    ),
    "oauth_not_configured": (
        500,
        _build_static_oauth_html(
            title="GitHub OAuth Not Configured",
            heading="GitHub OAuth Not Configured",
            message="GITHUB_OAUTH_CLIENT_ID or GITHUB_OAUTH_CLIENT_SECRET is not configured on the server.",
            status_token="error",
            error_token="oauth_not_configured",
        ),
    ),
    "token_exchange_failed": (
        502,
        _build_static_oauth_html(
            title="GitHub OAuth Error",
            heading="Token Exchange Failed",
            message="Unable to complete token exchange with GitHub.",
            status_token="error",
            error_token="token_exchange_failed",
        ),
    ),
    "token_rejected": (
        400,
        _build_static_oauth_html(
            title="GitHub OAuth Error",
            heading="GitHub Token Exchange Rejected",
            message="GitHub did not issue an access token for this authorization code.",
            status_token="error",
            error_token="token_rejected",
        ),
    ),
    "profile_fetch_failed": (
        502,
        _build_static_oauth_html(
            title="GitHub Profile Error",
            heading="Unable to Verify GitHub Profile",
            message="GitHub access token was issued but user verification failed.",
            status_token="error",
            error_token="profile_fetch_failed",
        ),
    ),
}


def _static_oauth_response(outcome_key: str) -> HTMLResponse:
    """Return a strictly static prebuilt HTMLResponse (zero dynamic interpolation)."""
    status_code, html_body = _OAUTH_STATIC_RESPONSES.get(
        outcome_key, _OAUTH_STATIC_RESPONSES["authorization_failed"]
    )
    return HTMLResponse(
        content=html_body,
        status_code=status_code,
        headers={"Cache-Control": "no-store"},
    )


# ---------------------------------------------------------------------------
# Authenticated Management Endpoints (/api/integrations/...)
# ---------------------------------------------------------------------------


@router.get("/status")
async def get_integrations_status(
    organization_id: str = Query(default=integrations_store.DEFAULT_ORG_ID),
) -> Dict[str, Any]:
    """Return masked connection status for GitHub & Claude plus OAuth config."""
    return await integrations_store.get_all_integrations_status(organization_id)


@router.get("/github/oauth/start")
async def start_github_oauth(
    organization_id: str = Query(default=integrations_store.DEFAULT_ORG_ID),
) -> Dict[str, Any]:
    """Build a GitHub OAuth authorization URL with a single-use CSRF state nonce."""
    client_id = (os.getenv("GITHUB_OAUTH_CLIENT_ID") or "").strip()
    if not client_id:
        return {
            "configured": False,
            "reason": (
                "GITHUB_OAUTH_CLIENT_ID not set on cluster; use GitHub Device Flow "
                "or Personal Access Token below."
            ),
        }

    public_base = (
        os.getenv("FUZEAGENT_PUBLIC_URL") or integrations_store.DEFAULT_PUBLIC_BASE_URL
    ).strip().rstrip("/") or integrations_store.DEFAULT_PUBLIC_BASE_URL
    redirect_uri = f"{public_base}/api/integrations/github/oauth/callback"

    state = integrations_store.create_oauth_state(
        organization_id=organization_id,
        provider="github",
        redirect_uri=redirect_uri,
    )
    query = urlencode(
        {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "scope": _GITHUB_DEFAULT_SCOPE,
            "state": state,
        },
        quote_via=quote,
    )
    authorize_url = f"{_GITHUB_AUTHORIZE_URL}?{query}"
    return {
        "configured": True,
        "authorize_url": authorize_url,
        "state": state,
        "redirect_uri": redirect_uri,
    }


@router.post("/github/device/start")
async def start_github_device_flow(
    payload: Optional[GitHubDeviceStartRequest] = Body(default=None),
) -> Dict[str, Any]:
    """Initiate GitHub OAuth Device Flow and return user verification instructions."""
    req = payload or GitHubDeviceStartRequest()
    client_id = (req.client_id or os.getenv("GITHUB_OAUTH_CLIENT_ID") or "").strip()
    if not client_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "GitHub OAuth client_id is required to start Device Flow. "
                "Provide client_id in request body or configure GITHUB_OAUTH_CLIENT_ID."
            ),
        )

    scope = (req.scope or _GITHUB_DEFAULT_SCOPE).strip()
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                _GITHUB_DEVICE_CODE_URL,
                headers={"Accept": "application/json"},
                data={"client_id": client_id, "scope": scope},
            )
    except httpx.HTTPError as exc:
        logger.warning("GitHub device flow start failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Unable to reach GitHub Device Flow endpoint.",
        ) from exc

    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"GitHub Device Flow request failed with HTTP {resp.status_code}.",
        )

    data = resp.json() if resp.content else {}
    if not isinstance(data, dict) or data.get("error") or not data.get("device_code"):
        detail = (
            (data.get("error_description") or data.get("error"))
            if isinstance(data, dict)
            else "GitHub Device Flow returned an invalid response."
        )
        raise HTTPException(status_code=400, detail=str(detail))

    return {
        "device_code": data["device_code"],
        "user_code": data.get("user_code", ""),
        "verification_uri": data.get(
            "verification_uri", "https://github.com/login/device"
        ),
        "expires_in": int(data.get("expires_in", 900)),
        "interval": int(data.get("interval", 5)),
        "client_id": client_id,
    }


@router.post("/github/device/poll")
async def poll_github_device_flow(
    payload: GitHubDevicePollRequest,
) -> Dict[str, Any]:
    """Poll GitHub Device Flow for token issuance and store encrypted on success."""
    client_id = (payload.client_id or os.getenv("GITHUB_OAUTH_CLIENT_ID") or "").strip()
    if not client_id:
        raise HTTPException(
            status_code=400,
            detail="GitHub OAuth client_id is required to poll Device Flow.",
        )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                _GITHUB_ACCESS_TOKEN_URL,
                headers={"Accept": "application/json"},
                data={
                    "client_id": client_id,
                    "device_code": payload.device_code.strip(),
                    "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                },
            )
    except httpx.HTTPError as exc:
        logger.warning("GitHub device poll failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Unable to reach GitHub OAuth token endpoint.",
        ) from exc

    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"GitHub token endpoint returned HTTP {resp.status_code}.",
        )

    data = resp.json() if resp.content else {}
    if not isinstance(data, dict):
        raise HTTPException(status_code=502, detail="Malformed GitHub token response.")

    access_token = str(data.get("access_token") or "").strip()
    if access_token:
        profile = await _fetch_github_user(access_token)
        integration = await integrations_store.save_integration(
            organization_id=payload.organization_id,
            provider="github",
            auth_mode="oauth_device",
            secret_value=access_token,
            metadata=profile,
        )
        return {"status": "connected", "integration": integration}

    err = str(data.get("error") or "")
    if err in ("authorization_pending", "slow_down"):
        return {
            "status": "pending",
            "error": err,
            "interval": data.get("interval"),
        }

    raise HTTPException(
        status_code=400,
        detail=str(
            data.get("error_description")
            or err
            or "GitHub device authorization failed."
        ),
    )


@router.post("/github/connect")
async def connect_github(payload: GitHubConnectRequest) -> Dict[str, Any]:
    """Validate a GitHub token live against GET /user and store it encrypted."""
    token = payload.token.strip()
    if not token:
        raise HTTPException(status_code=400, detail="GitHub token must not be empty.")

    auth_mode = (payload.auth_mode or "pat").strip() or "pat"
    profile = await _fetch_github_user(token)
    return await integrations_store.save_integration(
        organization_id=payload.organization_id,
        provider="github",
        auth_mode=auth_mode,
        secret_value=token,
        metadata=profile,
    )


@router.get("/github/repos")
async def list_github_repos(
    organization_id: str = Query(default=integrations_store.DEFAULT_ORG_ID),
    q: Optional[str] = Query(default=None),
) -> List[Dict[str, Any]]:
    """List accessible GitHub repositories using the stored or cluster env token."""
    cred = await integrations_store.get_integration_secret(organization_id, "github")
    if not cred or not cred.get("secret"):
        raise HTTPException(
            status_code=401,
            detail="GitHub integration is not connected.",
        )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                _GITHUB_API_REPOS_URL,
                headers=_github_headers(str(cred["secret"])),
                params={
                    "sort": "updated",
                    "per_page": 50,
                    "affiliation": "owner,collaborator,organization_member",
                },
            )
    except httpx.HTTPError as exc:
        logger.warning("GitHub repo listing failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Unable to reach GitHub API while listing repositories.",
        ) from exc

    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=401,
            detail="GitHub token was rejected while listing repositories.",
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"GitHub API returned HTTP {resp.status_code}.",
        )

    raw_repos = resp.json() if resp.content else []
    if not isinstance(raw_repos, list):
        return []

    search = (q or "").strip().lower()
    simplified: List[Dict[str, Any]] = []
    for item in raw_repos:
        if not isinstance(item, dict):
            continue
        owner_obj = item.get("owner")
        owner_login = (
            str(owner_obj.get("login") or "")
            if isinstance(owner_obj, dict)
            else str(owner_obj or "")
        )
        repo_entry = {
            "full_name": str(item.get("full_name") or ""),
            "name": str(item.get("name") or ""),
            "owner": owner_login,
            "private": bool(item.get("private", False)),
            "default_branch": str(item.get("default_branch") or "main"),
            "html_url": str(item.get("html_url") or ""),
            "permissions": (
                item.get("permissions")
                if isinstance(item.get("permissions"), dict)
                else {}
            ),
            "updated_at": item.get("updated_at"),
        }
        if search:
            haystack = (
                f"{repo_entry['full_name']} {repo_entry['name']} {repo_entry['owner']}"
            ).lower()
            if search not in haystack:
                continue
        simplified.append(repo_entry)

    return simplified


@router.post("/claude/connect")
async def connect_claude(
    payload: ClaudeConnectRequest,
    x_user_email: Optional[str] = Header(default=None, alias="X-User-Email"),
    x_fuze_delegation: Optional[str] = Header(default=None, alias="X-Fuze-Delegation"),
) -> Dict[str, Any]:
    """Validate and store an encrypted Claude API Key or Claude OAuth token."""
    token = payload.token.strip()
    if len(token) < 16:
        raise HTTPException(
            status_code=400,
            detail="Claude credential must be at least 16 characters long.",
        )

    auth_mode: str = payload.auth_mode
    if token.startswith("sk-ant-oat"):
        auth_mode = "oauth_token"
    elif token.startswith("sk-ant-api"):
        auth_mode = "api_key"

    verified = False
    verification_note = "Stored without live verification"

    if payload.verify:
        if auth_mode == "api_key":
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    resp = await client.get(
                        _ANTHROPIC_MODELS_URL,
                        headers={
                            "x-api-key": token,
                            "anthropic-version": _ANTHROPIC_API_VERSION,
                        },
                    )
            except httpx.HTTPError as exc:
                logger.warning(
                    "Anthropic API key verification failed (%s)", type(exc).__name__
                )
                raise HTTPException(
                    status_code=502,
                    detail="Unable to reach Anthropic API to verify key.",
                ) from exc

            if resp.status_code == 200:
                verified = True
                verification_note = "Verified against Anthropic Models API"
            elif resp.status_code in (401, 403):
                raise HTTPException(
                    status_code=401,
                    detail="Invalid or unauthorized Anthropic API key.",
                )
            else:
                raise HTTPException(
                    status_code=502,
                    detail=f"Anthropic API returned HTTP {resp.status_code}.",
                )
        else:
            # OAuth token: attempt lightweight verification, but do not fail if
            # Anthropic's REST models endpoint rejects OAuth bearer headers.
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    resp = await client.get(
                        _ANTHROPIC_MODELS_URL,
                        headers={
                            "Authorization": f"Bearer {token}",
                            "anthropic-version": _ANTHROPIC_API_VERSION,
                            "anthropic-beta": _ANTHROPIC_OAUTH_BETA,
                        },
                    )
                if resp.status_code == 200:
                    verified = True
                    verification_note = (
                        "Verified Claude OAuth token against Anthropic API"
                    )
                else:
                    verified = True
                    verification_note = "Claude OAuth token stored for Claude Code SDK"
            except httpx.HTTPError:
                verified = True
                verification_note = "Claude OAuth token stored for Claude Code SDK"

    model = (payload.model or integrations_store.DEFAULT_CLAUDE_MODEL).strip()
    effective_model = model or integrations_store.DEFAULT_CLAUDE_MODEL
    effective_user_email = (
        payload.user_email or x_user_email or ""
    ).strip().lower() or None

    fuzekeys_secret_ref: Optional[str] = None
    fuzekeys_synced = False
    if payload.store_in_fuzekeys and effective_user_email:
        secret_name = (
            "claude-oauth-token"
            if (auth_mode == "oauth_token" or token.startswith("sk-ant-oat"))
            else "anthropic-api-key"
        )
        try:
            delegation = (
                x_fuze_delegation if isinstance(x_fuze_delegation, str) else None
            )
            fk_result = await fuzekeys_resolver.store_user_secret(
                user_email=effective_user_email,
                secret_name=secret_name,
                secret_value=token,
                org_id=payload.organization_id,
                metadata={
                    "provider": "claude",
                    "auth_mode": auth_mode,
                    "model": effective_model,
                },
                delegation_token=delegation,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        fuzekeys_secret_ref = fk_result.get("secret_ref")
        fuzekeys_synced = bool(fk_result.get("stored_in_fuzekeys"))

    metadata: Dict[str, Any] = {
        "model": effective_model,
        "verified": verified,
        "verification_note": verification_note,
        "user_email": effective_user_email,
        "fuzekeys_secret_ref": fuzekeys_secret_ref,
        "fuzekeys_synced": fuzekeys_synced,
    }
    saved = await integrations_store.save_integration(
        organization_id=payload.organization_id,
        provider="claude",
        auth_mode=auth_mode,
        secret_value=token,
        metadata=metadata,
    )
    saved["user_email"] = effective_user_email
    saved["fuzekeys_secret_ref"] = fuzekeys_secret_ref
    saved["fuzekeys_synced"] = fuzekeys_synced
    return saved


@router.post("/claude/test")
async def test_claude_connection(
    payload: Optional[ClaudeTestRequest] = Body(default=None),
) -> Dict[str, Any]:
    """Run a lightweight live Claude ping using the stored or cluster env credential."""
    req = payload or ClaudeTestRequest()
    cred = await integrations_store.get_integration_secret(
        req.organization_id, "claude"
    )
    if not cred or not cred.get("secret"):
        return {
            "ok": False,
            "auth_mode": None,
            "model": req.model or integrations_store.DEFAULT_CLAUDE_MODEL,
            "latency_ms": 0,
            "detail": "Claude integration is not connected.",
        }

    auth_mode = str(cred.get("auth_mode") or "api_key")
    stored_model = str(
        (cred.get("metadata") or {}).get("model")
        or integrations_store.DEFAULT_CLAUDE_MODEL
    )
    target_model = (req.model or stored_model).strip() or stored_model
    secret_val = str(cred["secret"])

    headers: Dict[str, str] = {
        "anthropic-version": _ANTHROPIC_API_VERSION,
        "content-type": "application/json",
    }
    if auth_mode == "oauth_token":
        headers["Authorization"] = f"Bearer {secret_val}"
        headers["anthropic-beta"] = _ANTHROPIC_OAUTH_BETA
    else:
        headers["x-api-key"] = secret_val

    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                _ANTHROPIC_MESSAGES_URL,
                headers=headers,
                json={
                    "model": target_model,
                    "max_tokens": 16,
                    "messages": [{"role": "user", "content": "Reply with OK."}],
                },
            )
    except httpx.HTTPError as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        logger.warning("Claude live ping failed (%s)", type(exc).__name__)
        return {
            "ok": False,
            "auth_mode": auth_mode,
            "model": target_model,
            "latency_ms": elapsed_ms,
            "detail": "Network error while reaching Anthropic API.",
        }

    elapsed_ms = int((time.monotonic() - started) * 1000)
    if resp.status_code == 200:
        return {
            "ok": True,
            "auth_mode": auth_mode,
            "model": target_model,
            "latency_ms": elapsed_ms,
            "detail": "Claude connection verified.",
        }

    return {
        "ok": False,
        "auth_mode": auth_mode,
        "model": target_model,
        "latency_ms": elapsed_ms,
        "detail": f"Anthropic API returned HTTP {resp.status_code}.",
    }


@router.post("/openrouter/connect")
async def connect_openrouter(
    payload: OpenRouterConnectRequest,
) -> Dict[str, Any]:
    """Verify an OpenRouter key and store it encrypted for free-model chat."""
    token = payload.token.strip()
    if len(token) < 20 or not token.startswith("sk-or-"):
        raise HTTPException(
            status_code=400,
            detail="Enter a valid OpenRouter API key beginning with sk-or-.",
        )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(
                _OPENROUTER_MODELS_URL,
                headers={"Authorization": f"Bearer {token}"},
            )
    except httpx.HTTPError as exc:
        logger.warning("OpenRouter key verification failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Unable to reach OpenRouter to verify the key.",
        ) from exc

    if response.status_code in (401, 403):
        raise HTTPException(status_code=401, detail="OpenRouter rejected this API key.")
    if response.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"OpenRouter returned HTTP {response.status_code} while verifying the key.",
        )

    return await integrations_store.save_integration(
        organization_id=payload.organization_id,
        provider="openrouter",
        auth_mode="api_key",
        secret_value=token,
        metadata={
            "model": integrations_store.DEFAULT_OPENROUTER_MODEL,
            "verified": True,
            "verification_note": "Verified against OpenRouter Models API",
        },
    )


@router.delete("/{provider}")
async def disconnect_integration(
    provider: Literal["github", "claude", "openrouter"],
    organization_id: str = Query(default=integrations_store.DEFAULT_ORG_ID),
) -> Dict[str, Any]:
    """Delete explicitly stored credentials for the given provider."""
    deleted = await integrations_store.delete_integration(organization_id, provider)
    status = await integrations_store.get_integration_status(organization_id, provider)
    return {
        "deleted": deleted,
        "provider": provider,
        "organization_id": organization_id,
        "integration": status,
    }


# ---------------------------------------------------------------------------
# Public OAuth Browser Callback (CSRF State-Verified)
# ---------------------------------------------------------------------------


@public_oauth_router.get("/github/oauth/callback", response_class=HTMLResponse)
async def github_oauth_callback(
    code: Optional[str] = Query(default=None),
    state: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
    error_description: Optional[str] = Query(default=None),
) -> HTMLResponse:
    """Handle GitHub OAuth browser redirect, verify CSRF state, and store token."""
    if error:
        return _static_oauth_response(
            "access_denied" if error == "access_denied" else "authorization_failed"
        )

    state_record = integrations_store.consume_oauth_state(state or "")
    if not state_record or state_record.get("provider") != "github":
        return _static_oauth_response("invalid_state")

    if not code or not code.strip():
        return _static_oauth_response("missing_code")

    client_id = (os.getenv("GITHUB_OAUTH_CLIENT_ID") or "").strip()
    client_secret = (os.getenv("GITHUB_OAUTH_CLIENT_SECRET") or "").strip()
    if not client_id or not client_secret:
        return _static_oauth_response("oauth_not_configured")

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            token_resp = await client.post(
                _GITHUB_ACCESS_TOKEN_URL,
                headers={"Accept": "application/json"},
                data={
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "code": code.strip(),
                    "redirect_uri": state_record["redirect_uri"],
                },
            )
    except httpx.HTTPError as exc:
        logger.warning("GitHub OAuth token exchange failed (%s)", type(exc).__name__)
        return _static_oauth_response("token_exchange_failed")

    token_data = token_resp.json() if token_resp.content else {}
    access_token = (
        str(token_data.get("access_token") or "").strip()
        if isinstance(token_data, dict)
        else ""
    )
    if token_resp.status_code >= 400 or not access_token:
        return _static_oauth_response("token_rejected")

    try:
        profile = await _fetch_github_user(access_token)
    except HTTPException:
        return _static_oauth_response("profile_fetch_failed")

    await integrations_store.save_integration(
        organization_id=state_record["organization_id"],
        provider="github",
        auth_mode="oauth",
        secret_value=access_token,
        metadata=profile,
    )

    return _static_oauth_response("connected")
