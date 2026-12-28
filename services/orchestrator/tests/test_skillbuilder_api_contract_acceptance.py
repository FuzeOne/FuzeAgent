"""HTTP contract acceptance checks for SkillBuilder routes and feature gating."""

from __future__ import annotations

import sys
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app_builds.flags import set_provider  # noqa: E402
from auth import CurrentUser  # noqa: E402
import skillbuilder_router  # noqa: E402
from skillbuilder_permissions import SkillAccess  # noqa: E402
from skillbuilder_store import SkillBuilderStore  # noqa: E402
import skillbuilder_store  # noqa: E402

FLAG_ENV = "FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED"


def _client(user: CurrentUser | None = None) -> TestClient:
    app = FastAPI()
    app.include_router(skillbuilder_router.router)
    if user is not None:
        app.dependency_overrides[skillbuilder_router.get_current_user] = lambda: user
    return TestClient(app)


def test_feature_flag_defaults_off_and_returns_contract_503(monkeypatch):
    monkeypatch.delenv(FLAG_ENV, raising=False)
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})

    response = _client(user).get("/api/skillbuilder/catalog/custom-fields")
    status = _client(user).get("/api/skillbuilder/status")

    assert response.status_code == 503
    assert response.json() == {"error": "feature_disabled"}
    assert status.status_code == 200
    assert status.json() == {
        "enabled": False,
        "flag": "fuzeagent.skill-builder.enabled",
    }


def test_feature_flag_env_enables_seeded_typed_field_catalog(monkeypatch):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})

    response = _client(user).get("/api/skillbuilder/catalog/custom-fields")
    status = _client(user).get("/api/skillbuilder/status")

    assert response.status_code == 200
    assert status.status_code == 200
    assert status.json() == {"enabled": True, "flag": "fuzeagent.skill-builder.enabled"}
    fields = response.json()["items"]
    assert {field["type"] for field in fields} == {
        "text",
        "number",
        "boolean",
        "date",
        "single_choice",
        "multi_choice",
        "link",
    }
    choice = next(field for field in fields if field["type"] == "single_choice")
    assert all({"id", "label"} <= option.keys() for option in choice["options"])


def test_create_binds_person_owner_to_authenticated_identity_and_copies_catalog_field(
    monkeypatch,
):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})
    expected = {
        "id": "11111111-1111-4111-8111-111111111111",
        "tenant_id": "tenant-a",
        "owner": {"type": "person", "id": "person-a"},
        "state": "draft",
        "revision": 1,
        "document": "---\nname: Copied catalog field\ncustom_fields:\n- id: platform\n  name: Platform\n  type: single_choice\n  required: false\n  options:\n  - id: web\n    label: Web\n  - id: mobile\n    label: Mobile\n  value: web\n---\n",
        "created_by": "person-a",
        "updated_by": "person-a",
        "created_at": "2026-12-28T00:00:00+00:00",
        "updated_at": "2026-12-28T00:00:00+00:00",
    }
    create = AsyncMock(return_value=expected)
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        json={"document": expected["document"], "owner": {"type": "person"}},
    )

    assert response.status_code == 201
    assert response.json()["owner"] == {"type": "person", "id": "person-a"}
    assert response.json()["fields"]["custom_fields"][0]["value"] == "web"
    assert response.headers["etag"] == '"1"'
    create.assert_awaited_once_with(
        tenant_id="tenant-a",
        owner_type="person",
        owner_id="person-a",
        user_id="person-a",
        document=expected["document"],
    )


def test_create_rejects_client_selected_person_owner_and_invalid_link(monkeypatch):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})
    client = _client(user)

    spoofed = client.post(
        "/api/skillbuilder/skills",
        json={
            "document": "---\nname: Valid\n---\n",
            "owner": {"type": "person", "id": "person-b"},
        },
    )
    invalid_link = client.post(
        "/api/skillbuilder/skills",
        json={
            "document": "---\nname: Invalid link\ncustom_fields:\n- id: link\n  name: Link\n  type: link\n  value: javascript:alert(1)\n---\n"
        },
    )

    assert spoofed.status_code == 403
    assert invalid_link.status_code == 422


def test_create_returns_503_when_persistent_storage_is_unavailable(monkeypatch):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})

    @asynccontextmanager
    async def unavailable_connection():
        raise OSError("database unavailable")
        yield  # pragma: no cover

    monkeypatch.setattr(skillbuilder_store, "get_db_connection", unavailable_connection)

    response = _client(user).post(
        "/api/skillbuilder/skills",
        json={"document": "---\nname: Durable skill\n---\n"},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "SkillBuilder storage unavailable"


@pytest.mark.parametrize(
    ("payload", "selected_version"), [(None, 2), ({"version": 1}, 1)]
)
def test_copy_creates_independent_draft_from_requested_or_latest_snapshot(
    monkeypatch, payload, selected_version
):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})
    source_id = UUID("22222222-2222-4222-8222-222222222222")
    source_document = (
        f"---\nname: Source v{selected_version}\n---\nSnapshot {selected_version}\n"
    )
    monkeypatch.setattr(
        skillbuilder_router,
        "_require_permission",
        AsyncMock(return_value=SkillAccess(can_read_published=True, can_copy=True)),
    )
    monkeypatch.setattr(
        SkillBuilderStore,
        "versions",
        AsyncMock(return_value=[{"version": 1}, {"version": 2}]),
    )
    monkeypatch.setattr(
        SkillBuilderStore,
        "get_version",
        AsyncMock(
            return_value={"version": selected_version, "document": source_document}
        ),
    )
    copied = {
        "id": "33333333-3333-4333-8333-333333333333",
        "tenant_id": "tenant-a",
        "owner": {"type": "person", "id": "person-a"},
        "state": "draft",
        "revision": 1,
        "document": source_document,
        "source": {"skill_id": str(source_id), "version": selected_version},
        "created_by": "person-a",
        "updated_by": "person-a",
        "created_at": "2026-12-28T00:00:00+00:00",
        "updated_at": "2026-12-28T00:00:00+00:00",
    }
    create = AsyncMock(return_value=copied)
    monkeypatch.setattr(SkillBuilderStore, "create", create)

    request = _client(user)
    response = (
        request.post(f"/api/skillbuilder/skills/{source_id}/copy")
        if payload is None
        else request.post(f"/api/skillbuilder/skills/{source_id}/copy", json=payload)
    )

    assert response.status_code == 201
    assert response.json()["state"] == "draft"
    assert response.json()["latest_version"] is None
    assert response.json()["owner"] == {"type": "person", "id": "person-a"}
    assert response.json()["source"] == {
        "skill_id": str(source_id),
        "version": selected_version,
    }
    create.assert_awaited_once_with(
        tenant_id="tenant-a",
        owner_type="person",
        owner_id="person-a",
        user_id="person-a",
        document=source_document,
        source_skill_id=source_id,
        source_version=selected_version,
    )


def test_copy_without_published_snapshot_returns_conflict(monkeypatch):
    monkeypatch.setenv(FLAG_ENV, "true")
    set_provider(None)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})
    source_id = UUID("22222222-2222-4222-8222-222222222222")
    monkeypatch.setattr(
        skillbuilder_router,
        "_require_permission",
        AsyncMock(return_value=SkillAccess(can_read_published=True, can_copy=True)),
    )
    monkeypatch.setattr(SkillBuilderStore, "versions", AsyncMock(return_value=[]))

    response = _client(user).post(f"/api/skillbuilder/skills/{source_id}/copy")

    assert response.status_code == 409
    assert response.json()["detail"] == "Skill has no published version to copy"
