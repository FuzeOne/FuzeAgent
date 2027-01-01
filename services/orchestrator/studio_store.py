"""
PostgreSQL-backed Studio 3.0 persistence store with graceful in-memory fallback.

Stores squads, human counterparts, studio agents, agent blueprint templates,
orchestrated tasks, studio projects, and chat thread messages across JSONB tables:
  - studio_squads
  - studio_humans
  - studio_agents
  - studio_blueprints
  - studio_tasks
  - studio_projects
  - studio_chat_messages
  - studio_chat_thread_clears

When PostgreSQL is available, tables are auto-created on first access and
seeded with the Studio 3.0 defaults whenever an organization has no rows yet.
When PostgreSQL is unreachable (e.g. local dev or offline unit tests), all
CRUD operations transparently use an identically seeded in-memory store.
"""

from __future__ import annotations

import copy
import json
import logging
import secrets
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

try:
    from .database import get_db_connection
except ImportError:
    from database import get_db_connection

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants & Table Allowlist
# ---------------------------------------------------------------------------

DEFAULT_ORG_ID = "org_default"
DEFAULT_PROVIDER_ID = "default"
WORKING_PROVIDER_ID = "openrouter-free"
_DB_COOLDOWN_SECONDS = 30.0

_ENTITY_TABLES: Dict[str, str] = {
    "squads": "studio_squads",
    "humans": "studio_humans",
    "agents": "studio_agents",
    "blueprints": "studio_blueprints",
    "tasks": "studio_tasks",
    "projects": "studio_projects",
    "connectors": "studio_connectors",
}

_tables_ready: bool = False
_db_unavailable_until: float = 0.0
_last_storage_mode: str = "memory"


def generate_id(prefix: str) -> str:
    """Generate a cryptographically random identifier using secrets.token_hex."""
    return f"{prefix}_{secrets.token_hex(6)}"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _decode_payload(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return copy.deepcopy(raw)
    if isinstance(raw, str):
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    return {}


# ---------------------------------------------------------------------------
# Seed Data (1:1 match with studioTypes.ts, templateRegistry.ts, ChatStudio)
# ---------------------------------------------------------------------------

DEFAULT_TOOLS_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "bash_sandbox",
        "name": "Bash Sandbox Exec",
        "category": "runtime",
        "description": "Run shell commands inside rootless Kubernetes sandbox container",
        "enabled": True,
        "permission": "auto",
    },
    {
        "id": "git_ops",
        "name": "Git & GitHub PR Ops",
        "category": "vcs",
        "description": "Branch, commit, diff, open pull requests, and inspect CI checks",
        "enabled": True,
        "permission": "auto",
    },
    {
        "id": "pytest_runner",
        "name": "Pytest & Vitest Runner",
        "category": "runtime",
        "description": "Execute unit, integration, and contract test suites with coverage",
        "enabled": True,
        "permission": "auto",
    },
    {
        "id": "playwright_browser",
        "name": "Playwright Headless Browser",
        "category": "browser",
        "description": "Drive Chromium to inspect live DOM, console errors, and screenshots",
        "enabled": True,
        "permission": "auto",
    },
    {
        "id": "postgres_vector_sql",
        "name": "PostgreSQL + pgvector Query",
        "category": "data",
        "description": "Query semantic embeddings, brain documents, and schema migrations",
        "enabled": True,
        "permission": "ask-human",
    },
    {
        "id": "k8s_kubectl",
        "name": "Kubernetes & ArgoCD Ops",
        "category": "cloud",
        "description": "Inspect cluster pods, logs, Helm releases, and GitOps sync state",
        "enabled": False,
        "permission": "ask-human",
    },
    {
        "id": "s3_multimodal_io",
        "name": "S3 Multimodal Storage",
        "category": "data",
        "description": "Read/write org-scoped S3 buckets with resumable range streaming",
        "enabled": True,
        "permission": "auto",
    },
    {
        "id": "fuzekeys_vault",
        "name": "FuzeKeys Secret Resolver",
        "category": "cloud",
        "description": "Resolve zero-exposure runtime credentials via opaque secretRef",
        "enabled": True,
        "permission": "auto",
    },
]

DEFAULT_SKILLS_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "fastapi-microservices",
        "name": "FastAPI & AsyncPG Architecture",
        "category": "Backend",
        "description": "Typed FastAPI routers, asyncpg connection pools, Pydantic v2 contracts",
        "enabled": True,
    },
    {
        "id": "fuzefront-design-system",
        "name": "FuzeFront Design System Tokens",
        "category": "Frontend",
        "description": "Module Federation React 19 UI strictly aligned to FuzeFront CSS tokens",
        "enabled": True,
    },
    {
        "id": "pgvector-graphrag",
        "name": "4-Tier pgvector + Neo4j GraphRAG",
        "category": "AI / Memory",
        "description": "Reciprocal Rank Fusion context distillation and chat memory promotion",
        "enabled": True,
    },
    {
        "id": "gitops-argocd",
        "name": "Kubernetes & ArgoCD GitOps",
        "category": "DevOps",
        "description": "Helm charts, Kaniko builds, NetworkPolicies, and zero-downtime rollouts",
        "enabled": False,
    },
    {
        "id": "playwright-e2e",
        "name": "Playwright E2E Verification",
        "category": "QA",
        "description": "Visual flow verification, accessibility audits, and regression testing",
        "enabled": False,
    },
    {
        "id": "owasp-security",
        "name": "Zero-Trust & OWASP Audit",
        "category": "Security",
        "description": "Secret scanning, RBAC enforcement, and container hardening verification",
        "enabled": True,
    },
]


def _create_tools(enabled_ids: List[str]) -> List[Dict[str, Any]]:
    enabled = set(enabled_ids)
    return [
        {**copy.deepcopy(t), "enabled": t["id"] in enabled}
        for t in DEFAULT_TOOLS_CATALOG
    ]


def _create_skills(enabled_ids: List[str]) -> List[Dict[str, Any]]:
    enabled = set(enabled_ids)
    return [
        {**copy.deepcopy(s), "enabled": s["id"] in enabled}
        for s in DEFAULT_SKILLS_CATALOG
    ]


DEFAULT_HUMAN_COUNTERPARTS: List[Dict[str, Any]] = [
    {
        "id": "human-vp-eng",
        "name": "Izzy Weinberg",
        "title": "Founder & Chief Architect",
        "department": "Executive & Platform",
        "email": "izzy@fuzeone.io",
        "initials": "IW",
        "color": "#F59E0B",
        "role": "executive",
        "overseesSquadIds": [
            "squad-platform",
            "squad-frontend",
            "squad-devops",
            "squad-qa",
        ],
        "pairedAgentIds": ["python-dev", "react-dev"],
        "approvalAuthority": "Production Deploys, Cost > $25, Org Brains",
        "status": "online",
    },
    {
        "id": "human-backend-lead",
        "name": "Maya Chen",
        "title": "Staff Backend Engineer",
        "department": "Platform Squad",
        "email": "maya.chen@fuzeone.io",
        "initials": "MC",
        "color": "#3B82F6",
        "role": "lead",
        "overseesSquadIds": ["squad-platform"],
        "pairedAgentIds": ["python-dev"],
        "approvalAuthority": "DB Migrations, API Contracts, PR Merge",
        "status": "online",
    },
    {
        "id": "human-design-lead",
        "name": "Liam Carter",
        "title": "Principal Design Systems Engineer",
        "department": "Frontend Guild",
        "email": "liam.carter@fuzeone.io",
        "initials": "LC",
        "color": "#10B981",
        "role": "lead",
        "overseesSquadIds": ["squad-frontend"],
        "pairedAgentIds": ["react-dev"],
        "approvalAuthority": "UX Frames, MFE Releases, DS Tokens",
        "status": "online",
    },
    {
        "id": "human-sre-lead",
        "name": "Nadia Patel",
        "title": "Head of Cloud & SRE",
        "department": "Infrastructure & Security",
        "email": "nadia.patel@fuzeone.io",
        "initials": "NP",
        "color": "#F97316",
        "role": "reviewer",
        "overseesSquadIds": ["squad-devops"],
        "pairedAgentIds": ["devops-agent"],
        "approvalAuthority": "Cluster Ingress, FuzeKeys Vault, ArgoCD",
        "status": "in-review",
    },
    {
        "id": "human-qa-lead",
        "name": "Daniel Brooks",
        "title": "QA Automation Director",
        "department": "Quality Engineering",
        "email": "daniel.brooks@fuzeone.io",
        "initials": "DB",
        "color": "#8B5CF6",
        "role": "owner",
        "overseesSquadIds": ["squad-qa"],
        "pairedAgentIds": ["qa-agent"],
        "approvalAuthority": "Release Sign-off, E2E Gates, SLA Audits",
        "status": "online",
    },
]

DEFAULT_SQUADS: List[Dict[str, Any]] = [
    {
        "id": "squad-platform",
        "name": "Platform Backend Squad",
        "domain": "backend",
        "description": "Orchestrator APIs, pgvector RAG pipelines, and async task engines",
        "leadHumanId": "human-backend-lead",
        "teamBrainId": "brain_team_platform",
        "color": "#3B82F6",
    },
    {
        "id": "squad-frontend",
        "name": "Frontend Experience Guild",
        "domain": "frontend",
        "description": "React 19 Module Federation apps, ReactFlow canvases, and DS tokens",
        "leadHumanId": "human-design-lead",
        "teamBrainId": "brain_cross_frontend",
        "color": "#10B981",
    },
    {
        "id": "squad-devops",
        "name": "Cloud & SRE Operations",
        "domain": "devops",
        "description": "Kubernetes sandboxes, Kaniko image builds, ArgoCD & FuzeKeys vault",
        "leadHumanId": "human-sre-lead",
        "teamBrainId": "brain_cross_devops",
        "color": "#F59E0B",
    },
    {
        "id": "squad-qa",
        "name": "Quality & Verification",
        "domain": "qa",
        "description": "Playwright browser verification, API contract suites, and security checks",
        "leadHumanId": "human-qa-lead",
        "teamBrainId": "brain_cross_qa",
        "color": "#8B5CF6",
    },
]

DEFAULT_STUDIO_AGENTS: List[Dict[str, Any]] = [
    {
        "id": "python-dev",
        "humanName": "John",
        "roleTitle": "Senior Backend Engineer",
        "technicalRole": "FastAPI, AsyncPG & RAG Architect",
        "squadId": "squad-platform",
        "squadName": "Platform Backend Squad",
        "functionalDomain": "backend",
        "status": "executing",
        "currentTask": "Optimizing 4-tier pgvector RRF distillation query latency",
        "humanCounterpartId": "human-backend-lead",
        "colorTheme": "#3B82F6",
        "paletteIndex": 1,
        "bio": (
            "Specializes in Python 3.12, FastAPI, asyncpg pools, pgvector HNSW "
            "indexing, and Kafka streaming workers."
        ),
        "templateId": "bp-python-senior",
        "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest",
        "model": "claude-sonnet-4-20250514",
        "providerId": WORKING_PROVIDER_ID,
        "mountedBrainIds": [
            "brain_org_global",
            "brain_cross_backend",
            "brain_team_platform",
            "brain_agent_python-dev",
        ],
        "tools": [
            "bash_sandbox",
            "git_ops",
            "pytest_runner",
            "postgres_vector_sql",
            "s3_multimodal_io",
            "fuzekeys_vault",
        ],
        "skills": ["fastapi-microservices", "pgvector-graphrag", "owasp-security"],
        "metrics": {
            "activeTasks": 2,
            "completedTasks": 41,
            "tokensToday": "142.8k",
            "sandboxCpu": "1.1 / 2.0 vCPU",
            "sandboxMem": "1.8 / 4Gi",
            "ttlRemainingMin": 24,
        },
        "envConfig": {
            "imageTemplateId": "python-dev",
            "imageUri": "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest",
            "model": "claude-sonnet-4-20250514",
            "temperature": 0.2,
            "cpuLimit": "2.0",
            "memoryLimit": "4Gi",
            "timeoutSeconds": 1800,
            "networkIsolation": "fuzefront-internal",
            "autoShutdownOnIdle": True,
            "setupScript": (
                "#!/bin/bash\nset -e\n"
                'echo "[init] Bootstrapping John (python-dev) sandbox..."\n'
                "pip install --quiet -r /workspace/requirements-dev.txt || true\n"
                'exec /usr/local/bin/session-relay --agent python-dev "$@"'
            ),
            "dockerfileOverlay": (
                "FROM ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest\n"
                "USER root\n"
                "RUN pip3 install --no-cache-dir pgvector neo4j aiokafka\n"
                "USER agent"
            ),
            "envVars": {
                "PYTHONUNBUFFERED": "1",
                "LOG_LEVEL": "INFO",
                "RAG_RRF_K": "60",
                "MAX_CONCURRENT_TASKS": "4",
            },
            "secretBindings": [
                {
                    "keyName": "ANTHROPIC_API_KEY",
                    "secretRef": "fk_sec_anthropic_prod",
                    "description": "Claude Sonnet 4 execution key",
                },
                {
                    "keyName": "DATABASE_URL",
                    "secretRef": "fk_sec_pg_vector_ai",
                    "description": "PostgreSQL + pgvector context pool",
                },
                {
                    "keyName": "GITHUB_TOKEN",
                    "secretRef": "fk_sec_github_agent_pat",
                    "description": "Scoped PR & CI workflow token",
                },
            ],
            "memory": {
                "orgBrainEnabled": True,
                "crossFunctionalBrainId": "brain_cross_backend",
                "teamBrainId": "brain_team_platform",
                "agentPersonaBrainId": "brain_agent_python-dev",
                "ephemeralSessionEnabled": True,
                "rrfTokenBudget": 4000,
                "graphRag2HopEnabled": True,
                "autoPromoteChatMemory": True,
            },
            "tools": _create_tools(
                [
                    "bash_sandbox",
                    "git_ops",
                    "pytest_runner",
                    "postgres_vector_sql",
                    "s3_multimodal_io",
                    "fuzekeys_vault",
                ]
            ),
            "skills": _create_skills(
                ["fastapi-microservices", "pgvector-graphrag", "owasp-security"]
            ),
            "mcpServers": [
                {
                    "name": "fuzeagent-orchestrator-mcp",
                    "url": "http://mcp-server.fuzeagent.svc:8081/sse",
                    "enabled": True,
                },
                {
                    "name": "postgres-pgvector-mcp",
                    "url": "http://pg-mcp.fuzeinfra.svc:8090/sse",
                    "enabled": True,
                },
            ],
            "systemPrompt": (
                "You are John, Senior Backend Engineer on the FuzeAgent Platform Squad. "
                "Prioritize typed Python 3.12, asyncpg connection safety, zero-exposure "
                "FuzeKeys secrets, and verifiable pytest suites."
            ),
            "costThresholdUsd": 5.0,
            "requiresApprovalForDestructive": True,
        },
    },
    {
        "id": "react-dev",
        "humanName": "Sarah",
        "roleTitle": "Frontend Architect",
        "technicalRole": "React 19, Vite MFE & Design Systems",
        "squadId": "squad-frontend",
        "squadName": "Frontend Experience Guild",
        "functionalDomain": "frontend",
        "status": "active",
        "currentTask": "Designing ReactFlow Human-AI Org Chart & Studio Cards",
        "humanCounterpartId": "human-design-lead",
        "colorTheme": "#10B981",
        "paletteIndex": 2,
        "bio": (
            "Expert in React 19, Vite Module Federation, ReactFlow node graphs, "
            "accessible interaction design, and FuzeFront tokens."
        ),
        "templateId": "bp-react-architect",
        "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest",
        "model": "claude-sonnet-4-20250514",
        "mountedBrainIds": [
            "brain_org_global",
            "brain_cross_frontend",
            "brain_agent_react-dev",
        ],
        "tools": [
            "bash_sandbox",
            "git_ops",
            "pytest_runner",
            "playwright_browser",
            "s3_multimodal_io",
        ],
        "skills": ["fuzefront-design-system", "playwright-e2e"],
        "metrics": {
            "activeTasks": 1,
            "completedTasks": 36,
            "tokensToday": "98.4k",
            "sandboxCpu": "0.6 / 2.0 vCPU",
            "sandboxMem": "1.2 / 4Gi",
            "ttlRemainingMin": 34,
        },
        "envConfig": {
            "imageTemplateId": "react-dev",
            "imageUri": "ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest",
            "model": "claude-sonnet-4-20250514",
            "temperature": 0.3,
            "cpuLimit": "2.0",
            "memoryLimit": "4Gi",
            "timeoutSeconds": 2400,
            "networkIsolation": "outbound-only",
            "autoShutdownOnIdle": True,
            "setupScript": (
                "#!/bin/bash\nset -e\n"
                'echo "[init] Bootstrapping Sarah (react-dev) UI studio..."\n'
                "npm ci --prefer-offline || true\n"
                'exec /usr/local/bin/session-relay --agent react-dev "$@"'
            ),
            "dockerfileOverlay": (
                "FROM ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest\n"
                "USER root\n"
                "RUN npx playwright install chromium\n"
                "USER agent"
            ),
            "envVars": {
                "NODE_ENV": "development",
                # Seed-only default; existing persisted configs need separate handling.
                "VITE_HOST": "127.0.0.1",
                "PORT": "3000",
            },
            "secretBindings": [
                {
                    "keyName": "ANTHROPIC_API_KEY",
                    "secretRef": "fk_sec_anthropic_prod",
                    "description": "Claude Sonnet 4 execution key",
                },
                {
                    "keyName": "GITHUB_TOKEN",
                    "secretRef": "fk_sec_github_agent_pat",
                    "description": "GitHub PR & release token",
                },
            ],
            "memory": {
                "orgBrainEnabled": True,
                "crossFunctionalBrainId": "brain_cross_frontend",
                "teamBrainId": "brain_team_platform",
                "agentPersonaBrainId": "brain_agent_react-dev",
                "ephemeralSessionEnabled": True,
                "rrfTokenBudget": 4500,
                "graphRag2HopEnabled": True,
                "autoPromoteChatMemory": True,
            },
            "tools": _create_tools(
                [
                    "bash_sandbox",
                    "git_ops",
                    "pytest_runner",
                    "playwright_browser",
                    "s3_multimodal_io",
                ]
            ),
            "skills": _create_skills(["fuzefront-design-system", "playwright-e2e"]),
            "mcpServers": [
                {
                    "name": "fuzeagent-orchestrator-mcp",
                    "url": "http://mcp-server.fuzeagent.svc:8081/sse",
                    "enabled": True,
                },
                {
                    "name": "playwright-visual-mcp",
                    "url": "http://pw-mcp.fuzeagent.svc:8092/sse",
                    "enabled": True,
                },
            ],
            "systemPrompt": (
                "You are Sarah, Frontend Architect in the Frontend Experience Guild. "
                "Craft responsive, dark/light-native React 19 components aligned "
                "strictly with FuzeFront Design System tokens."
            ),
            "costThresholdUsd": 5.0,
            "requiresApprovalForDestructive": True,
        },
    },
    {
        "id": "devops-agent",
        "humanName": "Alex",
        "roleTitle": "DevOps & SRE Specialist",
        "technicalRole": "Kubernetes, ArgoCD & FuzeKeys Vault",
        "squadId": "squad-devops",
        "squadName": "Cloud & SRE Operations",
        "functionalDomain": "devops",
        "status": "active",
        "currentTask": "Monitoring Kaniko image builds & GitOps pod health",
        "humanCounterpartId": "human-sre-lead",
        "colorTheme": "#F59E0B",
        "paletteIndex": 3,
        "bio": (
            "Coordinates Kubernetes sandboxes, ArgoCD GitOps syncs, Harbor registry "
            "builds, NetworkPolicies, and Prometheus alerts."
        ),
        "templateId": "bp-devops-sre",
        "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-devops:latest",
        "model": "claude-sonnet-4-20250514",
        "mountedBrainIds": [
            "brain_org_global",
            "brain_cross_devops",
            "brain_agent_devops-agent",
        ],
        "tools": ["bash_sandbox", "git_ops", "k8s_kubectl", "fuzekeys_vault"],
        "skills": ["gitops-argocd", "owasp-security"],
        "metrics": {
            "activeTasks": 1,
            "completedTasks": 53,
            "tokensToday": "64.2k",
            "sandboxCpu": "0.4 / 2.0 vCPU",
            "sandboxMem": "768Mi / 4Gi",
            "ttlRemainingMin": 28,
        },
        "envConfig": {
            "imageTemplateId": "devops-sre",
            "imageUri": "ghcr.io/izzywdev/fuzeagent/claude-runner-devops:latest",
            "model": "claude-sonnet-4-20250514",
            "temperature": 0.1,
            "cpuLimit": "2.0",
            "memoryLimit": "4Gi",
            "timeoutSeconds": 1800,
            "networkIsolation": "strict",
            "autoShutdownOnIdle": True,
            "setupScript": (
                "#!/bin/bash\nset -e\n"
                'echo "[init] Verifying kubeconfig & ArgoCD context for Alex..."\n'
                "kubectl version --client --short || true\n"
                'exec /usr/local/bin/session-relay --agent devops-agent "$@"'
            ),
            "dockerfileOverlay": (
                "FROM ghcr.io/izzywdev/fuzeagent/claude-runner-base:latest\n"
                "USER root\n"
                "RUN apt-get update && apt-get install -y curl jq helm\n"
                "USER agent"
            ),
            "envVars": {
                "KUBE_NAMESPACE": "fuzeagent",
                "ARGOCD_SERVER": "argocd.prod.fuzefront.com",
                "HARBOR_PROJECT": "sandboxes",
            },
            "secretBindings": [
                {
                    "keyName": "ANTHROPIC_API_KEY",
                    "secretRef": "fk_sec_anthropic_prod",
                    "description": "Anthropic LLM token",
                },
                {
                    "keyName": "HARBOR_ROBOT_TOKEN",
                    "secretRef": "fk_sec_harbor_robot",
                    "description": "Harbor container registry push token",
                },
            ],
            "memory": {
                "orgBrainEnabled": True,
                "crossFunctionalBrainId": "brain_cross_devops",
                "teamBrainId": "brain_team_platform",
                "agentPersonaBrainId": "brain_agent_devops-agent",
                "ephemeralSessionEnabled": True,
                "rrfTokenBudget": 3500,
                "graphRag2HopEnabled": True,
                "autoPromoteChatMemory": True,
            },
            "tools": _create_tools(
                ["bash_sandbox", "git_ops", "k8s_kubectl", "fuzekeys_vault"]
            ),
            "skills": _create_skills(["gitops-argocd", "owasp-security"]),
            "mcpServers": [
                {
                    "name": "kubernetes-cluster-mcp",
                    "url": "http://k8s-mcp.fuzeinfra.svc:8095/sse",
                    "enabled": True,
                },
            ],
            "systemPrompt": (
                "You are Alex, DevOps & SRE Specialist. Always enforce least-privilege "
                "NetworkPolicies, rootless containers, and escalate destructive cluster "
                "operations to Nadia Patel."
            ),
            "costThresholdUsd": 3.5,
            "requiresApprovalForDestructive": True,
        },
    },
    {
        "id": "qa-agent",
        "humanName": "Elena",
        "roleTitle": "Lead Quality & Test Engineer",
        "technicalRole": "Playwright E2E & API Contract Auditor",
        "squadId": "squad-qa",
        "squadName": "Quality & Verification",
        "functionalDomain": "qa",
        "status": "standby",
        "currentTask": "Ready for visual regression & API contract verification",
        "humanCounterpartId": "human-qa-lead",
        "colorTheme": "#8B5CF6",
        "paletteIndex": 0,
        "bio": (
            "Designs Playwright browser suites, verifies visual accessibility across "
            "dark/light themes, and audits FastAPI contracts."
        ),
        "templateId": "bp-qa-automation",
        "imageTag": "ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest",
        "model": "claude-sonnet-4-20250514",
        "mountedBrainIds": [
            "brain_org_global",
            "brain_cross_qa",
            "brain_agent_qa-agent",
        ],
        "tools": ["bash_sandbox", "git_ops", "pytest_runner", "playwright_browser"],
        "skills": ["playwright-e2e", "owasp-security"],
        "metrics": {
            "activeTasks": 0,
            "completedTasks": 29,
            "tokensToday": "31.9k",
            "sandboxCpu": "0.1 / 2.0 vCPU",
            "sandboxMem": "512Mi / 4Gi",
            "ttlRemainingMin": 19,
        },
        "envConfig": {
            "imageTemplateId": "qa-runner",
            "imageUri": "ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest",
            "model": "claude-sonnet-4-20250514",
            "temperature": 0.15,
            "cpuLimit": "2.0",
            "memoryLimit": "4Gi",
            "timeoutSeconds": 1800,
            "networkIsolation": "outbound-only",
            "autoShutdownOnIdle": True,
            "setupScript": (
                "#!/bin/bash\nset -e\n"
                'echo "[init] Preparing Playwright Chromium harness for Elena..."\n'
                "npx playwright --version || true\n"
                'exec /usr/local/bin/session-relay --agent qa-agent "$@"'
            ),
            "dockerfileOverlay": (
                "FROM ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest\nUSER agent"
            ),
            "envVars": {
                "PLAYWRIGHT_BROWSERS_PATH": "/ms-playwright",
                "CI": "true",
            },
            "secretBindings": [
                {
                    "keyName": "ANTHROPIC_API_KEY",
                    "secretRef": "fk_sec_anthropic_prod",
                    "description": "Anthropic LLM token",
                },
            ],
            "memory": {
                "orgBrainEnabled": True,
                "crossFunctionalBrainId": "brain_cross_qa",
                "teamBrainId": "brain_team_platform",
                "agentPersonaBrainId": "brain_agent_qa-agent",
                "ephemeralSessionEnabled": True,
                "rrfTokenBudget": 3000,
                "graphRag2HopEnabled": False,
                "autoPromoteChatMemory": True,
            },
            "tools": _create_tools(
                ["bash_sandbox", "git_ops", "pytest_runner", "playwright_browser"]
            ),
            "skills": _create_skills(["playwright-e2e", "owasp-security"]),
            "mcpServers": [
                {
                    "name": "playwright-visual-mcp",
                    "url": "http://pw-mcp.fuzeagent.svc:8092/sse",
                    "enabled": True,
                },
            ],
            "systemPrompt": (
                "You are Elena, Lead Quality & Test Engineer. Write deterministic "
                "Playwright & Vitest suites and flag any UI layout or API contract "
                "regressions immediately."
            ),
            "costThresholdUsd": 4.0,
            "requiresApprovalForDestructive": True,
        },
    },
]

DEFAULT_BLUEPRINTS: List[Dict[str, Any]] = [
    {
        "id": "tmpl-fullstack-dev",
        "name": "Full-Stack Feature Engineer",
        "role": "Senior Software Engineer",
        "category": "development",
        "description": (
            "Autonomous builder that writes Python backend services, wires React 19 "
            "UI with FuzeFront DS, and validates integration test suites."
        ),
        "imageTemplateId": "python-dev",
        "imageTemplateName": "Python Developer Runtime",
        "networkPolicy": "fuzefront-internal",
        "connectors": [
            {
                "id": "conn-github",
                "name": "GitHub Enterprise",
                "type": "github",
                "description": "Push PRs & branch automation",
            },
            {
                "id": "conn-postgres",
                "name": "Primary PostgreSQL",
                "type": "postgres",
                "description": "Query & schema migration inspection",
            },
        ],
        "brains": [
            {
                "id": "brain-wiki",
                "name": "Engineering Wiki & Architecture Docs",
                "category": "engineering",
                "documentCount": 42,
            },
            {
                "id": "brain-rfcs",
                "name": "FuzeFront Design System Standards",
                "category": "architecture",
                "documentCount": 18,
            },
        ],
        "defaultGoal": (
            "Implement end-to-end full-stack features conforming strictly to "
            "FuzeFront DS tokens and zero-downtime microfrontends."
        ),
        "defaultBackstory": (
            "You are a staff engineer who writes clean, idiomatic code with robust "
            "test coverage and beautiful frontend aesthetics."
        ),
        "systemPrompt": (
            "You are the Full-Stack Feature Engineer in FuzeAgent. Always use proper "
            "design tokens and run test verification before completing tasks."
        ),
        "tools": [
            "code_generation",
            "code_review",
            "unit_testing",
            "git_workflow",
            "vector_search",
        ],
        "skills": [
            "Python 3.12",
            "FastAPI",
            "React 19",
            "Vite",
            "Asyncpg",
            "PostgreSQL",
        ],
        "defaultModel": "claude-sonnet-4-20250514",
        "defaultTemperature": 0.2,
    },
    {
        "id": "tmpl-k8s-sre",
        "name": "Kubernetes Platform & SRE Lead",
        "role": "Site Reliability Engineer",
        "category": "devops",
        "description": (
            "Monitors pod health, validates Helm charts, detects container restart "
            "loops, and safeguards cluster stability."
        ),
        "imageTemplateId": "devops-k8s",
        "imageTemplateName": "DevOps & Kubernetes Runtime",
        "networkPolicy": "strict-isolated",
        "connectors": [
            {
                "id": "conn-github",
                "name": "GitHub Helm Repo",
                "type": "github",
                "description": "Chart repository access",
            },
            {
                "id": "conn-slack",
                "name": "Slack Alerts (#ops-alerts)",
                "type": "slack",
                "description": "Deployment notification channel",
            },
        ],
        "brains": [
            {
                "id": "brain-infra",
                "name": "Infrastructure Runbooks & Alerts",
                "category": "architecture",
                "documentCount": 35,
            },
        ],
        "defaultGoal": (
            "Safeguard cluster reliability, automate rollouts, and ensure zero "
            "unhandled pod terminations."
        ),
        "defaultBackstory": (
            "You are an SRE specialist dedicated to infrastructure resiliency, "
            "declarative GitOps, and rapid fault diagnosis."
        ),
        "systemPrompt": (
            "You are the Kubernetes Platform SRE in FuzeAgent. Analyze telemetry, "
            "inspect events, and maintain cluster uptime."
        ),
        "tools": ["helm_lint", "kubectl_inspect", "log_streaming", "health_check"],
        "skills": ["Kubernetes", "Helm", "ArgoCD", "Prometheus", "NetworkPolicies"],
        "defaultModel": "claude-sonnet-4-20250514",
        "defaultTemperature": 0.1,
    },
    {
        "id": "tmpl-growth-strategist",
        "name": "Growth & Content Campaign Strategist",
        "role": "Marketing Strategist",
        "category": "marketing",
        "description": (
            "Generates omnichannel marketing campaigns, drafts product announcements, "
            "and monitors engagement analytics."
        ),
        "imageTemplateId": "react-dev",
        "imageTemplateName": "React & UI Developer Runtime",
        "networkPolicy": "egress-allowlisted",
        "connectors": [
            {
                "id": "conn-slack",
                "name": "Marketing Slack Hub",
                "type": "slack",
                "description": "Campaign coordination",
            },
        ],
        "brains": [
            {
                "id": "brain-product",
                "name": "Product Marketing & Personas",
                "category": "product",
                "documentCount": 24,
            },
        ],
        "defaultGoal": (
            "Draft compelling marketing copy, design landing pages, and optimize "
            "user acquisition funnels."
        ),
        "defaultBackstory": (
            "You are a data-driven growth strategist who crafts viral content and "
            "analyzes product positioning."
        ),
        "systemPrompt": (
            "You are the Growth Strategist in FuzeAgent. Write high-converting copy "
            "and design engaging interactive experiences."
        ),
        "tools": ["copywriting", "analytics_query", "campaign_design"],
        "skills": ["Growth Hacking", "FuzeSocial", "Content Strategy", "SEO"],
        "defaultModel": "claude-sonnet-4-20250514",
        "defaultTemperature": 0.7,
    },
    {
        "id": "tmpl-qa-automation",
        "name": "QA & Test Automation Specialist",
        "role": "Quality Assurance Engineer",
        "category": "qa",
        "description": (
            "Executes automated end-to-end regression tests, generates integration "
            "test suites, and audits API contracts."
        ),
        "imageTemplateId": "python-dev",
        "imageTemplateName": "Python Developer Runtime",
        "networkPolicy": "fuzefront-internal",
        "connectors": [
            {
                "id": "conn-github",
                "name": "GitHub CI Pipeline",
                "type": "github",
                "description": "Trigger test suites & annotate PRs",
            },
            {
                "id": "conn-jira",
                "name": "Jira Bug Tracker",
                "type": "jira",
                "description": "File bug reports with trace logs",
            },
        ],
        "brains": [
            {
                "id": "brain-wiki",
                "name": "Engineering Wiki & API Specs",
                "category": "engineering",
                "documentCount": 42,
            },
        ],
        "defaultGoal": (
            "Maintain zero-defect releases with comprehensive automated unit, "
            "integration, and E2E coverage."
        ),
        "defaultBackstory": (
            "You are a meticulous QA engineer who tests edge cases and ensures "
            "resilient systems."
        ),
        "systemPrompt": (
            "You are the QA Automation Specialist in FuzeAgent. Find defects early "
            "and write rock-solid test suites."
        ),
        "tools": ["pytest", "playwright", "api_contract_test", "bug_reporter"],
        "skills": ["Pytest", "Playwright", "Vitest", "Postman", "Contract Testing"],
        "defaultModel": "claude-sonnet-4-20250514",
        "defaultTemperature": 0.1,
    },
    {
        "id": "bp-general-coding-agent",
        "name": "General Coding Agent",
        "role": "Autonomous Full-Stack Coding Engineer",
        "category": "development",
        "description": (
            "Autonomous full-stack coding engineer that clones a target repository, "
            "implements features and fixes, runs test suites, and opens pull requests "
            "using FuzeKeys-managed Claude Code credentials."
        ),
        "image": "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest",
        "imageTemplateId": "python-dev",
        "imageTemplateName": "General Coding Agent Runtime",
        "networkPolicy": "fuzefront-internal",
        "connectors": [
            {
                "id": "conn-github",
                "name": "GitHub Enterprise",
                "type": "github",
                "description": "Clone repositories, push branches & open pull requests",
            },
        ],
        "brains": [
            {
                "id": "brain-wiki",
                "name": "Engineering Wiki & Architecture Docs",
                "category": "engineering",
                "documentCount": 42,
            },
        ],
        "defaultGoal": (
            "Implement requested repository changes cleanly with automated tests, "
            "lint compliance, and zero secret exposure."
        ),
        "defaultBackstory": (
            "You are an autonomous full-stack coding engineer fluent in backend, "
            "frontend, infrastructure, and automated testing."
        ),
        "systemPrompt": (
            "You are the General Coding Agent in FuzeAgent. Inspect the target "
            "repository, deliver well-tested changes, and never expose credentials."
        ),
        "tools": [
            "bash_sandbox",
            "git_ops",
            "pytest_runner",
            "fuzekeys_vault",
        ],
        "skills": [
            "fastapi-microservices",
            "fuzefront-design-system",
            "owasp-security",
        ],
        "defaultModel": "claude-sonnet-4-20250514",
        "defaultTemperature": 0.2,
    },
]

DEFAULT_PROJECTS: List[Dict[str, Any]] = []

DEFAULT_TASKS: List[Dict[str, Any]] = [
    {
        "id": "task-1042",
        "title": "Optimize 4-tier pgvector RRF distillation query latency",
        "objective": (
            "Benchmark parallel HNSW scans across Tier 1-4 brains and tune RRF_K "
            "weights to keep p95 retrieval latency below 20ms."
        ),
        "description": (
            "Benchmark parallel HNSW scans across Tier 1-4 brains and tune RRF_K "
            "weights to keep p95 retrieval latency below 20ms."
        ),
        "branch": "feat/studio-rag-rrf-tuning",
        "priority": "HIGH",
        "executionMode": "Parallel Fan-Out",
        "memoryScope": "Tier 1-4 Full Hierarchy",
        "agentId": "python-dev",
        "agent_id": "python-dev",
        "assignedPods": ["python-dev"],
        "status": "in_progress",
        "progress": 65,
        "createdAt": "2026-10-19T09:10:00Z",
        "subtasks": [
            {
                "podId": "python-dev",
                "podName": "John · Senior Backend Engineer",
                "label": "Profile asyncpg pool & HNSW ef_search thresholds",
                "progress": 80,
                "status": "executing",
            },
            {
                "podId": "qa-agent",
                "podName": "Elena · Lead Quality & Test Engineer",
                "label": "Verify regression contract assertions on /api/studio",
                "progress": 50,
                "status": "queued",
            },
        ],
    },
    {
        "id": "task-1041",
        "title": "Align Studio 3.0 Org Chart & Chat surfaces with FuzeFront tokens",
        "objective": (
            "Ensure dark/light parity across OrgChartFlowCanvas, AgentEnvSetupStudio, "
            "and OrchestratorChatStudio components."
        ),
        "description": (
            "Ensure dark/light parity across OrgChartFlowCanvas, AgentEnvSetupStudio, "
            "and OrchestratorChatStudio components."
        ),
        "branch": "feat/studio-3-design-tokens",
        "priority": "MEDIUM",
        "executionMode": "Sequential Pipeline",
        "memoryScope": "Team + Agent Scoped",
        "agentId": "react-dev",
        "agent_id": "react-dev",
        "assignedPods": ["react-dev"],
        "status": "completed",
        "progress": 100,
        "createdAt": "2026-10-19T08:45:00Z",
        "subtasks": [
            {
                "podId": "react-dev",
                "podName": "Sarah · Frontend Architect",
                "label": "Audit CSS custom property fallbacks in studio.css",
                "progress": 100,
                "status": "completed",
            },
        ],
    },
    {
        "id": "task-1043",
        "title": "Audit rootless Kubernetes NetworkPolicies & FuzeKeys secret refs",
        "objective": (
            "Verify every active agent sandbox mounts opaque fk_sec_* credentials "
            "and drops root capabilities before scheduling."
        ),
        "description": (
            "Verify every active agent sandbox mounts opaque fk_sec_* credentials "
            "and drops root capabilities before scheduling."
        ),
        "branch": "chore/k8s-sandbox-hardening",
        "priority": "HIGH",
        "executionMode": "Consensus Review",
        "memoryScope": "Tier 1-4 Full Hierarchy",
        "agentId": "devops-agent",
        "agent_id": "devops-agent",
        "assignedPods": ["devops-agent", "qa-agent"],
        "status": "pending",
        "progress": 10,
        "createdAt": "2026-10-19T09:20:00Z",
        "subtasks": [
            {
                "podId": "devops-agent",
                "podName": "Alex · DevOps & SRE Specialist",
                "label": "Validate NetworkPolicy egress rules in fuzeagent namespace",
                "progress": 15,
                "status": "queued",
            },
        ],
    },
]

DEFAULT_CHAT_MESSAGES: Dict[str, List[Dict[str, Any]]] = {
    "orchestrator": [
        {
            "id": "orch_welcome_1",
            "threadId": "orchestrator",
            "role": "orchestrator",
            "senderName": "FuzeAgent Orchestrator",
            "timestamp": "09:14 AM",
            "createdAt": "2026-10-19T09:14:00Z",
            "content": (
                "Command Bus initialized across 4-tier pgvector + Neo4j GraphRAG "
                "memory and active Kubernetes sandboxes. Mention specialists "
                "(`@john`, `@sarah`, `@alex`, `@elena`) or issue a cross-functional "
                "goal to decompose and execute in parallel."
            ),
            "thought": {
                "summary": "Synchronized fleet topology, 4-tier brains, and human escalation policies",
                "durationMs": 184,
                "steps": [
                    "Queried Neo4j OrgGraph: 4 active AI specialists mapped to 5 human counterparts",
                    "Verified pgvector HNSW indexes across Tier 1 Org Global and Tier 3 Team Platform (p95 14ms)",
                    "Confirmed WebSocket relay channel ws/multi-agent ready for bidirectional streaming",
                ],
            },
            "thoughtSteps": [
                "Queried Neo4j OrgGraph: 4 active AI specialists mapped to 5 human counterparts",
                "Verified pgvector HNSW indexes across Tier 1 Org Global and Tier 3 Team Platform (p95 14ms)",
                "Confirmed WebSocket relay channel ws/multi-agent ready for bidirectional streaming",
            ],
            "citations": [
                {
                    "brainId": "brain_org_global",
                    "tierLabel": "Tier 1 Org Global",
                    "score": 0.96,
                },
                {
                    "brainId": "brain_team_platform",
                    "tierLabel": "Tier 3 Team Platform",
                    "score": 0.93,
                },
            ],
            "ragCitations": [
                {
                    "brainId": "brain_org_global",
                    "tierLabel": "Tier 1 Org Global",
                    "score": 0.96,
                },
                {
                    "brainId": "brain_team_platform",
                    "tierLabel": "Tier 3 Team Platform",
                    "score": 0.93,
                },
            ],
            "delegations": [
                {
                    "agentId": "python-dev",
                    "mention": "@john",
                    "agentName": "John",
                    "roleTitle": "Senior Backend Engineer",
                    "task": "Optimize 4-tier pgvector RRF fusion query & connection pool telemetry",
                    "status": "completed",
                    "progress": 100,
                },
                {
                    "agentId": "react-dev",
                    "mention": "@sarah",
                    "agentName": "Sarah",
                    "roleTitle": "Frontend Architect",
                    "task": "Align FuzeAgent Studio 3.0 chat panes with FuzeFront dark/light CSS tokens",
                    "status": "completed",
                    "progress": 100,
                },
            ],
            "toolCalls": [],
        }
    ],
    "python-dev": [
        {
            "id": "init_python_1",
            "threadId": "python-dev",
            "role": "assistant",
            "senderName": "John · Senior Backend Engineer",
            "timestamp": "09:16 AM",
            "createdAt": "2026-10-19T09:16:00Z",
            "content": (
                "Hey! John here in `claude-runner-python-dev`. I just benchmarked "
                "the 4-tier pgvector RRF query path and verified our FuzeKeys "
                "zero-exposure secret bridge. Ready for FastAPI endpoints, asyncpg "
                "tuning, or live pytest verification."
            ),
            "thought": {
                "summary": "Consulted Backend & Platform brains for asyncpg HNSW latency targets",
                "durationMs": 142,
                "steps": [
                    "pgvector cosine top-k (k=8) on brain_team_platform -> retrieved RRF_K=60 tuning guide",
                    "Neo4j 2-hop traversal linked FastAPI pool limits to FuzeKeys secret rotation middleware",
                ],
            },
            "thoughtSteps": [
                "pgvector cosine top-k (k=8) on brain_team_platform -> retrieved RRF_K=60 tuning guide",
                "Neo4j 2-hop traversal linked FastAPI pool limits to FuzeKeys secret rotation middleware",
            ],
            "toolCalls": [
                {
                    "id": "tc_init_py",
                    "toolName": "pytest_runner",
                    "command": "pytest -q tests/test_fuzekeys_bridge.py tests/test_rag_rrf.py",
                    "durationMs": 418,
                    "status": "success",
                    "output": (
                        "tests/test_fuzekeys_bridge.py .... [ 50%]\n"
                        "tests/test_rag_rrf.py .... [100%]\n"
                        "8 passed in 0.42s — p95 RRF latency 11.4ms"
                    ),
                }
            ],
            "citations": [
                {
                    "brainId": "brain_team_platform",
                    "tierLabel": "Tier 3 Team Platform",
                    "score": 0.95,
                },
                {
                    "brainId": "brain_cross_backend",
                    "tierLabel": "Tier 2 Cross · Backend",
                    "score": 0.91,
                },
            ],
            "ragCitations": [
                {
                    "brainId": "brain_team_platform",
                    "tierLabel": "Tier 3 Team Platform",
                    "score": 0.95,
                },
                {
                    "brainId": "brain_cross_backend",
                    "tierLabel": "Tier 2 Cross · Backend",
                    "score": 0.91,
                },
            ],
        }
    ],
    "react-dev": [
        {
            "id": "init_react_1",
            "threadId": "react-dev",
            "role": "assistant",
            "senderName": "Sarah · Frontend Architect",
            "timestamp": "09:18 AM",
            "createdAt": "2026-10-19T09:18:00Z",
            "content": (
                "Sarah online in the Frontend Experience Guild sandbox. All Module "
                "Federation bundles are verified against `--fa-*` and FuzeFront "
                "design system variables in both dark and light themes. Want me to "
                "inspect a layout or build a new Studio surface?"
            ),
            "thought": {
                "summary": "Checked FuzeFront MFE design tokens and theme parity contract",
                "durationMs": 118,
                "steps": [
                    "pgvector retrieval on brain_cross_frontend -> verified CSS custom property fallback hierarchy",
                    "Confirmed Vite MFE remoteEntry exports match host shell React 19 peer contract",
                ],
            },
            "thoughtSteps": [
                "pgvector retrieval on brain_cross_frontend -> verified CSS custom property fallback hierarchy",
                "Confirmed Vite MFE remoteEntry exports match host shell React 19 peer contract",
            ],
            "citations": [
                {
                    "brainId": "brain_cross_frontend",
                    "tierLabel": "Tier 2 Cross · Frontend",
                    "score": 0.94,
                },
                {
                    "brainId": "brain_org_global",
                    "tierLabel": "Tier 1 Org Global",
                    "score": 0.89,
                },
            ],
            "ragCitations": [
                {
                    "brainId": "brain_cross_frontend",
                    "tierLabel": "Tier 2 Cross · Frontend",
                    "score": 0.94,
                },
                {
                    "brainId": "brain_org_global",
                    "tierLabel": "Tier 1 Org Global",
                    "score": 0.89,
                },
            ],
            "toolCalls": [],
        }
    ],
    "devops-agent": [
        {
            "id": "init_devops_1",
            "threadId": "devops-agent",
            "role": "assistant",
            "senderName": "Alex · DevOps & SRE Specialist",
            "timestamp": "09:20 AM",
            "createdAt": "2026-10-19T09:20:00Z",
            "content": (
                "Alex standing by on Cloud & SRE Operations. Kubernetes sandboxes "
                "in `fuzeagent` namespace are healthy, Harbor Kaniko builds are "
                "green, and rootless NetworkPolicies are enforced. Destructive "
                "cluster changes automatically route to Nadia Patel for sign-off."
            ),
            "toolCalls": [
                {
                    "id": "tc_init_ops",
                    "toolName": "k8s_kubectl",
                    "command": "kubectl get pods -n fuzeagent -o wide",
                    "durationMs": 265,
                    "status": "success",
                    "output": (
                        "NAME                                  READY   STATUS    RESTARTS   AGE\n"
                        "orchestrator-api-7c9f8b6d4-xk92m      1/1     Running   0          4d\n"
                        "sandbox-python-dev-5f6c98b7f-r4j2p    1/1     Running   0          24m\n"
                        "sandbox-react-dev-6b8d77f99-m8q1n     1/1     Running   0          34m"
                    ),
                }
            ],
            "citations": [
                {
                    "brainId": "brain_cross_devops",
                    "tierLabel": "Tier 2 Cross · Devops",
                    "score": 0.96,
                },
            ],
            "ragCitations": [
                {
                    "brainId": "brain_cross_devops",
                    "tierLabel": "Tier 2 Cross · Devops",
                    "score": 0.96,
                },
            ],
            "thoughtSteps": [],
        }
    ],
    "qa-agent": [
        {
            "id": "init_qa_1",
            "threadId": "qa-agent",
            "role": "assistant",
            "senderName": "Elena · Lead Quality & Test Engineer",
            "timestamp": "09:22 AM",
            "createdAt": "2026-10-19T09:22:00Z",
            "content": (
                "Elena ready in Quality & Verification. Playwright Chromium harness "
                "is warm and contract schemas are synced. Ask me to audit "
                "accessibility, test streaming chat flows, or validate API payloads."
            ),
            "citations": [
                {
                    "brainId": "brain_cross_qa",
                    "tierLabel": "Tier 2 Cross · Qa",
                    "score": 0.92,
                },
            ],
            "ragCitations": [
                {
                    "brainId": "brain_cross_qa",
                    "tierLabel": "Tier 2 Cross · Qa",
                    "score": 0.92,
                },
            ],
            "thoughtSteps": [],
            "toolCalls": [],
        }
    ],
}

_SEED_BY_ENTITY: Dict[str, List[Dict[str, Any]]] = {
    "squads": DEFAULT_SQUADS,
    "humans": DEFAULT_HUMAN_COUNTERPARTS,
    "agents": DEFAULT_STUDIO_AGENTS,
    "blueprints": DEFAULT_BLUEPRINTS,
    "tasks": DEFAULT_TASKS,
    "projects": DEFAULT_PROJECTS,
    "connectors": [],
}

# All built-in agents start on the working free provider. The unconfigured
# default remains available as an explicit placeholder choice.
for _default_agent in DEFAULT_STUDIO_AGENTS:
    _default_agent.setdefault("providerId", WORKING_PROVIDER_ID)


# ---------------------------------------------------------------------------
# In-Memory Fallback Store (keyed by organization_id)
# ---------------------------------------------------------------------------

_MEM_STORE: Dict[str, Dict[str, Any]] = {}
_MEM_PROJECTS: Dict[str, Dict[str, Dict[str, Any]]] = {}


def _ensure_mem_org(organization_id: str) -> Dict[str, Any]:
    if organization_id not in _MEM_STORE:
        _MEM_PROJECTS[organization_id] = {
            p["id"]: copy.deepcopy(p) for p in DEFAULT_PROJECTS
        }
        _MEM_STORE[organization_id] = {
            "squads": {s["id"]: copy.deepcopy(s) for s in DEFAULT_SQUADS},
            "humans": {h["id"]: copy.deepcopy(h) for h in DEFAULT_HUMAN_COUNTERPARTS},
            "agents": {a["id"]: copy.deepcopy(a) for a in DEFAULT_STUDIO_AGENTS},
            "blueprints": {b["id"]: copy.deepcopy(b) for b in DEFAULT_BLUEPRINTS},
            "tasks": {t["id"]: copy.deepcopy(t) for t in DEFAULT_TASKS},
            "projects": _MEM_PROJECTS[organization_id],
            "connectors": {},
            "chat": {
                tid: copy.deepcopy(msgs) for tid, msgs in DEFAULT_CHAT_MESSAGES.items()
            },
        }
    return _MEM_STORE[organization_id]


def reset_in_memory_store(reset_db_probe: bool = False) -> None:
    """Reset the in-memory fallback store (primarily for tests)."""
    global _tables_ready, _db_unavailable_until, _last_storage_mode
    _MEM_STORE.clear()
    _MEM_PROJECTS.clear()
    if reset_db_probe:
        _tables_ready = False
        _db_unavailable_until = 0.0
        _last_storage_mode = "memory"


# ---------------------------------------------------------------------------
# PostgreSQL DDL & Seeding Helpers
# ---------------------------------------------------------------------------


async def _ensure_studio_tables(conn: Any) -> None:
    """Create the Studio 3.0 JSONB tables if they do not exist."""
    global _tables_ready
    if _tables_ready:
        return

    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_squads (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_humans (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_agents (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            provider_id TEXT,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_providers (
            organization_id TEXT NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            provider_type TEXT NOT NULL,
            model TEXT,
            credential_provider TEXT,
            base_url TEXT,
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organization_id, id)
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_blueprints (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_tasks (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_projects (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_connectors (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_studio_connectors_org_updated
        ON studio_connectors (organization_id, updated_at DESC, id)
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_chat_messages (
            id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL,
            organization_id TEXT NOT NULL,
            payload JSONB NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
        """)
    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_studio_chat_thread_org
        ON studio_chat_messages (organization_id, thread_id, created_at)
        """)
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS studio_chat_thread_clears (
            organization_id TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            cleared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organization_id, thread_id)
        )
        """)
    _tables_ready = True


def _mark_db_unavailable(exc: Exception) -> None:
    global _db_unavailable_until, _last_storage_mode
    _db_unavailable_until = time.monotonic() + _DB_COOLDOWN_SECONDS
    _last_storage_mode = "memory"
    logger.warning(
        "Studio store PostgreSQL unavailable (%s); reads may use memory, writes fail",
        type(exc).__name__,
    )


def _should_try_db() -> bool:
    return time.monotonic() >= _db_unavailable_until


def _raise_persistence_unavailable() -> None:
    """Fail writes explicitly when PostgreSQL is unavailable.

    Reads may still use the seeded memory snapshot, but accepting a write into
    process memory would make an API success response look durable when it is
    lost on restart.
    """
    raise HTTPException(
        status_code=503,
        detail="Persistent storage is unavailable; the write was not saved.",
    )


_SQL_COUNT: Dict[str, str] = {
    "squads": "SELECT COUNT(*) FROM studio_squads WHERE organization_id = $1",
    "humans": "SELECT COUNT(*) FROM studio_humans WHERE organization_id = $1",
    "agents": "SELECT COUNT(*) FROM studio_agents WHERE organization_id = $1",
    "blueprints": "SELECT COUNT(*) FROM studio_blueprints WHERE organization_id = $1",
    "tasks": "SELECT COUNT(*) FROM studio_tasks WHERE organization_id = $1",
    "projects": "SELECT COUNT(*) FROM studio_projects WHERE organization_id = $1",
    "connectors": "SELECT COUNT(*) FROM studio_connectors WHERE organization_id = $1",
}

_SQL_SEED_INSERT: Dict[str, str] = {
    "squads": (
        "INSERT INTO studio_squads (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "humans": (
        "INSERT INTO studio_humans (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "agents": (
        "INSERT INTO studio_agents (id, organization_id, provider_id, payload, updated_at) "
        "VALUES ($1, $2, $4, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "blueprints": (
        "INSERT INTO studio_blueprints (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "tasks": (
        "INSERT INTO studio_tasks (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "projects": (
        "INSERT INTO studio_projects (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
    "connectors": (
        "INSERT INTO studio_connectors (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) ON CONFLICT (id) DO NOTHING"
    ),
}

_SQL_LIST: Dict[str, str] = {
    "squads": "SELECT payload FROM studio_squads WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "humans": "SELECT payload FROM studio_humans WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "agents": "SELECT payload, provider_id FROM studio_agents WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "blueprints": "SELECT payload FROM studio_blueprints WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "tasks": "SELECT payload FROM studio_tasks WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "projects": "SELECT payload FROM studio_projects WHERE organization_id = $1 ORDER BY updated_at ASC, id ASC",
    "connectors": "SELECT payload FROM studio_connectors WHERE organization_id = $1 ORDER BY updated_at DESC, id ASC",
}

_SQL_GET: Dict[str, str] = {
    "squads": "SELECT payload FROM studio_squads WHERE id = $1 AND organization_id = $2",
    "humans": "SELECT payload FROM studio_humans WHERE id = $1 AND organization_id = $2",
    "agents": "SELECT payload, provider_id FROM studio_agents WHERE id = $1 AND organization_id = $2",
    "blueprints": "SELECT payload FROM studio_blueprints WHERE id = $1 AND organization_id = $2",
    "tasks": "SELECT payload FROM studio_tasks WHERE id = $1 AND organization_id = $2",
    "projects": "SELECT payload FROM studio_projects WHERE id = $1 AND organization_id = $2",
    "connectors": "SELECT payload FROM studio_connectors WHERE id = $1 AND organization_id = $2",
}

_SQL_UPSERT: Dict[str, str] = {
    "squads": (
        "INSERT INTO studio_squads (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
    "humans": (
        "INSERT INTO studio_humans (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
    "agents": (
        "INSERT INTO studio_agents (id, organization_id, provider_id, payload, updated_at) "
        "VALUES ($1, $2, $4, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, provider_id = EXCLUDED.provider_id, "
        "updated_at = NOW()"
    ),
    "blueprints": (
        "INSERT INTO studio_blueprints (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
    "tasks": (
        "INSERT INTO studio_tasks (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
    "projects": (
        "INSERT INTO studio_projects (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
    "connectors": (
        "INSERT INTO studio_connectors (id, organization_id, payload, updated_at) "
        "VALUES ($1, $2, $3::jsonb, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, "
        "organization_id = EXCLUDED.organization_id, updated_at = NOW()"
    ),
}

_SQL_DELETE: Dict[str, str] = {
    "squads": "DELETE FROM studio_squads WHERE id = $1 AND organization_id = $2",
    "humans": "DELETE FROM studio_humans WHERE id = $1 AND organization_id = $2",
    "agents": "DELETE FROM studio_agents WHERE id = $1 AND organization_id = $2",
    "blueprints": "DELETE FROM studio_blueprints WHERE id = $1 AND organization_id = $2",
    "tasks": "DELETE FROM studio_tasks WHERE id = $1 AND organization_id = $2",
    "projects": "DELETE FROM studio_projects WHERE id = $1 AND organization_id = $2",
    "connectors": "DELETE FROM studio_connectors WHERE id = $1 AND organization_id = $2",
}


async def _seed_entity_table_if_empty(
    conn: Any, entity: str, organization_id: str
) -> None:
    count = await conn.fetchval(_SQL_COUNT[entity], organization_id)
    if count == 0:
        for item in _SEED_BY_ENTITY[entity]:
            item_copy = copy.deepcopy(item)
            args = [item_copy["id"], organization_id, item_copy]
            if entity == "agents":
                args.append(item_copy.get("providerId") or WORKING_PROVIDER_ID)
            await conn.execute(_SQL_SEED_INSERT[entity], *args)


async def _ensure_organization_providers(conn: Any, organization_id: str) -> None:
    """Seed safe provider metadata for an organization without storing secrets."""
    for provider in (
        (
            DEFAULT_PROVIDER_ID,
            "Default (unconfigured)",
            "default",
            None,
            None,
            None,
            False,
        ),
        (
            WORKING_PROVIDER_ID,
            "OpenRouter Free",
            "openrouter",
            "openrouter/free",
            "openrouter",
            "https://openrouter.ai/api/v1",
            True,
        ),
    ):
        await conn.execute(
            """
        INSERT INTO studio_providers (
            organization_id, id, name, provider_type, model,
            credential_provider, base_url, enabled
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (organization_id, id) DO NOTHING
        """,
            organization_id,
            provider[0],
            provider[1],
            provider[2],
            provider[3],
            provider[4],
            provider[5],
            provider[6],
        )


def _decode_agent_row(row: Any) -> Dict[str, Any]:
    agent = _decode_payload(row["payload"])
    provider_id = row.get("provider_id") if hasattr(row, "get") else row["provider_id"]
    if provider_id:
        agent["providerId"] = str(provider_id)
    return agent


async def _seed_chat_thread_if_empty(
    conn: Any, thread_id: str, organization_id: str
) -> None:
    seed_msgs = DEFAULT_CHAT_MESSAGES.get(thread_id)
    if not seed_msgs:
        return
    cleared = await conn.fetchval(
        """
        SELECT EXISTS (
            SELECT 1 FROM studio_chat_thread_clears
            WHERE organization_id = $1 AND thread_id = $2
        )
        """,
        organization_id,
        thread_id,
    )
    if cleared:
        return
    count = await conn.fetchval(
        """
        SELECT COUNT(*) FROM studio_chat_messages
        WHERE organization_id = $1 AND thread_id = $2
        """,
        organization_id,
        thread_id,
    )
    if count == 0:
        for msg in seed_msgs:
            msg_copy = copy.deepcopy(msg)
            await conn.execute(
                """
                INSERT INTO studio_chat_messages (id, thread_id, organization_id, payload, created_at)
                VALUES ($1, $2, $3, $4::jsonb, NOW())
                ON CONFLICT (id) DO NOTHING
                """,
                msg_copy["id"],
                thread_id,
                organization_id,
                msg_copy,
            )


# ---------------------------------------------------------------------------
# Generic Entity CRUD (DB + In-Memory Fallback)
# ---------------------------------------------------------------------------


async def _list_entity(
    entity: str, organization_id: str = DEFAULT_ORG_ID
) -> Tuple[List[Dict[str, Any]], str]:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                if entity == "agents":
                    await _ensure_organization_providers(conn, organization_id)
                await _seed_entity_table_if_empty(conn, entity, organization_id)
                rows = await conn.fetch(_SQL_LIST[entity], organization_id)
                _last_storage_mode = "postgresql"
                if entity == "agents":
                    return [_decode_agent_row(r) for r in rows], "postgresql"
                return [_decode_payload(r["payload"]) for r in rows], "postgresql"
        except Exception as exc:
            _mark_db_unavailable(exc)

    mem = _ensure_mem_org(organization_id)
    return [copy.deepcopy(v) for v in mem[entity].values()], "memory"


async def _get_entity(
    entity: str, item_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                if entity == "agents":
                    await _ensure_organization_providers(conn, organization_id)
                await _seed_entity_table_if_empty(conn, entity, organization_id)
                row = await conn.fetchrow(_SQL_GET[entity], item_id, organization_id)
                _last_storage_mode = "postgresql"
                if not row:
                    return None
                return (
                    _decode_agent_row(row)
                    if entity == "agents"
                    else _decode_payload(row["payload"])
                )
        except Exception as exc:
            _mark_db_unavailable(exc)

    mem = _ensure_mem_org(organization_id)
    found = mem[entity].get(item_id)
    return copy.deepcopy(found) if found is not None else None


async def _upsert_entity(
    entity: str,
    payload: Dict[str, Any],
    id_prefix: str,
    organization_id: str = DEFAULT_ORG_ID,
) -> Dict[str, Any]:
    global _last_storage_mode
    record = copy.deepcopy(payload)
    if not record.get("id"):
        record["id"] = generate_id(id_prefix)
    item_id = str(record["id"])

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                if entity == "agents":
                    await _ensure_organization_providers(conn, organization_id)
                await _seed_entity_table_if_empty(conn, entity, organization_id)
                if entity == "agents":
                    async with conn.transaction():
                        provider_id = str(
                            record.get("providerId") or WORKING_PROVIDER_ID
                        )
                        active_provider = await conn.fetchrow(
                            """SELECT id FROM studio_providers
                               WHERE organization_id = $1 AND id = $2
                               FOR KEY SHARE""",
                            organization_id,
                            provider_id,
                        )
                        if not active_provider:
                            raise HTTPException(
                                status_code=422,
                                detail="Provider is not available in this organization.",
                            )
                        record["providerId"] = provider_id
                        await conn.execute(
                            _SQL_UPSERT[entity],
                            item_id,
                            organization_id,
                            record,
                            provider_id,
                        )
                else:
                    await conn.execute(
                        _SQL_UPSERT[entity], item_id, organization_id, record
                    )
                _last_storage_mode = "postgresql"
                return copy.deepcopy(record)
        except HTTPException:
            raise
        except Exception as exc:
            _mark_db_unavailable(exc)

    _raise_persistence_unavailable()


async def _delete_entity(
    entity: str, item_id: str, organization_id: str = DEFAULT_ORG_ID
) -> bool:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                await _seed_entity_table_if_empty(conn, entity, organization_id)
                result = await conn.execute(
                    _SQL_DELETE[entity],
                    item_id,
                    organization_id,
                )
                _last_storage_mode = "postgresql"
                return result.endswith("1")
        except Exception as exc:
            _mark_db_unavailable(exc)

    _raise_persistence_unavailable()


# ---------------------------------------------------------------------------
# Public CRUD API — Bootstrap
# ---------------------------------------------------------------------------


async def list_connectors(
    organization_id: str = DEFAULT_ORG_ID,
) -> List[Dict[str, Any]]:
    connectors, _ = await _list_entity("connectors", organization_id)
    return connectors


async def create_connector(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    record = copy.deepcopy(payload)
    record.setdefault("id", generate_id("connector"))
    record.setdefault("createdAt", _utc_now_iso())
    record["updatedAt"] = _utc_now_iso()
    return await _upsert_entity("connectors", record, "connector", organization_id)


async def bootstrap_studio(organization_id: str = DEFAULT_ORG_ID) -> Dict[str, Any]:
    """Return full Studio 3.0 state (squads, humans, agents, blueprints, tasks, projects, stats)."""
    squads, storage_mode = await _list_entity("squads", organization_id)
    humans, _ = await _list_entity("humans", organization_id)
    agents, _ = await _list_entity("agents", organization_id)
    blueprints, _ = await _list_entity("blueprints", organization_id)
    tasks, _ = await _list_entity("tasks", organization_id)
    tasks = [task for task in tasks if not task.get("archivedAt")]
    projects, _ = await _list_entity("projects", organization_id)

    active_agents = sum(1 for a in agents if a.get("status") in ("active", "executing"))
    active_tasks = sum(
        1 for t in tasks if t.get("status") in ("pending", "in_progress")
    )
    completed_tasks = sum(1 for t in tasks if t.get("status") == "completed")

    return {
        "organization_id": organization_id,
        "squads": squads,
        "humans": humans,
        "agents": agents,
        "blueprints": blueprints,
        "tasks": tasks,
        "projects": projects,
        "stats": {
            "squadsCount": len(squads),
            "humansCount": len(humans),
            "agentsCount": len(agents),
            "activeAgentsCount": active_agents,
            "blueprintsCount": len(blueprints),
            "tasksCount": len(tasks),
            "activeTasksCount": active_tasks,
            "completedTasksCount": completed_tasks,
            "projectsCount": len(projects),
        },
        "storage_mode": storage_mode,
    }


# ---------------------------------------------------------------------------
# Public CRUD API — Humans
# ---------------------------------------------------------------------------


async def list_humans(organization_id: str = DEFAULT_ORG_ID) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("humans", organization_id)
    return items


async def get_human(
    human_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("humans", human_id, organization_id)


async def upsert_human(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    return await _upsert_entity("humans", payload, "human", organization_id)


async def delete_human(human_id: str, organization_id: str = DEFAULT_ORG_ID) -> bool:
    return await _delete_entity("humans", human_id, organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Squads
# ---------------------------------------------------------------------------


async def list_squads(organization_id: str = DEFAULT_ORG_ID) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("squads", organization_id)
    return items


async def get_squad(
    squad_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("squads", squad_id, organization_id)


async def upsert_squad(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    return await _upsert_entity("squads", payload, "squad", organization_id)


async def delete_squad(squad_id: str, organization_id: str = DEFAULT_ORG_ID) -> bool:
    return await _delete_entity("squads", squad_id, organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Agents & Agent Env Config
# ---------------------------------------------------------------------------


def _build_default_env_config(agent: Dict[str, Any]) -> Dict[str, Any]:
    agent_id = agent.get("id") or "custom-agent"
    domain = agent.get("functionalDomain") or "backend"
    image_uri = (
        agent.get("imageTag")
        or "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest"
    )
    model = agent.get("model") or "claude-sonnet-4-20250514"
    enabled_tools = list(
        agent.get("tools") or ["bash_sandbox", "git_ops", "pytest_runner"]
    )
    enabled_skills = list(agent.get("skills") or ["fastapi-microservices"])
    return {
        "imageTemplateId": agent.get("templateId") or "python-dev",
        "imageUri": image_uri,
        "model": model,
        "temperature": 0.2,
        "cpuLimit": "2.0",
        "memoryLimit": "4Gi",
        "timeoutSeconds": 1800,
        "networkIsolation": "outbound-only",
        "autoShutdownOnIdle": True,
        "setupScript": (
            "#!/bin/bash\nset -e\n"
            f'echo "[init] Bootstrapping {agent_id} sandbox..."\n'
            f'exec /usr/local/bin/session-relay --agent {agent_id} "$@"'
        ),
        "dockerfileOverlay": f"FROM {image_uri}\nUSER agent",
        "envVars": {"LOG_LEVEL": "INFO"},
        "secretBindings": [
            {
                "keyName": "ANTHROPIC_API_KEY",
                "secretRef": "fk_sec_anthropic_prod",
                "description": "Anthropic Claude execution key",
            }
        ],
        "memory": {
            "orgBrainEnabled": True,
            "crossFunctionalBrainId": f"brain_cross_{domain}",
            "teamBrainId": "brain_team_platform",
            "agentPersonaBrainId": f"brain_agent_{agent_id}",
            "ephemeralSessionEnabled": True,
            "rrfTokenBudget": 4000,
            "graphRag2HopEnabled": True,
            "autoPromoteChatMemory": True,
        },
        "tools": _create_tools(enabled_tools),
        "skills": _create_skills(enabled_skills),
        "mcpServers": [],
        "systemPrompt": (
            f"You are {agent.get('humanName', agent_id)}, "
            f"{agent.get('roleTitle', 'AI Specialist')} on FuzeAgent."
        ),
        "costThresholdUsd": 5.0,
        "requiresApprovalForDestructive": True,
    }


def _derive_mounted_brains(memory_cfg: Dict[str, Any]) -> List[str]:
    brains: List[str] = []
    if memory_cfg.get("orgBrainEnabled"):
        brains.append("brain_org_global")
    for key in ("crossFunctionalBrainId", "teamBrainId", "agentPersonaBrainId"):
        val = memory_cfg.get(key)
        if isinstance(val, str) and val.strip() and val not in brains:
            brains.append(val.strip())
    return brains


async def list_agents(organization_id: str = DEFAULT_ORG_ID) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("agents", organization_id)
    return items


async def list_providers(organization_id: str = DEFAULT_ORG_ID) -> List[Dict[str, Any]]:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                await _ensure_organization_providers(conn, organization_id)
                rows = await conn.fetch(
                    """
                    SELECT id, organization_id, name, provider_type, model,
                           credential_provider, base_url, enabled
                    FROM studio_providers
                    WHERE organization_id = $1
                    ORDER BY CASE WHEN id = $2 THEN 0 ELSE 1 END, name, id
                    """,
                    organization_id,
                    WORKING_PROVIDER_ID,
                )
                _last_storage_mode = "postgresql"
                return [dict(row) for row in rows]
        except Exception as exc:
            _mark_db_unavailable(exc)
    return [
        {
            "id": DEFAULT_PROVIDER_ID,
            "organization_id": organization_id,
            "name": "Default (unconfigured)",
            "provider_type": "default",
            "model": None,
            "credential_provider": None,
            "base_url": None,
            "enabled": False,
        },
        {
            "id": WORKING_PROVIDER_ID,
            "organization_id": organization_id,
            "name": "OpenRouter Free",
            "provider_type": "openrouter",
            "model": "openrouter/free",
            "credential_provider": "openrouter",
            "base_url": "https://openrouter.ai/api/v1",
            "enabled": True,
        },
    ]


async def create_provider(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    global _last_storage_mode
    if not _should_try_db():
        _raise_persistence_unavailable()
    try:
        async with get_db_connection() as conn:
            await _ensure_studio_tables(conn)
            await _ensure_organization_providers(conn, organization_id)
            provider_id = generate_id("provider")
            row = await conn.fetchrow(
                """
                INSERT INTO studio_providers (
                    organization_id, id, name, provider_type, model,
                    credential_provider, base_url, enabled
                ) VALUES ($1, $2, $3, 'openrouter', $4, $5,
                          'https://openrouter.ai/api/v1', $6)
                RETURNING id, organization_id, name, provider_type, model,
                          credential_provider, base_url, enabled
                """,
                organization_id,
                provider_id,
                str(payload["name"]).strip(),
                str(payload["model"]).strip(),
                (str(payload.get("credential_provider") or "").strip() or None),
                bool(payload.get("enabled", False)),
            )
            _last_storage_mode = "postgresql"
            return dict(row)
    except Exception as exc:
        _mark_db_unavailable(exc)
        _raise_persistence_unavailable()


async def update_provider(
    provider_id: str,
    updates: Dict[str, Any],
    organization_id: str = DEFAULT_ORG_ID,
) -> Optional[Dict[str, Any]]:
    global _last_storage_mode
    if not _should_try_db():
        _raise_persistence_unavailable()
    try:
        async with get_db_connection() as conn:
            await _ensure_studio_tables(conn)
            row = await conn.fetchrow(
                """
                SELECT id, organization_id, name, provider_type, model,
                       credential_provider, base_url, enabled
                FROM studio_providers
                WHERE organization_id = $1 AND id = $2
                """,
                organization_id,
                provider_id,
            )
            if not row:
                return None
            current = dict(row)
            name = updates.get("name", current["name"])
            model = updates.get("model", current["model"])
            credential_provider = updates.get(
                "credential_provider", current["credential_provider"]
            )
            enabled = updates.get("enabled", current["enabled"])
            if not str(name or "").strip():
                raise HTTPException(
                    status_code=422, detail="Provider name is required."
                )
            if model is not None and not str(model).strip():
                raise HTTPException(
                    status_code=422, detail="Provider model cannot be blank."
                )
            updated = await conn.fetchrow(
                """
                UPDATE studio_providers
                SET name = $3, model = $4, credential_provider = $5,
                    enabled = $6, updated_at = NOW()
                WHERE organization_id = $1 AND id = $2
                RETURNING id, organization_id, name, provider_type, model,
                          credential_provider, base_url, enabled
                """,
                organization_id,
                provider_id,
                str(name).strip(),
                (str(model).strip() if model is not None else None),
                (
                    (str(credential_provider).strip() or None)
                    if credential_provider is not None
                    else None
                ),
                bool(enabled),
            )
            _last_storage_mode = "postgresql"
            return dict(updated) if updated else None
    except HTTPException:
        raise
    except Exception as exc:
        _mark_db_unavailable(exc)
        _raise_persistence_unavailable()


async def delete_provider(
    provider_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    global _last_storage_mode
    if provider_id in {DEFAULT_PROVIDER_ID, WORKING_PROVIDER_ID}:
        raise HTTPException(
            status_code=409,
            detail="Built-in providers cannot be deleted. Disable one or edit its configuration instead.",
        )
    if not _should_try_db():
        _raise_persistence_unavailable()
    try:
        async with get_db_connection() as conn:
            await _ensure_studio_tables(conn)
            async with conn.transaction():
                provider_row = await conn.fetchrow(
                    """SELECT id FROM studio_providers
                       WHERE organization_id = $1 AND id = $2
                       FOR UPDATE""",
                    organization_id,
                    provider_id,
                )
                if not provider_row:
                    raise HTTPException(status_code=404, detail="Provider not found.")
                assigned_agents = await conn.fetch(
                    """
                    SELECT id, COALESCE(payload->>'humanName', payload->>'name', id) AS name
                    FROM studio_agents
                    WHERE organization_id = $1 AND provider_id = $2
                    ORDER BY name, id
                    """,
                    organization_id,
                    provider_id,
                )
                if assigned_agents:
                    names = ", ".join(str(row["name"]) for row in assigned_agents)
                    raise HTTPException(
                        status_code=409,
                        detail=f"Provider is assigned to {len(assigned_agents)} agent(s): {names}. Reassign them before deleting it.",
                    )
                await conn.execute(
                    "DELETE FROM studio_providers WHERE organization_id = $1 AND id = $2",
                    organization_id,
                    provider_id,
                )
            _last_storage_mode = "postgresql"
            return {"deleted": True, "id": provider_id}
    except HTTPException:
        raise
    except Exception as exc:
        _mark_db_unavailable(exc)
        _raise_persistence_unavailable()


async def get_provider(
    provider_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    providers = await list_providers(organization_id)
    return next(
        (provider for provider in providers if provider["id"] == provider_id), None
    )


async def get_agent(
    agent_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("agents", agent_id, organization_id)


async def upsert_agent(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    record = copy.deepcopy(payload)
    if not record.get("id"):
        record["id"] = generate_id("agent")
    if not record.get("metrics"):
        record["metrics"] = {
            "activeTasks": 0,
            "completedTasks": 0,
            "tokensToday": "0k",
            "sandboxCpu": "0.0 / 2.0 vCPU",
            "sandboxMem": "0Mi / 4Gi",
            "ttlRemainingMin": 30,
        }
    if not record.get("envConfig"):
        record["envConfig"] = _build_default_env_config(record)
    return await _upsert_entity("agents", record, "agent", organization_id)


async def update_agent_env(
    agent_id: str,
    env_update: Dict[str, Any],
    organization_id: str = DEFAULT_ORG_ID,
) -> Optional[Dict[str, Any]]:
    """
    Update an agent's envConfig and synchronize top-level mirrored fields
    (humanCounterpartId, imageTag, model, mountedBrainIds, tools, skills).
    """
    agent = await get_agent(agent_id, organization_id)
    if not agent:
        return None

    data = copy.deepcopy(env_update)
    existing_env = copy.deepcopy(
        agent.get("envConfig") or _build_default_env_config(agent)
    )

    # Support either { "envConfig": {...}, ... } or flat envConfig fields at root
    nested_env = data.get("envConfig")
    if isinstance(nested_env, dict):
        env_patch = nested_env
    else:
        top_only_keys = {
            "humanCounterpartId",
            "imageTag",
            "mountedBrainIds",
            "providerId",
            "organization_id",
        }
        env_patch = {k: v for k, v in data.items() if k not in top_only_keys}

    for key, val in env_patch.items():
        if key == "memory" and isinstance(val, dict):
            existing_mem = dict(existing_env.get("memory") or {})
            existing_mem.update(val)
            existing_env["memory"] = existing_mem
        elif key in ("tools", "skills") and isinstance(val, list):
            # If caller passed list of string IDs at root while not providing envConfig,
            # update top-level + toggle catalog flags; if list of dicts, store directly.
            if val and isinstance(val[0], str):
                catalog = existing_env.get(key) or (
                    DEFAULT_TOOLS_CATALOG if key == "tools" else DEFAULT_SKILLS_CATALOG
                )
                enabled_set = set(val)
                existing_env[key] = [
                    {**copy.deepcopy(item), "enabled": item["id"] in enabled_set}
                    for item in catalog
                ]
            else:
                existing_env[key] = val
        elif val is not None:
            existing_env[key] = val

    # Sync top-level agent metadata
    if data.get("humanCounterpartId") is not None:
        agent["humanCounterpartId"] = data["humanCounterpartId"]

    if data.get("imageTag"):
        agent["imageTag"] = data["imageTag"]
        existing_env["imageUri"] = data["imageTag"]
    elif existing_env.get("imageUri"):
        agent["imageTag"] = existing_env["imageUri"]

    if data.get("model"):
        agent["model"] = data["model"]
        existing_env["model"] = data["model"]
    elif existing_env.get("model"):
        agent["model"] = existing_env["model"]

    if "providerId" in data:
        provider_id = str(data.get("providerId") or "").strip()
        if not provider_id:
            raise HTTPException(status_code=422, detail="Provider ID cannot be blank.")
        provider = await get_provider(provider_id, organization_id)
        if not provider:
            raise HTTPException(
                status_code=422,
                detail="Provider is not available in this organization.",
            )
        agent["providerId"] = provider_id

    if isinstance(data.get("mountedBrainIds"), list):
        agent["mountedBrainIds"] = list(data["mountedBrainIds"])
    elif isinstance(existing_env.get("memory"), dict):
        derived = _derive_mounted_brains(existing_env["memory"])
        if derived:
            agent["mountedBrainIds"] = derived

    if isinstance(data.get("tools"), list) and (
        not data["tools"] or isinstance(data["tools"][0], str)
    ):
        agent["tools"] = list(data["tools"])
    elif isinstance(existing_env.get("tools"), list):
        agent["tools"] = [
            t["id"]
            for t in existing_env["tools"]
            if isinstance(t, dict) and t.get("enabled")
        ]

    if isinstance(data.get("skills"), list) and (
        not data["skills"] or isinstance(data["skills"][0], str)
    ):
        agent["skills"] = list(data["skills"])
    elif isinstance(existing_env.get("skills"), list):
        agent["skills"] = [
            s["id"]
            for s in existing_env["skills"]
            if isinstance(s, dict) and s.get("enabled")
        ]

    agent["envConfig"] = existing_env
    return await _upsert_entity("agents", agent, "agent", organization_id)


async def delete_agent(agent_id: str, organization_id: str = DEFAULT_ORG_ID) -> bool:
    return await _delete_entity("agents", agent_id, organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Blueprints
# ---------------------------------------------------------------------------


async def list_blueprints(
    organization_id: str = DEFAULT_ORG_ID,
) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("blueprints", organization_id)
    return items


async def get_blueprint(
    blueprint_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("blueprints", blueprint_id, organization_id)


async def upsert_blueprint(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    record = copy.deepcopy(payload)
    if not record.get("created_at"):
        record["created_at"] = _utc_now_iso()
    return await _upsert_entity("blueprints", record, "tmpl", organization_id)


async def delete_blueprint(
    blueprint_id: str, organization_id: str = DEFAULT_ORG_ID
) -> bool:
    return await _delete_entity("blueprints", blueprint_id, organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Projects
# ---------------------------------------------------------------------------


async def list_projects(
    organization_id: str = DEFAULT_ORG_ID,
) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("projects", organization_id)
    return items


async def get_project(
    project_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("projects", project_id, organization_id)


async def upsert_project(
    project_data: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    record = copy.deepcopy(project_data)
    now = _utc_now_iso()
    if not record.get("createdAt"):
        record["createdAt"] = now
    record["updatedAt"] = now
    return await _upsert_entity("projects", record, "proj", organization_id)


async def delete_project(
    project_id: str, organization_id: str = DEFAULT_ORG_ID
) -> bool:
    return await _delete_entity("projects", project_id, organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Tasks
# ---------------------------------------------------------------------------


async def list_tasks(
    organization_id: str = DEFAULT_ORG_ID,
    agent_id: Optional[str] = None,
    status: Optional[str] = None,
    include_archived: bool = False,
) -> List[Dict[str, Any]]:
    items, _ = await _list_entity("tasks", organization_id)
    if not include_archived:
        items = [task for task in items if not task.get("archivedAt")]
    else:
        items = [task for task in items if task.get("archivedAt")]
    if agent_id:
        items = [
            t
            for t in items
            if t.get("agentId") == agent_id
            or t.get("agent_id") == agent_id
            or agent_id in (t.get("assignedPods") or [])
        ]
    if status:
        items = [t for t in items if t.get("status") == status]
    return items


async def get_task(
    task_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    return await _get_entity("tasks", task_id, organization_id)


async def create_task(
    payload: Dict[str, Any], organization_id: str = DEFAULT_ORG_ID
) -> Dict[str, Any]:
    record = copy.deepcopy(payload)
    if not record.get("id"):
        record["id"] = generate_id("task")
    if not record.get("createdAt"):
        record["createdAt"] = _utc_now_iso()
    if not record.get("status"):
        record["status"] = "pending"
    if not record.get("priority"):
        record["priority"] = "MEDIUM"
    if not record.get("executionMode"):
        record["executionMode"] = "Parallel Fan-Out"
    if not record.get("memoryScope"):
        record["memoryScope"] = "Tier 1-4 Full Hierarchy"
    if not record.get("branch"):
        record["branch"] = f"feat/{record['id']}"
    if not record.get("objective") and record.get("description"):
        record["objective"] = record["description"]
    elif not record.get("description") and record.get("objective"):
        record["description"] = record["objective"]
    elif not record.get("objective"):
        record["objective"] = record.get("title", "")
        record["description"] = record.get("title", "")

    assigned_agent = (
        record.get("assignedAgentId") or record.get("agentId") or record.get("agent_id")
    )
    if assigned_agent:
        agent = await get_agent(str(assigned_agent), organization_id)
        if not agent:
            raise HTTPException(
                status_code=422,
                detail="Assigned agent is not available in this organization.",
            )
        record["agentId"] = assigned_agent
        record["agent_id"] = assigned_agent
        record["assignedAgentId"] = assigned_agent
        record.setdefault(
            "assignedAgentName",
            agent.get("humanName") or agent.get("name") or assigned_agent,
        )
    else:
        record["agentId"] = None
        record["agent_id"] = None
        record["assignedAgentId"] = None
        record["assignedAgentName"] = None
    if record.get("status") in {"in_progress", "running"} and not assigned_agent:
        raise HTTPException(
            status_code=409, detail="Assign this task to an agent before running it."
        )
    assigned_pods = list(record.get("assignedPods") or [])
    if assigned_agent and assigned_agent not in assigned_pods:
        assigned_pods.insert(0, assigned_agent)
    record["assignedPods"] = assigned_pods
    if "subtasks" not in record or record["subtasks"] is None:
        record["subtasks"] = []
    if "progress" not in record or record["progress"] is None:
        record["progress"] = 100 if record["status"] == "completed" else 0

    return await _upsert_entity("tasks", record, "task", organization_id)


async def update_task(
    task_id: str,
    updates: Dict[str, Any],
    organization_id: str = DEFAULT_ORG_ID,
) -> Optional[Dict[str, Any]]:
    existing = await get_task(task_id, organization_id)
    if not existing or existing.get("archivedAt"):
        return None
    merged = copy.deepcopy(existing)
    for k, v in updates.items():
        if v is not None or k in {"description", "objective"}:
            merged[k] = v
    if "description" in updates and "objective" not in updates:
        merged["objective"] = updates["description"]
    elif "objective" in updates and "description" not in updates:
        merged["description"] = updates["objective"]
    assignment_fields = {"agentId", "agent_id", "assignedAgentId"}
    if assignment_fields.intersection(updates):
        assigned_agent = next(
            (
                updates.get(key)
                for key in ("assignedAgentId", "agentId", "agent_id")
                if updates.get(key)
            ),
            None,
        )
        if assigned_agent:
            agent = await get_agent(str(assigned_agent), organization_id)
            if not agent:
                raise HTTPException(
                    status_code=422,
                    detail="Assigned agent is not available in this organization.",
                )
            assigned_agent = str(assigned_agent)
            merged["agentId"] = assigned_agent
            merged["agent_id"] = assigned_agent
            merged["assignedAgentId"] = assigned_agent
            merged["assignedAgentName"] = (
                updates.get("assignedAgentName")
                or agent.get("humanName")
                or agent.get("name")
                or assigned_agent
            )
            merged["assignedPods"] = [assigned_agent]
        else:
            merged["agentId"] = None
            merged["agent_id"] = None
            merged["assignedAgentId"] = None
            merged["assignedAgentName"] = None
            merged["assignedPods"] = []
    assigned_agent = (
        merged.get("assignedAgentId") or merged.get("agentId") or merged.get("agent_id")
    )
    if merged.get("status") in {"in_progress", "running"} and not assigned_agent:
        raise HTTPException(
            status_code=409, detail="Assign this task to an agent before running it."
        )
    if existing.get("status") in {"in_progress", "running"} and (
        assignment_fields.intersection(updates)
        or {"title", "description", "objective"}.intersection(updates)
    ):
        raise HTTPException(status_code=409, detail="A running task cannot be edited.")
    if merged.get("status") == "completed" and updates.get("progress") is None:
        merged["progress"] = 100
    merged["updatedAt"] = _utc_now_iso()
    return await _upsert_entity("tasks", merged, "task", organization_id)


async def delete_task(task_id: str, organization_id: str = DEFAULT_ORG_ID) -> bool:
    existing = await get_task(task_id, organization_id)
    if not existing or existing.get("archivedAt"):
        return False
    if existing.get("status") in {"in_progress", "running"}:
        raise HTTPException(
            status_code=409, detail="A running task cannot be archived."
        )
    archived = copy.deepcopy(existing)
    archived["archivedAt"] = _utc_now_iso()
    archived["updatedAt"] = archived["archivedAt"]
    await _upsert_entity("tasks", archived, "task", organization_id)
    return True


async def restore_task(
    task_id: str, organization_id: str = DEFAULT_ORG_ID
) -> Optional[Dict[str, Any]]:
    existing = await get_task(task_id, organization_id)
    if not existing or not existing.get("archivedAt"):
        return None
    if existing.get("status") in {"in_progress", "running"}:
        raise HTTPException(
            status_code=409, detail="A running task cannot be restored."
        )
    restored = copy.deepcopy(existing)
    restored["archivedAt"] = None
    restored["updatedAt"] = _utc_now_iso()
    return await _upsert_entity("tasks", restored, "task", organization_id)


# ---------------------------------------------------------------------------
# Public CRUD API — Chat Messages
# ---------------------------------------------------------------------------


async def list_chat_messages(
    thread_id: str, organization_id: str = DEFAULT_ORG_ID
) -> List[Dict[str, Any]]:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                await _seed_chat_thread_if_empty(conn, thread_id, organization_id)
                rows = await conn.fetch(
                    """
                    SELECT payload FROM studio_chat_messages
                    WHERE organization_id = $1 AND thread_id = $2
                    ORDER BY created_at ASC, id ASC
                    """,
                    organization_id,
                    thread_id,
                )
                _last_storage_mode = "postgresql"
                return [_decode_payload(r["payload"]) for r in rows]
        except Exception as exc:
            _mark_db_unavailable(exc)

    mem = _ensure_mem_org(organization_id)
    msgs = mem["chat"].get(thread_id)
    if msgs is None:
        seed = DEFAULT_CHAT_MESSAGES.get(thread_id, [])
        mem["chat"][thread_id] = copy.deepcopy(seed)
        msgs = mem["chat"][thread_id]
    return copy.deepcopy(msgs)


async def append_chat_message(
    thread_id: str,
    message: Dict[str, Any],
    organization_id: str = DEFAULT_ORG_ID,
) -> Dict[str, Any]:
    global _last_storage_mode
    record = copy.deepcopy(message)
    if not record.get("id"):
        record["id"] = generate_id("msg")
    record["threadId"] = thread_id
    if not record.get("createdAt"):
        record["createdAt"] = _utc_now_iso()
    if not record.get("timestamp"):
        record["timestamp"] = datetime.now(timezone.utc).strftime("%H:%M UTC")

    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                await _seed_chat_thread_if_empty(conn, thread_id, organization_id)
                await conn.execute(
                    """
                    INSERT INTO studio_chat_messages (id, thread_id, organization_id, payload, created_at)
                    VALUES ($1, $2, $3, $4::jsonb, NOW())
                    ON CONFLICT (id) DO UPDATE
                    SET payload = EXCLUDED.payload
                    """,
                    record["id"],
                    thread_id,
                    organization_id,
                    record,
                )
                _last_storage_mode = "postgresql"
                return copy.deepcopy(record)
        except Exception as exc:
            _mark_db_unavailable(exc)

    _raise_persistence_unavailable()


async def clear_chat_messages(
    thread_id: str, organization_id: str = DEFAULT_ORG_ID
) -> int:
    global _last_storage_mode
    if _should_try_db():
        try:
            async with get_db_connection() as conn:
                await _ensure_studio_tables(conn)
                async with conn.transaction():
                    result = await conn.execute(
                        """
                        DELETE FROM studio_chat_messages
                        WHERE organization_id = $1 AND thread_id = $2
                        """,
                        organization_id,
                        thread_id,
                    )
                    if thread_id in DEFAULT_CHAT_MESSAGES:
                        await conn.execute(
                            """
                            INSERT INTO studio_chat_thread_clears (organization_id, thread_id)
                            VALUES ($1, $2)
                            ON CONFLICT (organization_id, thread_id)
                            DO UPDATE SET cleared_at = NOW()
                            """,
                            organization_id,
                            thread_id,
                        )
                _last_storage_mode = "postgresql"
                parts = result.split()
                return int(parts[-1]) if parts and parts[-1].isdigit() else 0
        except Exception as exc:
            _mark_db_unavailable(exc)

    _raise_persistence_unavailable()
