"""Acceptance checks for SkillBuilder's verified tenant-selection boundary."""

from __future__ import annotations

import asyncio
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ORCHESTRATOR_PATH = Path(
    os.environ.get(
        "SKILLBUILDER_ORCHESTRATOR_PATH",
        str(Path(__file__).resolve().parents[1]),
    )
)
sys.path.insert(0, str(ORCHESTRATOR_PATH))

import fuze_security  # noqa: E402
import skillbuilder_router  # noqa: E402
from auth import CurrentUser  # noqa: E402
from skillbuilder_store import SkillBuilderStore  # noqa: E402

_FIXTURE_CREDENTIAL = "synthetic-session-value"


def _client(user: CurrentUser) -> TestClient:
    app = FastAPI()
    app.include_router(skillbuilder_router.router)
    app.dependency_overrides[skillbuilder_router.get_current_user] = lambda: user
    return TestClient(app)


def _user_without_tenant() -> CurrentUser:
    return CurrentUser({"sub": "person-a"}, token=_FIXTURE_CREDENTIAL)


def _identity(tenant_id: str) -> fuze_security.Identity:
    return fuze_security.Identity({"userId": "person-a", "tenantId": tenant_id})


def _enable_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(skillbuilder_router, "_enabled", lambda: True)


def test_selected_tenant_person_create_uses_only_security_proof(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_feature(monkeypatch)
    user = _user_without_tenant()
    security_session = AsyncMock(return_value=_identity("tenant-selected"))
    workspaces = AsyncMock(return_value=["tenant-selected"])
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    monkeypatch.setattr(fuze_security, "get_session_workspaces", workspaces)

    document = "---\nname: Tenant selection acceptance\n---\n"
    created = {
        "id": "11111111-1111-4111-8111-111111111111",
        "tenant_id": "tenant-selected",
        "owner": {"type": "person", "id": "person-a"},
        "state": "draft",
        "revision": 1,
        "document": document,
        "created_by": "person-a",
        "updated_by": "person-a",
        "created_at": "2026-12-28T00:00:00+00:00",
        "updated_at": "2026-12-28T00:00:00+00:00",
    }
    create = AsyncMock(return_value=created)
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        headers={"X-Fuze-Tenant": "tenant-selected"},
        json={"document": document, "owner": {"type": "person"}},
    )

    assert response.status_code == 201
    assert response.json()["tenant_id"] == "tenant-selected"
    security_session.assert_awaited_once_with(
        user.token, tenant="tenant-selected", raise_on_service_error=True
    )
    workspaces.assert_not_awaited()
    create.assert_awaited_once_with(
        tenant_id="tenant-selected",
        owner_type="person",
        owner_id="person-a",
        user_id="person-a",
        document=document,
    )


@pytest.mark.parametrize("security_identity", [None, "tenant-other"])
def test_forged_or_unproved_selected_tenant_is_denied_without_create(
    monkeypatch: pytest.MonkeyPatch, security_identity: str | None
) -> None:
    _enable_feature(monkeypatch)
    user = _user_without_tenant()
    identity = _identity(security_identity) if security_identity else None
    security_session = AsyncMock(return_value=identity)
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    create = AsyncMock()
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        headers={"X-Fuze-Tenant": "tenant-selected"},
        json={"document": "---\nname: Must not persist\n---\n"},
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "A current organization tenant is required"
    security_session.assert_awaited_once_with(
        user.token, tenant="tenant-selected", raise_on_service_error=True
    )
    create.assert_not_awaited()


def test_security_service_unavailability_returns_503_without_create(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_feature(monkeypatch)
    user = _user_without_tenant()
    security_session = AsyncMock(
        side_effect=fuze_security.SecurityServiceUnavailable("service unavailable")
    )
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    create = AsyncMock()
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        headers={"X-Fuze-Tenant": "tenant-selected"},
        json={"document": "---\nname: Must not persist\n---\n"},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Tenant verification is unavailable"
    create.assert_not_awaited()


class _ManagerConnection:
    async def fetch(self, *_args: object) -> list[object]:
        return []


def _mock_manager_database(monkeypatch: pytest.MonkeyPatch) -> None:
    @asynccontextmanager
    async def connection():
        yield _ManagerConnection()

    monkeypatch.setattr(skillbuilder_router, "get_db_connection", connection)


def test_single_workspace_fallback_requires_security_proof_before_owned_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_feature(monkeypatch)
    _mock_manager_database(monkeypatch)
    user = _user_without_tenant()
    workspaces = AsyncMock(return_value=["tenant-sole"])
    security_session = AsyncMock(return_value=_identity("tenant-sole"))
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session_workspaces", workspaces)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    list_owned = AsyncMock(return_value=([], None))
    monkeypatch.setattr(SkillBuilderStore, "list_owned", list_owned)

    response = _client(user).get("/api/skillbuilder/skills?scope=owned")

    assert response.status_code == 200
    assert response.json() == {"items": [], "next_cursor": None}
    workspaces.assert_awaited_once_with(user.token, raise_on_service_error=True)
    security_session.assert_awaited_once_with(
        user.token, tenant="tenant-sole", raise_on_service_error=True
    )
    list_owned.assert_awaited_once_with(
        tenant_id="tenant-sole",
        owner_type="person",
        owner_id="person-a",
        limit=51,
        cursor=None,
    )


@pytest.mark.parametrize("workspaces_result", [None, [], ["tenant-a", "tenant-b"]])
def test_workspace_fallback_fails_closed_without_exactly_one_proved_workspace(
    monkeypatch: pytest.MonkeyPatch, workspaces_result: list[str] | None
) -> None:
    _enable_feature(monkeypatch)
    _mock_manager_database(monkeypatch)
    user = _user_without_tenant()
    workspaces = AsyncMock(return_value=workspaces_result)
    security_session = AsyncMock(return_value=_identity("tenant-a"))
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session_workspaces", workspaces)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    list_owned = AsyncMock(return_value=([], None))
    monkeypatch.setattr(SkillBuilderStore, "list_owned", list_owned)

    response = _client(user).get("/api/skillbuilder/skills?scope=owned")

    assert response.status_code == 403
    assert response.json()["detail"] == "A current organization tenant is required"
    workspaces.assert_awaited_once_with(user.token, raise_on_service_error=True)
    security_session.assert_not_awaited()
    list_owned.assert_not_awaited()


def test_existing_verified_tenant_cannot_be_overridden_by_selector(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_feature(monkeypatch)
    user = CurrentUser(
        {"sub": "person-a", "tenantId": "tenant-verified"},
        token=_FIXTURE_CREDENTIAL,
    )
    security_session = AsyncMock()
    monkeypatch.setattr(skillbuilder_router, "platform_security_enabled", lambda: True)
    monkeypatch.setattr(fuze_security, "get_session", security_session)
    document = "---\nname: Existing tenant acceptance\n---\n"
    created = {
        "id": "22222222-2222-4222-8222-222222222222",
        "tenant_id": "tenant-verified",
        "owner": {"type": "person", "id": "person-a"},
        "state": "draft",
        "revision": 1,
        "document": document,
        "created_by": "person-a",
        "updated_by": "person-a",
        "created_at": "2026-12-28T00:00:00+00:00",
        "updated_at": "2026-12-28T00:00:00+00:00",
    }
    create = AsyncMock(return_value=created)
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        headers={"X-Fuze-Tenant": "tenant-forged"},
        json={"document": document},
    )

    assert response.status_code == 201
    assert response.json()["tenant_id"] == "tenant-verified"
    security_session.assert_not_awaited()
    create.assert_awaited_once_with(
        tenant_id="tenant-verified",
        owner_type="person",
        owner_id="person-a",
        user_id="person-a",
        document=document,
    )


def test_security_session_adapter_sends_tenant_as_query_selector(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = AsyncMock(
        return_value={"identity": {"userId": "person-a", "tenantId": "tenant-a"}}
    )
    monkeypatch.setattr(fuze_security, "_request", request)

    identity = asyncio.run(
        fuze_security.get_session(_FIXTURE_CREDENTIAL, tenant="tenant-a")
    )

    assert identity is not None
    assert identity.tenantId == "tenant-a"
    request.assert_awaited_once_with(
        "GET",
        "/session",
        token=_FIXTURE_CREDENTIAL,
        params={"tenant": "tenant-a"},
        raise_on_service_error=False,
    )


def test_security_workspace_adapter_uses_authenticated_workspaces_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = AsyncMock(
        return_value={
            "workspaces": [{"id": "tenant-a"}, {"id": "tenant-b"}],
        }
    )
    monkeypatch.setattr(fuze_security, "_request", request)

    workspaces = asyncio.run(fuze_security.get_session_workspaces(_FIXTURE_CREDENTIAL))

    assert workspaces == ["tenant-a", "tenant-b"]
    request.assert_awaited_once_with(
        "GET",
        "/session/workspaces",
        token=_FIXTURE_CREDENTIAL,
        raise_on_service_error=False,
    )
