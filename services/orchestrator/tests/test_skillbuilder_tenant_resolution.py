"""SkillBuilder-only tenant resolution through FuzeFront Security membership proof."""

import httpx
import pytest
from fastapi import HTTPException
from starlette.requests import Request

from services.orchestrator import fuze_security
from services.orchestrator import skillbuilder_router as router_module
from services.orchestrator.auth import CurrentUser
from services.orchestrator.fuze_security import Identity

_FIXTURE_CREDENTIAL = "synthetic-session-value"


def _request(tenant: str | None = None) -> Request:
    headers = []
    if tenant is not None:
        headers.append((b"x-fuze-tenant", tenant.encode()))
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/skillbuilder/skills",
            "headers": headers,
        }
    )


def _user(tenant_id: str | None = None) -> CurrentUser:
    claims = {"sub": "user-1"}
    if tenant_id is not None:
        claims["tenantId"] = tenant_id
    return CurrentUser(claims, token=_FIXTURE_CREDENTIAL)


def _identity(tenant_id: str | None, user_id: str = "user-1") -> Identity:
    data = {"userId": user_id, "roles": [], "authMode": "federated-jwks"}
    if tenant_id is not None:
        data["tenantId"] = tenant_id
    return Identity(data)


@pytest.mark.asyncio
async def test_existing_verified_tenant_is_preserved_without_security_lookup(
    monkeypatch,
):
    user = _user("verified-org")
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def unexpected(*_args, **_kwargs):
        raise AssertionError("existing verified tenant must be kept")

    monkeypatch.setattr(router_module.fuze_security, "get_session", unexpected)
    monkeypatch.setattr(
        router_module.fuze_security, "get_session_workspaces", unexpected
    )

    resolved = await router_module.get_skillbuilder_current_user(
        _request("untrusted-other-org"), user
    )

    assert resolved is user
    assert resolved.tenant_id == "verified-org"


@pytest.mark.asyncio
async def test_selector_is_revalidated_and_only_security_identity_is_used(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)
    calls = []

    async def get_session(token, *, tenant=None, raise_on_service_error=False):
        calls.append((token, tenant))
        return _identity("untrusted-selector")

    async def unexpected(*_args, **_kwargs):
        raise AssertionError("selected tenant should not enumerate workspaces")

    monkeypatch.setattr(router_module.fuze_security, "get_session", get_session)
    monkeypatch.setattr(
        router_module.fuze_security, "get_session_workspaces", unexpected
    )

    resolved = await router_module.get_skillbuilder_current_user(
        _request("untrusted-selector"), user
    )

    assert calls == [(_FIXTURE_CREDENTIAL, "untrusted-selector")]
    assert resolved.tenant_id == "untrusted-selector"


@pytest.mark.asyncio
async def test_single_active_workspace_fallback_requires_security_proof(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)
    calls = []

    async def get_workspaces(token, *, raise_on_service_error=False):
        assert token == _FIXTURE_CREDENTIAL
        return ["only-active-org"]

    async def get_session(token, *, tenant=None, raise_on_service_error=False):
        calls.append((token, tenant))
        return _identity("only-active-org")

    monkeypatch.setattr(
        router_module.fuze_security, "get_session_workspaces", get_workspaces
    )
    monkeypatch.setattr(router_module.fuze_security, "get_session", get_session)

    resolved = await router_module.get_skillbuilder_current_user(_request(), user)

    assert calls == [(_FIXTURE_CREDENTIAL, "only-active-org")]
    assert resolved.tenant_id == "only-active-org"


@pytest.mark.asyncio
@pytest.mark.parametrize("workspaces", [[], ["org-one", "org-two"]])
async def test_zero_or_multiple_workspaces_remain_tenantless(monkeypatch, workspaces):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def get_workspaces(_token, *, raise_on_service_error=False):
        return workspaces

    async def unexpected(*_args, **_kwargs):
        raise AssertionError("ambiguous workspace selection must not be resolved")

    monkeypatch.setattr(
        router_module.fuze_security, "get_session_workspaces", get_workspaces
    )
    monkeypatch.setattr(router_module.fuze_security, "get_session", unexpected)

    resolved = await router_module.get_skillbuilder_current_user(_request(), user)

    assert resolved.tenant_id is None
    with pytest.raises(HTTPException) as exc_info:
        router_module._tenant(resolved)
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_failed_security_membership_proof_remains_denied(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def rejected_proof(_token, *, tenant=None, raise_on_service_error=False):
        assert tenant == "revoked-org"

    monkeypatch.setattr(router_module.fuze_security, "get_session", rejected_proof)

    resolved = await router_module.get_skillbuilder_current_user(
        _request("revoked-org"), user
    )

    assert resolved.tenant_id is None
    with pytest.raises(HTTPException) as exc_info:
        router_module._tenant(resolved)
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_mismatched_security_identity_is_not_used(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def mismatched_proof(_token, *, tenant=None, raise_on_service_error=False):
        assert tenant == "selected-org"
        return _identity("different-org")

    monkeypatch.setattr(router_module.fuze_security, "get_session", mismatched_proof)

    resolved = await router_module.get_skillbuilder_current_user(
        _request("selected-org"), user
    )

    assert resolved.tenant_id is None
    with pytest.raises(HTTPException) as exc_info:
        router_module._tenant(resolved)
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_mismatched_security_subject_is_not_used(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def mismatched_proof(_token, *, tenant=None, raise_on_service_error=False):
        assert tenant == "selected-org"
        return _identity("selected-org", user_id="different-user")

    monkeypatch.setattr(router_module.fuze_security, "get_session", mismatched_proof)

    resolved = await router_module.get_skillbuilder_current_user(
        _request("selected-org"), user
    )

    assert resolved.tenant_id is None
    with pytest.raises(HTTPException) as exc_info:
        router_module._tenant(resolved)
    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_security_service_failure_returns_503(monkeypatch):
    user = _user()
    monkeypatch.setattr(router_module, "platform_security_enabled", lambda: True)

    async def unavailable(_token, *, raise_on_service_error=False):
        assert raise_on_service_error is True
        raise fuze_security.SecurityServiceUnavailable

    monkeypatch.setattr(
        router_module.fuze_security, "get_session_workspaces", unavailable
    )

    with pytest.raises(HTTPException) as exc_info:
        await router_module.get_skillbuilder_current_user(_request(), user)

    assert exc_info.value.status_code == 503


@pytest.mark.asyncio
async def test_security_session_forwards_tenant_selector_for_membership_proof(
    monkeypatch,
):
    monkeypatch.setenv(
        "FUZEFRONT_SECURITY_BASE_URL", "http://security.example.test/api"
    )
    observed = {}

    async def handler(request):
        observed["path"] = request.url.path
        observed["tenant"] = request.url.params.get("tenant")
        observed["authorization"] = request.headers.get("Authorization")
        return httpx.Response(
            200,
            json={
                "identity": {
                    "userId": "user-1",
                    "tenantId": "verified-org",
                    "roles": [],
                }
            },
        )

    monkeypatch.setattr(
        fuze_security,
        "client_factory",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )

    identity = await fuze_security.get_session(
        _FIXTURE_CREDENTIAL, tenant="untrusted-selector"
    )

    assert observed == {
        "path": "/api/v1/security/session",
        "tenant": "untrusted-selector",
        "authorization": f"Bearer {_FIXTURE_CREDENTIAL}",
    }
    assert identity is not None
    assert identity.tenantId == "verified-org"


@pytest.mark.asyncio
async def test_security_workspaces_returns_only_workspace_ids(monkeypatch):
    monkeypatch.setenv(
        "FUZEFRONT_SECURITY_BASE_URL", "http://security.example.test/api"
    )

    async def handler(_request):
        return httpx.Response(
            200,
            json={
                "workspaces": [
                    {"id": "org-one", "name": "Personal", "type": "personal"}
                ]
            },
        )

    monkeypatch.setattr(
        fuze_security,
        "client_factory",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )

    assert await fuze_security.get_session_workspaces(_FIXTURE_CREDENTIAL) == [
        "org-one"
    ]
