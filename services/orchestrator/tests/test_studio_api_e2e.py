"""
Comprehensive End-to-End Pytest Suite for FuzeAgent Studio 3.0 Backend API.

Tests studio_store + studio_router + tasks_compat_router via FastAPI TestClient:
- Bootstrap seeded topology (squads, humans, agents, blueprints, tasks, stats)
- Human Counterpart CRUD
- Squad CRUD
- Agent CRUD, Environment Setup sync, Server-Side Env Validation (security + bounds),
  and Live Sandbox Apply (FuzeKeys + KubernetesSandboxDriver + ACTIVE_SANDBOXES)
- Blueprint CRUD
- Task orchestration + /api/tasks & /api/agents/{id}/tasks compatibility routes
- Orchestrator chat with @mention delegation, task creation, and thread mirroring
- Direct Agent chat with live Los Angeles timezone handling & chat memory promotion
"""

from __future__ import annotations

import os
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import studio_router  # noqa: E402
import studio_store  # noqa: E402
from image_registry_router import ACTIVE_SANDBOXES  # noqa: E402


def install_mock_claude(
    monkeypatch, *, text="Provider generated this response.", error=None
):
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(studio_router, "ANTHROPIC_AVAILABLE", True)

    async def get_provider_secret(organization_id, provider):
        if provider != "claude":
            return None
        return {
            "auth_mode": "api_key",
            "secret": "sk-ant-api03-test-fixture",
        }  # nosec B105 -- test-only fixture

    provider_lookup = AsyncMock(side_effect=get_provider_secret)
    monkeypatch.setattr(
        studio_router.integrations_store,
        "get_integration_secret",
        provider_lookup,
    )

    class MockAnthropic:
        def __init__(self, *, api_key, timeout):
            assert api_key == "sk-ant-api03-test-fixture"
            self.messages = SimpleNamespace(
                create=AsyncMock(
                    side_effect=error if error else None,
                    return_value=SimpleNamespace(
                        content=[SimpleNamespace(type="text", text=text)]
                    ),
                )
            )

    monkeypatch.setattr(studio_router, "AsyncAnthropic", MockAnthropic)
    return provider_lookup


@pytest.fixture(autouse=True)
def reset_studio_state():
    """Ensure clean seeded in-memory state and sandbox registry per test."""
    # The store's DB circuit breaker is module-global. A test that simulates a
    # database outage can otherwise leave the next test inside its 30-second
    # cooldown, causing a healthy PostgreSQL write to return 503.
    studio_store.reset_in_memory_store(reset_db_probe=True)
    original_sandboxes = list(ACTIVE_SANDBOXES)
    yield
    ACTIVE_SANDBOXES[:] = original_sandboxes
    studio_store.reset_in_memory_store(reset_db_probe=True)


@pytest.fixture
def studio_client() -> TestClient:
    app = FastAPI()
    app.include_router(studio_router.router)
    app.include_router(studio_router.tasks_compat_router)
    return TestClient(app)


# ---------------------------------------------------------------------------
# 1. Bootstrap & Seeded Defaults
# ---------------------------------------------------------------------------


def test_bootstrap_returns_seeded_studio_topology(studio_client: TestClient):
    resp = studio_client.get("/api/studio/bootstrap")
    assert resp.status_code == 200
    data = resp.json()

    assert data["organization_id"] == "org_default"
    assert data["storage_mode"] in ("postgresql", "memory")

    squad_ids = {s["id"] for s in data["squads"]}
    assert {"squad-platform", "squad-frontend", "squad-devops", "squad-qa"} <= squad_ids

    human_ids = {h["id"] for h in data["humans"]}
    assert {
        "human-vp-eng",
        "human-backend-lead",
        "human-design-lead",
        "human-sre-lead",
        "human-qa-lead",
    } <= human_ids

    agent_ids = {a["id"] for a in data["agents"]}
    assert {"python-dev", "react-dev", "devops-agent", "qa-agent"} <= agent_ids

    blueprint_ids = {b["id"] for b in data["blueprints"]}
    assert {
        "tmpl-fullstack-dev",
        "tmpl-k8s-sre",
        "tmpl-growth-strategist",
        "tmpl-qa-automation",
    } <= blueprint_ids

    assert len(data["tasks"]) >= 3
    assert data["stats"]["agentsCount"] == len(data["agents"])
    assert data["stats"]["blueprintsCount"] == len(data["blueprints"])


# ---------------------------------------------------------------------------
# 2. Human Counterparts & Squads CRUD
# ---------------------------------------------------------------------------


def test_human_counterpart_full_crud(studio_client: TestClient):
    # Create
    create_resp = studio_client.post(
        "/api/studio/humans",
        json={
            "name": "Avery Morgan",
            "title": "Principal Security Architect",
            "department": "Platform Security",
            "email": "avery.morgan@fuzeone.io",
            "role": "reviewer",
            "overseesSquadIds": ["squad-devops"],
            "pairedAgentIds": ["devops-agent"],
            "approvalAuthority": "FuzeKeys Vault, NetworkPolicies",
            "status": "online",
        },
    )
    assert create_resp.status_code == 200
    created = create_resp.json()
    human_id = created["id"]
    assert human_id.startswith("human_")
    assert created["initials"] == "AM"

    # List & verify presence
    list_resp = studio_client.get("/api/studio/humans")
    assert list_resp.status_code == 200
    assert any(h["id"] == human_id for h in list_resp.json())

    # Update
    update_resp = studio_client.put(
        f"/api/studio/humans/{human_id}",
        json={
            "name": "Avery Morgan",
            "title": "VP of Security Engineering",
            "department": "Executive Security",
            "email": "avery.morgan@fuzeone.io",
            "role": "executive",
            "overseesSquadIds": ["squad-devops", "squad-platform"],
            "pairedAgentIds": ["devops-agent", "python-dev"],
            "approvalAuthority": "All Production Changes",
            "status": "in-review",
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["title"] == "VP of Security Engineering"
    assert updated["role"] == "executive"
    assert updated["status"] == "in-review"

    # Delete
    del_resp = studio_client.delete(f"/api/studio/humans/{human_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["status"] == "deleted"

    # Verify removed & 404 on second delete
    after_list = studio_client.get("/api/studio/humans").json()
    assert not any(h["id"] == human_id for h in after_list)
    assert studio_client.delete(f"/api/studio/humans/{human_id}").status_code == 404


def test_squad_crud(studio_client: TestClient):
    create_resp = studio_client.post(
        "/api/studio/squads",
        json={
            "name": "Security Red Team",
            "domain": "security",
            "description": "Continuous threat modeling and container hardening",
            "leadHumanId": "human-sre-lead",
            "teamBrainId": "brain_org_global",
            "color": "#EF4444",
        },
    )
    assert create_resp.status_code == 200
    squad_id = create_resp.json()["id"]

    put_resp = studio_client.put(
        f"/api/studio/squads/{squad_id}",
        json={
            "name": "AppSec & Zero-Trust Guild",
            "domain": "security",
            "description": "Updated description",
            "leadHumanId": "human-vp-eng",
            "teamBrainId": "brain_org_global",
            "color": "#DC2626",
        },
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["name"] == "AppSec & Zero-Trust Guild"

    assert studio_client.delete(f"/api/studio/squads/{squad_id}").status_code == 200


# ---------------------------------------------------------------------------
# 3. Agent CRUD, Env Update, Server-Side Env Validation & Sandbox Apply
# ---------------------------------------------------------------------------


def test_agent_create_env_update_validate_and_sandbox_apply(studio_client: TestClient):
    # Create new custom agent
    create_resp = studio_client.post(
        "/api/studio/agents",
        json={
            "humanName": "Marcus",
            "roleTitle": "Staff Data Engineer",
            "technicalRole": "Kafka, Spark & pgvector Pipelines",
            "squadId": "squad-platform",
            "squadName": "Platform Backend Squad",
            "functionalDomain": "backend",
            "status": "standby",
            "humanCounterpartId": "human-backend-lead",
            "templateId": "tmpl-fullstack-dev",
            "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest",
            "model": "claude-sonnet-4-20250514",
            "mountedBrainIds": ["brain_org_global", "brain_team_platform"],
            "tools": ["bash_sandbox", "git_ops"],
            "skills": ["fastapi-microservices"],
        },
    )
    assert create_resp.status_code == 200
    agent = create_resp.json()
    agent_id = agent["id"]
    assert agent_id.startswith("agent_")

    # Update agent env + top-level synced fields
    env_resp = studio_client.put(
        f"/api/studio/agents/{agent_id}/env",
        json={
            "humanCounterpartId": "human-vp-eng",
            "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:v3",
            "model": "claude-opus-4-20250514",
            "mountedBrainIds": [
                "brain_org_global",
                "brain_cross_backend",
                "brain_team_platform",
            ],
            "tools": ["bash_sandbox", "git_ops", "pytest_runner", "fuzekeys_vault"],
            "skills": ["fastapi-microservices", "pgvector-graphrag"],
            "cpuLimit": "4.0",
            "memoryLimit": "8Gi",
            "timeoutSeconds": 3600,
            "envVars": {"PYTHONUNBUFFERED": "1", "LOG_LEVEL": "DEBUG"},
            "secretBindings": [
                {
                    "keyName": "ANTHROPIC_API_KEY",
                    "secretRef": "fk_sec_anthropic_prod",
                    "description": "Production Claude key",
                }
            ],
            "memory": {
                "orgBrainEnabled": True,
                "crossFunctionalBrainId": "brain_cross_backend",
                "teamBrainId": "brain_team_platform",
                "agentPersonaBrainId": f"brain_agent_{agent_id}",
                "ephemeralSessionEnabled": True,
                "rrfTokenBudget": 6000,
                "graphRag2HopEnabled": True,
                "autoPromoteChatMemory": True,
            },
        },
    )
    assert env_resp.status_code == 200
    updated_agent = env_resp.json()
    assert updated_agent["humanCounterpartId"] == "human-vp-eng"
    assert (
        updated_agent["imageTag"]
        == "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:v3"
    )
    assert updated_agent["model"] == "claude-opus-4-20250514"
    assert "brain_cross_backend" in updated_agent["mountedBrainIds"]
    assert "pytest_runner" in updated_agent["tools"]
    assert "pgvector-graphrag" in updated_agent["skills"]
    assert updated_agent["envConfig"]["cpuLimit"] == "4.0"
    assert updated_agent["envConfig"]["memoryLimit"] == "8Gi"

    # GET /env returns persisted configuration
    get_env_resp = studio_client.get(f"/api/studio/agents/{agent_id}/env")
    assert get_env_resp.status_code == 200
    assert get_env_resp.json()["model"] == "claude-opus-4-20250514"

    # Validate clean config -> valid=True, errors=0
    clean_val = studio_client.post(f"/api/studio/agents/{agent_id}/env/validate")
    assert clean_val.status_code == 200
    clean_body = clean_val.json()
    assert clean_body["valid"] is True
    assert clean_body["errors"] == 0
    assert clean_body["passed"] >= 5

    # Validate unsafe config -> catches secret leak, bad secretRef, rm -rf /, bad bounds, bad RRF budget
    unsafe_val = studio_client.post(
        f"/api/studio/agents/{agent_id}/env/validate",
        json={
            "setupScript": "#!/bin/bash\nrm -rf /\n",
            "dockerfileOverlay": "FROM python:3.12\nUSER root\n",
            "envVars": {
                "LEAKED_ANTHROPIC": "sk-ant-api03-fake-secret-value-1234",
                "LEAKED_GH": "ghp_1234567890abcdef",
            },
            "secretBindings": [
                {
                    "keyName": "DATABASE_URL",
                    "secretRef": "plaintext_bad_ref",
                    "description": "Invalid ref",
                }
            ],
            "cpuLimit": "32.0",
            "memoryLimit": "8GB",
            "timeoutSeconds": 20,
            "memory": {
                "orgBrainEnabled": False,
                "crossFunctionalBrainId": "",
                "teamBrainId": "",
                "agentPersonaBrainId": "",
                "ephemeralSessionEnabled": False,
                "rrfTokenBudget": 100,
            },
        },
    )
    assert unsafe_val.status_code == 200
    unsafe_body = unsafe_val.json()
    assert unsafe_body["valid"] is False
    assert unsafe_body["errors"] >= 4
    assert unsafe_body["warnings"] >= 1
    checks_by_id = {c["id"]: c for c in unsafe_body["checks"]}
    assert checks_by_id["setup_script_safety"]["status"] == "fail"
    assert checks_by_id["dockerfile_rootless_user"]["status"] == "warn"
    assert checks_by_id["fuzekeys_secret_refs"]["status"] == "fail"
    assert checks_by_id["env_vars_secret_leak"]["status"] == "fail"
    assert (
        "sk-ant-api03-fake-secret-value-1234"
        not in checks_by_id["env_vars_secret_leak"]["detail"]
    )
    assert checks_by_id["resource_bounds"]["status"] == "fail"
    assert checks_by_id["memory_rrf_budget"]["status"] == "fail"

    # Sandbox apply: mock FuzeKeys resolver and verify pod spawn + ACTIVE_SANDBOXES + agent metrics
    with patch.object(
        studio_router.fuzekeys_resolver,
        "resolve_secrets",
        new=AsyncMock(return_value={"ANTHROPIC_API_KEY": "resolved-vault-value"}),
    ) as mock_resolve:
        apply_resp = studio_client.post(
            f"/api/studio/agents/{agent_id}/sandbox/apply",
            json={"timeoutSeconds": 2400},
        )
        assert apply_resp.status_code == 200
        mock_resolve.assert_awaited_once()
        applied = apply_resp.json()
        assert applied["status"] == "applied"
        sbx = applied["sandbox"]
        assert sbx["agentId"] == agent_id
        assert sbx["status"] == "running"
        assert sbx["timeoutSeconds"] == 2400
        assert any(item["id"] == sbx["id"] for item in ACTIVE_SANDBOXES)
        assert applied["agent"]["status"] == "active"
        assert applied["agent"]["metrics"]["ttlRemainingMin"] == 40


# ---------------------------------------------------------------------------
# 4. Blueprint CRUD
# ---------------------------------------------------------------------------


def test_blueprint_full_crud(studio_client: TestClient):
    create_resp = studio_client.post(
        "/api/studio/blueprints",
        json={
            "name": "Security Compliance Auditor",
            "role": "Application Security Engineer",
            "category": "security",
            "description": "Audits OWASP Top 10, container security, and RBAC policies.",
            "imageTemplateId": "python-dev",
            "imageTemplateName": "Python Developer Runtime",
            "networkPolicy": "strict-isolated",
            "connectors": [
                {
                    "id": "conn-github",
                    "name": "GitHub Security Alerts",
                    "type": "github",
                    "description": "Inspect Dependabot & CodeQL alerts",
                }
            ],
            "brains": [
                {
                    "id": "brain_org_global",
                    "name": "Organization Global Brain",
                    "category": "architecture",
                    "documentCount": 12,
                }
            ],
            "defaultGoal": "Eliminate high-severity security findings prior to release.",
            "defaultBackstory": "Principal AppSec engineer focused on zero-trust.",
            "systemPrompt": "Enforce FuzeKeys zero-exposure secrets and rootless pods.",
            "tools": ["bash_sandbox", "git_ops"],
            "skills": ["owasp-security"],
            "defaultModel": "claude-sonnet-4-20250514",
            "defaultTemperature": 0.1,
        },
    )
    assert create_resp.status_code == 200
    created = create_resp.json()
    bp_id = created["id"]
    assert bp_id.startswith("tmpl_")

    list_resp = studio_client.get("/api/studio/blueprints")
    assert list_resp.status_code == 200
    assert any(b["id"] == bp_id for b in list_resp.json())

    del_resp = studio_client.delete(f"/api/studio/blueprints/{bp_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["status"] == "deleted"

    after_list = studio_client.get("/api/studio/blueprints").json()
    assert not any(b["id"] == bp_id for b in after_list)


# ---------------------------------------------------------------------------
# 5. Task Orchestration + /api/tasks Compatibility Alias
# ---------------------------------------------------------------------------


def test_task_orchestration_and_compat_alias(studio_client: TestClient):
    # Create via /api/studio/tasks
    create_resp = studio_client.post(
        "/api/studio/tasks",
        json={
            "title": "Build Studio 3.0 backend persistence",
            "objective": "Wire PostgreSQL JSONB tables with fallback and CRUD routes",
            "priority": "CRITICAL",
            "executionMode": "Parallel Fan-Out",
            "memoryScope": "Tier 1-4 Full Hierarchy",
            "agentId": "python-dev",
            "assignedPods": ["python-dev", "qa-agent"],
        },
    )
    assert create_resp.status_code == 200
    task = create_resp.json()
    task_id = task["id"]
    assert task["status"] == "pending"
    assert task["agentId"] == "python-dev"

    # PATCH /api/studio/tasks/{task_id}
    patch_resp = studio_client.patch(
        f"/api/studio/tasks/{task_id}",
        json={"status": "completed", "progress": 100},
    )
    assert patch_resp.status_code == 200
    patched = patch_resp.json()
    assert patched["status"] == "completed"
    assert patched["progress"] == 100

    # Verify via GET /api/studio/tasks AND compat GET /api/tasks
    studio_tasks = studio_client.get("/api/studio/tasks").json()
    assert any(t["id"] == task_id and t["status"] == "completed" for t in studio_tasks)

    compat_tasks = studio_client.get("/api/tasks").json()
    assert any(t["id"] == task_id for t in compat_tasks)

    # Create via compat POST /api/tasks
    compat_post = studio_client.post(
        "/api/tasks",
        json={
            "title": "Compat created task",
            "description": "Created via /api/tasks compatibility alias",
            "priority": "HIGH",
        },
    )
    assert compat_post.status_code == 200
    compat_id = compat_post.json()["id"]

    # Create via compat POST /api/agents/{agent_id}/tasks
    agent_task_resp = studio_client.post(
        "/api/agents/react-dev/tasks",
        json={
            "title": "Audit dark/light design tokens",
            "priority": "MEDIUM",
        },
    )
    assert agent_task_resp.status_code == 200
    agent_task = agent_task_resp.json()
    assert agent_task["agentId"] == "react-dev"
    assert "react-dev" in agent_task["assignedPods"]

    # Delete task
    assert studio_client.delete(f"/api/studio/tasks/{compat_id}").status_code == 200


# ---------------------------------------------------------------------------
# 6. Orchestrator Chat (@mentions -> Tasks + Mirrored Notices + Persistence)
# ---------------------------------------------------------------------------


def test_orchestrator_chat_mentions_create_tasks_and_mirror_threads(
    studio_client: TestClient,
    monkeypatch,
):
    provider_lookup = install_mock_claude(
        monkeypatch, text="Provider answer for the request."
    )
    send_resp = studio_client.post(
        "/api/studio/chat/send",
        json={
            "thread_id": "orchestrator",
            "content": "@john @sarah Ship the Studio 3.0 API contract and ReactFlow Org Chart sync",
        },
    )
    assert send_resp.status_code == 200
    body = send_resp.json()

    assert body["user_message"]["role"] == "user"
    reply = body["reply_message"]
    assert reply["role"] == "orchestrator"
    assert "Provider answer for the request." in reply["content"]
    assert "no code, tests, or other task work ran" in reply["content"]
    assert "dispatched" not in reply["content"].lower()
    assert len(reply["delegations"]) == 2
    delegated_ids = {d["agentId"] for d in reply["delegations"]}
    assert delegated_ids == {"python-dev", "react-dev"}
    assert len(reply["ragCitations"]) >= 1
    assert len(reply["thoughtSteps"]) >= 2
    assert [tc["toolName"] for tc in reply["toolCalls"]] == ["task_record_create"]

    # Verify real tasks were created
    assert len(body["created_tasks"]) == 2
    assert all(
        task["status"] == "pending" and task["progress"] == 0
        for task in body["created_tasks"]
    )
    assert all(
        d["status"] == "queued" and d["progress"] == 0 for d in reply["delegations"]
    )
    created_task_ids = {t["id"] for t in body["created_tasks"]}
    all_tasks = studio_client.get("/api/studio/tasks").json()
    assert created_task_ids.issubset({t["id"] for t in all_tasks})

    # Verify mirrored delegation notices appeared in python-dev and react-dev threads
    py_msgs = studio_client.get("/api/studio/chat/python-dev/messages").json()
    assert any(
        m["role"] == "orchestrator" and "Studio 3.0 API contract" in m["content"]
        for m in py_msgs
    )

    react_msgs = studio_client.get("/api/studio/chat/react-dev/messages").json()
    assert any(
        m["role"] == "orchestrator" and "Studio 3.0 API contract" in m["content"]
        for m in react_msgs
    )

    # Verify orchestrator thread persisted user + reply messages
    orch_msgs = studio_client.get("/api/studio/chat/orchestrator/messages").json()
    assert any(m["id"] == body["user_message"]["id"] for m in orch_msgs)
    assert any(m["id"] == reply["id"] for m in orch_msgs)
    provider_lookup.assert_any_await("org_default", "claude")


# ---------------------------------------------------------------------------
# 7. Direct Agent Chat (Timezone Query + Continuous Chat Memory Promotion)
# ---------------------------------------------------------------------------


def test_direct_agent_chat_timezone_and_memory_promotion(
    studio_client: TestClient, monkeypatch
):
    thread_id = f"python-dev-test-{uuid4().hex}"
    provider_lookup = install_mock_claude(
        monkeypatch, text="Provider-backed preference response."
    )
    # 1. Real-time Los Angeles timezone query
    tz_resp = studio_client.post(
        "/api/studio/chat/send",
        json={
            "thread_id": thread_id,
            "agent_id": "python-dev",
            "content": "What time is it in Los Angeles?",
        },
    )
    assert tz_resp.status_code == 200
    tz_body = tz_resp.json()
    reply = tz_body["reply_message"]
    assert reply["role"] == "assistant"
    assert "America/Los_Angeles" in reply["content"]
    assert any(tz in reply["content"] for tz in ("PST", "PDT"))
    assert any(tc["toolName"] == "system_clock" for tc in reply["toolCalls"])
    assert tz_body["created_tasks"] == []

    # 2. Architectural / preference turn triggers chat memory promotion
    promo_resp = studio_client.post(
        "/api/studio/chat/send",
        json={
            "thread_id": thread_id,
            "agent_id": "python-dev",
            "content": (
                "Remember that I prefer typed FastAPI endpoint contracts and "
                "zero trust security policies on our database schema."
            ),
        },
    )
    assert promo_resp.status_code == 200
    promo_body = promo_resp.json()
    assert len(promo_body["promoted_insights"]) >= 1
    assert (
        "Provider-backed preference response." in promo_body["reply_message"]["content"]
    )
    provider_lookup.assert_any_await("org_default", "claude")
    promoted_tiers = {p["tier"] for p in promo_body["promoted_insights"]}
    assert "agent" in promoted_tiers

    # 3. Clear thread works cleanly
    clear_resp = studio_client.delete(f"/api/studio/chat/{thread_id}/messages")
    assert clear_resp.status_code == 200
    assert clear_resp.json()["status"] == "cleared"
    assert studio_client.get(f"/api/studio/chat/{thread_id}/messages").json() == []


def test_cleared_seeded_chat_thread_stays_empty_after_reload(
    studio_client: TestClient, monkeypatch
):
    thread_id = "python-dev"
    organization_id = f"org_clear_reload_{uuid4().hex}"
    seed_messages = [
        {**message, "id": f"clear_reload_{uuid4().hex}"}
        for message in studio_store.DEFAULT_CHAT_MESSAGES[thread_id]
    ]
    monkeypatch.setitem(studio_store.DEFAULT_CHAT_MESSAGES, thread_id, seed_messages)
    endpoint = f"/api/studio/chat/{thread_id}/messages"
    params = {"organization_id": organization_id}

    initial = studio_client.get(endpoint, params=params)
    assert initial.status_code == 200
    assert initial.json()

    clear_resp = studio_client.delete(endpoint, params=params)
    assert clear_resp.status_code == 200
    assert clear_resp.json()["deleted_count"] == len(seed_messages)

    reloaded = studio_client.get(endpoint, params=params)
    assert reloaded.status_code == 200
    assert reloaded.json() == []


def test_direct_agent_chat_reports_missing_provider_instead_of_fabricating_success(
    studio_client: TestClient, monkeypatch
):
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(studio_router, "ANTHROPIC_AVAILABLE", True)
    provider_lookup = AsyncMock(return_value=None)
    monkeypatch.setattr(
        studio_router.integrations_store, "get_integration_secret", provider_lookup
    )

    response = studio_client.post(
        "/api/studio/chat/send",
        json={"thread_id": "python-dev", "content": "Implement this feature."},
    )

    assert response.status_code == 503
    assert "not connected" in response.json()["detail"]
    assert "no response was generated" in response.json()["detail"].lower()
    provider_lookup.assert_any_await("org_default", "claude")


def test_direct_agent_chat_reports_provider_failure_without_fallback(
    studio_client: TestClient, monkeypatch
):
    install_mock_claude(monkeypatch, error=RuntimeError("provider unavailable"))

    response = studio_client.post(
        "/api/studio/chat/send",
        json={"thread_id": "python-dev", "content": "Implement this feature."},
    )

    assert response.status_code == 502
    assert "provider request failed" in response.json()["detail"].lower()
    assert "no response was generated" in response.json()["detail"].lower()


@pytest.mark.api
def test_custom_chat_thread_send_is_readable_after_reload(
    studio_client: TestClient, monkeypatch
):
    install_mock_claude(monkeypatch, text="Persisted provider response.")
    # The workflow runs this case in the API stage and then again in its full
    # diagnostic sweep against the same PostgreSQL database.
    thread_id = f"thread_persisted_regression_{uuid4().hex}"
    sent = studio_client.post(
        "/api/studio/chat/send",
        json={
            "thread_id": thread_id,
            "agent_id": "python-dev",
            "content": "Explain the persisted task state.",
        },
    )
    assert sent.status_code == 200, sent.text
    sent_body = sent.json()

    # A fresh GET reconstructs both durable messages from the thread's store.
    reloaded = studio_client.get(f"/api/studio/chat/{thread_id}/messages")
    assert reloaded.status_code == 200
    messages = reloaded.json()
    assert [message["id"] for message in messages] == [
        sent_body["user_message"]["id"],
        sent_body["reply_message"]["id"],
    ]
    assert messages[0]["content"] == "Explain the persisted task state."
    assert messages[1]["content"] == sent_body["reply_message"]["content"]


# ---------------------------------------------------------------------------
# 8. PostgreSQL DDL Auto-Creation & Seeding Path Verification
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_postgresql_auto_creates_six_tables_and_seeds():
    executed_sql: list[str] = []

    class FakeConn:
        async def execute(self, sql: str, *args):
            executed_sql.append(sql.strip())
            return "INSERT 0 1"

        async def fetchval(self, sql: str, *args):
            return 0

        async def fetch(self, sql: str, *args):
            return [{"payload": studio_store.DEFAULT_SQUADS[0]}]

    class FakeCtx:
        async def __aenter__(self):
            return FakeConn()

        async def __aexit__(self, exc_type, exc, tb):
            return False

    studio_store.reset_in_memory_store(reset_db_probe=True)
    with patch.object(studio_store, "get_db_connection", return_value=FakeCtx()):
        squads, mode = await studio_store._list_entity("squads", "org_pg_test")

    assert mode == "postgresql"
    assert len(squads) == 1
    ddl_joined = "\n".join(executed_sql)
    for table_name in (
        "studio_squads",
        "studio_humans",
        "studio_agents",
        "studio_blueprints",
        "studio_tasks",
        "studio_chat_messages",
    ):
        assert f"CREATE TABLE IF NOT EXISTS {table_name}" in ddl_joined
    studio_store.reset_in_memory_store(reset_db_probe=True)
