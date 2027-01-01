/**
 * FuzeAgent Studio 3.0 — Unified Data Models & Rich Fleet Defaults
 * Shared across OrgChartFlowCanvas, AgentsGridView, TemplatesAndImagesGrid,
 * OrchestratorChatStudio, AgentEnvSetupStudio, and App shell.
 */

export type StudioNavSection =
  | 'org-chart'
  | 'chat'
  | 'agents'
  | 'projects'
  | 'coding'
  | 'templates'
  | 'env-setup'
  | 'brains'
  | 'tasks'
  | 'sandboxes'
  | 'personas'
  | 'skill-builder'
  | 'marketplace'
  | 'environment-builder'
  | 'connector-builder'
  | 'providers'
  | 'escalations';

export type StudioTabId = StudioNavSection;

export interface StudioProject {
  id: string;
  name: string;
  repo: string;
  defaultBranch: string;
  description: string;
  squadId: string;
  defaultAgentId: string;
  ownerEmail: string;
  fuzekeysSecretRef: string;
  claudeModel: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface HumanCounterpart {
  id: string;
  name: string;
  title: string;
  department: string;
  email: string;
  initials: string;
  color: string;
  role: 'executive' | 'lead' | 'reviewer' | 'owner';
  overseesSquadIds: string[];
  pairedAgentIds: string[];
  approvalAuthority: string;
  status: 'online' | 'in-review' | 'away';
}

export interface StudioSquad {
  id: string;
  name: string;
  domain: 'backend' | 'frontend' | 'devops' | 'qa' | 'security' | 'platform';
  description: string;
  leadHumanId: string;
  teamBrainId: string;
  color: string;
}

export interface AgentToolConfig {
  id: string;
  name: string;
  category: 'runtime' | 'vcs' | 'data' | 'browser' | 'cloud' | 'comms';
  description: string;
  enabled: boolean;
  permission: 'auto' | 'ask-human' | 'disabled';
}

export interface AgentSkillConfig {
  id: string;
  name: string;
  description: string;
  category: string;
  enabled: boolean;
}

export interface AgentEnvConfiguration {
  imageTemplateId: string;
  imageUri: string;
  model: string;
  temperature: number;
  cpuLimit: string;
  memoryLimit: string;
  timeoutSeconds: number;
  networkIsolation: 'strict' | 'outbound-only' | 'fuzefront-internal';
  autoShutdownOnIdle: boolean;
  setupScript: string;
  dockerfileOverlay: string;
  envVars: Record<string, string>;
  secretBindings: Array<{ keyName: string; secretRef: string; description: string }>;
  memory: {
    orgBrainEnabled: boolean;
    crossFunctionalBrainId: string;
    teamBrainId: string;
    agentPersonaBrainId: string;
    ephemeralSessionEnabled: boolean;
    rrfTokenBudget: number;
    graphRag2HopEnabled: boolean;
    autoPromoteChatMemory: boolean;
  };
  tools: AgentToolConfig[];
  skills: AgentSkillConfig[];
  mcpServers: Array<{ name: string; url: string; enabled: boolean }>;
  systemPrompt: string;
  costThresholdUsd: number;
  requiresApprovalForDestructive: boolean;
}

export interface StudioAgent {
  id: string;
  humanName: string;
  roleTitle: string;
  technicalRole: string;
  squadId: string;
  squadName: string;
  functionalDomain: 'backend' | 'frontend' | 'devops' | 'qa' | 'security';
  status: 'active' | 'executing' | 'standby' | 'offline';
  currentTask: string;
  humanCounterpartId: string;
  colorTheme: string;
  paletteIndex: number;
  bio: string;
  templateId: string;
  imageTag: string;
  model: string;
  providerId?: string;
  mountedBrainIds: string[];
  tools: string[];
  skills: string[];
  metrics: {
    activeTasks: number;
    completedTasks: number;
    tokensToday: string;
    sandboxCpu: string;
    sandboxMem: string;
    ttlRemainingMin: number;
  };
  envConfig: AgentEnvConfiguration;
}

export interface StudioProvider {
  id: string;
  organization_id: string;
  name: string;
  provider_type: string;
  model?: string | null;
  credential_provider?: string | null;
  base_url?: string | null;
  enabled: boolean;
}

export const AVATAR_PALETTES: Array<[string, string, string]> = [
  ['#6366F1', '#8B5CF6', 'Indigo → Purple'],
  ['#3B82F6', '#06B6D4', 'Blue → Cyan'],
  ['#10B981', '#14B8A6', 'Emerald → Teal'],
  ['#F59E0B', '#EF4444', 'Amber → Red'],
  ['#EC4899', '#8B5CF6', 'Pink → Purple'],
];

export function buildAgentAvatarSvg(
  humanName: string,
  paletteIndex = 0,
  idSeed = 'agent'
): string {
  const initials =
    humanName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'AG';
  const [c1, c2] = AVATAR_PALETTES[paletteIndex % AVATAR_PALETTES.length];
  const safeId = idSeed.replace(/[^a-zA-Z0-9_-]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="g_${safeId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
    <clipPath id="c_${safeId}"><circle cx="64" cy="64" r="58"/></clipPath>
  </defs>
  <circle cx="64" cy="64" r="61" fill="none" stroke="${c1}" stroke-width="2" stroke-dasharray="6,4" opacity="0.85"/>
  <g clip-path="url(#c_${safeId})">
    <rect width="128" height="128" fill="url(#g_${safeId})"/>
    <circle cx="64" cy="50" r="21" fill="#FFFFFF" fill-opacity="0.9"/>
    <path d="M28 116 C28 88, 100 88, 100 116 Z" fill="#FFFFFF" fill-opacity="0.9"/>
  </g>
  <rect x="78" y="78" width="42" height="42" rx="21" fill="#0B1120" stroke="#FFFFFF" stroke-width="2.5"/>
  <text x="99" y="104" font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="800" fill="#38BDF8" text-anchor="middle">${initials}</text>
</svg>`;
}

export const DEFAULT_TOOLS_CATALOG: AgentToolConfig[] = [
  { id: 'bash_sandbox', name: 'Bash Sandbox Exec', category: 'runtime', description: 'Run shell commands inside rootless Kubernetes sandbox container', enabled: true, permission: 'auto' },
  { id: 'agent_environment_terminal', name: 'Isolated Agent Environment Terminal', category: 'runtime', description: 'Open persistent terminals and run commands inside this agent\'s restricted Kubernetes environment', enabled: true, permission: 'ask-human' },
  { id: 'git_ops', name: 'Git & GitHub PR Ops', category: 'vcs', description: 'Branch, commit, diff, open pull requests, and inspect CI checks', enabled: true, permission: 'auto' },
  { id: 'pytest_runner', name: 'Pytest & Vitest Runner', category: 'runtime', description: 'Execute unit, integration, and contract test suites with coverage', enabled: true, permission: 'auto' },
  { id: 'playwright_browser', name: 'Playwright Headless Browser', category: 'browser', description: 'Drive Chromium to inspect live DOM, console errors, and screenshots', enabled: true, permission: 'auto' },
  { id: 'postgres_vector_sql', name: 'PostgreSQL + pgvector Query', category: 'data', description: 'Query semantic embeddings, brain documents, and schema migrations', enabled: true, permission: 'ask-human' },
  { id: 'k8s_kubectl', name: 'Kubernetes & ArgoCD Ops', category: 'cloud', description: 'Inspect cluster pods, logs, Helm releases, and GitOps sync state', enabled: false, permission: 'ask-human' },
  { id: 's3_multimodal_io', name: 'S3 Multimodal Storage', category: 'data', description: 'Read/write org-scoped S3 buckets with resumable range streaming', enabled: true, permission: 'auto' },
  { id: 'fuzekeys_vault', name: 'FuzeKeys Secret Resolver', category: 'cloud', description: 'Resolve zero-exposure runtime credentials via opaque secretRef', enabled: true, permission: 'auto' },
];

export const DEFAULT_SKILLS_CATALOG: AgentSkillConfig[] = [
  { id: 'fastapi-microservices', name: 'FastAPI & AsyncPG Architecture', category: 'Backend', description: 'Typed FastAPI routers, asyncpg connection pools, Pydantic v2 contracts', enabled: true },
  { id: 'fuzefront-design-system', name: 'FuzeFront Design System Tokens', category: 'Frontend', description: 'Module Federation React 19 UI strictly aligned to FuzeFront CSS tokens', enabled: true },
  { id: 'pgvector-graphrag', name: '4-Tier pgvector + Neo4j GraphRAG', category: 'AI / Memory', description: 'Reciprocal Rank Fusion context distillation and chat memory promotion', enabled: true },
  { id: 'gitops-argocd', name: 'Kubernetes & ArgoCD GitOps', category: 'DevOps', description: 'Helm charts, Kaniko builds, NetworkPolicies, and zero-downtime rollouts', enabled: false },
  { id: 'playwright-e2e', name: 'Playwright E2E Verification', category: 'QA', description: 'Visual flow verification, accessibility audits, and regression testing', enabled: false },
  { id: 'owasp-security', name: 'Zero-Trust & OWASP Audit', category: 'Security', description: 'Secret scanning, RBAC enforcement, and container hardening verification', enabled: true },
];

export const DEFAULT_HUMAN_COUNTERPARTS: HumanCounterpart[] = [
  {
    id: 'human-vp-eng',
    name: 'Izzy Weinberg',
    title: 'Founder & Chief Architect',
    department: 'Executive & Platform',
    email: 'izzy@fuzeone.io',
    initials: 'IW',
    color: '#F59E0B',
    role: 'executive',
    overseesSquadIds: ['squad-platform', 'squad-frontend', 'squad-devops', 'squad-qa'],
    pairedAgentIds: ['python-dev', 'react-dev'],
    approvalAuthority: 'Production Deploys, Cost > $25, Org Brains',
    status: 'online',
  },
  {
    id: 'human-backend-lead',
    name: 'Maya Chen',
    title: 'Staff Backend Engineer',
    department: 'Platform Squad',
    email: 'maya.chen@fuzeone.io',
    initials: 'MC',
    color: '#3B82F6',
    role: 'lead',
    overseesSquadIds: ['squad-platform'],
    pairedAgentIds: ['python-dev'],
    approvalAuthority: 'DB Migrations, API Contracts, PR Merge',
    status: 'online',
  },
  {
    id: 'human-design-lead',
    name: 'Liam Carter',
    title: 'Principal Design Systems Engineer',
    department: 'Frontend Guild',
    email: 'liam.carter@fuzeone.io',
    initials: 'LC',
    color: '#10B981',
    role: 'lead',
    overseesSquadIds: ['squad-frontend'],
    pairedAgentIds: ['react-dev'],
    approvalAuthority: 'UX Frames, MFE Releases, DS Tokens',
    status: 'online',
  },
  {
    id: 'human-sre-lead',
    name: 'Nadia Patel',
    title: 'Head of Cloud & SRE',
    department: 'Infrastructure & Security',
    email: 'nadia.patel@fuzeone.io',
    initials: 'NP',
    color: '#F97316',
    role: 'reviewer',
    overseesSquadIds: ['squad-devops'],
    pairedAgentIds: ['devops-agent'],
    approvalAuthority: 'Cluster Ingress, FuzeKeys Vault, ArgoCD',
    status: 'in-review',
  },
  {
    id: 'human-qa-lead',
    name: 'Daniel Brooks',
    title: 'QA Automation Director',
    department: 'Quality Engineering',
    email: 'daniel.brooks@fuzeone.io',
    initials: 'DB',
    color: '#8B5CF6',
    role: 'owner',
    overseesSquadIds: ['squad-qa'],
    pairedAgentIds: ['qa-agent'],
    approvalAuthority: 'Release Sign-off, E2E Gates, SLA Audits',
    status: 'online',
  },
];

export const DEFAULT_SQUADS: StudioSquad[] = [
  {
    id: 'squad-platform',
    name: 'Platform Backend Squad',
    domain: 'backend',
    description: 'Orchestrator APIs, pgvector RAG pipelines, and async task engines',
    leadHumanId: 'human-backend-lead',
    teamBrainId: 'brain_team_platform',
    color: '#3B82F6',
  },
  {
    id: 'squad-frontend',
    name: 'Frontend Experience Guild',
    domain: 'frontend',
    description: 'React 19 Module Federation apps, ReactFlow canvases, and DS tokens',
    leadHumanId: 'human-design-lead',
    teamBrainId: 'brain_cross_frontend',
    color: '#10B981',
  },
  {
    id: 'squad-devops',
    name: 'Cloud & SRE Operations',
    domain: 'devops',
    description: 'Kubernetes sandboxes, Kaniko image builds, ArgoCD & FuzeKeys vault',
    leadHumanId: 'human-sre-lead',
    teamBrainId: 'brain_cross_devops',
    color: '#F59E0B',
  },
  {
    id: 'squad-qa',
    name: 'Quality & Verification',
    domain: 'qa',
    description: 'Playwright browser verification, API contract suites, and security checks',
    leadHumanId: 'human-qa-lead',
    teamBrainId: 'brain_cross_qa',
    color: '#8B5CF6',
  },
];

function createTools(enabledIds: string[]): AgentToolConfig[] {
  return DEFAULT_TOOLS_CATALOG.map((t) => ({
    ...t,
    enabled: enabledIds.includes(t.id),
  }));
}

function createSkills(enabledIds: string[]): AgentSkillConfig[] {
  return DEFAULT_SKILLS_CATALOG.map((s) => ({
    ...s,
    enabled: enabledIds.includes(s.id),
  }));
}

export const DEFAULT_STUDIO_AGENTS: StudioAgent[] = [
  {
    id: 'python-dev',
    humanName: 'John',
    roleTitle: 'Senior Backend Engineer',
    technicalRole: 'FastAPI, AsyncPG & RAG Architect',
    squadId: 'squad-platform',
    squadName: 'Platform Backend Squad',
    functionalDomain: 'backend',
    status: 'executing',
    currentTask: 'Optimizing 4-tier pgvector RRF distillation query latency',
    humanCounterpartId: 'human-backend-lead',
    colorTheme: '#3B82F6',
    paletteIndex: 1,
    bio: 'Specializes in Python 3.12, FastAPI, asyncpg pools, pgvector HNSW indexing, and Kafka streaming workers.',
    templateId: 'bp-python-senior',
    imageTag: 'ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest',
    model: 'claude-sonnet-4-20250514',
    mountedBrainIds: ['brain_org_global', 'brain_cross_backend', 'brain_team_platform', 'brain_agent_python-dev'],
    tools: ['bash_sandbox', 'git_ops', 'pytest_runner', 'postgres_vector_sql', 's3_multimodal_io', 'fuzekeys_vault'],
    skills: ['fastapi-microservices', 'pgvector-graphrag', 'owasp-security'],
    metrics: {
      activeTasks: 2,
      completedTasks: 41,
      tokensToday: '142.8k',
      sandboxCpu: '1.1 / 2.0 vCPU',
      sandboxMem: '1.8 / 4Gi',
      ttlRemainingMin: 24,
    },
    envConfig: {
      imageTemplateId: 'python-dev',
      imageUri: 'ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest',
      model: 'claude-sonnet-4-20250514',
      temperature: 0.2,
      cpuLimit: '2.0',
      memoryLimit: '4Gi',
      timeoutSeconds: 1800,
      networkIsolation: 'fuzefront-internal',
      autoShutdownOnIdle: true,
      setupScript: `#!/bin/bash\nset -e\necho "[init] Bootstrapping John (python-dev) sandbox..."\npip install --quiet -r /workspace/requirements-dev.txt || true\nexec /usr/local/bin/session-relay --agent python-dev "$@"`,
      dockerfileOverlay: `FROM ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest\nUSER root\nRUN pip3 install --no-cache-dir pgvector neo4j aiokafka\nUSER agent`,
      envVars: {
        PYTHONUNBUFFERED: '1',
        LOG_LEVEL: 'INFO',
        RAG_RRF_K: '60',
        MAX_CONCURRENT_TASKS: '4',
      },
      secretBindings: [
        { keyName: 'ANTHROPIC_API_KEY', secretRef: 'fk_sec_anthropic_prod', description: 'Claude Sonnet 4 execution key' },
        { keyName: 'DATABASE_URL', secretRef: 'fk_sec_pg_vector_ai', description: 'PostgreSQL + pgvector context pool' },
        { keyName: 'GITHUB_TOKEN', secretRef: 'fk_sec_github_agent_pat', description: 'Scoped PR & CI workflow token' },
      ],
      memory: {
        orgBrainEnabled: true,
        crossFunctionalBrainId: 'brain_cross_backend',
        teamBrainId: 'brain_team_platform',
        agentPersonaBrainId: 'brain_agent_python-dev',
        ephemeralSessionEnabled: true,
        rrfTokenBudget: 4000,
        graphRag2HopEnabled: true,
        autoPromoteChatMemory: true,
      },
      tools: createTools(['bash_sandbox', 'git_ops', 'pytest_runner', 'postgres_vector_sql', 's3_multimodal_io', 'fuzekeys_vault']),
      skills: createSkills(['fastapi-microservices', 'pgvector-graphrag', 'owasp-security']),
      mcpServers: [
        { name: 'fuzeagent-orchestrator-mcp', url: 'http://mcp-server.fuzeagent.svc:8081/sse', enabled: true },
        { name: 'postgres-pgvector-mcp', url: 'http://pg-mcp.fuzeinfra.svc:8090/sse', enabled: true },
      ],
      systemPrompt: 'You are John, Senior Backend Engineer on the FuzeAgent Platform Squad. Prioritize typed Python 3.12, asyncpg connection safety, zero-exposure FuzeKeys secrets, and verifiable pytest suites.',
      costThresholdUsd: 5.0,
      requiresApprovalForDestructive: true,
    },
  },
  {
    id: 'react-dev',
    humanName: 'Sarah',
    roleTitle: 'Frontend Architect',
    technicalRole: 'React 19, Vite MFE & Design Systems',
    squadId: 'squad-frontend',
    squadName: 'Frontend Experience Guild',
    functionalDomain: 'frontend',
    status: 'active',
    currentTask: 'Designing ReactFlow Human-AI Org Chart & Studio Cards',
    humanCounterpartId: 'human-design-lead',
    colorTheme: '#10B981',
    paletteIndex: 2,
    bio: 'Expert in React 19, Vite Module Federation, ReactFlow node graphs, accessible interaction design, and FuzeFront tokens.',
    templateId: 'bp-react-architect',
    imageTag: 'ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest',
    model: 'claude-sonnet-4-20250514',
    mountedBrainIds: ['brain_org_global', 'brain_cross_frontend', 'brain_agent_react-dev'],
    tools: ['bash_sandbox', 'git_ops', 'pytest_runner', 'playwright_browser', 's3_multimodal_io'],
    skills: ['fuzefront-design-system', 'playwright-e2e'],
    metrics: {
      activeTasks: 1,
      completedTasks: 36,
      tokensToday: '98.4k',
      sandboxCpu: '0.6 / 2.0 vCPU',
      sandboxMem: '1.2 / 4Gi',
      ttlRemainingMin: 34,
    },
    envConfig: {
      imageTemplateId: 'react-dev',
      imageUri: 'ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest',
      model: 'claude-sonnet-4-20250514',
      temperature: 0.3,
      cpuLimit: '2.0',
      memoryLimit: '4Gi',
      timeoutSeconds: 2400,
      networkIsolation: 'outbound-only',
      autoShutdownOnIdle: true,
      setupScript: `#!/bin/bash\nset -e\necho "[init] Bootstrapping Sarah (react-dev) UI studio..."\nnpm ci --prefer-offline || true\nexec /usr/local/bin/session-relay --agent react-dev "$@"`,
      dockerfileOverlay: `FROM ghcr.io/izzywdev/fuzeagent/claude-runner-react-dev:latest\nUSER root\nRUN npx playwright install chromium\nUSER agent`,
      envVars: {
        NODE_ENV: 'development',
        // Seed-only default; existing persisted configs need separate handling.
        VITE_HOST: '127.0.0.1',
        PORT: '3000',
      },
      secretBindings: [
        { keyName: 'ANTHROPIC_API_KEY', secretRef: 'fk_sec_anthropic_prod', description: 'Claude Sonnet 4 execution key' },
        { keyName: 'GITHUB_TOKEN', secretRef: 'fk_sec_github_agent_pat', description: 'GitHub PR & release token' },
      ],
      memory: {
        orgBrainEnabled: true,
        crossFunctionalBrainId: 'brain_cross_frontend',
        teamBrainId: 'brain_team_platform',
        agentPersonaBrainId: 'brain_agent_react-dev',
        ephemeralSessionEnabled: true,
        rrfTokenBudget: 4500,
        graphRag2HopEnabled: true,
        autoPromoteChatMemory: true,
      },
      tools: createTools(['bash_sandbox', 'git_ops', 'pytest_runner', 'playwright_browser', 's3_multimodal_io']),
      skills: createSkills(['fuzefront-design-system', 'playwright-e2e']),
      mcpServers: [
        { name: 'fuzeagent-orchestrator-mcp', url: 'http://mcp-server.fuzeagent.svc:8081/sse', enabled: true },
        { name: 'playwright-visual-mcp', url: 'http://pw-mcp.fuzeagent.svc:8092/sse', enabled: true },
      ],
      systemPrompt: 'You are Sarah, Frontend Architect in the Frontend Experience Guild. Craft responsive, dark/light-native React 19 components aligned strictly with FuzeFront Design System tokens.',
      costThresholdUsd: 5.0,
      requiresApprovalForDestructive: true,
    },
  },
  {
    id: 'devops-agent',
    humanName: 'Alex',
    roleTitle: 'DevOps & SRE Specialist',
    technicalRole: 'Kubernetes, ArgoCD & FuzeKeys Vault',
    squadId: 'squad-devops',
    squadName: 'Cloud & SRE Operations',
    functionalDomain: 'devops',
    status: 'active',
    currentTask: 'Monitoring Kaniko image builds & GitOps pod health',
    humanCounterpartId: 'human-sre-lead',
    colorTheme: '#F59E0B',
    paletteIndex: 3,
    bio: 'Coordinates Kubernetes sandboxes, ArgoCD GitOps syncs, Harbor registry builds, NetworkPolicies, and Prometheus alerts.',
    templateId: 'bp-devops-sre',
    imageTag: 'ghcr.io/izzywdev/fuzeagent/claude-runner-devops:latest',
    model: 'claude-sonnet-4-20250514',
    mountedBrainIds: ['brain_org_global', 'brain_cross_devops', 'brain_agent_devops-agent'],
    tools: ['bash_sandbox', 'git_ops', 'k8s_kubectl', 'fuzekeys_vault'],
    skills: ['gitops-argocd', 'owasp-security'],
    metrics: {
      activeTasks: 1,
      completedTasks: 53,
      tokensToday: '64.2k',
      sandboxCpu: '0.4 / 2.0 vCPU',
      sandboxMem: '768Mi / 4Gi',
      ttlRemainingMin: 28,
    },
    envConfig: {
      imageTemplateId: 'devops-sre',
      imageUri: 'ghcr.io/izzywdev/fuzeagent/claude-runner-devops:latest',
      model: 'claude-sonnet-4-20250514',
      temperature: 0.1,
      cpuLimit: '2.0',
      memoryLimit: '4Gi',
      timeoutSeconds: 1800,
      networkIsolation: 'strict',
      autoShutdownOnIdle: true,
      setupScript: `#!/bin/bash\nset -e\necho "[init] Verifying kubeconfig & ArgoCD context for Alex..."\nkubectl version --client --short || true\nexec /usr/local/bin/session-relay --agent devops-agent "$@"`,
      dockerfileOverlay: `FROM ghcr.io/izzywdev/fuzeagent/claude-runner-base:latest\nUSER root\nRUN apt-get update && apt-get install -y curl jq helm\nUSER agent`,
      envVars: {
        KUBE_NAMESPACE: 'fuzeagent',
        ARGOCD_SERVER: 'argocd.prod.fuzefront.com',
        HARBOR_PROJECT: 'sandboxes',
      },
      secretBindings: [
        { keyName: 'ANTHROPIC_API_KEY', secretRef: 'fk_sec_anthropic_prod', description: 'Anthropic LLM token' },
        { keyName: 'HARBOR_ROBOT_TOKEN', secretRef: 'fk_sec_harbor_robot', description: 'Harbor container registry push token' },
      ],
      memory: {
        orgBrainEnabled: true,
        crossFunctionalBrainId: 'brain_cross_devops',
        teamBrainId: 'brain_team_platform',
        agentPersonaBrainId: 'brain_agent_devops-agent',
        ephemeralSessionEnabled: true,
        rrfTokenBudget: 3500,
        graphRag2HopEnabled: true,
        autoPromoteChatMemory: true,
      },
      tools: createTools(['bash_sandbox', 'git_ops', 'k8s_kubectl', 'fuzekeys_vault']),
      skills: createSkills(['gitops-argocd', 'owasp-security']),
      mcpServers: [
        { name: 'kubernetes-cluster-mcp', url: 'http://k8s-mcp.fuzeinfra.svc:8095/sse', enabled: true },
      ],
      systemPrompt: 'You are Alex, DevOps & SRE Specialist. Always enforce least-privilege NetworkPolicies, rootless containers, and escalate destructive cluster operations to Nadia Patel.',
      costThresholdUsd: 3.5,
      requiresApprovalForDestructive: true,
    },
  },
  {
    id: 'qa-agent',
    humanName: 'Elena',
    roleTitle: 'Lead Quality & Test Engineer',
    technicalRole: 'Playwright E2E & API Contract Auditor',
    squadId: 'squad-qa',
    squadName: 'Quality & Verification',
    functionalDomain: 'qa',
    status: 'standby',
    currentTask: 'Ready for visual regression & API contract verification',
    humanCounterpartId: 'human-qa-lead',
    colorTheme: '#8B5CF6',
    paletteIndex: 0,
    bio: 'Designs Playwright browser suites, verifies visual accessibility across dark/light themes, and audits FastAPI contracts.',
    templateId: 'bp-qa-automation',
    imageTag: 'ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest',
    model: 'claude-sonnet-4-20250514',
    mountedBrainIds: ['brain_org_global', 'brain_cross_qa', 'brain_agent_qa-agent'],
    tools: ['bash_sandbox', 'git_ops', 'pytest_runner', 'playwright_browser'],
    skills: ['playwright-e2e', 'owasp-security'],
    metrics: {
      activeTasks: 0,
      completedTasks: 29,
      tokensToday: '31.9k',
      sandboxCpu: '0.1 / 2.0 vCPU',
      sandboxMem: '512Mi / 4Gi',
      ttlRemainingMin: 19,
    },
    envConfig: {
      imageTemplateId: 'qa-runner',
      imageUri: 'ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest',
      model: 'claude-sonnet-4-20250514',
      temperature: 0.15,
      cpuLimit: '2.0',
      memoryLimit: '4Gi',
      timeoutSeconds: 1800,
      networkIsolation: 'outbound-only',
      autoShutdownOnIdle: true,
      setupScript: `#!/bin/bash\nset -e\necho "[init] Preparing Playwright Chromium harness for Elena..."\nnpx playwright --version || true\nexec /usr/local/bin/session-relay --agent qa-agent "$@"`,
      dockerfileOverlay: `FROM ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest\nUSER agent`,
      envVars: {
        PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
        CI: 'true',
      },
      secretBindings: [
        { keyName: 'ANTHROPIC_API_KEY', secretRef: 'fk_sec_anthropic_prod', description: 'Anthropic LLM token' },
      ],
      memory: {
        orgBrainEnabled: true,
        crossFunctionalBrainId: 'brain_cross_qa',
        teamBrainId: 'brain_team_platform',
        agentPersonaBrainId: 'brain_agent_qa-agent',
        ephemeralSessionEnabled: true,
        rrfTokenBudget: 3000,
        graphRag2HopEnabled: false,
        autoPromoteChatMemory: true,
      },
      tools: createTools(['bash_sandbox', 'git_ops', 'pytest_runner', 'playwright_browser']),
      skills: createSkills(['playwright-e2e', 'owasp-security']),
      mcpServers: [
        { name: 'playwright-visual-mcp', url: 'http://pw-mcp.fuzeagent.svc:8092/sse', enabled: true },
      ],
      systemPrompt: 'You are Elena, Lead Quality & Test Engineer. Write deterministic Playwright & Vitest suites and flag any UI layout or API contract regressions immediately.',
      costThresholdUsd: 4.0,
      requiresApprovalForDestructive: true,
    },
  },
];

DEFAULT_STUDIO_AGENTS.forEach((agent) => {
  agent.providerId ??= 'openrouter-free';
});

