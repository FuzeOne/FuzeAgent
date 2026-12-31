"""
Comprehensive Pytest Suite for FuzeAgent Studio Projects & Repo Bootstrap API.

Covers:
- Studio Projects CRUD (GET, POST, PUT, DELETE + 404 handling)
- Strict repo slug validation (422 rejection for invalid / traversal slugs)
- POST /api/studio/projects/bootstrap-repo creating Squad + General Coding Agent
  (with FuzeKeys CLAUDE_CODE_OAUTH_TOKEN binding & TARGET_REPO/BASE_BRANCH/FUZEKEYS_USER_EMAIL envVars)
  + Project record
- GET /api/studio/bootstrap returning projects and seeded bp-general-coding-agent blueprint
- Graceful in-memory read fallback (_MEM_PROJECTS) and fail-closed 503 writes when DB is down
"""

from __future__ import annotations

import copy
import os
import re
import sys
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import studio_router  # noqa: E402
import studio_store  # noqa: E402


class _InMemoryStudioDB:
    """Minimal fake asyncpg connection implementing studio_store's static SQL queries."""

    def __init__(self) -> None:
        self.tables: Dict[str, Dict[str, Dict[str, Any]]] = {}

    def _table(self, name: str) -> Dict[str, Dict[str, Any]]:
        return self.tables.setdefault(name, {})

    async def execute(self, sql: str, *args: Any) -> str:
        normalized = " ".join(sql.split())
        if normalized.startswith("CREATE TABLE") or normalized.startswith(
            "CREATE INDEX"
        ):
            match = re.search(r"CREATE TABLE IF NOT EXISTS (\w+)", normalized)
            if match:
                self._table(match.group(1))
            return "CREATE TABLE"

        insert_match = re.match(r"INSERT INTO (\w+) ", normalized)
        if insert_match:
            table_name = insert_match.group(1)
            if table_name == "studio_providers":
                (
                    organization_id,
                    provider_id,
                    name,
                    provider_type,
                    model,
                    credential_provider,
                    base_url,
                    enabled,
                ) = args
                self._table(table_name)[(organization_id, provider_id)] = {
                    "organization_id": organization_id,
                    "id": provider_id,
                    "name": name,
                    "provider_type": provider_type,
                    "model": model,
                    "credential_provider": credential_provider,
                    "base_url": base_url,
                    "enabled": enabled,
                }
                return "INSERT 0 1"
            if table_name == "studio_agents" and "provider_id" in normalized:
                item_id, org_id, payload, provider_id = args
                self._table(table_name)[item_id] = {
                    "organization_id": org_id,
                    "payload": copy.deepcopy(payload),
                    "provider_id": provider_id,
                }
                return "INSERT 0 1"
            item_id, org_id, payload = args[0], args[1], copy.deepcopy(args[2])
            table = self._table(table_name)
            if "DO NOTHING" in normalized and item_id in table:
                return "INSERT 0 0"
            table[item_id] = {"organization_id": org_id, "payload": payload}
            return "INSERT 0 1"

        delete_match = re.match(r"DELETE FROM (\w+) ", normalized)
        if delete_match:
            table_name = delete_match.group(1)
            item_id, org_id = args[0], args[1]
            table = self._table(table_name)
            row = table.get(item_id)
            if row and row["organization_id"] == org_id:
                del table[item_id]
                return "DELETE 1"
            return "DELETE 0"

        raise AssertionError(f"Unexpected SQL in execute: {normalized}")

    async def fetchval(self, sql: str, *args: Any) -> Any:
        normalized = " ".join(sql.split())
        if normalized.startswith("SELECT EXISTS") and "studio_providers" in normalized:
            return (args[0], args[1]) in self._table("studio_providers")
        count_match = re.match(r"SELECT COUNT\(\*\) FROM (\w+) ", normalized)
        if count_match:
            table_name = count_match.group(1)
            org_id = args[0]
            return sum(
                1
                for row in self._table(table_name).values()
                if row["organization_id"] == org_id
            )
        raise AssertionError(f"Unexpected SQL in fetchval: {normalized}")

    async def fetch(self, sql: str, *args: Any) -> List[Dict[str, Any]]:
        normalized = " ".join(sql.split())
        list_match = re.match(
            r"SELECT payload(?:, provider_id)? FROM (\w+) ", normalized
        )
        if list_match:
            table_name = list_match.group(1)
            org_id = args[0]
            return [
                {
                    "payload": copy.deepcopy(row["payload"]),
                    **(
                        {"provider_id": row.get("provider_id")}
                        if table_name == "studio_agents"
                        else {}
                    ),
                }
                for row in self._table(table_name).values()
                if row["organization_id"] == org_id
            ]
        raise AssertionError(f"Unexpected SQL in fetch: {normalized}")

    async def fetchrow(self, sql: str, *args: Any) -> Optional[Dict[str, Any]]:
        normalized = " ".join(sql.split())
        get_match = re.match(
            r"SELECT payload(?:, provider_id)? FROM (\w+) ", normalized
        )
        if get_match:
            table_name = get_match.group(1)
            item_id, org_id = args[0], args[1]
            row = self._table(table_name).get(item_id)
            if row and row["organization_id"] == org_id:
                return {
                    "payload": copy.deepcopy(row["payload"]),
                    **(
                        {"provider_id": row.get("provider_id")}
                        if get_match.group(1) == "studio_agents"
                        else {}
                    ),
                }
            return None
        raise AssertionError(f"Unexpected SQL in fetchrow: {normalized}")


@pytest.fixture
def fake_studio_db(monkeypatch):
    """Patch studio_store.get_db_connection with an isolated in-memory fake DB."""
    db = _InMemoryStudioDB()

    @asynccontextmanager
    async def _get_conn():
        yield db

    studio_store.reset_in_memory_store(reset_db_probe=True)
    monkeypatch.setattr(studio_store, "get_db_connection", _get_conn)
    yield db
    studio_store.reset_in_memory_store(reset_db_probe=True)


@pytest.fixture
def studio_client(fake_studio_db) -> TestClient:
    app = FastAPI()
    app.include_router(studio_router.router)
    return TestClient(app)


# ---------------------------------------------------------------------------
# 1. Projects CRUD
# ---------------------------------------------------------------------------


def test_projects_full_crud(studio_client: TestClient):
    # Initially empty
    list_resp = studio_client.get("/api/studio/projects")
    assert list_resp.status_code == 200
    assert list_resp.json() == []

    # Create
    create_resp = studio_client.post(
        "/api/studio/projects",
        json={
            "name": "FuzeAgent Core",
            "repo": "fuzeone/fuzeagent",
            "defaultBranch": "main",
            "description": "Core autonomous agent platform",
            "ownerEmail": "izzy@fuzeone.io",
            "fuzekeysSecretRef": "fk_sec_claude_oauth_izzy",
            "claudeModel": "claude-sonnet-4-20250514",
        },
    )
    assert create_resp.status_code == 200
    created = create_resp.json()
    project_id = created["id"]
    assert project_id.startswith("proj_")
    assert created["name"] == "FuzeAgent Core"
    assert created["repo"] == "fuzeone/fuzeagent"
    assert created["defaultBranch"] == "main"
    assert created["createdAt"]
    assert created["updatedAt"]

    # List returns created project
    list_after = studio_client.get("/api/studio/projects")
    assert list_after.status_code == 200
    assert [p["id"] for p in list_after.json()] == [project_id]

    # Update
    update_resp = studio_client.put(
        f"/api/studio/projects/{project_id}",
        json={
            "name": "FuzeAgent Core v2",
            "repo": "fuzeone/fuzeagent",
            "defaultBranch": "develop",
            "description": "Updated description",
            "ownerEmail": "izzy@fuzeone.io",
            "fuzekeysSecretRef": "fk_sec_claude_oauth_izzy",
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["id"] == project_id
    assert updated["name"] == "FuzeAgent Core v2"
    assert updated["defaultBranch"] == "develop"

    # Delete
    delete_resp = studio_client.delete(f"/api/studio/projects/{project_id}")
    assert delete_resp.status_code == 200
    assert delete_resp.json() == {"status": "deleted", "id": project_id}

    # Deleting again returns 404
    delete_again = studio_client.delete(f"/api/studio/projects/{project_id}")
    assert delete_again.status_code == 404


# ---------------------------------------------------------------------------
# 2. Invalid Repo Slug Rejection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_repo",
    [
        "noslash",
        "owner/repo/extra",
        "owner/../escape",
        "../secret",
        "owner/..hidden",
        "owner/repo; rm -rf /",
        "owner/repo name",
        "https://github.com/fuzeone/fuzeagent",
        "./repo",
        "owner/.",
        "",
    ],
)
def test_invalid_repo_rejected_on_create_and_bootstrap(
    studio_client: TestClient, bad_repo: str
):
    create_resp = studio_client.post(
        "/api/studio/projects",
        json={"name": "Bad Project", "repo": bad_repo},
    )
    assert create_resp.status_code == 422

    bootstrap_resp = studio_client.post(
        "/api/studio/projects/bootstrap-repo",
        json={"repo": bad_repo},
    )
    assert bootstrap_resp.status_code == 422


# ---------------------------------------------------------------------------
# 3. Bootstrap-Repo Workflow (Project + Squad + General Coding Agent)
# ---------------------------------------------------------------------------


def test_bootstrap_repo_creates_project_squad_and_general_coding_agent(
    studio_client: TestClient,
):
    resp = studio_client.post(
        "/api/studio/projects/bootstrap-repo",
        json={
            "repo": "fuzeone/fuzefront-billing",
            "name": "FuzeFront Billing",
            "default_branch": "main",
            "description": "Billing service and checkout MFE",
            "team_name": "Billing Engineering Squad",
            "agent_name": "Billing Coder",
            "owner_email": "izzy@fuzeone.io",
            "fuzekeys_secret_ref": "fk_sec_izzy_claude_oauth",
            "claude_model": "claude-sonnet-4-20250514",
        },
    )
    assert resp.status_code == 200
    body = resp.json()

    assert set(body.keys()) == {"project", "squad", "agent"}
    project = body["project"]
    squad = body["squad"]
    agent = body["agent"]

    # Squad assertions
    assert squad["id"].startswith("squad_")
    assert squad["name"] == "Billing Engineering Squad"

    # Agent assertions
    assert agent["id"].startswith("agent_")
    assert agent["humanName"] == "Billing Coder"
    assert agent["squadId"] == squad["id"]
    assert agent["squadName"] == squad["name"]
    assert agent["templateId"] == "bp-general-coding-agent"
    assert (
        agent["imageTag"] == "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
    )
    assert agent["model"] == "claude-sonnet-4-20250514"

    # FuzeKeys secret binding & envVars assertions
    env_cfg = agent["envConfig"]
    assert env_cfg["secretBindings"] == [
        {
            "keyName": "CLAUDE_CODE_OAUTH_TOKEN",
            "secretRef": "fk_sec_izzy_claude_oauth",
            "description": "FuzeKeys-managed Claude Code OAuth token",
        }
    ]
    assert env_cfg["envVars"]["TARGET_REPO"] == "fuzeone/fuzefront-billing"
    assert env_cfg["envVars"]["BASE_BRANCH"] == "main"
    assert env_cfg["envVars"]["FUZEKEYS_USER_EMAIL"] == "izzy@fuzeone.io"

    # Project assertions
    assert project["id"].startswith("proj_")
    assert project["name"] == "FuzeFront Billing"
    assert project["repo"] == "fuzeone/fuzefront-billing"
    assert project["defaultBranch"] == "main"
    assert project["squadId"] == squad["id"]
    assert project["defaultAgentId"] == agent["id"]
    assert project["ownerEmail"] == "izzy@fuzeone.io"
    assert project["fuzekeysSecretRef"] == "fk_sec_izzy_claude_oauth"
    assert project["claudeModel"] == "claude-sonnet-4-20250514"

    # Verify persisted across Studio endpoints
    projects = studio_client.get("/api/studio/projects").json()
    assert any(p["id"] == project["id"] for p in projects)

    squads = studio_client.get("/api/studio/squads").json()
    assert any(s["id"] == squad["id"] for s in squads)

    agents = studio_client.get("/api/studio/agents").json()
    assert any(a["id"] == agent["id"] for a in agents)


def test_bootstrap_repo_defaults_when_optional_fields_omitted(
    studio_client: TestClient,
):
    resp = studio_client.post(
        "/api/studio/projects/bootstrap-repo",
        json={"repo": "fuzeone/demo-app"},
    )
    assert resp.status_code == 200
    body = resp.json()

    assert body["project"]["name"] == "demo-app"
    assert body["project"]["defaultBranch"] == "main"
    assert body["project"]["fuzekeysSecretRef"].startswith("fk_sec_")
    assert body["squad"]["name"] == "demo-app Team"
    assert body["agent"]["humanName"] == "General Coding Agent"
    bindings = body["agent"]["envConfig"]["secretBindings"]
    assert bindings[0]["keyName"] == "CLAUDE_CODE_OAUTH_TOKEN"
    assert bindings[0]["secretRef"] == body["project"]["fuzekeysSecretRef"]


# ---------------------------------------------------------------------------
# 4. Studio Bootstrap includes projects + seeded general-coding-agent blueprint
# ---------------------------------------------------------------------------


def test_studio_bootstrap_returns_projects_and_general_coding_blueprint(
    studio_client: TestClient,
):
    boot_before = studio_client.get("/api/studio/bootstrap")
    assert boot_before.status_code == 200
    data_before = boot_before.json()

    assert "projects" in data_before
    assert data_before["projects"] == []
    assert data_before["stats"]["projectsCount"] == 0

    blueprints_by_id = {b["id"]: b for b in data_before["blueprints"]}
    assert "bp-general-coding-agent" in blueprints_by_id
    gca = blueprints_by_id["bp-general-coding-agent"]
    assert gca["name"] == "General Coding Agent"
    assert gca["role"] == "Autonomous Full-Stack Coding Engineer"
    assert gca["image"] == "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"

    # Bootstrap a repo and confirm /api/studio/bootstrap reflects it
    studio_client.post(
        "/api/studio/projects/bootstrap-repo",
        json={"repo": "fuzeone/sample-service"},
    )
    boot_after = studio_client.get("/api/studio/bootstrap")
    assert boot_after.status_code == 200
    data_after = boot_after.json()
    assert len(data_after["projects"]) == 1
    assert data_after["projects"][0]["repo"] == "fuzeone/sample-service"
    assert data_after["stats"]["projectsCount"] == 1


# ---------------------------------------------------------------------------
# 5. In-memory read fallback & fail-closed 503 writes when DB unavailable
# ---------------------------------------------------------------------------


def test_projects_memory_read_fallback_and_fail_closed_writes(monkeypatch):
    @asynccontextmanager
    async def _unavailable_db():
        raise OSError("database unavailable")
        yield  # pragma: no cover

    studio_store.reset_in_memory_store(reset_db_probe=True)
    monkeypatch.setattr(studio_store, "get_db_connection", _unavailable_db)

    app = FastAPI()
    app.include_router(studio_router.router)
    client = TestClient(app)

    # Reads fall back gracefully to in-memory _MEM_PROJECTS
    read_resp = client.get("/api/studio/projects")
    assert read_resp.status_code == 200
    assert read_resp.json() == []
    assert studio_store.DEFAULT_ORG_ID in studio_store._MEM_PROJECTS

    # Bootstrap read also works in memory mode and includes projects
    boot_resp = client.get("/api/studio/bootstrap")
    assert boot_resp.status_code == 200
    assert boot_resp.json()["storage_mode"] == "memory"
    assert boot_resp.json()["projects"] == []

    # Writes fail closed with 503 without mutating memory
    write_resp = client.post(
        "/api/studio/projects",
        json={"name": "Unsaved", "repo": "fuzeone/unsaved"},
    )
    assert write_resp.status_code == 503
    assert studio_store._MEM_PROJECTS[studio_store.DEFAULT_ORG_ID] == {}
