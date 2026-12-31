"""Route-level lifecycle acceptance with persistent-double and PostgreSQL coverage.

The double keeps the lifecycle route test fast; the marked integration test uses
an explicitly configured isolated PostgreSQL database for durability and auth.
"""

from __future__ import annotations

import asyncio
import io
import os
import sys
from contextlib import asynccontextmanager, redirect_stdout
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID, uuid4

import asyncpg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import skillbuilder_migrate  # noqa: E402
import skillbuilder_permissions  # noqa: E402
import skillbuilder_router  # noqa: E402
import skillbuilder_store  # noqa: E402
from app_builds.flags import set_provider  # noqa: E402
from auth import CurrentUser  # noqa: E402
from skillbuilder_permissions import resolve_skill_access  # noqa: E402


class PersistentDatabaseDouble:
    """State survives independent connection contexts like a durable database."""

    def __init__(self) -> None:
        self.skills: dict[UUID, dict[str, Any]] = {}
        self.versions: dict[UUID, dict[int, dict[str, Any]]] = {}
        self.events: dict[UUID, list[dict[str, Any]]] = {}
        self.opened_connections = 0

    @asynccontextmanager
    async def connect(self):
        self.opened_connections += 1
        yield PersistentConnection(self)


class PersistentConnection:
    def __init__(self, database: PersistentDatabaseDouble) -> None:
        self.database = database

    @asynccontextmanager
    async def transaction(self):
        yield

    async def fetchrow(self, sql: str, *args: Any):
        query = " ".join(sql.split())
        if query.startswith("INSERT INTO skillbuilder_skills"):
            (
                skill_id,
                tenant_id,
                owner_type,
                owner_id,
                document,
                user_id,
                source_skill_id,
                source_version,
                now,
            ) = args
            row = {
                "id": skill_id,
                "tenant_id": tenant_id,
                "owner_type": owner_type,
                "owner_id": owner_id,
                "state": "draft",
                "draft_document": document,
                "draft_revision": 1,
                "created_by": user_id,
                "updated_by": user_id,
                "source_skill_id": source_skill_id,
                "source_version": source_version,
                "created_at": now,
                "updated_at": now,
                "deleted_at": None,
            }
            self.database.skills[skill_id] = row
            return dict(row)

        if query.startswith("SELECT * FROM skillbuilder_skills"):
            skill_id = args[0]
            row = self.database.skills.get(skill_id)
            if not row:
                return None
            if len(args) > 1 and row["tenant_id"] != args[1]:
                return None
            if "state <> 'deleted'" in query and row["state"] == "deleted":
                return None
            return dict(row)

        if query.startswith(
            "SELECT id, owner_type, owner_id, state FROM skillbuilder_skills"
        ):
            row = self.database.skills.get(UUID(args[0]))
            if not row or row["state"] == "deleted":
                return None
            return {key: row[key] for key in ("id", "owner_type", "owner_id", "state")}

        if query.startswith(
            "SELECT version, document, note, published_by, restored_from, created_at"
        ):
            skill_id, version = args
            item = self.database.versions.get(skill_id, {}).get(version)
            return dict(item) if item else None

        if query.startswith("SELECT document FROM skillbuilder_skill_versions"):
            skill_id, version = args
            item = self.database.versions.get(skill_id, {}).get(version)
            return {"document": item["document"]} if item else None

        if query.startswith("UPDATE skillbuilder_skills"):
            skill_id = args[0]
            row = self.database.skills[skill_id]
            if "draft_document=$2" in query and "state='draft'" in query:
                document, user_id = args[1:]
                row.update(draft_document=document, updated_by=user_id)
            elif "state='published'" in query:
                user_id = args[1]
                row.update(state="published", updated_by=user_id)
            elif "draft_document=$2,state=$3" in query:
                document, state, user_id = args[1:]
                row.update(draft_document=document, state=state, updated_by=user_id)
            else:
                state, user_id = args[1:]
                row.update(state=state, updated_by=user_id)
                if state == "deleted":
                    row["deleted_at"] = datetime.now(timezone.utc)
            row["draft_revision"] += 1
            row["updated_at"] = datetime.now(timezone.utc)
            return dict(row)

        raise AssertionError(f"unexpected fetchrow SQL: {query}")

    async def fetchval(self, sql: str, *args: Any):
        query = " ".join(sql.split())
        skill_id = args[0]
        versions = self.database.versions.get(skill_id, {})
        if "MAX(version)" in query and "COALESCE" not in query:
            return max(versions) if versions else None
        if "COALESCE(MAX(version),0)+1" in query:
            return max(versions, default=0) + 1
        if query.startswith("SELECT COUNT(*)"):
            return len(versions)
        raise AssertionError(f"unexpected fetchval SQL: {query}")

    async def fetch(self, sql: str, *args: Any):
        query = " ".join(sql.split())
        if query.startswith(
            "SELECT version, document, note, published_by, restored_from, created_at"
        ):
            skill_id = args[0]
            return [
                dict(value)
                for _, value in sorted(self.database.versions.get(skill_id, {}).items())
            ]
        if query.startswith(
            "SELECT event_type, actor_id, note, source_version, created_at"
        ):
            return [dict(event) for event in self.database.events.get(args[0], [])]
        if query.startswith("SELECT permission, can_publish FROM skill_shares"):
            return []
        raise AssertionError(f"unexpected fetch SQL: {query}")

    async def execute(self, sql: str, *args: Any):
        query = " ".join(sql.split())
        if query.startswith("INSERT INTO skillbuilder_skill_versions"):
            if len(args) == 5:
                skill_id, version, document, note, user_id = args
                restored_from = None
            else:
                skill_id, version, document, note, user_id, restored_from = args
            self.database.versions.setdefault(skill_id, {})[int(version)] = {
                "version": int(version),
                "document": document,
                "note": note,
                "published_by": user_id,
                "restored_from": restored_from,
                "created_at": datetime.now(timezone.utc),
            }
            return "INSERT 0 1"
        if query.startswith("INSERT INTO skillbuilder_events"):
            if len(args) == 2:
                skill_id, actor_id = args
                event_type = "draft_saved"
                extra = []
            else:
                skill_id, event_type, actor_id, *extra = args
            note = None
            source_version = None
            if len(extra) == 1:
                source_version = extra[0]
            elif len(extra) == 2:
                if "source_version,note" in query:
                    source_version, note = extra
                else:
                    note, source_version = extra
            elif len(extra) == 3:
                source_version, note = extra[0], extra[2]
            self.database.events.setdefault(skill_id, []).append(
                {
                    "event_type": event_type,
                    "actor_id": actor_id,
                    "note": note,
                    "source_version": source_version,
                    "created_at": datetime.now(timezone.utc),
                }
            )
            return "INSERT 0 1"
        if query.startswith("UPDATE skill_shares"):
            return "UPDATE 0"
        raise AssertionError(f"unexpected execute SQL: {query}")


@pytest.fixture
def lifecycle_client(monkeypatch):
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    set_provider(None)
    database = PersistentDatabaseDouble()
    monkeypatch.setattr(skillbuilder_store, "get_db_connection", database.connect)
    user = CurrentUser({"sub": "person-a", "tenantId": "tenant-a"})
    app = FastAPI()
    app.include_router(skillbuilder_router.router)
    app.dependency_overrides[skillbuilder_router.get_current_user] = lambda: user

    async def person_owner_access(skill_id, caller, permission):
        return resolve_skill_access(
            caller,
            owner_type="person",
            owner_id=caller.id,
            shares=[],
        )

    monkeypatch.setattr(skillbuilder_router, "_require_permission", person_owner_access)
    return TestClient(app), database


def test_durable_reload_revision_versions_restore_archive_and_delete(lifecycle_client):
    client, database = lifecycle_client
    first_document = "---\nname: Lifecycle\nunknown: keep-me\n---\nFirst body\n"

    created = client.post("/api/skillbuilder/skills", json={"document": first_document})
    assert created.status_code == 201, created.text
    skill_id = created.json()["id"]
    assert created.json()["revision"] == 1

    # Each HTTP request gets a fresh DB connection context; persisted state remains.
    reloaded = client.get(f"/api/skillbuilder/skills/{skill_id}")
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.json()["document"] == first_document
    assert database.opened_connections >= 2

    second_document = "---\nname: Lifecycle\nunknown: keep-me\n---\nSecond body\n"
    saved = client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={"document": second_document, "expected_revision": 1},
    )
    assert saved.status_code == 200
    assert saved.json()["revision"] == 2

    stale = client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={"document": first_document, "expected_revision": 1},
    )
    assert stale.status_code == 409
    assert stale.json()["detail"] == {
        "error": "revision_conflict",
        "current_revision": 2,
    }
    assert stale.headers["etag"] == '"2"'

    published_v1 = client.post(
        f"/api/skillbuilder/skills/{skill_id}/publish",
        json={"expected_revision": 2, "note": "Initial publication"},
    )
    assert published_v1.status_code == 200
    assert published_v1.json()["latest_version"] == 1

    third_document = "---\nname: Lifecycle\nunknown: keep-me\n---\nThird body\n"
    saved_again = client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={"document": third_document, "expected_revision": 3},
    )
    published_v2 = client.post(
        f"/api/skillbuilder/skills/{skill_id}/publish",
        json={
            "expected_revision": saved_again.json()["revision"],
            "note": "Second publication",
        },
    )
    assert published_v2.json()["latest_version"] == 2

    old_version = client.get(f"/api/skillbuilder/skills/{skill_id}/versions/1")
    assert old_version.status_code == 200
    assert old_version.json()["document"] == second_document

    missing_note = client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 1,
            "note": "",
            "mode": "draft",
            "expected_revision": published_v2.json()["revision"],
        },
    )
    assert missing_note.status_code == 422

    restored_draft = client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 1,
            "note": "Bring back the first version",
            "mode": "draft",
            "expected_revision": published_v2.json()["revision"],
        },
    )
    assert restored_draft.status_code == 200
    assert restored_draft.json()["state"] == "draft"
    assert restored_draft.json()["document"] == second_document
    restore_events = client.get(f"/api/skillbuilder/skills/{skill_id}/events")
    draft_restore_event = next(
        event
        for event in restore_events.json()["items"]
        if event["event_type"] == "restored_to_draft"
    )
    assert draft_restore_event["note"] == "Bring back the first version"
    assert draft_restore_event["source_version"] == 1

    restored_published = client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 2,
            "note": "Restore and publish v2",
            "mode": "publish",
            "expected_revision": restored_draft.json()["revision"],
        },
    )
    assert restored_published.status_code == 200
    assert restored_published.json()["state"] == "published"
    assert restored_published.json()["latest_version"] == 3
    assert database.versions[UUID(skill_id)][3]["note"] == "Restore and publish v2"
    assert database.versions[UUID(skill_id)][3]["restored_from"] == 2
    publish_restore_event = next(
        event
        for event in client.get(f"/api/skillbuilder/skills/{skill_id}/events").json()[
            "items"
        ]
        if event["event_type"] == "restored_and_published"
    )
    assert publish_restore_event["note"] == "Restore and publish v2"

    archived = client.post(
        f"/api/skillbuilder/skills/{skill_id}/archive",
        json={"expected_revision": restored_published.json()["revision"]},
    )
    assert archived.json()["state"] == "archived"
    unarchived = client.post(
        f"/api/skillbuilder/skills/{skill_id}/unarchive",
        json={"expected_revision": archived.json()["revision"]},
    )
    assert unarchived.json()["state"] == "published"

    deleted = client.post(
        f"/api/skillbuilder/skills/{skill_id}/delete",
        json={"expected_revision": unarchived.json()["revision"]},
    )
    assert deleted.status_code == 204, deleted.text
    assert client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    assert (
        client.post(
            f"/api/skillbuilder/skills/{skill_id}/unarchive",
            json={"expected_revision": unarchived.json()["revision"]},
        ).status_code
        == 404
    )


@pytest.mark.database
def test_skillbuilder_migration_cli_status_apply_idempotency_and_checksums(monkeypatch):
    """Exercise the release CLI against an isolated PostgreSQL database."""
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        pytest.skip("DATABASE_URL is not configured for the PostgreSQL acceptance gate")

    base = urlsplit(database_url)
    admin_url = urlunsplit(base._replace(path="/postgres"))
    migration_db = f"skillbuilder_migration_{uuid4().hex}"
    migration_url = urlunsplit(base._replace(path=f"/{migration_db}"))

    async def create_database() -> None:
        admin = await asyncpg.connect(admin_url, timeout=1.0)
        try:
            await admin.execute(f'CREATE DATABASE "{migration_db}"')
        finally:
            await admin.close()

    async def drop_database() -> None:
        admin = await asyncpg.connect(admin_url, timeout=1.0)
        try:
            await admin.execute(f'DROP DATABASE "{migration_db}" WITH (FORCE)')
        finally:
            await admin.close()

    def run_cli(command: str) -> str:
        output = io.StringIO()
        with monkeypatch.context() as patch:
            patch.setattr(skillbuilder_migrate, "DATABASE_URL", migration_url)
            patch.setattr(sys, "argv", ["skillbuilder_migrate.py", command])
            with redirect_stdout(output):
                assert skillbuilder_migrate.main() == 0
        return output.getvalue().strip()

    asyncio.run(create_database())
    try:
        initial_status = run_cli("status")
        assert "Pending: 010, 011, 012" in initial_status
        applied = run_cli("migrate")
        assert "Applied SkillBuilder migrations: 010, 011, 012" in applied
        final_status = run_cli("status")
        assert "Applied: 010, 011, 012" in final_status
        assert "Pending: none" in final_status
        repeated = run_cli("migrate")
        assert "Applied SkillBuilder migrations: none" in repeated

        async def verify_checksums_and_drift() -> None:
            conn = await asyncpg.connect(migration_url, timeout=1.0)
            try:
                migrations = skillbuilder_migrate.discover_migrations(
                    Path(skillbuilder_migrate.__file__).resolve().parent / "migrations"
                )
                rows = await conn.fetch(
                    "SELECT version, filename, checksum FROM skillbuilder_schema_migrations"
                )
                stored = {
                    str(row["version"]): (str(row["filename"]), str(row["checksum"]))
                    for row in rows
                }
                assert {
                    migration.version: (migration.filename, migration.checksum)
                    for migration in migrations
                } == stored
                runner = skillbuilder_migrate.SkillBuilderMigrationRunner(
                    conn,
                    [replace(migrations[0], checksum="0" * 64), *migrations[1:]],
                )
                with pytest.raises(RuntimeError, match="checksum or filename changed"):
                    await runner.status()
            finally:
                await conn.close()

        asyncio.run(verify_checksums_and_drift())
    finally:
        asyncio.run(drop_database())


@pytest.mark.database
def test_postgres_lifecycle_permissions_and_persistence(monkeypatch):
    """Run lifecycle, publication, sharing, copy, archive, and delete against PostgreSQL."""
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        pytest.skip("DATABASE_URL is not configured for the PostgreSQL acceptance gate")

    async def probe_database():
        connection = await asyncpg.connect(database_url, timeout=1.0)
        await connection.close()

    try:
        asyncio.run(probe_database())
    except Exception as exc:
        pytest.skip(f"PostgreSQL test service is unavailable: {type(exc).__name__}")
    migration_dir = Path(skillbuilder_migrate.__file__).resolve().parent / "migrations"
    required_migrations = {
        "010": migration_dir / "010_skillbuilder.sql",
        "011": migration_dir / "011_skillbuilder_authorization.sql",
        "012": migration_dir / "012_agent_providers.sql",
    }
    if any(not migration.is_file() for migration in required_migrations.values()):
        pytest.fail(
            "SkillBuilder schema or authorization migrations are missing from the integrated worktree"
        )

    async def install_schema():
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            runner = skillbuilder_migrate.SkillBuilderMigrationRunner(
                conn, skillbuilder_migrate.discover_migrations(migration_dir)
            )
            await runner.migrate()
            current, pending = await runner.status()
            applied = {migration.version for migration in current}
            if not {"010", "011", "012"}.issubset(applied) or pending:
                raise AssertionError(
                    f"migration status mismatch: applied={sorted(applied)}, pending={[m.version for m in pending]}"
                )
        finally:
            await conn.close()

    asyncio.run(install_schema())

    @asynccontextmanager
    async def postgres_connection():
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            yield conn
        finally:
            await conn.close()

    monkeypatch.setattr(skillbuilder_store, "get_db_connection", postgres_connection)
    monkeypatch.setattr(skillbuilder_router, "get_db_connection", postgres_connection)
    monkeypatch.setattr(
        skillbuilder_permissions, "get_db_connection", postgres_connection
    )
    monkeypatch.setenv("FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED", "true")
    set_provider(None)
    suffix = uuid4().hex
    user = CurrentUser({"sub": f"owner-{suffix}", "tenantId": f"tenant-owner-{suffix}"})
    recipient = CurrentUser(
        {"sub": f"recipient-{suffix}", "tenantId": f"tenant-recipient-{suffix}"}
    )

    async def add_share(skill_id: str, target: CurrentUser, permission: str) -> None:
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            await conn.execute(
                """INSERT INTO skill_shares
                   (id,skill_id,target_type,target_id,permission,can_publish,granted_by)
                   VALUES ($1,$2,'person',$3,$4,FALSE,$5)""",
                uuid4(),
                UUID(skill_id),
                target.id,
                permission,
                user.id,
            )
        finally:
            await conn.close()

    async def revoke_active_shares(skill_id: str, target: CurrentUser) -> None:
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            await conn.execute(
                """UPDATE skill_shares SET revoked_at=now(),updated_at=now()
                   WHERE skill_id=$1 AND target_type='person' AND target_id=$2
                     AND revoked_at IS NULL""",
                UUID(skill_id),
                target.id,
            )
        finally:
            await conn.close()

    async def active_share_count(skill_id: str) -> int:
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            return await conn.fetchval(
                "SELECT COUNT(*) FROM skill_shares WHERE skill_id=$1 AND revoked_at IS NULL",
                UUID(skill_id),
            )
        finally:
            await conn.close()

    def make_client(caller: CurrentUser) -> TestClient:
        app = FastAPI()
        app.include_router(skillbuilder_router.router)
        app.include_router(skillbuilder_permissions.router)
        app.dependency_overrides[skillbuilder_router.get_current_user] = lambda: caller
        app.dependency_overrides[skillbuilder_permissions.require_user] = lambda: caller
        return TestClient(app)

    owner_client = make_client(user)
    recipient_client = make_client(recipient)
    first_document = "---\nname: PostgreSQL durable save\nunknown: retained\n---\nFirst published body.\n"
    second_document = "---\nname: PostgreSQL durable save\nunknown: retained\n---\nSecond published body.\n"
    third_document = "---\nname: PostgreSQL durable save\nunknown: retained\n---\nUnpublished edit.\n"

    # Exercise explicit cross-tenant owner management. The schema migrations
    # under test intentionally do not own the organizations table, so create a
    # minimal disposable fixture only when testing against the isolated DB.
    manager = CurrentUser(
        {"sub": f"manager-{suffix}", "tenantId": f"tenant-manager-{suffix}"}
    )
    org_member_without_grant = CurrentUser(
        {
            "sub": f"member-{suffix}",
            "tenantId": f"tenant-member-{suffix}",
            "organizations": [f"org-{suffix}"],
        }
    )
    org_id = uuid4()

    async def setup_manager_owner():
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS organizations (id UUID PRIMARY KEY, name TEXT NOT NULL DEFAULT 'acceptance')"
            )
            await conn.execute(
                "INSERT INTO organizations (id, name) VALUES ($1, $2)",
                org_id,
                f"org-{suffix}",
            )
            await conn.execute(
                """INSERT INTO skill_owner_managers
                   (owner_type, owner_id, manager_user_id, granted_by)
                   VALUES ('organization', $1, $2, $2)""",
                str(org_id),
                manager.id,
            )
        finally:
            await conn.close()

    asyncio.run(setup_manager_owner())
    manager_client = make_client(manager)
    org_member_client = make_client(org_member_without_grant)
    manager_created = manager_client.post(
        "/api/skillbuilder/skills",
        json={
            "document": first_document,
            "owner": {"type": "organization", "id": str(org_id)},
        },
    )
    assert manager_created.status_code == 201, manager_created.text
    manager_skill_id = manager_created.json()["id"]
    assert manager_created.json()["tenant_id"] == str(org_id)
    manager_list = manager_client.get("/api/skillbuilder/skills?scope=owned")
    assert manager_list.status_code == 200, manager_list.text
    assert any(item["id"] == manager_skill_id for item in manager_list.json()["items"])
    manager_edit = manager_client.put(
        f"/api/skillbuilder/skills/{manager_skill_id}/draft",
        json={"document": second_document, "expected_revision": 1},
    )
    assert manager_edit.status_code == 200, manager_edit.text
    spoofed_create = org_member_client.post(
        "/api/skillbuilder/skills",
        json={
            "document": first_document,
            "owner": {"type": "organization", "id": str(org_id)},
        },
    )
    assert spoofed_create.status_code == 403
    assert (
        org_member_client.get(
            f"/api/skillbuilder/skills/{manager_skill_id}"
        ).status_code
        == 404
    )

    # Bootstrap an agent manager through platform authorization using the
    # trusted owner tenant resolved from agent -> team -> organization.
    agent_org_id = uuid4()
    team_id = uuid4()
    agent_id = uuid4()
    agent_manager = CurrentUser(
        {"sub": f"agent-manager-{suffix}", "tenantId": f"tenant-agent-manager-{suffix}"}
    )
    authorized_bootstrapper = CurrentUser(
        {"sub": f"agent-admin-{suffix}", "tenantId": f"tenant-admin-{suffix}"}
    )
    wrong_tenant_bootstrapper = CurrentUser(
        {
            "sub": f"wrong-agent-admin-{suffix}",
            "tenantId": f"wrong-owner-tenant-{suffix}",
        }
    )

    async def setup_agent_owner():
        conn = await asyncpg.connect(database_url, timeout=1.0)
        try:
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS teams (id UUID PRIMARY KEY, organization_id UUID NOT NULL REFERENCES organizations(id), name TEXT NOT NULL DEFAULT 'acceptance')"
            )
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS agents (id UUID PRIMARY KEY, team_id UUID NOT NULL REFERENCES teams(id), name TEXT NOT NULL DEFAULT 'acceptance', role TEXT NOT NULL DEFAULT 'acceptance', type TEXT NOT NULL DEFAULT 'acceptance')"
            )
            await conn.execute(
                "INSERT INTO organizations (id, name) VALUES ($1, $2)",
                agent_org_id,
                f"agent-org-{suffix}",
            )
            await conn.execute(
                "INSERT INTO teams (id, organization_id, name) VALUES ($1, $2, $3)",
                team_id,
                agent_org_id,
                f"team-{suffix}",
            )
            await conn.execute(
                "INSERT INTO agents (id, team_id, name, role, type) VALUES ($1, $2, $3, 'acceptance', 'acceptance')",
                agent_id,
                team_id,
                f"agent-{suffix}",
            )
        finally:
            await conn.close()

    asyncio.run(setup_agent_owner())
    authorize_calls = []

    async def platform_authorize(caller, resource, action, *, tenant, resource_key):
        authorize_calls.append((caller.id, resource, action, tenant, resource_key))
        if caller.id == authorized_bootstrapper.id:
            return tenant == str(agent_org_id) and resource_key == str(agent_id)
        if caller.id == wrong_tenant_bootstrapper.id:
            # This principal has platform authority in its own tenant only.
            return tenant == caller.tenant_id
        return False

    monkeypatch.setattr(
        skillbuilder_permissions, "platform_security_enabled", lambda: True
    )
    monkeypatch.setattr(skillbuilder_permissions, "authorize", platform_authorize)
    bootstrap_client = make_client(authorized_bootstrapper)
    manager_grant = bootstrap_client.post(
        f"/api/skillbuilder/owners/agent/{agent_id}/managers",
        json={"user_id": agent_manager.id},
    )
    assert manager_grant.status_code == 201, manager_grant.text
    wrong_tenant_client = make_client(wrong_tenant_bootstrapper)
    denied_manager_grant = wrong_tenant_client.post(
        f"/api/skillbuilder/owners/agent/{agent_id}/managers",
        json={"user_id": f"unauthorized-{suffix}"},
    )
    assert denied_manager_grant.status_code == 403
    assert [call[3] for call in authorize_calls] == [
        str(agent_org_id),
        str(agent_org_id),
    ]

    agent_manager_client = make_client(agent_manager)
    agent_created = agent_manager_client.post(
        "/api/skillbuilder/skills",
        json={
            "document": first_document,
            "owner": {"type": "agent", "id": str(agent_id)},
        },
    )
    assert agent_created.status_code == 201, agent_created.text
    agent_skill_id = agent_created.json()["id"]
    assert agent_created.json()["tenant_id"] == str(agent_org_id)
    agent_manager_list = agent_manager_client.get(
        "/api/skillbuilder/skills?scope=owned"
    )
    assert agent_manager_list.status_code == 200, agent_manager_list.text
    assert any(
        item["id"] == agent_skill_id for item in agent_manager_list.json()["items"]
    )
    agent_manager_edit = agent_manager_client.put(
        f"/api/skillbuilder/skills/{agent_skill_id}/draft",
        json={"document": second_document, "expected_revision": 1},
    )
    assert agent_manager_edit.status_code == 200, agent_manager_edit.text
    created = owner_client.post(
        "/api/skillbuilder/skills", json={"document": first_document}
    )
    assert created.status_code == 201, created.text
    skill_id = created.json()["id"]
    assert asyncio.run(active_share_count(skill_id)) == 0

    # Distinct API calls open independent PostgreSQL connections.
    reloaded = owner_client.get(f"/api/skillbuilder/skills/{skill_id}")
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.json()["document"] == first_document
    assert reloaded.json()["owner"] == {"type": "person", "id": user.id}

    asyncio.run(add_share(skill_id, recipient, "use"))
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    )
    assert (
        recipient_client.post(f"/api/skillbuilder/skills/{skill_id}/copy").status_code
        == 404
    )

    saved = owner_client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={
            "document": second_document,
            "expected_revision": created.json()["revision"],
        },
    )
    assert saved.status_code == 200, saved.text
    stale = owner_client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={
            "document": first_document,
            "expected_revision": created.json()["revision"],
        },
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_revision"] == saved.json()["revision"]
    assert stale.headers["etag"] == f'"{saved.json()["revision"]}"'

    published_v1 = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/publish",
        json={
            "expected_revision": saved.json()["revision"],
            "note": "Publish first snapshot",
        },
    )
    assert published_v1.status_code == 200, published_v1.text
    assert published_v1.json()["latest_version"] == 1

    recipient_v1 = recipient_client.get(f"/api/skillbuilder/skills/{skill_id}")
    assert recipient_v1.status_code == 200, recipient_v1.text
    assert recipient_v1.json()["document"] == second_document
    assert recipient_v1.json()["can_use"] is True
    assert recipient_v1.json()["can_copy"] is False
    assert (
        recipient_client.post(f"/api/skillbuilder/skills/{skill_id}/copy").status_code
        == 404
    )

    saved_again = owner_client.put(
        f"/api/skillbuilder/skills/{skill_id}/draft",
        json={
            "document": third_document,
            "expected_revision": published_v1.json()["revision"],
        },
    )
    assert saved_again.status_code == 200, saved_again.text
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").json()["document"]
        == second_document
    )
    published_v2 = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/publish",
        json={
            "expected_revision": saved_again.json()["revision"],
            "note": "Publish second snapshot",
        },
    )
    assert published_v2.status_code == 200, published_v2.text
    assert published_v2.json()["latest_version"] == 2
    assert (
        owner_client.get(f"/api/skillbuilder/skills/{skill_id}/versions/1").json()[
            "document"
        ]
        == second_document
    )

    asyncio.run(revoke_active_shares(skill_id, recipient))
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    )
    asyncio.run(add_share(skill_id, recipient, "view"))
    recipient_view = recipient_client.get(f"/api/skillbuilder/skills/{skill_id}")
    assert recipient_view.status_code == 200, recipient_view.text
    assert recipient_view.json()["can_copy"] is True

    for request_body, selected_version in ((None, 2), ({"version": 1}, 1)):
        copy_response = (
            recipient_client.post(f"/api/skillbuilder/skills/{skill_id}/copy")
            if request_body is None
            else recipient_client.post(
                f"/api/skillbuilder/skills/{skill_id}/copy", json=request_body
            )
        )
        assert copy_response.status_code == 201, copy_response.text
        assert copy_response.json()["state"] == "draft"
        assert copy_response.json()["latest_version"] is None
        assert copy_response.json()["owner"] == {"type": "person", "id": recipient.id}
        assert copy_response.json()["source"] == {
            "skill_id": skill_id,
            "version": selected_version,
        }

    missing_note = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 1,
            "note": "",
            "mode": "draft",
            "expected_revision": published_v2.json()["revision"],
        },
    )
    assert missing_note.status_code == 422
    restored_draft = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 1,
            "note": "Restore first snapshot",
            "mode": "draft",
            "expected_revision": published_v2.json()["revision"],
        },
    )
    assert restored_draft.status_code == 200, restored_draft.text
    draft_events = owner_client.get(f"/api/skillbuilder/skills/{skill_id}/events")
    assert any(
        event["event_type"] == "restored_to_draft"
        and event["note"] == "Restore first snapshot"
        and event["source_version"] == 1
        for event in draft_events.json()["items"]
    )
    restored_published = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/restore",
        json={
            "version": 2,
            "note": "Restore and publish second snapshot",
            "mode": "publish",
            "expected_revision": restored_draft.json()["revision"],
        },
    )
    assert restored_published.status_code == 200, restored_published.text
    assert restored_published.json()["latest_version"] == 3
    assert (
        owner_client.get(f"/api/skillbuilder/skills/{skill_id}/versions/3").json()[
            "restored_from"
        ]
        == 2
    )

    archived = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/archive",
        json={"expected_revision": restored_published.json()["revision"]},
    )
    assert archived.status_code == 200, archived.text
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    )
    unarchived = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/unarchive",
        json={"expected_revision": archived.json()["revision"]},
    )
    assert unarchived.status_code == 200, unarchived.text
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 200
    )

    deleted = owner_client.post(
        f"/api/skillbuilder/skills/{skill_id}/delete",
        json={"expected_revision": unarchived.json()["revision"]},
    )
    assert deleted.status_code == 204, deleted.text
    assert asyncio.run(active_share_count(skill_id)) == 0
    assert owner_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    assert (
        recipient_client.get(f"/api/skillbuilder/skills/{skill_id}").status_code == 404
    )
