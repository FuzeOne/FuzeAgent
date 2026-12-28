from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi import Response as FastAPIResponse
from fastapi.testclient import TestClient

from services.orchestrator import skillbuilder_router as router_module
from services.orchestrator.auth import get_current_user
from services.orchestrator.skillbuilder_permissions import SkillAccess


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    app = FastAPI()
    app.include_router(router_module.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="user-1", tenant_id="org-1"
    )
    return TestClient(app)


def test_routes_are_closed_when_release_flag_is_off(monkeypatch):
    monkeypatch.delenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", raising=False)
    app = FastAPI()
    app.include_router(router_module.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="user-1", tenant_id="org-1"
    )
    response = TestClient(app).get("/api/skillbuilder/catalog/custom-fields")
    assert response.status_code == 503
    assert response.json() == {"error": "feature_disabled"}
    status = TestClient(app).get("/api/skillbuilder/status")
    assert status.status_code == 200
    assert status.json() == {
        "enabled": False,
        "flag": "fuzeagent.skill-builder.enabled",
    }


def test_status_reports_enabled_runtime_flag(client):
    response = client.get("/api/skillbuilder/status")
    assert response.status_code == 200
    assert response.json() == {
        "enabled": True,
        "flag": "fuzeagent.skill-builder.enabled",
    }


def test_catalog_contains_typed_field_definitions(client):
    response = client.get("/api/skillbuilder/catalog/custom-fields")
    assert response.status_code == 200
    assert {item["type"] for item in response.json()["items"]} == {
        "text",
        "number",
        "boolean",
        "date",
        "single_choice",
        "multi_choice",
        "link",
    }


def test_create_rejects_caller_owner_spoof(client):
    response = client.post(
        "/api/skillbuilder/skills",
        json={
            "document": "---\nname: Demo\n---\nInstruction\n",
            "owner": {"type": "person", "id": "somebody-else"},
        },
    )
    assert response.status_code == 403


def test_create_validates_markdown(client):
    response = client.post(
        "/api/skillbuilder/skills", json={"document": "not frontmatter"}
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_copy_uses_published_snapshot_and_records_source(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    source_id = "a147fe4b-7fad-413d-8af4-11985e99efab"
    created = {}
    access = SkillAccess(
        can_manage=False,
        can_read_published=True,
        can_read_draft=False,
        can_copy=True,
    )

    async def permit(skill_id, user, permission):
        assert str(skill_id) == source_id
        assert permission == "copy"
        return access

    async def versions(skill_id):
        return [{"version": 1}, {"version": 2}]

    async def get_version(skill_id, version):
        assert version == 1
        return {"version": 1, "document": "---\nname: Published\n---\nSnapshot"}

    async def create(**kwargs):
        created.update(kwargs)
        return {
            "id": "copied-id",
            "tenant_id": kwargs["tenant_id"],
            "owner": {"type": "person", "id": kwargs["owner_id"]},
            "state": "draft",
            "revision": 1,
            "document": kwargs["document"],
            "created_by": kwargs["user_id"],
            "updated_by": kwargs["user_id"],
            "created_at": "2026-12-28T00:00:00+00:00",
            "updated_at": "2026-12-28T00:00:00+00:00",
            "source": {"skill_id": source_id, "version": 1},
        }

    monkeypatch.setattr(router_module, "_require_permission", permit)
    monkeypatch.setattr(router_module.SkillBuilderStore, "versions", versions)
    monkeypatch.setattr(router_module.SkillBuilderStore, "get_version", get_version)
    monkeypatch.setattr(router_module.SkillBuilderStore, "create", create)
    user = SimpleNamespace(id="copying-user", tenant_id="tenant-2")
    result = await router_module.copy_skill(
        UUID(source_id), FastAPIResponse(), router_module.CopySkill(version=1), user
    )
    assert result["document"].endswith("Snapshot")
    assert result["source"] == {"skill_id": source_id, "version": 1}
    assert created["owner_id"] == "copying-user"
    assert created["tenant_id"] == "tenant-2"
    assert created["source_skill_id"] == UUID(source_id)
    assert created["source_version"] == 1


@pytest.mark.asyncio
async def test_copy_denies_use_only_permission(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")

    async def deny(*args):
        raise HTTPException(status_code=404, detail="Skill not found")

    monkeypatch.setattr(router_module, "_require_permission", deny)
    user = SimpleNamespace(id="use-user", tenant_id="tenant-2")
    with pytest.raises(HTTPException) as error:
        await router_module.copy_skill(
            UUID("a147fe4b-7fad-413d-8af4-11985e99efab"),
            FastAPIResponse(),
            router_module.CopySkill(),
            user,
        )
    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_shared_read_returns_published_snapshot_not_draft(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    source_id = UUID("a147fe4b-7fad-413d-8af4-11985e99efab")
    calls = []

    async def permit(skill_id, user, permission):
        calls.append(permission)
        if permission == "read_draft":
            raise HTTPException(status_code=404, detail="Skill not found")
        return SkillAccess(can_read_published=True, can_copy=True)

    async def get_by_id(skill_id):
        return {
            "id": str(skill_id),
            "tenant_id": "owner-tenant",
            "owner": {"type": "person", "id": "source-owner"},
            "state": "draft",
            "revision": 9,
            "document": "---\nname: Private draft\n---\nSecret",
            "created_by": "source-owner",
            "updated_by": "source-owner",
            "created_at": "2026-12-28T00:00:00+00:00",
            "updated_at": "2026-12-28T00:00:00+00:00",
            "latest_version": 2,
            "source": None,
        }

    async def versions(skill_id):
        return [
            {
                "version": 2,
                "document": "---\nname: Published\n---\nVisible",
                "published_by": "publisher",
            }
        ]

    monkeypatch.setattr(router_module, "_require_permission", permit)
    monkeypatch.setattr(router_module.SkillBuilderStore, "get_by_id", get_by_id)
    monkeypatch.setattr(router_module.SkillBuilderStore, "versions", versions)
    user = SimpleNamespace(id="viewer", tenant_id="other-tenant")
    result = await router_module.get_skill(source_id, FastAPIResponse(), user)
    assert calls == ["read_draft", "read_published"]
    assert result["document"].endswith("Visible")
    assert "Secret" not in result["document"]
    assert result["revision"] == 2
    assert result["is_owner"] is False


@pytest.mark.asyncio
async def test_cross_tenant_organization_manager_create_uses_owner_tenant(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    owner_id = "owner-org"
    stored = {}

    class Connection:
        async def fetchval(self, query, owner):
            assert "organizations" in query
            assert owner == owner_id
            return owner_id

    @asynccontextmanager
    async def database():
        yield Connection()

    async def grant(conn, user, *, owner_type, owner_id):
        assert user.id == "manager-from-other-tenant"
        assert owner_type == "organization"
        assert owner_id == "owner-org"

    async def create(**kwargs):
        stored.update(kwargs)
        return {
            "id": "skill-id",
            "tenant_id": kwargs["tenant_id"],
            "owner": {"type": kwargs["owner_type"], "id": kwargs["owner_id"]},
            "state": "draft",
            "revision": 1,
            "document": kwargs["document"],
            "created_by": kwargs["user_id"],
            "updated_by": kwargs["user_id"],
            "created_at": "2026-12-28T00:00:00+00:00",
            "updated_at": "2026-12-28T00:00:00+00:00",
            "source": None,
        }

    monkeypatch.setattr(router_module, "get_db_connection", database)
    monkeypatch.setattr(router_module, "require_owner_manager", grant)
    monkeypatch.setattr(router_module.SkillBuilderStore, "create", create)
    user = SimpleNamespace(
        id="manager-from-other-tenant",
        tenant_id="manager-tenant",
        claims={},
        is_service=False,
    )
    result = await router_module.create_skill(
        router_module.CreateSkill(
            document="---\nname: Managed\n---\nInstruction",
            owner={"type": "organization", "id": owner_id},
        ),
        FastAPIResponse(),
        user,
    )
    assert stored["tenant_id"] == owner_id
    assert stored["owner_id"] == owner_id
    assert result["is_owner"] is False
    assert result["can_manage"] is True


@pytest.mark.asyncio
async def test_cross_tenant_manager_edit_uses_stored_skill_tenant(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    user = SimpleNamespace(id="manager", tenant_id="manager-tenant")
    access = SkillAccess(
        can_manage=True, can_read_draft=True, can_edit=True, can_publish=True
    )
    calls = {}
    skill_id = UUID("a147fe4b-7fad-413d-8af4-11985e99efab")

    async def permit(skill, caller, permission):
        return access

    async def get_by_id(skill):
        return {
            "id": str(skill),
            "tenant_id": "owner-tenant",
            "owner": {"type": "organization", "id": "owner-tenant"},
            "state": "draft",
            "revision": 1,
            "document": "---\nname: Managed\n---\nOld",
            "created_by": "owner",
            "updated_by": "owner",
            "created_at": "2026-12-28T00:00:00+00:00",
            "updated_at": "2026-12-28T00:00:00+00:00",
            "source": None,
        }

    async def save(skill, tenant_id, user_id, document, expected_revision):
        calls.update(tenant_id=tenant_id, user_id=user_id)
        return {
            "id": str(skill),
            "tenant_id": tenant_id,
            "owner": {"type": "organization", "id": tenant_id},
            "state": "draft",
            "revision": 2,
            "document": document,
            "created_by": "owner",
            "updated_by": user_id,
            "created_at": "2026-12-28T00:00:00+00:00",
            "updated_at": "2026-12-28T00:00:01+00:00",
            "source": None,
        }

    monkeypatch.setattr(router_module, "_require_permission", permit)
    monkeypatch.setattr(router_module.SkillBuilderStore, "get_by_id", get_by_id)
    monkeypatch.setattr(router_module.SkillBuilderStore, "save_draft", save)
    result = await router_module.save_draft(
        skill_id,
        router_module.DraftWrite(
            document="---\nname: Managed\n---\nUpdated", expected_revision=1
        ),
        FastAPIResponse(),
        user,
    )
    assert calls == {"tenant_id": "owner-tenant", "user_id": "manager"}
    assert result["revision"] == 2


@pytest.mark.asyncio
async def test_cross_tenant_manager_list_uses_owner_scope(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    captured = []

    class Connection:
        async def fetch(self, query, manager_id):
            assert manager_id == "manager"
            return [{"owner_type": "organization", "owner_id": "owner-org"}]

    @asynccontextmanager
    async def database():
        yield Connection()

    async def list_owned(**kwargs):
        captured.append(kwargs)
        if kwargs["owner_type"] != "organization":
            return [], None
        return (
            [
                {
                    "id": "skill-1",
                    "tenant_id": "owner-org",
                    "owner": {"type": "organization", "id": "owner-org"},
                    "state": "draft",
                    "revision": 1,
                    "document": "---\nname: Managed\n---\nPrivate draft",
                    "created_by": "owner",
                    "updated_by": "owner",
                    "created_at": "2026-12-28T00:00:00+00:00",
                    "updated_at": "2026-12-28T00:00:00+00:00",
                    "source": None,
                    "latest_version": None,
                }
            ],
            None,
        )

    monkeypatch.setattr(router_module, "get_db_connection", database)
    monkeypatch.setattr(router_module.SkillBuilderStore, "list_owned", list_owned)
    user = SimpleNamespace(
        id="manager",
        tenant_id="manager-tenant",
        claims={},
        is_service=False,
    )
    result = await router_module.list_skills(FastAPIResponse(), limit=50, user=user)

    assert len(result["items"]) == 1
    assert result["items"][0]["is_owner"] is False
    assert result["items"][0]["can_manage"] is True
    org_scope = next(item for item in captured if item["owner_type"] == "organization")
    assert org_scope["tenant_id"] is None
    assert org_scope["owner_id"] == "owner-org"


@pytest.mark.asyncio
async def test_database_unavailable_fails_closed(monkeypatch):
    from services.orchestrator import skillbuilder_store

    async def unavailable():
        raise ConnectionError("offline")
        yield

    monkeypatch.setattr(skillbuilder_store, "get_db_connection", unavailable)
    with pytest.raises(HTTPException) as error:
        await skillbuilder_store.SkillBuilderStore.create(
            tenant_id="org-1",
            owner_type="person",
            owner_id="user-1",
            user_id="user-1",
            document="---\nname: Demo\n---\nInstruction\n",
        )
    assert error.value.status_code == 503
