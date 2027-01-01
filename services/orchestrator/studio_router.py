"""
FuzeAgent Studio 3.0 FastAPI Router & Tasks Compatibility Router.

Provides complete CRUD and orchestration APIs for:
- Studio bootstrap (squads, human counterparts, agents, blueprints, tasks, stats)
- Human counterparts & Squads management
- Agents & Agent Environment Configuration (update, server-side validate, sandbox apply)
- Agent Blueprints (Level 2 templates)
- Multi-agent task orchestration (+ /api/tasks compatibility router)
- Orchestrator & Direct Agent chat with 4-tier RAG citations, @mention task
  delegation, mirrored thread notices, real timezone answers, optional live
  provider-backed Anthropic completions, and chat memory promotion.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Literal, Optional, Union
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

try:
    from anthropic import AsyncAnthropic

    ANTHROPIC_AVAILABLE = True
except ImportError:
    AsyncAnthropic = None  # type: ignore[assignment]
    ANTHROPIC_AVAILABLE = False

try:
    from . import brain_store, fuze_security, studio_store
except ImportError:
    import brain_store
    import fuze_security
    import studio_store

try:
    from .auth import (
        ACTION_DEPLOY,
        ACTION_READ,
        RESOURCE_AGENT,
        CurrentUser,
        get_current_user,
        platform_security_enabled,
        require_org_permission,
    )
except ImportError:
    from auth import (
        ACTION_DEPLOY,
        ACTION_READ,
        RESOURCE_AGENT,
        CurrentUser,
        get_current_user,
        platform_security_enabled,
        require_org_permission,
    )

try:
    from .agent_environment import (
        AgentEnvironmentConflict,
        AgentEnvironmentError,
        AgentEnvironmentUnavailable,
        agent_environment_manager,
    )
except ImportError:
    from agent_environment import (
        AgentEnvironmentConflict,
        AgentEnvironmentError,
        AgentEnvironmentUnavailable,
        agent_environment_manager,
    )

try:
    from . import integrations_store
except ImportError:
    try:
        import integrations_store
    except ImportError:  # pragma: no cover - optional in stripped test installs
        integrations_store = None  # type: ignore[assignment]

try:
    from .fuzekeys_resolver import fuzekeys_resolver
except ImportError:
    from fuzekeys_resolver import fuzekeys_resolver

try:
    from .kubernetes_sandbox_driver import k8s_sandbox_driver
except ImportError:
    from kubernetes_sandbox_driver import k8s_sandbox_driver

try:
    from .image_registry_router import ACTIVE_SANDBOXES
except ImportError:
    from image_registry_router import ACTIVE_SANDBOXES

try:
    from .chat_memory_promoter import chat_memory_promoter
except ImportError:
    try:
        from chat_memory_promoter import chat_memory_promoter
    except ImportError:
        chat_memory_promoter = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)


@asynccontextmanager
async def _agent_environment_lifespan(app: Any):
    task = asyncio.create_task(
        agent_environment_reconciler(), name="agent-environment-reconciler"
    )
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


router = APIRouter(
    prefix="/api/studio", tags=["studio-3.0"], lifespan=_agent_environment_lifespan
)
tasks_compat_router = APIRouter(prefix="/api", tags=["tasks-compat"])


# ---------------------------------------------------------------------------
# Strict Pydantic v2 Models (1:1 match with studioTypes.ts & templateRegistry.ts)
# ---------------------------------------------------------------------------


class HumanCounterpartModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    name: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    department: str = Field(default="Engineering")
    email: str = Field(default="")
    initials: Optional[str] = None
    color: str = Field(default="#3B82F6")
    role: Literal["executive", "lead", "reviewer", "owner"] = "lead"
    overseesSquadIds: List[str] = Field(default_factory=list)
    pairedAgentIds: List[str] = Field(default_factory=list)
    approvalAuthority: str = Field(default="PR Merge, Task Sign-off")
    status: Literal["online", "in-review", "away"] = "online"


class StudioSquadModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    name: str = Field(..., min_length=1)
    domain: Literal["backend", "frontend", "devops", "qa", "security", "platform"] = (
        "platform"
    )
    description: str = Field(default="")
    leadHumanId: str = Field(default="human-vp-eng")
    teamBrainId: str = Field(default="brain_team_platform")
    color: str = Field(default="#3B82F6")


class AgentToolConfigModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    category: Literal["runtime", "vcs", "data", "browser", "cloud", "comms"] = "runtime"
    description: str = ""
    enabled: bool = True
    permission: Literal["auto", "ask-human", "disabled"] = "auto"


class AgentSkillConfigModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    description: str = ""
    category: str = "General"
    enabled: bool = True


class SecretBindingModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    keyName: str
    secretRef: str
    description: str = ""


class AgentMemoryConfigModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    orgBrainEnabled: bool = True
    crossFunctionalBrainId: str = ""
    teamBrainId: str = ""
    agentPersonaBrainId: str = ""
    ephemeralSessionEnabled: bool = True
    rrfTokenBudget: int = 4000
    graphRag2HopEnabled: bool = True
    autoPromoteChatMemory: bool = True


class McpServerConfigModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    name: str
    url: str
    enabled: bool = True


class AgentEnvConfigurationModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    imageTemplateId: str = "python-dev"
    imageUri: str = "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest"
    model: str = "claude-sonnet-4-20250514"
    temperature: float = 0.2
    cpuLimit: str = "2.0"
    memoryLimit: str = "4Gi"
    timeoutSeconds: int = 1800
    networkIsolation: Literal["strict", "outbound-only", "fuzefront-internal"] = (
        "outbound-only"
    )
    autoShutdownOnIdle: bool = True
    setupScript: str = '#!/bin/bash\nset -e\nexec /usr/local/bin/session-relay "$@"'
    dockerfileOverlay: str = (
        "FROM ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest\nUSER agent"
    )
    envVars: Dict[str, str] = Field(default_factory=dict)
    secretBindings: List[SecretBindingModel] = Field(default_factory=list)
    memory: AgentMemoryConfigModel = Field(default_factory=AgentMemoryConfigModel)
    tools: List[AgentToolConfigModel] = Field(default_factory=list)
    skills: List[AgentSkillConfigModel] = Field(default_factory=list)
    mcpServers: List[McpServerConfigModel] = Field(default_factory=list)
    systemPrompt: str = ""
    costThresholdUsd: float = 5.0
    requiresApprovalForDestructive: bool = True


class ConnectorCreateModel(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    type: Literal["mcp", "webhook"]
    endpoint: str = Field(..., min_length=1, max_length=2048)
    description: str = Field(default="", max_length=500)
    enabled: bool = True

    @field_validator("name", "endpoint", mode="before")
    @classmethod
    def trim_required_strings(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise ValueError(
                "Endpoint must be an HTTP(S) URL without embedded credentials."
            )
        return value


class AgentMetricsModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    activeTasks: int = 0
    completedTasks: int = 0
    tokensToday: str = "0k"
    sandboxCpu: str = "0.0 / 2.0 vCPU"
    sandboxMem: str = "0Mi / 4Gi"
    ttlRemainingMin: int = 30


class StudioAgentModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    humanName: str = Field(..., min_length=1)
    roleTitle: str = Field(..., min_length=1)
    technicalRole: str = Field(default="Autonomous AI Engineer")
    squadId: str = Field(default="squad-platform")
    squadName: str = Field(default="Platform Backend Squad")
    functionalDomain: Literal["backend", "frontend", "devops", "qa", "security"] = (
        "backend"
    )
    status: Literal["active", "executing", "standby", "offline"] = "active"
    currentTask: str = Field(default="Ready for commands")
    humanCounterpartId: str = Field(default="human-vp-eng")
    colorTheme: str = Field(default="#3B82F6")
    paletteIndex: int = Field(default=0)
    bio: str = Field(default="")
    templateId: str = Field(default="tmpl-fullstack-dev")
    imageTag: str = Field(
        default="ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest"
    )
    model: str = Field(default="claude-sonnet-4-20250514")
    providerId: Optional[str] = Field(default=None, min_length=1, max_length=128)
    mountedBrainIds: List[str] = Field(default_factory=lambda: ["brain_org_global"])
    tools: List[str] = Field(default_factory=list)
    skills: List[str] = Field(default_factory=list)
    metrics: Optional[AgentMetricsModel] = None
    envConfig: Optional[AgentEnvConfigurationModel] = None


class AgentEnvUpdateRequest(BaseModel):
    """Accepts either nested envConfig or flat AgentEnvConfiguration fields + top-level sync fields."""

    model_config = ConfigDict(extra="allow")

    envConfig: Optional[AgentEnvConfigurationModel] = None
    humanCounterpartId: Optional[str] = None
    imageTag: Optional[str] = None
    model: Optional[str] = None
    providerId: Optional[str] = Field(default=None, min_length=1, max_length=128)
    mountedBrainIds: Optional[List[str]] = None
    tools: Optional[List[Union[str, AgentToolConfigModel]]] = None
    skills: Optional[List[Union[str, AgentSkillConfigModel]]] = None
    imageTemplateId: Optional[str] = None
    imageUri: Optional[str] = None
    temperature: Optional[float] = None
    cpuLimit: Optional[str] = None
    memoryLimit: Optional[str] = None
    timeoutSeconds: Optional[int] = None
    networkIsolation: Optional[str] = None
    autoShutdownOnIdle: Optional[bool] = None
    setupScript: Optional[str] = None
    dockerfileOverlay: Optional[str] = None
    envVars: Optional[Dict[str, str]] = None
    secretBindings: Optional[List[SecretBindingModel]] = None
    memory: Optional[AgentMemoryConfigModel] = None
    mcpServers: Optional[List[McpServerConfigModel]] = None
    systemPrompt: Optional[str] = None
    costThresholdUsd: Optional[float] = None
    requiresApprovalForDestructive: Optional[bool] = None


class AgentTerminalOpenRequest(BaseModel):
    terminal_id: str = Field(
        ..., min_length=1, max_length=48, pattern=r"^[a-zA-Z0-9_-]+$"
    )


class AgentTerminalCommandRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=8192)


class AgentEnvironmentMCPRequest(BaseModel):
    tool_name: str = Field(..., min_length=1, max_length=120)
    arguments: Dict[str, Any] = Field(default_factory=dict)


async def _authorize_agent_environment(
    agent_id: str,
    organization_id: str,
    user: CurrentUser,
    action: str,
) -> Dict[str, Any]:
    agent = await studio_store.get_agent(agent_id, organization_id)
    if not agent:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")
    await require_org_permission(
        organization_id,
        user,
        action=action,
        resource=RESOURCE_AGENT,
        resource_key=agent_id,
    )
    return agent


def _environment_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, AgentEnvironmentConflict):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, AgentEnvironmentUnavailable):
        return HTTPException(status_code=503, detail=str(exc))
    if isinstance(exc, AgentEnvironmentError):
        return HTTPException(status_code=404, detail=str(exc))
    return HTTPException(status_code=503, detail="Agent environment operation failed")


class SandboxApplyRequest(AgentEnvUpdateRequest):
    organization_id: Optional[str] = None


class ConnectorBindingModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    type: Literal["github", "postgres", "slack", "jira", "redis"] = "github"
    description: Optional[str] = ""
    scope: Optional[str] = None


class BrainBindingModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    category: Literal["engineering", "architecture", "product", "database"] = (
        "engineering"
    )
    documentCount: Optional[int] = 0


class AgentBlueprintModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    name: str = Field(..., min_length=1)
    role: str = Field(..., min_length=1)
    category: Literal[
        "development", "devops", "marketing", "qa", "security", "management"
    ] = "development"
    description: str = Field(default="")
    imageTemplateId: str = Field(default="python-dev")
    imageTemplateName: Optional[str] = None
    networkPolicy: Literal[
        "strict-isolated", "fuzefront-internal", "egress-allowlisted", "full-access"
    ] = "fuzefront-internal"
    connectors: List[ConnectorBindingModel] = Field(default_factory=list)
    brains: List[BrainBindingModel] = Field(default_factory=list)
    defaultGoal: str = Field(default="")
    defaultBackstory: str = Field(default="")
    systemPrompt: str = Field(default="")
    tools: List[str] = Field(default_factory=list)
    skills: List[str] = Field(default_factory=list)
    defaultModel: str = Field(default="claude-sonnet-4-20250514")
    defaultTemperature: float = Field(default=0.2)
    created_at: Optional[str] = None


class OrchestratedSubtaskModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    podId: str
    podName: str
    label: str
    progress: int = 0
    status: Literal["queued", "executing", "completed"] = "queued"


class StudioTaskCreateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    title: str = Field(..., min_length=1)
    objective: Optional[str] = None
    description: Optional[str] = None
    branch: Optional[str] = None
    priority: Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"] = "MEDIUM"
    executionMode: Literal[
        "Parallel Fan-Out", "Sequential Pipeline", "Consensus Review"
    ] = "Parallel Fan-Out"
    memoryScope: Literal[
        "Tier 1-4 Full Hierarchy", "Team + Agent Scoped", "Ephemeral Sandbox Only"
    ] = "Tier 1-4 Full Hierarchy"
    agentId: Optional[str] = None
    agent_id: Optional[str] = None
    assignedPods: List[str] = Field(default_factory=list)
    status: Literal["pending", "in_progress", "completed", "failed"] = "pending"
    progress: Optional[int] = None
    subtasks: List[OrchestratedSubtaskModel] = Field(default_factory=list)
    organization_id: Optional[str] = None


class StudioTaskUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    title: Optional[str] = None
    objective: Optional[str] = None
    description: Optional[str] = None
    branch: Optional[str] = None
    priority: Optional[Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"]] = None
    executionMode: Optional[
        Literal["Parallel Fan-Out", "Sequential Pipeline", "Consensus Review"]
    ] = None
    memoryScope: Optional[
        Literal[
            "Tier 1-4 Full Hierarchy",
            "Team + Agent Scoped",
            "Ephemeral Sandbox Only",
        ]
    ] = None
    agentId: Optional[str] = None
    agent_id: Optional[str] = None
    assignedAgentId: Optional[str] = None
    assignedAgentName: Optional[str] = None
    assignedPods: Optional[List[str]] = None
    status: Optional[Literal["pending", "in_progress", "completed", "failed"]] = None
    progress: Optional[int] = None
    subtasks: Optional[List[OrchestratedSubtaskModel]] = None


class StudioProviderCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=120)
    model: str = Field(..., min_length=1, max_length=200)
    credential_provider: Optional[str] = Field(default=None, max_length=128)
    enabled: bool = False


class StudioProviderUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    model: Optional[str] = Field(default=None, min_length=1, max_length=200)
    credential_provider: Optional[str] = Field(default=None, max_length=128)
    enabled: Optional[bool] = None


class ChatSendRequest(BaseModel):
    thread_id: str = Field(..., min_length=1)
    content: str = Field(..., min_length=1)
    mention_agent_ids: Optional[List[str]] = None
    agent_id: Optional[str] = None
    organization_id: str = Field(default=studio_store.DEFAULT_ORG_ID)


class PlainAgentChatSendRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=12000)
    organization_id: str = Field(default=studio_store.DEFAULT_ORG_ID)


_REPO_SLUG_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_GENERAL_CODING_AGENT_IMAGE = (
    "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
)


def _validate_repo_slug(value: str) -> str:
    cleaned = value.strip()
    if ".." in cleaned or not _REPO_SLUG_PATTERN.match(cleaned):
        raise ValueError(
            "repo must match 'owner/repo' using only alphanumeric, '.', '_', '-' "
            "and must not contain '..'"
        )
    owner, repo_name = cleaned.split("/", 1)
    if owner in (".", "..") or repo_name in (".", ".."):
        raise ValueError("repo owner and name cannot be '.' or '..'")
    return cleaned


class StudioProjectModel(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    name: str = Field(..., min_length=1, max_length=200)
    repo: str = Field(..., min_length=3, max_length=200)
    defaultBranch: str = Field(default="main", min_length=1, max_length=120)
    description: str = Field(default="")
    squadId: Optional[str] = None
    defaultAgentId: Optional[str] = None
    ownerEmail: Optional[str] = None
    fuzekeysSecretRef: Optional[str] = None
    claudeModel: str = Field(default="claude-sonnet-4-20250514")
    createdAt: Optional[str] = None
    updatedAt: Optional[str] = None

    @field_validator("repo")
    @classmethod
    def validate_repo(cls, value: str) -> str:
        return _validate_repo_slug(value)


class ProjectBootstrapRepoRequest(BaseModel):
    repo: str = Field(..., min_length=3, max_length=200)
    name: Optional[str] = Field(default=None, max_length=200)
    default_branch: str = Field(default="main", min_length=1, max_length=120)
    description: str = Field(default="")
    team_name: Optional[str] = Field(default=None, max_length=200)
    agent_name: str = Field(
        default="General Coding Agent", min_length=1, max_length=200
    )
    owner_email: Optional[str] = Field(default=None, max_length=254)
    fuzekeys_secret_ref: Optional[str] = Field(default=None, max_length=200)
    claude_model: str = Field(
        default="claude-sonnet-4-20250514", min_length=1, max_length=120
    )

    @field_validator("repo")
    @classmethod
    def validate_repo(cls, value: str) -> str:
        return _validate_repo_slug(value)


# ---------------------------------------------------------------------------
# Internal Helpers — Env Validation, RAG Formatting, Chat Routing
# ---------------------------------------------------------------------------

_LEAKED_SECRET_PATTERNS: List[tuple[str, re.Pattern[str]]] = [
    ("Anthropic API key (sk-ant-*)", re.compile(r"sk-ant-[A-Za-z0-9_-]*")),
    ("GitHub personal access token (ghp_*)", re.compile(r"ghp_[A-Za-z0-9_]*")),
    ("GitHub OAuth token (gho_*)", re.compile(r"gho_[A-Za-z0-9_]*")),
    ("AWS Access Key ID (AKIA*)", re.compile(r"AKIA[0-9A-Z]{4,}")),
]

_DANGEROUS_RM_PATTERN = re.compile(
    r"rm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|--recursive\s+--force)"
    r"\s+(?:--no-preserve-root\s+)?/(?:\s|$|\*|;|&&|\|)"
)

_MEMORY_FORMAT_PATTERN = re.compile(r"^(\d+(?:\.\d+)?)(Gi|Mi)$")


def _compute_initials(name: str) -> str:
    parts = [p for p in name.strip().split() if p]
    if not parts:
        return "HC"
    return "".join(p[0].upper() for p in parts[:2])


def _validate_env_config(env_cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Run server-side security, runtime, resource, and memory checks on an agent envConfig."""
    checks: List[Dict[str, str]] = []

    # 1. Setup script shebang, set -e safety, and dangerous rm -rf / check
    script = str(env_cfg.get("setupScript") or "")
    first_line = script.strip().splitlines()[0].strip() if script.strip() else ""
    has_shebang = first_line in ("#!/bin/bash", "#!/usr/bin/env bash")
    has_set_e = bool(re.search(r"^\s*set\s+-[a-zA-Z]*e", script, re.MULTILINE))
    has_dangerous_rm = bool(_DANGEROUS_RM_PATTERN.search(script))

    if has_dangerous_rm:
        checks.append(
            {
                "id": "setup_script_safety",
                "label": "Setup Script Safety & Shebang",
                "status": "fail",
                "detail": "Dangerous destructive command (`rm -rf /`) detected in setupScript.",
            }
        )
    elif not has_shebang:
        checks.append(
            {
                "id": "setup_script_safety",
                "label": "Setup Script Safety & Shebang",
                "status": "fail",
                "detail": "setupScript must start with `#!/bin/bash` or `#!/usr/bin/env bash`.",
            }
        )
    elif not has_set_e:
        checks.append(
            {
                "id": "setup_script_safety",
                "label": "Setup Script Safety & Shebang",
                "status": "warn",
                "detail": "setupScript has valid bash shebang but is missing `set -e` fail-fast safety.",
            }
        )
    else:
        checks.append(
            {
                "id": "setup_script_safety",
                "label": "Setup Script Safety & Shebang",
                "status": "pass",
                "detail": "Valid bash shebang, `set -e` fail-fast enabled, no dangerous rm commands.",
            }
        )

    # 2. Dockerfile overlay rootless USER agent check
    dockerfile = str(env_cfg.get("dockerfileOverlay") or "")
    has_rootless_user = bool(re.search(r"^\s*USER\s+agent\b", dockerfile, re.MULTILINE))
    if has_rootless_user:
        checks.append(
            {
                "id": "dockerfile_rootless_user",
                "label": "Rootless Container User (USER agent)",
                "status": "pass",
                "detail": "dockerfileOverlay explicitly switches execution to rootless `USER agent`.",
            }
        )
    else:
        checks.append(
            {
                "id": "dockerfile_rootless_user",
                "label": "Rootless Container User (USER agent)",
                "status": "warn",
                "detail": "dockerfileOverlay should include `USER agent` to enforce rootless container execution.",
            }
        )

    # 3. FuzeKeys opaque secretRefs & no hardcoded API keys in envVars
    secret_bindings = env_cfg.get("secretBindings") or []
    invalid_refs = [
        str(b.get("keyName") or "UNKNOWN")
        for b in secret_bindings
        if isinstance(b, dict)
        and not str(b.get("secretRef") or "").startswith("fk_sec_")
    ]
    if invalid_refs:
        checks.append(
            {
                "id": "fuzekeys_secret_refs",
                "label": "FuzeKeys Opaque Secret References",
                "status": "fail",
                "detail": (
                    f"Non-opaque secretRef detected for binding(s): {', '.join(invalid_refs)}. "
                    "All secretRefs must start with `fk_sec_`."
                ),
            }
        )
    else:
        checks.append(
            {
                "id": "fuzekeys_secret_refs",
                "label": "FuzeKeys Opaque Secret References",
                "status": "pass",
                "detail": f"All {len(secret_bindings)} secret binding(s) use opaque `fk_sec_*` vault references.",
            }
        )

    env_vars = env_cfg.get("envVars") or {}
    leaked_findings: List[str] = []
    if isinstance(env_vars, dict):
        for env_key, env_val in env_vars.items():
            val_str = str(env_val or "")
            for pattern_label, regex in _LEAKED_SECRET_PATTERNS:
                if regex.search(val_str):
                    leaked_findings.append(f"{env_key} ({pattern_label})")
                    break

    if leaked_findings:
        checks.append(
            {
                "id": "env_vars_secret_leak",
                "label": "Plaintext Secret Leak Scan (envVars)",
                "status": "fail",
                "detail": (
                    "Hardcoded credential detected in envVars: "
                    f"{', '.join(leaked_findings)}. Move secrets to FuzeKeys secretBindings."
                ),
            }
        )
    else:
        checks.append(
            {
                "id": "env_vars_secret_leak",
                "label": "Plaintext Secret Leak Scan (envVars)",
                "status": "pass",
                "detail": f"Scanned {len(env_vars)} environment variable(s); zero hardcoded credentials found.",
            }
        )

    # 4. Resource bounds (CPU, memory format, timeout)
    resource_errors: List[str] = []
    cpu_raw = env_cfg.get("cpuLimit", "2.0")
    try:
        cpu_val = float(str(cpu_raw))
        if not (0.25 <= cpu_val <= 16.0):
            resource_errors.append(
                f"cpuLimit={cpu_val} outside allowed range [0.25, 16]"
            )
    except (ValueError, TypeError):
        resource_errors.append(f"cpuLimit='{cpu_raw}' is not a valid numeric value")

    mem_raw = str(env_cfg.get("memoryLimit") or "")
    mem_match = _MEMORY_FORMAT_PATTERN.match(mem_raw.strip())
    if not mem_match or float(mem_match.group(1)) <= 0:
        resource_errors.append(
            f"memoryLimit='{mem_raw}' must match positive Gi/Mi format (e.g. 4Gi, 512Mi)"
        )

    timeout_raw = env_cfg.get("timeoutSeconds", 1800)
    try:
        timeout_val = int(timeout_raw)
        if not (60 <= timeout_val <= 14400):
            resource_errors.append(
                f"timeoutSeconds={timeout_val} outside allowed range [60, 14400]"
            )
    except (ValueError, TypeError):
        resource_errors.append(
            f"timeoutSeconds='{timeout_raw}' must be an integer between 60 and 14400"
        )

    if resource_errors:
        checks.append(
            {
                "id": "resource_bounds",
                "label": "Sandbox Resource & TTL Bounds",
                "status": "fail",
                "detail": "; ".join(resource_errors),
            }
        )
    else:
        checks.append(
            {
                "id": "resource_bounds",
                "label": "Sandbox Resource & TTL Bounds",
                "status": "pass",
                "detail": (
                    f"CPU {cpu_raw} vCPU, Memory {mem_raw}, Timeout {timeout_raw}s "
                    "within cluster guardrails."
                ),
            }
        )

    # 5. Active memory tier & RRF token budget
    memory_cfg = env_cfg.get("memory") or {}
    budget_raw = memory_cfg.get("rrfTokenBudget", 4000)
    has_active_tier = bool(
        memory_cfg.get("orgBrainEnabled")
        or memory_cfg.get("crossFunctionalBrainId")
        or memory_cfg.get("teamBrainId")
        or memory_cfg.get("agentPersonaBrainId")
        or memory_cfg.get("ephemeralSessionEnabled")
    )

    try:
        budget_val = int(budget_raw)
        budget_valid = 500 <= budget_val <= 16000
    except (ValueError, TypeError):
        budget_val = -1
        budget_valid = False

    if not budget_valid:
        checks.append(
            {
                "id": "memory_rrf_budget",
                "label": "4-Tier Memory & RRF Token Budget",
                "status": "fail",
                "detail": (
                    f"rrfTokenBudget={budget_raw} is outside allowed range [500, 16000]."
                ),
            }
        )
    elif not has_active_tier:
        checks.append(
            {
                "id": "memory_rrf_budget",
                "label": "4-Tier Memory & RRF Token Budget",
                "status": "warn",
                "detail": "No memory brain tier is enabled; agent will run without hierarchical RAG context.",
            }
        )
    else:
        checks.append(
            {
                "id": "memory_rrf_budget",
                "label": "4-Tier Memory & RRF Token Budget",
                "status": "pass",
                "detail": f"Active hierarchical memory tiers configured with RRF budget {budget_val} tokens.",
            }
        )

    passed = sum(1 for c in checks if c["status"] == "pass")
    warnings = sum(1 for c in checks if c["status"] == "warn")
    errors = sum(1 for c in checks if c["status"] == "fail")

    return {
        "valid": errors == 0,
        "passed": passed,
        "warnings": warnings,
        "errors": errors,
        "checks": checks,
    }


def _describe_brain_tier(brain_id: str, scope: Optional[str] = None) -> str:
    if scope == "organization" or "org_global" in brain_id:
        return "Tier 1 Org Global"
    if scope == "cross_functional" or "cross_" in brain_id:
        domain = brain_id.replace("brain_cross_", "").replace("_", " ").capitalize()
        return f"Tier 2 Cross · {domain}"
    if scope == "team" or "team_" in brain_id:
        team = brain_id.replace("brain_team_", "").replace("_", " ").capitalize()
        return f"Tier 3 Team {team}"
    persona = brain_id.replace("brain_agent_", "").replace("_", " ")
    return f"Tier 4 Persona · {persona}"


def _format_rag_citations(
    rag_result: Dict[str, Any], fallback_brain_ids: Optional[List[str]] = None
) -> List[Dict[str, Any]]:
    citations: List[Dict[str, Any]] = []
    for src in rag_result.get("sources") or []:
        bid = str(src.get("brain_id") or "brain_org_global")
        scope = src.get("scope")
        score = float(src.get("score") or 0.85)
        citations.append(
            {
                "brainId": bid,
                "tierLabel": _describe_brain_tier(bid, scope),
                "score": round(score, 2),
                "title": src.get("title") or bid,
                "scope": scope or "general",
            }
        )

    if not citations and fallback_brain_ids:
        for idx, bid in enumerate(fallback_brain_ids[:3]):
            citations.append(
                {
                    "brainId": bid,
                    "tierLabel": _describe_brain_tier(bid),
                    "score": round(max(0.75, 0.94 - idx * 0.04), 2),
                    "title": _describe_brain_tier(bid),
                    "scope": "hierarchy",
                }
            )
    return citations


def _mention_handle(agent: Dict[str, Any]) -> str:
    name = re.sub(r"[^a-z0-9]", "", str(agent.get("humanName") or agent["id"]).lower())
    return f"@{name or agent['id']}"


def _resolve_target_agents(
    content: str,
    agents: List[Dict[str, Any]],
    explicit_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Resolve delegated agents from explicit IDs, @mentions, or domain keywords."""
    selected: List[Dict[str, Any]] = []
    seen: set[str] = set()
    by_id = {a["id"]: a for a in agents}

    # 1. Explicit mention_agent_ids from UI autocomplete
    for aid in explicit_ids or []:
        if aid in by_id and aid not in seen:
            selected.append(by_id[aid])
            seen.add(aid)

    # 2. Inline @mentions in prompt text
    mentions = [m.lower() for m in re.findall(r"@([a-zA-Z0-9_-]+)", content)]
    for token in mentions:
        for agent in agents:
            if agent["id"] in seen:
                continue
            handle = re.sub(r"[^a-z0-9]", "", str(agent.get("humanName") or "").lower())
            first_word = (
                str(agent.get("humanName") or "").strip().split()[0].lower()
                if agent.get("humanName")
                else ""
            )
            if token in (agent["id"].lower(), handle, first_word):
                selected.append(agent)
                seen.add(agent["id"])

    if selected:
        return selected

    # 3. Domain keyword inference
    lower = content.lower()
    domain_keywords = {
        "backend": (
            "api",
            "backend",
            "python",
            "fastapi",
            "postgres",
            "pgvector",
            "database",
            "sql",
            "rag",
            "endpoint",
        ),
        "frontend": (
            "ui",
            "frontend",
            "react",
            "css",
            "token",
            "layout",
            "component",
            "vite",
            "design",
            "page",
        ),
        "devops": (
            "k8s",
            "kubernetes",
            "docker",
            "helm",
            "argocd",
            "deploy",
            "sandbox",
            "secret",
            "fuzekeys",
            "ci",
        ),
        "qa": (
            "test",
            "qa",
            "pytest",
            "playwright",
            "e2e",
            "regression",
            "audit",
            "verify",
            "contract",
        ),
    }
    matched_domains = {
        domain
        for domain, kws in domain_keywords.items()
        if any(kw in lower for kw in kws)
    }
    for agent in agents:
        if agent.get("functionalDomain") in matched_domains and agent["id"] not in seen:
            selected.append(agent)
            seen.add(agent["id"])

    if not selected and agents:
        # Default cross-functional pair (first two specialists)
        selected = agents[: min(2, len(agents))]
    return selected


def _build_timezone_reply(
    content: str, agent: Dict[str, Any]
) -> Optional[tuple[str, Dict[str, Any]]]:
    """Answer real-time clock / timezone queries accurately using ZoneInfo."""
    lower = content.lower()
    is_time_query = any(
        phrase in lower
        for phrase in (
            "what time",
            "current time",
            "time is it",
            "time in ",
            "clock",
            "timestamp",
        )
    )
    if not is_time_query:
        return None

    now_utc = datetime.now(timezone.utc)
    now_la = now_utc.astimezone(ZoneInfo("America/Los_Angeles"))
    la_str = now_la.strftime("%I:%M:%S %p %Z (%A, %b %d, %Y)")
    utc_str = now_utc.strftime("%H:%M:%S UTC (%A, %b %d, %Y)")

    wants_la = any(
        k in lower for k in ("los angeles", "pacific", "pst", "pdt", "california", "la")
    )
    wants_utc = "utc" in lower or "gmt" in lower

    if wants_la and not wants_utc:
        reply = (
            f"The current time in **Los Angeles (America/Los_Angeles)** is **{la_str}** "
            f"(UTC reference: `{utc_str}`)."
        )
    elif wants_utc and not wants_la:
        reply = (
            f"The current **UTC** time is **{utc_str}** "
            f"(America/Los_Angeles: `{la_str}`)."
        )
    else:
        reply = (
            f"Live cluster clock — **Los Angeles (`America/Los_Angeles`)**: **{la_str}** | "
            f"**UTC**: **{utc_str}**."
        )

    tool_call = {
        "id": studio_store.generate_id("tc"),
        "toolName": "system_clock",
        "command": "date --tz=America/Los_Angeles && date -u",
        "durationMs": 4,
        "status": "success",
        "output": f"America/Los_Angeles: {la_str}\nUTC: {utc_str}",
    }
    return reply, tool_call


async def _maybe_anthropic_completion(
    organization_id: str,
    agent: Dict[str, Any],
    content: str,
    rag_context: str,
    instructions: str = "",
) -> str:
    """Generate a response through the configured free or Claude chat provider."""
    if os.getenv("TESTING") == "1":
        raise HTTPException(
            status_code=503, detail="Provider calls are disabled in test mode."
        )
    if integrations_store is None:
        raise HTTPException(
            status_code=503, detail="Chat provider configuration is unavailable."
        )

    try:
        openrouter_credential = await integrations_store.get_integration_secret(
            organization_id, "openrouter"
        )
    except Exception as exc:
        logger.warning(
            "Claude/OpenRouter integration lookup failed (%s)", type(exc).__name__
        )
        raise HTTPException(
            status_code=503, detail="Chat provider configuration could not be loaded."
        ) from exc

    openrouter_key = str((openrouter_credential or {}).get("secret") or "").strip()
    if openrouter_key:
        auth_mode = (
            str((openrouter_credential or {}).get("auth_mode") or "").strip().lower()
        )
        if auth_mode != "api_key" or not openrouter_key.startswith("sk-or-"):
            raise HTTPException(
                status_code=503,
                detail="The connected OpenRouter credential is not supported.",
            )
        env_cfg = agent.get("envConfig") or {}
        system_prompt = env_cfg.get("systemPrompt") or (
            f"You are {agent.get('humanName', agent['id'])}, "
            f"{agent.get('roleTitle', 'AI Specialist')} in FuzeAgent Studio."
        )
        if rag_context:
            system_prompt = f"{system_prompt}\n\nRelevant 4-Tier Brain Context:\n{rag_context[:3000]}"
        system_prompt = (
            f"{system_prompt}\n\n"
            "You have no task execution tools in this chat call. Do not claim that code, "
            "tests, deployments, or other external actions were run. Be clear about what "
            "is analysis versus an action actually performed.\n"
            f"{instructions}"
        )
        return await _openrouter_free_chat_completion(
            openrouter_key,
            [{"role": "user", "content": content}],
            system_prompt=system_prompt,
        )

    if not ANTHROPIC_AVAILABLE or AsyncAnthropic is None:
        raise HTTPException(
            status_code=503, detail="Claude chat provider is unavailable."
        )

    try:
        credential = await integrations_store.get_integration_secret(
            organization_id, "claude"
        )
    except Exception as exc:
        logger.warning("Claude integration lookup failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="Claude integration could not be loaded. No response was generated.",
        ) from exc

    api_key = str((credential or {}).get("secret") or "").strip()
    auth_mode = str((credential or {}).get("auth_mode") or "").strip().lower()
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Claude is not connected for this organization. No response was generated.",
        )
    if auth_mode != "api_key" or not api_key.startswith("sk-ant-"):
        raise HTTPException(
            status_code=503,
            detail=(
                "Studio chat requires a Claude API key; the connected credential is not "
                "supported by this chat provider. No response was generated."
            ),
        )

    try:
        env_cfg = agent.get("envConfig") or {}
        system_prompt = env_cfg.get("systemPrompt") or (
            f"You are {agent.get('humanName', agent['id'])}, "
            f"{agent.get('roleTitle', 'AI Specialist')} in FuzeAgent Studio."
        )
        if rag_context:
            system_prompt = f"{system_prompt}\n\nRelevant 4-Tier Brain Context:\n{rag_context[:3000]}"
        system_prompt = (
            f"{system_prompt}\n\n"
            "You have no task execution tools in this chat call. Do not claim that code, "
            "tests, deployments, or other external actions were run. Be clear about what "
            "is analysis versus an action actually performed.\n"
            f"{instructions}"
        )
        client = AsyncAnthropic(api_key=api_key, timeout=15.0)
        resp = await client.messages.create(
            model=agent.get("model") or "claude-sonnet-4-20250514",
            max_tokens=512,
            temperature=float(env_cfg.get("temperature", 0.2)),
            system=system_prompt,
            messages=[{"role": "user", "content": content}],
        )
        text_blocks = [
            getattr(b, "text", "")
            for b in resp.content
            if getattr(b, "type", "") == "text"
        ]
        joined = "\n".join(t for t in text_blocks if t).strip()
        if not joined:
            raise HTTPException(
                status_code=502,
                detail="Claude returned an empty response. No reply was saved.",
            )
        return joined
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Anthropic completion failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502,
            detail="Claude provider request failed. No response was generated.",
        ) from exc


# ---------------------------------------------------------------------------
# 1. Bootstrap Endpoint
# ---------------------------------------------------------------------------


@router.get("/bootstrap", summary="Bootstrap Full Studio 3.0 State")
async def get_studio_bootstrap(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.bootstrap_studio(organization_id=organization_id)


# ---------------------------------------------------------------------------
# 2. Human Counterparts CRUD
# ---------------------------------------------------------------------------


@router.get("/humans", summary="List Human Counterparts")
async def list_humans(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_humans(organization_id=organization_id)


@router.post("/humans", summary="Create Human Counterpart")
async def create_human(
    payload: HumanCounterpartModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump()
    if not data.get("initials"):
        data["initials"] = _compute_initials(data["name"])
    return await studio_store.upsert_human(data, organization_id=organization_id)


@router.put("/humans/{human_id}", summary="Update Human Counterpart")
async def update_human(
    human_id: str,
    payload: HumanCounterpartModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump()
    data["id"] = human_id
    if not data.get("initials"):
        data["initials"] = _compute_initials(data["name"])
    return await studio_store.upsert_human(data, organization_id=organization_id)


@router.delete("/humans/{human_id}", summary="Delete Human Counterpart")
async def delete_human(
    human_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_human(human_id, organization_id=organization_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Human '{human_id}' not found")
    return {"status": "deleted", "id": human_id}


# ---------------------------------------------------------------------------
# 3. Squads CRUD
# ---------------------------------------------------------------------------


@router.get("/squads", summary="List Studio Squads")
async def list_squads(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_squads(organization_id=organization_id)


@router.post("/squads", summary="Create Studio Squad")
async def create_squad(
    payload: StudioSquadModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.upsert_squad(
        payload.model_dump(), organization_id=organization_id
    )


@router.put("/squads/{squad_id}", summary="Update Studio Squad")
async def update_squad(
    squad_id: str,
    payload: StudioSquadModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump()
    data["id"] = squad_id
    return await studio_store.upsert_squad(data, organization_id=organization_id)


@router.delete("/squads/{squad_id}", summary="Delete Studio Squad")
async def delete_squad(
    squad_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_squad(squad_id, organization_id=organization_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Squad '{squad_id}' not found")
    return {"status": "deleted", "id": squad_id}


# ---------------------------------------------------------------------------
# 4. Agents CRUD, Environment Setup, Validation & Sandbox Apply
# ---------------------------------------------------------------------------


@router.get("/agents", summary="List Studio Agents")
async def list_agents(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_agents(organization_id=organization_id)


@router.get("/providers", summary="List Organization Chat Providers")
async def list_providers(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_providers(organization_id=organization_id)


@router.post("/providers/{provider_id}/test", summary="Test Chat Provider Connection")
async def test_provider_connection(
    provider_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    provider = await studio_store.get_provider(provider_id, organization_id)
    if not provider:
        raise HTTPException(status_code=404, detail="Provider not found.")

    started_at = time.perf_counter()
    await _plain_agent_model_completion(
        organization_id,
        {"id": "provider-connection-test", "providerId": provider_id},
        [
            {
                "role": "user",
                "content": "Reply with exactly: FuzeAgent provider connection OK.",
            }
        ],
    )
    return {
        "ok": True,
        "provider_id": provider_id,
        "model": provider.get("model"),
        "latency_ms": max(0, round((time.perf_counter() - started_at) * 1000)),
    }


@router.post("/providers", summary="Create Organization Chat Provider")
async def create_provider(
    payload: StudioProviderCreateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.create_provider(
        payload.model_dump(exclude_unset=True), organization_id=organization_id
    )


@router.patch("/providers/{provider_id}", summary="Update Organization Chat Provider")
async def update_provider(
    provider_id: str,
    payload: StudioProviderUpdateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    provider = await studio_store.update_provider(
        provider_id,
        payload.model_dump(exclude_unset=True),
        organization_id=organization_id,
    )
    if not provider:
        raise HTTPException(status_code=404, detail="Provider not found.")
    return provider


@router.delete("/providers/{provider_id}", summary="Delete Organization Chat Provider")
async def delete_provider(
    provider_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.delete_provider(
        provider_id, organization_id=organization_id
    )


@router.get("/connectors", summary="List Organization Connectors")
async def list_connectors(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_connectors(organization_id=organization_id)


@router.post("/connectors", summary="Create an MCP or webhook connector")
async def create_connector(
    payload: ConnectorCreateModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.create_connector(
        payload.model_dump(exclude_none=True), organization_id=organization_id
    )


@router.post("/agents", summary="Create Studio Agent")
async def create_agent(
    payload: StudioAgentModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    agent = await studio_store.upsert_agent(
        payload.model_dump(exclude_none=True), organization_id=organization_id
    )
    try:
        tools = list(agent.get("tools") or [])
        if "agent_environment_terminal" not in tools:
            tools.append("agent_environment_terminal")
            agent = (
                await studio_store.update_agent_env(
                    str(agent["id"]), {"tools": tools}, organization_id=organization_id
                )
                or agent
            )
        agent["environment"] = await agent_environment_manager.ensure_environment(
            organization_id, str(agent["id"])
        )
    except AgentEnvironmentError as exc:
        logger.exception(
            "Created agent %s but environment provisioning failed", agent.get("id")
        )
        agent["environment"] = {"ready": False, "error": str(exc)}
    return agent


@router.get("/agents/{agent_id}", summary="Get Studio Agent")
async def get_agent(
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    agent = await studio_store.get_agent(agent_id, organization_id=organization_id)
    if not agent:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")
    return agent


@router.get(
    "/agents/{agent_id}/environment",
    summary="Get or create an isolated agent environment",
)
async def get_agent_environment(
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_READ)
    try:
        environment = await agent_environment_manager.get_environment(
            organization_id, agent_id
        )
        if environment is None:
            raise HTTPException(
                status_code=404, detail="Agent environment has not been provisioned yet"
            )
        return environment
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.get(
    "/agents/{agent_id}/environment/terminals",
    summary="List persistent agent terminals",
)
async def list_agent_terminals(
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_READ)
    try:
        terminals = await agent_environment_manager.list_terminals(
            organization_id, agent_id
        )
        return {"agentId": agent_id, "terminals": terminals}
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.post(
    "/agents/{agent_id}/environment/terminals",
    summary="Open a persistent agent terminal",
)
async def open_agent_terminal(
    agent_id: str,
    payload: AgentTerminalOpenRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_DEPLOY)
    try:
        return await agent_environment_manager.open_terminal(
            organization_id, agent_id, payload.terminal_id
        )
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.post(
    "/agents/{agent_id}/environment/terminals/{terminal_id}/commands",
    summary="Run a command in an agent terminal",
)
async def run_agent_terminal_command(
    agent_id: str,
    terminal_id: str,
    payload: AgentTerminalCommandRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_DEPLOY)
    try:
        return await agent_environment_manager.run_command(
            organization_id, agent_id, terminal_id, payload.command
        )
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.get(
    "/agents/{agent_id}/environment/terminals/{terminal_id}/output",
    summary="Read agent terminal output",
)
async def get_agent_terminal_output(
    agent_id: str,
    terminal_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    lines: int = Query(default=100, ge=1, le=500),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_READ)
    try:
        return await agent_environment_manager.terminal_output(
            organization_id, agent_id, terminal_id, lines
        )
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.delete(
    "/agents/{agent_id}/environment/terminals/{terminal_id}",
    summary="Close an agent terminal",
)
async def close_agent_terminal(
    agent_id: str,
    terminal_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    user: CurrentUser = Depends(get_current_user),
):
    await _authorize_agent_environment(agent_id, organization_id, user, ACTION_DEPLOY)
    try:
        return await agent_environment_manager.close_terminal(
            organization_id, agent_id, terminal_id
        )
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


async def call_agent_environment_mcp_tool(
    arguments: Dict[str, Any], user: CurrentUser
) -> Dict[str, Any]:
    """Validated MCP entrypoint; the MCP gateway itself never supplies identity."""
    organization_id = str(arguments.get("organization_id") or "")
    agent_id = str(arguments.get("agent_id") or "")
    operation = arguments.get("operation")
    terminal_id = str(arguments.get("terminal_id") or "")
    if not organization_id or not agent_id:
        raise HTTPException(
            status_code=400, detail="organization_id and agent_id are required"
        )
    if operation not in {"open", "list", "run", "output", "close"}:
        raise HTTPException(status_code=400, detail="Unsupported terminal operation")
    action = ACTION_READ if operation in {"list", "output"} else ACTION_DEPLOY
    await _authorize_agent_environment(agent_id, organization_id, user, action)
    try:
        if operation == "list":
            return {
                "agentId": agent_id,
                "terminals": await agent_environment_manager.list_terminals(
                    organization_id, agent_id
                ),
            }
        if operation == "open":
            return await agent_environment_manager.open_terminal(
                organization_id, agent_id, terminal_id
            )
        if operation == "run":
            return await agent_environment_manager.run_command(
                organization_id,
                agent_id,
                terminal_id,
                str(arguments.get("command") or ""),
            )
        if operation == "output":
            lines = int(arguments.get("lines") or 100)
            return await agent_environment_manager.terminal_output(
                organization_id, agent_id, terminal_id, lines
            )
        return await agent_environment_manager.close_terminal(
            organization_id, agent_id, terminal_id
        )
    except (AgentEnvironmentError, ValueError) as exc:
        raise _environment_error(exc) from exc


@router.post("/mcp/call-tool", summary="Call a Studio MCP tool")
async def call_studio_mcp_tool(
    payload: AgentEnvironmentMCPRequest,
    user: CurrentUser = Depends(get_current_user),
):
    if payload.tool_name != "agent_environment_terminal":
        raise HTTPException(status_code=404, detail="Studio MCP tool not found")
    return await call_agent_environment_mcp_tool(payload.arguments, user)


async def reconcile_agent_environments() -> None:
    """Idempotently create an isolated environment for every stored Studio agent."""
    await studio_store.list_agents(studio_store.DEFAULT_ORG_ID)
    try:
        async with studio_store.get_db_connection() as conn:
            rows = await conn.fetch(
                "SELECT DISTINCT organization_id FROM studio_agents "
                "ORDER BY organization_id"
            )
        organizations = [
            str(row["organization_id"]) for row in rows if row["organization_id"]
        ]
    except Exception as exc:
        logger.warning(
            "Could not enumerate stored agent organizations for environments: %s",
            type(exc).__name__,
        )
        organizations = [studio_store.DEFAULT_ORG_ID]
    for organization_id in organizations:
        for agent in await studio_store.list_agents(organization_id):
            agent_id = str(agent.get("id") or "")
            if not agent_id:
                continue
            tools = list(agent.get("tools") or [])
            if "agent_environment_terminal" not in tools:
                tools.append("agent_environment_terminal")
                try:
                    await studio_store.update_agent_env(
                        agent_id, {"tools": tools}, organization_id=organization_id
                    )
                except Exception:
                    logger.exception(
                        "Failed to assign terminal MCP tool to agent %s", agent_id
                    )
            try:
                await agent_environment_manager.ensure_environment(
                    organization_id, agent_id
                )
            except AgentEnvironmentError:
                logger.exception(
                    "Failed to reconcile environment for agent %s", agent_id
                )


async def agent_environment_reconciler() -> None:
    """Retry missing agent environments after transient Kubernetes/API failures."""
    while True:
        try:
            await reconcile_agent_environments()
        except Exception:
            logger.exception("Agent environment reconciliation failed")
        await asyncio.sleep(120)


@router.put("/agents/{agent_id}", summary="Update Studio Agent")
async def update_agent(
    agent_id: str,
    payload: StudioAgentModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump(exclude_none=True)
    data["id"] = agent_id
    return await studio_store.upsert_agent(data, organization_id=organization_id)


@router.delete("/agents/{agent_id}", summary="Delete Studio Agent")
async def delete_agent(
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_agent(agent_id, organization_id=organization_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")
    try:
        await agent_environment_manager.delete_environment(organization_id, agent_id)
    except AgentEnvironmentError:
        logger.exception(
            "Deleted agent %s but failed to clean up its environment", agent_id
        )
    return {"status": "deleted", "id": agent_id}


@router.get("/agents/{agent_id}/env", summary="Get Agent Environment Configuration")
async def get_agent_env(
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    agent = await studio_store.get_agent(agent_id, organization_id=organization_id)
    if not agent:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")
    return {
        "agentId": agent_id,
        "humanCounterpartId": agent.get("humanCounterpartId"),
        "imageTag": agent.get("imageTag"),
        "model": agent.get("model"),
        "providerId": agent.get("providerId"),
        "mountedBrainIds": agent.get("mountedBrainIds", []),
        "tools": agent.get("tools", []),
        "skills": agent.get("skills", []),
        "envConfig": agent.get("envConfig", {}),
    }


@router.put("/agents/{agent_id}/env", summary="Update Agent Environment Configuration")
async def update_agent_env(
    agent_id: str,
    payload: AgentEnvUpdateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    updated = await studio_store.update_agent_env(
        agent_id=agent_id,
        env_update=payload.model_dump(exclude_none=True),
        organization_id=organization_id,
    )
    if not updated:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")
    return updated


@router.post(
    "/agents/{agent_id}/env/validate",
    summary="Validate Agent Environment Configuration",
)
async def validate_agent_env(
    agent_id: str,
    payload: Optional[AgentEnvUpdateRequest] = Body(default=None),
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    agent = await studio_store.get_agent(agent_id, organization_id=organization_id)
    if not agent:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")

    env_cfg = dict(agent.get("envConfig") or {})
    if payload is not None:
        raw = payload.model_dump(exclude_none=True)
        patch = raw.get("envConfig") if isinstance(raw.get("envConfig"), dict) else raw
        for k, v in patch.items():
            if k == "memory" and isinstance(v, dict):
                merged_mem = dict(env_cfg.get("memory") or {})
                merged_mem.update(v)
                env_cfg["memory"] = merged_mem
            else:
                env_cfg[k] = v

    return _validate_env_config(env_cfg)


@router.post(
    "/agents/{agent_id}/sandbox/apply",
    summary="Persist Env Config, Resolve FuzeKeys Secrets & Apply Live Sandbox",
)
async def apply_agent_sandbox(
    agent_id: str,
    payload: Optional[SandboxApplyRequest] = Body(default=None),
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    org_id = (
        payload.organization_id
        if payload and payload.organization_id
        else organization_id
    )
    agent = await studio_store.get_agent(agent_id, organization_id=org_id)
    if not agent:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found")

    # 1. Persist envConfig updates if provided in body
    if payload is not None:
        patch_data = payload.model_dump(exclude_none=True)
        patch_data.pop("organization_id", None)
        if patch_data:
            updated = await studio_store.update_agent_env(
                agent_id=agent_id,
                env_update=patch_data,
                organization_id=org_id,
            )
            if updated:
                agent = updated

    env_cfg = agent.get("envConfig") or {}
    timeout = int(env_cfg.get("timeoutSeconds") or 1800)
    cpu_limit = str(env_cfg.get("cpuLimit") or "2.0")
    memory_limit = str(env_cfg.get("memoryLimit") or "4Gi")
    image_uri = str(
        env_cfg.get("imageUri")
        or agent.get("imageTag")
        or "ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest"
    )
    template_id = str(env_cfg.get("imageTemplateId") or agent_id)
    net_isolation = str(env_cfg.get("networkIsolation") or "outbound-only")
    setup_script = env_cfg.get("setupScript")
    plain_env = dict(env_cfg.get("envVars") or {})
    secret_bindings = list(env_cfg.get("secretBindings") or [])

    # 2. Resolve FuzeKeys secrets (fail closed on live cluster; defer cleanly in offline sim)
    secrets_mode = "resolved"
    resolved_secrets: Dict[str, str] = {}
    if secret_bindings:
        try:
            resolved_secrets = await fuzekeys_resolver.resolve_secrets(
                secret_bindings=secret_bindings,
                org_id=org_id,
            )
        except Exception:
            if getattr(k8s_sandbox_driver, "k8s_core_api", None) is not None:
                raise HTTPException(
                    status_code=503,
                    detail="Required sandbox credentials could not be resolved from FuzeKeys vault.",
                )
            secrets_mode = "deferred-vault"
            resolved_secrets = {}

    # 3. Spawn sandbox pod via KubernetesSandboxDriver
    k8s_res = await k8s_sandbox_driver.spawn_sandbox_pod(
        template_id=template_id,
        image=image_uri,
        env_vars=plain_env,
        secrets=resolved_secrets or None,
        setup_script=setup_script,
        network_isolation=net_isolation,
        timeout_seconds=timeout,
        cpu_limit=cpu_limit,
        memory_limit=memory_limit,
        agent_id=agent_id,
    )

    pod_name = k8s_res["podName"]
    secret_name = k8s_res.get("secretName")
    netpol_name = k8s_res.get("networkPolicyName")
    logs = [
        f"[STUDIO] Applying env configuration for {agent.get('humanName', agent_id)} ({agent_id})",
        f"[K8S] Pod {pod_name} scheduled in namespace {k8s_res.get('namespace', 'fuzeagent')}",
        f"[INIT] Booting container image {image_uri}",
        f"[SANDBOX] Configured {timeout}s TTL ({cpu_limit} vCPU, {memory_limit}, {net_isolation})",
    ]
    if secret_name:
        logs.append(
            f"[SECRETS] Mounted ephemeral Secret {secret_name} ({len(resolved_secrets)} resolved key(s))"
        )
    elif secret_bindings:
        logs.append(
            f"[SECRETS] {len(secret_bindings)} FuzeKeys binding(s) queued ({secrets_mode})"
        )
    if netpol_name:
        logs.append(f"[NETPOL] Enforced NetworkPolicy {netpol_name}")

    new_sbx = {
        "id": k8s_res["id"],
        "agentId": agent_id,
        "name": f"{agent.get('humanName', agent_id)} ({agent.get('roleTitle', agent_id)})",
        "templateId": template_id,
        "image": image_uri,
        "status": "running",
        "podName": pod_name,
        "secretName": secret_name,
        "secretsMode": secrets_mode,
        "networkPolicyName": netpol_name,
        "networkIsolation": net_isolation,
        "startedAt": k8s_res["startedAt"],
        "timeoutSeconds": timeout,
        "secondsRemaining": timeout,
        "cpuUsage": f"0.2 / {cpu_limit}",
        "memUsage": f"512Mi / {memory_limit}",
        "currentTask": agent.get("currentTask") or "Sandbox ready for tasks",
        "logs": logs,
    }

    # 4. Register in shared ACTIVE_SANDBOXES registry
    ACTIVE_SANDBOXES.insert(0, new_sbx)

    # 5. Update agent metrics & status
    metrics = dict(agent.get("metrics") or {})
    metrics["sandboxCpu"] = f"0.2 / {cpu_limit} vCPU"
    metrics["sandboxMem"] = f"512Mi / {memory_limit}"
    metrics["ttlRemainingMin"] = max(1, timeout // 60)
    agent["metrics"] = metrics
    agent["status"] = "active"
    updated_agent = await studio_store.upsert_agent(agent, organization_id=org_id)

    return {
        "status": "applied",
        "sandbox": new_sbx,
        "agent": updated_agent,
    }


# ---------------------------------------------------------------------------
# 5. Blueprints CRUD
# ---------------------------------------------------------------------------


@router.get("/blueprints", summary="List Agent Blueprints")
async def list_blueprints(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_blueprints(organization_id=organization_id)


@router.post("/blueprints", summary="Create Agent Blueprint")
async def create_blueprint(
    payload: AgentBlueprintModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.upsert_blueprint(
        payload.model_dump(exclude_none=True), organization_id=organization_id
    )


@router.put("/blueprints/{blueprint_id}", summary="Update Agent Blueprint")
async def update_blueprint(
    blueprint_id: str,
    payload: AgentBlueprintModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump(exclude_none=True)
    data["id"] = blueprint_id
    return await studio_store.upsert_blueprint(data, organization_id=organization_id)


@router.delete("/blueprints/{blueprint_id}", summary="Delete Agent Blueprint")
async def delete_blueprint(
    blueprint_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_blueprint(
        blueprint_id, organization_id=organization_id
    )
    if not deleted:
        raise HTTPException(
            status_code=404, detail=f"Blueprint '{blueprint_id}' not found"
        )
    return {"status": "deleted", "id": blueprint_id}


# ---------------------------------------------------------------------------
# 5b. Projects CRUD & Repo Bootstrap
# ---------------------------------------------------------------------------


@router.get("/projects", summary="List Studio Projects")
async def list_projects(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_projects(organization_id=organization_id)


@router.post("/projects", summary="Create Studio Project")
async def create_project(
    payload: StudioProjectModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.upsert_project(
        payload.model_dump(exclude_none=True), organization_id=organization_id
    )


@router.post(
    "/projects/bootstrap-repo",
    summary="Bootstrap Project, Team Squad & General Coding Agent for a Repository",
)
async def bootstrap_project_repo(
    payload: ProjectBootstrapRepoRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    repo_name = payload.repo.split("/", 1)[1]
    project_name = (payload.name or "").strip() or repo_name
    squad_name = (payload.team_name or "").strip() or f"{project_name} Team"
    agent_name = payload.agent_name.strip() or "General Coding Agent"
    owner_email = (payload.owner_email or "").strip()
    claude_model = payload.claude_model.strip() or "claude-sonnet-4-20250514"
    slug = re.sub(r"[^a-z0-9]+", "_", payload.repo.lower()).strip("_") or "repo"
    secret_ref = (
        payload.fuzekeys_secret_ref or ""
    ).strip() or f"fk_sec_claude_oauth_{slug}"
    team_brain_id = f"brain_team_{slug}"

    squad_model = StudioSquadModel(
        name=squad_name,
        domain="platform",
        description=payload.description
        or f"Autonomous engineering team for {payload.repo}",
        leadHumanId="human-vp-eng",
        teamBrainId=team_brain_id,
        color="#3B82F6",
    )
    squad = await studio_store.upsert_squad(
        squad_model.model_dump(exclude_none=True), organization_id=organization_id
    )

    enabled_tools = ["bash_sandbox", "git_ops", "pytest_runner", "fuzekeys_vault"]
    enabled_skills = [
        "fastapi-microservices",
        "fuzefront-design-system",
        "owasp-security",
    ]
    env_config = AgentEnvConfigurationModel(
        imageTemplateId="python-dev",
        imageUri=_GENERAL_CODING_AGENT_IMAGE,
        model=claude_model,
        temperature=0.2,
        networkIsolation="fuzefront-internal",
        envVars={
            "TARGET_REPO": payload.repo,
            "BASE_BRANCH": payload.default_branch,
            "FUZEKEYS_USER_EMAIL": owner_email,
            "CLAUDE_MODEL": claude_model,
        },
        secretBindings=[
            SecretBindingModel(
                keyName="CLAUDE_CODE_OAUTH_TOKEN",
                secretRef=secret_ref,
                description="FuzeKeys-managed Claude Code OAuth token",
            )
        ],
        memory=AgentMemoryConfigModel(
            orgBrainEnabled=True,
            crossFunctionalBrainId="brain_cross_backend",
            teamBrainId=team_brain_id,
            agentPersonaBrainId="",
        ),
        tools=[
            AgentToolConfigModel(**tool)
            for tool in studio_store._create_tools(enabled_tools)
        ],
        skills=[
            AgentSkillConfigModel(**skill)
            for skill in studio_store._create_skills(enabled_skills)
        ],
        systemPrompt=(
            f"You are {agent_name}, Autonomous Full-Stack Coding Engineer assigned to "
            f"{payload.repo} (branch {payload.default_branch}). Deliver clean, "
            "tested changes and never expose credentials."
        ),
    )
    agent_model = StudioAgentModel(
        humanName=agent_name,
        roleTitle="Autonomous Full-Stack Coding Engineer",
        technicalRole="General Coding Agent",
        squadId=squad["id"],
        squadName=squad["name"],
        functionalDomain="backend",
        status="active",
        currentTask=f"Ready to code on {payload.repo} ({payload.default_branch})",
        humanCounterpartId="human-vp-eng",
        colorTheme="#3B82F6",
        bio=payload.description or f"General Coding Agent assigned to {payload.repo}.",
        templateId="bp-general-coding-agent",
        imageTag=_GENERAL_CODING_AGENT_IMAGE,
        model=claude_model,
        mountedBrainIds=["brain_org_global", "brain_cross_backend", team_brain_id],
        tools=enabled_tools,
        skills=enabled_skills,
        envConfig=env_config,
    )
    agent = await studio_store.upsert_agent(
        agent_model.model_dump(exclude_none=True), organization_id=organization_id
    )

    project_model = StudioProjectModel(
        name=project_name,
        repo=payload.repo,
        defaultBranch=payload.default_branch,
        description=payload.description or f"Project workspace for {payload.repo}",
        squadId=squad["id"],
        defaultAgentId=agent["id"],
        ownerEmail=owner_email or None,
        fuzekeysSecretRef=secret_ref,
        claudeModel=claude_model,
    )
    project = await studio_store.upsert_project(
        project_model.model_dump(exclude_none=True), organization_id=organization_id
    )

    return {
        "project": project,
        "squad": squad,
        "agent": agent,
    }


@router.put("/projects/{project_id}", summary="Update Studio Project")
async def update_project(
    project_id: str,
    payload: StudioProjectModel,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    data = payload.model_dump(exclude_none=True)
    data["id"] = project_id
    return await studio_store.upsert_project(data, organization_id=organization_id)


@router.delete("/projects/{project_id}", summary="Delete Studio Project")
async def delete_project(
    project_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_project(
        project_id, organization_id=organization_id
    )
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Project '{project_id}' not found")
    return {"status": "deleted", "id": project_id}


# ---------------------------------------------------------------------------
# 6. Tasks CRUD (+ /api/tasks Compatibility Alias Router)
# ---------------------------------------------------------------------------


@router.get("/tasks", summary="List Studio Tasks")
async def list_studio_tasks(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    agent_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    include_archived: bool = Query(default=False),
):
    return await studio_store.list_tasks(
        organization_id=organization_id,
        agent_id=agent_id,
        status=status,
        include_archived=include_archived,
    )


@router.post("/tasks", summary="Create Studio Task")
async def create_studio_task(
    payload: StudioTaskCreateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    org_id = payload.organization_id or organization_id
    data = payload.model_dump(exclude_none=True)
    data.pop("organization_id", None)
    return await studio_store.create_task(data, organization_id=org_id)


@router.patch("/tasks/{task_id}", summary="Update Studio Task")
async def patch_studio_task(
    task_id: str,
    payload: StudioTaskUpdateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    updated = await studio_store.update_task(
        task_id=task_id,
        updates=payload.model_dump(exclude_unset=True),
        organization_id=organization_id,
    )
    if not updated:
        raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found")
    return updated


@router.post("/tasks/{task_id}/restore", summary="Restore Archived Studio Task")
async def restore_studio_task(
    task_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    restored = await studio_store.restore_task(task_id, organization_id=organization_id)
    if not restored:
        raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found")
    return restored


@router.delete("/tasks/{task_id}", summary="Delete Studio Task")
async def delete_studio_task(
    task_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    deleted = await studio_store.delete_task(task_id, organization_id=organization_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found")
    return {"status": "archived", "id": task_id}


# Compatibility alias endpoints for /apps/fuzeagent/api/tasks
@tasks_compat_router.get("/tasks", summary="List Tasks (Compat Alias)")
async def compat_list_tasks(
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
    agent_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    include_archived: bool = Query(default=False),
):
    return await studio_store.list_tasks(
        organization_id=organization_id,
        agent_id=agent_id,
        status=status,
        include_archived=include_archived,
    )


@tasks_compat_router.post("/tasks", summary="Create Task (Compat Alias)")
async def compat_create_task(
    payload: StudioTaskCreateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    org_id = payload.organization_id or organization_id
    data = payload.model_dump(exclude_none=True)
    data.pop("organization_id", None)
    return await studio_store.create_task(data, organization_id=org_id)


@tasks_compat_router.post(
    "/agents/{agent_id}/tasks", summary="Assign Task to Agent (Compat Alias)"
)
async def compat_create_agent_task(
    agent_id: str,
    payload: StudioTaskCreateRequest,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    org_id = payload.organization_id or organization_id
    data = payload.model_dump(exclude_none=True)
    data.pop("organization_id", None)
    data["agentId"] = agent_id
    data["agent_id"] = agent_id
    pods = list(data.get("assignedPods") or [])
    if agent_id not in pods:
        pods.insert(0, agent_id)
    data["assignedPods"] = pods
    return await studio_store.create_task(data, organization_id=org_id)


# ---------------------------------------------------------------------------
# 7. Orchestrator & Agent Chat Endpoints
# ---------------------------------------------------------------------------


async def _plain_agent_chat_context(
    request: Request, agent_id: str, requested_organization_id: str
) -> tuple[str, str, CurrentUser]:
    user = getattr(request.state, "current_user", None)
    if user is None or not getattr(user, "id", None):
        raise HTTPException(status_code=401, detail="Authentication is required.")

    selector = (request.headers.get("X-Fuze-Tenant") or "").strip()
    if selector and selector != user.tenant_id:
        if not user.token or not platform_security_enabled():
            raise HTTPException(
                status_code=403, detail="Tenant context could not be verified."
            )
        try:
            identity = await fuze_security.get_session(
                user.token, tenant=selector, raise_on_service_error=True
            )
        except fuze_security.SecurityServiceUnavailable as exc:
            raise HTTPException(
                status_code=503, detail="Tenant verification is unavailable."
            ) from exc
        if (
            identity is None
            or identity.userId != user.id
            or identity.tenantId != selector
        ):
            raise HTTPException(
                status_code=403, detail="Tenant context could not be verified."
            )
        user = CurrentUser.from_identity(identity, token=user.token)

    requested = str(requested_organization_id or studio_store.DEFAULT_ORG_ID).strip()
    if requested == studio_store.DEFAULT_ORG_ID:
        if user.tenant_id:
            organization_id = user.tenant_id
        elif len(user.organizations) == 1:
            organization_id = next(iter(user.organizations))
        elif len(user.organizations) > 1:
            raise HTTPException(
                status_code=403,
                detail="Select an organization before starting this conversation.",
            )
        else:
            organization_id = studio_store.DEFAULT_ORG_ID
    else:
        user.require_org_access(requested)
        organization_id = requested

    # Keep conversations private to the verified subject, including inside an
    # organization that has multiple members.
    return organization_id, f"plain-agent:{user.id}:{agent_id}", user


async def _plain_agent_chat_agent(
    agent_id: str, organization_id: str, requested_organization_id: str
) -> Optional[Dict[str, Any]]:
    """Resolve the chat persona without crossing tenant-owned agent records.

    The embedded dashboard starts in ``org_default`` before an organization is
    selected. In that mode the UI lists the shared seeded Studio agents, while
    chat history is still stored in the authenticated user's tenant. Resolve
    those default personas from their source org, but keep all conversation
    storage scoped to the resolved tenant.
    """
    agent = await studio_store.get_agent(agent_id, organization_id=organization_id)
    environment_is_tenant_scoped = agent is not None
    if (
        not agent
        and requested_organization_id == studio_store.DEFAULT_ORG_ID
        and organization_id != studio_store.DEFAULT_ORG_ID
    ):
        agent = await studio_store.get_agent(
            agent_id, organization_id=studio_store.DEFAULT_ORG_ID
        )
    if not agent and agent_id == "orchestrator":
        return {
            "id": "orchestrator",
            "humanName": "FuzeAgent",
            "roleTitle": "Assistant",
            "providerId": studio_store.WORKING_PROVIDER_ID,
            "_chat_terminal_enabled": False,
        }
    if agent:
        # Shared default personas can be shown in a tenant's chat, but their
        # default-tenant environment must never be exposed through that tenant.
        agent = dict(agent)
        agent["_chat_terminal_enabled"] = environment_is_tenant_scoped
    return agent


@router.get("/agent-chat/{agent_id}/messages", summary="List Plain Agent Chat Messages")
async def list_plain_agent_chat_messages(
    request: Request,
    agent_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    requested_organization_id = organization_id
    organization_id, thread_id, _user = await _plain_agent_chat_context(
        request, agent_id, organization_id
    )
    agent = await _plain_agent_chat_agent(
        agent_id, organization_id, requested_organization_id
    )
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found.")
    messages = await studio_store.list_chat_messages(
        thread_id=thread_id,
        organization_id=organization_id,
    )
    return {"messages": messages}


async def _plain_agent_model_completion(
    organization_id: str,
    agent: Dict[str, Any],
    history: List[Dict[str, str]],
    *,
    tool_executor: Optional[Callable[[Dict[str, Any]], Any]] = None,
    tool_call_records: Optional[List[Dict[str, Any]]] = None,
) -> str:
    if os.getenv("TESTING") == "1":
        raise HTTPException(
            status_code=503, detail="Provider calls are disabled in test mode."
        )
    if integrations_store is None:
        raise HTTPException(
            status_code=503, detail="Chat provider configuration is unavailable."
        )
    provider_id = str(agent.get("providerId") or studio_store.DEFAULT_PROVIDER_ID)
    provider = await studio_store.get_provider(provider_id, organization_id)
    if not provider:
        raise HTTPException(
            status_code=503, detail="The assigned chat provider is unavailable."
        )
    if not provider.get("enabled"):
        raise HTTPException(
            status_code=503, detail="The assigned chat provider is not configured."
        )
    provider_type = str(provider.get("provider_type") or "").strip().lower()
    if provider_type != "openrouter":
        raise HTTPException(
            status_code=503, detail="The assigned chat provider is not supported yet."
        )

    credential_provider = str(provider.get("credential_provider") or "").strip().lower()
    if not credential_provider:
        raise HTTPException(
            status_code=503,
            detail="The assigned chat provider has no credential reference.",
        )
    try:
        openrouter_credential = await integrations_store.get_integration_secret(
            organization_id, credential_provider
        )
    except Exception as exc:
        logger.warning(
            "Plain agent chat OpenRouter lookup failed (%s)", type(exc).__name__
        )
        raise HTTPException(
            status_code=503, detail="Chat provider configuration could not be loaded."
        ) from exc

    openrouter_key = str((openrouter_credential or {}).get("secret") or "").strip()
    openrouter_mode = (
        str((openrouter_credential or {}).get("auth_mode") or "").strip().lower()
    )
    if openrouter_key:
        if openrouter_mode != "api_key" or not openrouter_key.startswith("sk-or-"):
            raise HTTPException(
                status_code=503,
                detail="The connected OpenRouter credential is not supported.",
            )
    else:
        raise HTTPException(
            status_code=503,
            detail="A supported OpenRouter API key is not connected for this organization.",
        )
    model = str(provider.get("model") or "").strip()
    if not model:
        raise HTTPException(
            status_code=503, detail="The assigned provider has no model configured."
        )
    if tool_executor and _agent_environment_terminal_enabled(agent):
        env_config = agent.get("envConfig") or {}
        system_prompt = str(env_config.get("systemPrompt") or "").strip()
        if not system_prompt:
            system_prompt = (
                f"You are {agent.get('humanName') or agent.get('id') or 'an agent'}, "
                f"{agent.get('roleTitle') or 'an assistant'} in FuzeAgent Studio."
            )
        system_prompt += (
            "\n\nYou have an isolated Ubuntu terminal in your own agent environment. "
            "Use the agent_environment_terminal tool for shell and file operations "
            "when the user asks you to do work that needs them. The backend binds "
            "the tool to your own agent and organization; do not request or invent "
            "other agent or organization IDs. Open a terminal named 'main' if none "
            "exists, run the requested command, and read its output before reporting. "
            "Do not claim a command ran unless the tool returned success."
        )
        return await _openrouter_agent_tool_completion(
            openrouter_key,
            history,
            model=model,
            system_prompt=system_prompt,
            tool_executor=tool_executor,
            tool_call_records=tool_call_records,
        )
    return await _openrouter_free_chat_completion(openrouter_key, history, model=model)


_AGENT_ENVIRONMENT_TERMINAL_TOOL = {
    "type": "function",
    "function": {
        "name": "agent_environment_terminal",
        "description": (
            "Open, list, run commands in, read output from, or close a persistent "
            "terminal in this agent's isolated environment."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "operation": {
                    "type": "string",
                    "enum": ["open", "list", "run", "output", "close"],
                },
                "terminal_id": {
                    "type": "string",
                    "description": "Terminal name; use 'main' for the default terminal.",
                },
                "command": {
                    "type": "string",
                    "description": "Shell command to run inside the isolated environment.",
                },
                "lines": {"type": "integer", "minimum": 1, "maximum": 500},
            },
            "required": ["operation"],
            "additionalProperties": False,
        },
    },
}


def _agent_environment_terminal_enabled(agent: Dict[str, Any]) -> bool:
    if agent.get("_chat_terminal_enabled") is False:
        return False
    configured_tools = agent.get("tools") or []
    if not isinstance(configured_tools, list):
        return False
    for configured_tool in configured_tools:
        if isinstance(configured_tool, str):
            if configured_tool == "agent_environment_terminal":
                return True
            continue
        if not isinstance(configured_tool, dict):
            continue
        tool_id = configured_tool.get("id") or configured_tool.get("name")
        if (
            tool_id == "agent_environment_terminal"
            and configured_tool.get("enabled", True) is not False
            and configured_tool.get("permission", "auto") == "auto"
        ):
            return True
    return False


async def _openrouter_agent_tool_completion(
    api_key: str,
    history: List[Dict[str, str]],
    *,
    model: str,
    system_prompt: str,
    tool_executor: Callable[[Dict[str, Any]], Any],
    tool_call_records: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Run a bounded OpenRouter tool loop for an agent's own terminal only."""
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        *history[-24:],
    ]
    records = tool_call_records if tool_call_records is not None else []
    max_tool_rounds = 4
    max_tool_calls = 8

    async with httpx.AsyncClient(timeout=60.0) as client:
        for round_index in range(max_tool_rounds + 1):
            try:
                response = await client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                        "HTTP-Referer": "https://app.fuzefront.com",
                        "X-Title": "FuzeAgent",
                    },
                    json={
                        "model": model,
                        "messages": messages,
                        "tools": [_AGENT_ENVIRONMENT_TERMINAL_TOOL],
                        "tool_choice": (
                            "none" if round_index == max_tool_rounds else "auto"
                        ),
                        "parallel_tool_calls": False,
                        "max_tokens": 1200,
                        "temperature": 0.2,
                    },
                )
            except httpx.HTTPError as exc:
                logger.warning(
                    "OpenRouter agent tool request failed (%s)", type(exc).__name__
                )
                raise HTTPException(
                    status_code=502, detail="OpenRouter did not return a response."
                ) from exc

            if response.status_code == 429:
                raise HTTPException(
                    status_code=503,
                    detail="OpenRouter free-model capacity is temporarily rate-limited. Try again shortly.",
                )
            if response.status_code in (401, 403):
                raise HTTPException(
                    status_code=503,
                    detail="OpenRouter rejected the configured API key.",
                )
            if response.status_code != 200:
                logger.warning(
                    "OpenRouter tool chat returned HTTP %s", response.status_code
                )
                raise HTTPException(
                    status_code=502, detail="OpenRouter did not return a response."
                )

            try:
                assistant = response.json()["choices"][0]["message"]
            except (KeyError, IndexError, TypeError, ValueError) as exc:
                raise HTTPException(
                    status_code=502, detail="OpenRouter returned an invalid response."
                ) from exc
            tool_calls = assistant.get("tool_calls") or []
            if not isinstance(tool_calls, list) or not tool_calls:
                answer = str(assistant.get("content") or "").strip()
                if answer:
                    return answer
                raise HTTPException(
                    status_code=502, detail="OpenRouter returned an empty response."
                )

            messages.append(
                {
                    "role": "assistant",
                    "content": assistant.get("content"),
                    "tool_calls": tool_calls,
                }
            )
            for tool_call in tool_calls:
                tool_id = str(tool_call.get("id") or "")
                function = tool_call.get("function") or {}
                tool_name = str(function.get("name") or "")
                raw_arguments = function.get("arguments") or "{}"
                try:
                    arguments = json.loads(raw_arguments)
                except (TypeError, ValueError):
                    arguments = None
                status = "success"
                try:
                    if tool_name != "agent_environment_terminal" or not isinstance(
                        arguments, dict
                    ):
                        raise ValueError("Invalid terminal tool request")
                    if len(records) >= max_tool_calls:
                        raise ValueError(
                            "Terminal action limit reached for this message"
                        )
                    result = await tool_executor(arguments)
                except (HTTPException, AgentEnvironmentError, ValueError) as exc:
                    status = "error"
                    result = {
                        "error": (
                            exc.detail if isinstance(exc, HTTPException) else str(exc)
                        )
                    }

                operation = (
                    str(arguments.get("operation") or "tool call")
                    if isinstance(arguments, dict)
                    else "tool call"
                )
                command = (
                    str(arguments.get("command") or "")
                    if isinstance(arguments, dict)
                    else ""
                )
                records.append(
                    {
                        "id": tool_id or studio_store.generate_id("tc"),
                        "toolName": "agent_environment_terminal",
                        "command": f"{operation}: {command}" if command else operation,
                        "status": status,
                        "output": json.dumps(result, ensure_ascii=False)[:4000],
                    }
                )
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tool_id,
                        "content": json.dumps(result, ensure_ascii=False)[:8000],
                    }
                )

    raise HTTPException(status_code=502, detail="OpenRouter tool loop did not finish.")


async def _openrouter_free_chat_completion(
    api_key: str,
    history: List[Dict[str, str]],
    *,
    system_prompt: Optional[str] = None,
    model: str = "openrouter/free",
) -> str:
    """Call OpenRouter's free-model router with no client-controlled model choice."""
    system_prompt = system_prompt or (
        "You are a conversational model in a plain text chat. You have no tools, "
        "skills, memory search, or ability to inspect or change external systems. "
        "Never claim to have performed actions outside this conversation. Be clear "
        "and helpful."
    )
    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            response = await client.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                    "HTTP-Referer": "https://app.fuzefront.com",
                    "X-Title": "FuzeAgent",
                },
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        *history[-24:],
                    ],
                    "max_tokens": 1200,
                    "temperature": 0.2,
                },
            )
    except httpx.HTTPError as exc:
        logger.warning("OpenRouter chat request failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=502, detail="OpenRouter did not return a response."
        ) from exc

    if response.status_code == 429:
        raise HTTPException(
            status_code=503,
            detail="OpenRouter free-model capacity is temporarily rate-limited. Try again shortly.",
        )
    if response.status_code in (401, 403):
        raise HTTPException(
            status_code=503, detail="OpenRouter rejected the configured API key."
        )
    if response.status_code != 200:
        logger.warning("OpenRouter chat returned HTTP %s", response.status_code)
        raise HTTPException(
            status_code=502, detail="OpenRouter did not return a response."
        )
    try:
        payload = response.json()
        answer = str(payload["choices"][0]["message"]["content"] or "").strip()
    except (KeyError, IndexError, TypeError, ValueError):
        answer = ""
    if not answer:
        raise HTTPException(
            status_code=502, detail="OpenRouter returned an empty response."
        )
    return answer


@router.post("/agent-chat/{agent_id}/send", summary="Send Plain Model Message to Agent")
async def send_plain_agent_chat_message(
    request: Request, agent_id: str, req: PlainAgentChatSendRequest
):
    organization_id, thread_id, user = await _plain_agent_chat_context(
        request, agent_id, req.organization_id
    )
    agent = await _plain_agent_chat_agent(
        agent_id, organization_id, req.organization_id
    )
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found.")

    content = req.content.strip()
    if not content:
        raise HTTPException(status_code=422, detail="Message cannot be blank.")
    stored_messages = await studio_store.list_chat_messages(
        thread_id=thread_id,
        organization_id=organization_id,
    )
    history = [
        {"role": message.get("role"), "content": str(message.get("content") or "")}
        for message in stored_messages
        if message.get("role") in {"user", "assistant"} and message.get("content")
    ]
    history.append({"role": "user", "content": content})
    history = history[-24:]
    while history and history[0]["role"] != "user":
        history.pop(0)
    tool_call_records: List[Dict[str, Any]] = []

    async def execute_agent_terminal_tool(arguments: Dict[str, Any]) -> Dict[str, Any]:
        # Never accept organization or agent identity supplied by the model.
        scoped_arguments = dict(arguments)
        if scoped_arguments.get("operation") != "list":
            scoped_arguments.setdefault("terminal_id", "main")
        scoped_arguments = {
            **scoped_arguments,
            "organization_id": organization_id,
            "agent_id": str(agent["id"]),
        }
        return await call_agent_environment_mcp_tool(scoped_arguments, user)

    answer = await _plain_agent_model_completion(
        organization_id,
        agent,
        history,
        tool_executor=execute_agent_terminal_tool,
        tool_call_records=tool_call_records,
    )
    user_message = await studio_store.append_chat_message(
        thread_id=thread_id,
        organization_id=organization_id,
        message={
            "role": "user",
            "senderName": "You",
            "content": content,
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
        },
    )
    reply_message = await studio_store.append_chat_message(
        thread_id=thread_id,
        organization_id=organization_id,
        message={
            "role": "assistant",
            "senderName": str(agent.get("humanName") or agent_id),
            "senderRole": str(agent.get("roleTitle") or "Assistant"),
            "content": answer,
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
            "toolCalls": tool_call_records,
        },
    )
    return {"user_message": user_message, "reply_message": reply_message}


@router.get("/chat/{thread_id}/messages", summary="List Chat Thread Messages")
async def get_chat_messages(
    thread_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    return await studio_store.list_chat_messages(
        thread_id=thread_id, organization_id=organization_id
    )


@router.delete("/chat/{thread_id}/messages", summary="Clear Chat Thread Messages")
async def delete_chat_messages(
    thread_id: str,
    organization_id: str = Query(default=studio_store.DEFAULT_ORG_ID),
):
    cleared = await studio_store.clear_chat_messages(
        thread_id=thread_id, organization_id=organization_id
    )
    return {"status": "cleared", "thread_id": thread_id, "deleted_count": cleared}


@router.post(
    "/chat/send", summary="Send Message to Orchestrator or Direct Agent Thread"
)
async def send_chat_message(req: ChatSendRequest):
    t0 = time.monotonic()
    org_id = req.organization_id or studio_store.DEFAULT_ORG_ID
    thread_id = req.thread_id.strip()
    content = req.content.strip()

    # 1. Persist user message
    user_msg = await studio_store.append_chat_message(
        thread_id=thread_id,
        message={
            "role": "user",
            "senderName": "You",
            "content": content,
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
        },
        organization_id=org_id,
    )

    # 2. Branch: Orchestrator multi-agent delegation vs Direct Agent chat
    if thread_id == "orchestrator":
        agents = await studio_store.list_agents(organization_id=org_id)
        targets = _resolve_target_agents(content, agents, req.mention_agent_ids)

        rag_result = await brain_store.get_hierarchical_context_for_agent(
            agent_id="orchestrator",
            query=content,
            team_id="platform",
            functional_domain=(
                targets[0].get("functionalDomain") if targets else "backend"
            ),
            organization_id=org_id,
            token_budget=4000,
        )
        rag_citations = _format_rag_citations(
            rag_result, ["brain_org_global", "brain_team_platform"]
        )

        target_names = (
            ", ".join(
                str(target.get("humanName") or target["id"]) for target in targets
            )
            or "no specialist"
        )
        orchestrator_text = await _maybe_anthropic_completion(
            organization_id=org_id,
            agent={
                "id": "orchestrator",
                "humanName": "FuzeAgent Orchestrator",
                "roleTitle": "Orchestrator",
            },
            content=content,
            rag_context=rag_result.get("context", ""),
            instructions=(
                f"Selected specialist records: {target_names}. Task records may be created "
                "after this response, but no worker is connected and no specialist will "
                "execute the task from this chat path."
            ),
        )

        created_tasks: List[Dict[str, Any]] = []
        delegations: List[Dict[str, Any]] = []
        task_record_duration_ms = 0

        for target in targets:
            mention = _mention_handle(target)
            subtask_title = f"[{target.get('humanName', target['id'])}] {content[:96]}"
            record_started = time.monotonic()
            created_task = await studio_store.create_task(
                {
                    "title": subtask_title,
                    "objective": content,
                    "description": content,
                    "priority": "HIGH",
                    "executionMode": (
                        "Parallel Fan-Out"
                        if len(targets) > 1
                        else "Sequential Pipeline"
                    ),
                    "memoryScope": "Tier 1-4 Full Hierarchy",
                    "agentId": target["id"],
                    "agent_id": target["id"],
                    "assignedPods": [target["id"]],
                    "status": "pending",
                    "progress": 0,
                    "subtasks": [
                        {
                            "podId": target["id"],
                            "podName": f"{target.get('humanName', target['id'])} · {target.get('roleTitle', '')}",
                            "label": content[:120],
                            "progress": 0,
                            "status": "queued",
                        }
                    ],
                },
                organization_id=org_id,
            )
            task_record_duration_ms += max(
                1, int((time.monotonic() - record_started) * 1000)
            )
            created_tasks.append(created_task)

            delegation_entry = {
                "agentId": target["id"],
                "mention": mention,
                "agentName": target.get("humanName", target["id"]),
                "roleTitle": target.get("roleTitle", "AI Specialist"),
                "task": content,
                "taskId": created_task["id"],
                "status": "queued",
                "progress": 0,
            }
            delegations.append(delegation_entry)

            # Mirror delegation notice into the specialist agent's own chat thread
            await studio_store.append_chat_message(
                thread_id=target["id"],
                message={
                    "role": "orchestrator",
                    "senderName": "FuzeAgent Orchestrator (Delegation)",
                    "content": (
                        f"Created pending task record `{created_task['id']}` for {mention} "
                        f"({target.get('roleTitle', target['id'])}). No worker is connected, "
                        f"so execution has not started. Request: {content}"
                    ),
                    "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
                    "delegations": [delegation_entry],
                    "citations": rag_citations,
                    "ragCitations": rag_citations,
                },
                organization_id=org_id,
            )

        elapsed_ms = max(12, int((time.monotonic() - t0) * 1000))
        mention_list = ", ".join(d["mention"] for d in delegations)
        thought_steps = [
            f"Retrieved {len(rag_citations)} hierarchical brain citation(s)",
            f"Selected {len(targets)} specialist(s): {target_names}",
            f"Created {len(created_tasks)} pending task record(s); no worker execution was started",
        ]
        tool_calls = [
            {
                "id": studio_store.generate_id("tc"),
                "toolName": "task_record_create",
                "command": "studio_store.create_task",
                "durationMs": task_record_duration_ms,
                "status": "success",
                "output": (
                    f"Created pending task records: {', '.join(t['id'] for t in created_tasks)}. "
                    "No worker was started."
                ),
            }
        ]

        reply_text = (
            f"{orchestrator_text}\n\n"
            f"Created {len(created_tasks)} pending task record(s) for {mention_list or 'no specialist'}. "
            "No worker is connected to this route, so no code, tests, or other task work ran."
        )
        reply_msg = await studio_store.append_chat_message(
            thread_id="orchestrator",
            message={
                "role": "orchestrator",
                "senderName": "FuzeAgent Orchestrator",
                "content": reply_text,
                "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
                "thought": {
                    "summary": f"Created pending records for {len(targets)} specialist task(s)",
                    "durationMs": elapsed_ms,
                    "steps": thought_steps,
                },
                "thoughtSteps": thought_steps,
                "citations": rag_citations,
                "ragCitations": rag_citations,
                "delegations": delegations,
                "toolCalls": tool_calls,
            },
            organization_id=org_id,
        )

        return {
            "user_message": user_msg,
            "reply_message": reply_msg,
            "created_tasks": created_tasks,
            "promoted_insights": [],
        }

    # Direct agent chat thread
    agent = await studio_store.get_agent(
        req.agent_id or thread_id, organization_id=org_id
    )
    if not agent:
        raise HTTPException(
            status_code=404, detail=f"Agent thread '{thread_id}' not found"
        )

    env_cfg = agent.get("envConfig") or {}
    mem_cfg = env_cfg.get("memory") or {}
    team_id = (
        str(mem_cfg.get("teamBrainId") or "").replace("brain_team_", "") or "platform"
    )
    token_budget = int(mem_cfg.get("rrfTokenBudget") or 4000)

    rag_result = await brain_store.get_hierarchical_context_for_agent(
        agent_id=agent["id"],
        query=content,
        team_id=team_id,
        functional_domain=agent.get("functionalDomain"),
        organization_id=org_id,
        token_budget=token_budget,
    )
    rag_citations = _format_rag_citations(
        rag_result, agent.get("mountedBrainIds") or ["brain_org_global"]
    )

    tool_calls: List[Dict[str, Any]] = []
    tz_answer = _build_timezone_reply(content, agent)
    if tz_answer is not None:
        reply_text, clock_tc = tz_answer
        tool_calls.append(clock_tc)
        response_mode = "live-timezone"
    else:
        llm_text = await _maybe_anthropic_completion(
            organization_id=org_id,
            agent=agent,
            content=content,
            rag_context=rag_result.get("context", ""),
        )
        reply_text = llm_text
        response_mode = "anthropic-live"

    # Promote reusable learnings via ChatMemoryPromoter
    promoted_insights: List[Dict[str, Any]] = []
    if chat_memory_promoter is not None and mem_cfg.get("autoPromoteChatMemory", True):
        try:
            promo_res = await chat_memory_promoter.digest_session_and_promote(
                session_id=f"studio_{thread_id}_{studio_store.generate_id('s')}",
                agent_id=agent["id"],
                user_messages=[content],
                agent_responses=[reply_text],
                team_id=team_id,
                functional_domain=agent.get("functionalDomain"),
                organization_id=org_id,
            )
            if isinstance(promo_res, dict):
                promoted_insights = list(promo_res.get("promotions") or [])
        except Exception as exc:
            logger.warning("Chat memory promotion skipped (%s)", type(exc).__name__)

    elapsed_ms = max(8, int((time.monotonic() - t0) * 1000))
    thought_steps = [
        f"Queried 4-tier pgvector hierarchy for {agent['id']} ({len(rag_citations)} citations)",
        f"Generated {response_mode} response with model {agent.get('model', 'claude-sonnet-4-20250514')}",
        f"Evaluated continuous chat memory promotion ({len(promoted_insights)} insight(s) promoted)",
    ]
    tool_calls.append(
        {
            "id": studio_store.generate_id("tc"),
            "toolName": "brain_rrf_search",
            "command": f"get_hierarchical_context_for_agent(agent_id={agent['id']!r})",
            "durationMs": elapsed_ms,
            "status": "success",
            "output": f"Loaded {len(rag_citations)} brain citations ({rag_result.get('total_tokens', 0)} tokens)",
        }
    )

    reply_msg = await studio_store.append_chat_message(
        thread_id=thread_id,
        message={
            "role": "assistant",
            "senderName": f"{agent.get('humanName', agent['id'])} · {agent.get('roleTitle', 'AI Specialist')}",
            "content": reply_text,
            "timestamp": datetime.now(timezone.utc).strftime("%H:%M UTC"),
            "thought": {
                "summary": f"Grounded response for {agent.get('humanName', agent['id'])} ({response_mode})",
                "durationMs": elapsed_ms,
                "steps": thought_steps,
            },
            "thoughtSteps": thought_steps,
            "citations": rag_citations,
            "ragCitations": rag_citations,
            "delegations": [],
            "toolCalls": tool_calls,
        },
        organization_id=org_id,
    )

    return {
        "user_message": user_msg,
        "reply_message": reply_msg,
        "created_tasks": [],
        "promoted_insights": promoted_insights,
    }
