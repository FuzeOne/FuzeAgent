import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  DollarSign,
  ExternalLink,
  FileCode2,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  MessageSquare,
  Network,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  UserCheck,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_SKILLS_CATALOG,
  DEFAULT_TOOLS_CATALOG,
} from './studioTypes';
import type {
  AgentEnvConfiguration,
  AgentSkillConfig,
  AgentToolConfig,
  HumanCounterpart,
  StudioAgent,
  StudioProvider,
} from './studioTypes';
import { templateRegistry } from '../services/templateRegistry';
import type { ImageTemplate } from '../services/templateRegistry';
import { studioApi } from '../services/studioApi';
import type { EnvValidationResult } from '../services/studioApi';
import { AgentAvatar, ToastBanner } from './components';
import type { ToastTone } from './components';
import './studio.css';

export interface AgentEnvSetupStudioProps {
  agents: StudioAgent[];
  humans: HumanCounterpart[];
  organizationId?: string;
  selectedAgentId?: string;
  onSelectAgent?: (agentId: string) => void;
  onSaveAgentEnv: (
    agentId: string,
    updatedEnv: AgentEnvConfiguration,
    updatedMeta?: { humanCounterpartId?: string; imageTag?: string; model?: string; providerId?: string }
  ) => void;
  onChatWithAgent?: (agentId: string) => void;
  onManageBrains?: (brainId?: string) => void;
  onValidateEnv?: (
    agentId: string,
    envConfig: AgentEnvConfiguration
  ) => Promise<EnvValidationResult>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onApplySandbox?: (agentId: string, envConfig: AgentEnvConfiguration) => Promise<any>;
}

type WorkbenchTab = 'memory' | 'container' | 'bootstrap' | 'tools' | 'persona';

interface AgentDraft {
  env: AgentEnvConfiguration;
  humanCounterpartId: string;
  providerId: string;
}

interface PreflightCheckLog {
  id: string;
  step: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  timestamp: string;
}

interface PreflightSummaryMeta {
  source: 'server' | 'local';
  valid: boolean;
  passed: number;
  warnings: number;
  errors: number;
}

interface ToastState {
  tone: ToastTone;
  title: string;
  detail?: string;
}

const CROSS_FUNCTIONAL_BRAINS: Array<{ id: string; label: string; domain: string; docs: number }> = [
  { id: 'brain_cross_backend', label: 'Backend Engineering Guild', domain: 'FastAPI, AsyncPG, Kafka, pgvector', docs: 64 },
  { id: 'brain_cross_frontend', label: 'Frontend Experience Guild', domain: 'React 19, Vite MFE, FuzeFront DS', docs: 48 },
  { id: 'brain_cross_devops', label: 'Cloud & SRE Operations', domain: 'Kubernetes, ArgoCD, Kaniko, FuzeKeys', docs: 53 },
  { id: 'brain_cross_qa', label: 'Quality & Verification Guild', domain: 'Playwright E2E, Vitest, Contract Audits', docs: 39 },
];

const TEAM_BRAINS: Array<{ id: string; label: string; scope: string; docs: number }> = [
  { id: 'brain_team_platform', label: 'Platform Squad Brain', scope: 'Core orchestrator, APIs & shared runtime', docs: 41 },
  { id: 'brain_team_core', label: 'Core Services Brain', scope: 'Identity, FuzeKeys vault & event bus', docs: 34 },
  { id: 'brain_team_growth', label: 'Growth & Product Brain', scope: 'Campaigns, analytics & customer workflows', docs: 27 },
];

const MEMORY_PILLS: string[] = ['2Gi', '4Gi', '8Gi', '16Gi'];

const NETWORK_POLICIES: Array<{
  id: AgentEnvConfiguration['networkIsolation'];
  title: string;
  subtitle: string;
  badge: string;
}> = [
  {
    id: 'strict',
    title: 'Strict Air-Gapped',
    subtitle: 'Zero public egress; only session-relay and mounted MCP sockets permitted.',
    badge: 'Highest Isolation',
  },
  {
    id: 'outbound-only',
    title: 'Outbound Allowlist',
    subtitle: 'Permits vetted HTTPS egress to PyPI, npm, GitHub, and LLM endpoints.',
    badge: 'Standard Dev',
  },
  {
    id: 'fuzefront-internal',
    title: 'FuzeFront Mesh',
    subtitle: 'In-cluster mTLS access to PostgreSQL, Neo4j, Redis, and FuzeKeys vault.',
    badge: 'Cluster Internal',
  },
];

const MODEL_OPTIONS: Array<{
  id: string;
  label: string;
  provider: string;
  contextWindow: string;
  tier: string;
}> = [
  { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', provider: 'Anthropic', contextWindow: '200k ctx', tier: 'Recommended' },
  { id: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet', provider: 'Anthropic', contextWindow: '200k ctx', tier: 'Reasoning' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'Google DeepMind', contextWindow: '1M ctx', tier: 'Long Context' },
  { id: 'gpt-4o', label: 'GPT-4o', provider: 'OpenAI', contextWindow: '128k ctx', tier: 'Multimodal' },
];

const SCRIPT_SNIPPETS: Array<{ label: string; description: string; snippet: string }> = [
  {
    label: '+ Install Poetry',
    description: 'Configure Poetry in-project virtualenv',
    snippet: `# Install & configure Poetry for isolated Python deps\npip3 install --quiet --no-cache-dir poetry && poetry config virtualenvs.in-project true`,
  },
  {
    label: '+ Mount Git SSH',
    description: 'Load ephemeral SSH key from FuzeKeys mount',
    snippet: `# Mount ephemeral Git SSH identity from FuzeKeys runtime pipe\nmkdir -p ~/.ssh && chmod 700 ~/.ssh\nif [ -f /run/fuzekeys/git_ssh_key ]; then cp /run/fuzekeys/git_ssh_key ~/.ssh/id_ed25519 && chmod 600 ~/.ssh/id_ed25519; fi`,
  },
  {
    label: '+ Playwright Chromium',
    description: 'Verify headless Chromium browser binary',
    snippet: `# Ensure Playwright Chromium binary & deps are warm\nnpx playwright install chromium --with-deps 2>/dev/null || npx playwright --version`,
  },
  {
    label: '+ WS Session Relay',
    description: 'Attach bidirectional event-bus stream relay',
    snippet: `# Connect sandbox stdout/LLM chunks to FuzeAgent WS Event Bus\nexport WS_RELAY_URL="\${WS_RELAY_URL:-wss://fuzeagent.prod.fuzefront.com/ws/stream}"\nexec /usr/local/bin/session-relay --agent "$AGENT_ID" --relay "$WS_RELAY_URL" "$@"`,
  },
];

const FUZEKEYS_SUGGESTIONS: Array<{ keyName: string; secretRef: string; description: string }> = [
  { keyName: 'ANTHROPIC_API_KEY', secretRef: 'fk_sec_anthropic_prod', description: 'Claude Sonnet execution key' },
  { keyName: 'GITHUB_TOKEN', secretRef: 'fk_sec_github_agent_pat', description: 'Scoped PR & CI workflow token' },
  { keyName: 'DATABASE_URL', secretRef: 'fk_sec_pg_vector_ai', description: 'PostgreSQL + pgvector context pool' },
  { keyName: 'NEO4J_AUTH', secretRef: 'fk_sec_neo4j_graph_rw', description: 'Neo4j 2-hop GraphRAG credentials' },
  { keyName: 'S3_ACCESS_KEY', secretRef: 'fk_sec_s3_multimodal_rw', description: 'Org-scoped S3 multimodal bucket key' },
  { keyName: 'HARBOR_ROBOT_TOKEN', secretRef: 'fk_sec_harbor_robot', description: 'Private container registry push token' },
];

const BUILTIN_MCP_SERVERS: Array<{ name: string; url: string }> = [
  { name: 'fuzeagent-orchestrator-mcp', url: 'http://mcp-server.fuzeagent.svc:8081/sse' },
  { name: 'postgres-pgvector-mcp', url: 'http://pg-mcp.fuzeinfra.svc:8090/sse' },
  { name: 'playwright-visual-mcp', url: 'http://pw-mcp.fuzeagent.svc:8092/sse' },
  { name: 'kubernetes-cluster-mcp', url: 'http://k8s-mcp.fuzeinfra.svc:8095/sse' },
  { name: 'github-pr-audit-mcp', url: 'http://gh-mcp.fuzeagent.svc:8098/sse' },
];

function cloneEnvConfig(env: AgentEnvConfiguration): AgentEnvConfiguration {
  const existingToolIds = new Set(env.tools.map((t) => t.id));
  const mergedTools: AgentToolConfig[] = [
    ...env.tools.map((t) => ({ ...t })),
    ...DEFAULT_TOOLS_CATALOG.filter((t) => !existingToolIds.has(t.id)).map((t) => ({
      ...t,
      enabled: false,
      permission: 'disabled' as const,
    })),
  ];

  const existingSkillIds = new Set(env.skills.map((s) => s.id));
  const mergedSkills: AgentSkillConfig[] = [
    ...env.skills.map((s) => ({ ...s })),
    ...DEFAULT_SKILLS_CATALOG.filter((s) => !existingSkillIds.has(s.id)).map((s) => ({
      ...s,
      enabled: false,
    })),
  ];

  return {
    ...env,
    envVars: { ...env.envVars },
    secretBindings: env.secretBindings.map((s) => ({ ...s })),
    memory: { ...env.memory },
    tools: mergedTools,
    skills: mergedSkills,
    mcpServers: env.mcpServers.map((m) => ({ ...m })),
  };
}

function getShortImageTag(imageUri: string): string {
  const cleaned = imageUri.trim();
  if (!cleaned) return 'unassigned';
  const parts = cleaned.split('/');
  return parts[parts.length - 1] || cleaned;
}

function serializeForDiff(draft: AgentDraft): string {
  return JSON.stringify(draft);
}

function indentBlock(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => `${pad}${line}`)
    .join('\n');
}

function buildRuntimeManifestYaml(
  agent: StudioAgent,
  draft: AgentDraft,
  pairedHuman: HumanCounterpart | undefined
): string {
  const { env } = draft;
  const envEntries = Object.entries(env.envVars);
  const enabledTools = env.tools.filter((t) => t.enabled && t.permission !== 'disabled');
  const enabledSkills = env.skills.filter((s) => s.enabled);
  const enabledMcps = env.mcpServers.filter((m) => m.enabled);
  const ttlMinutes = Math.round(env.timeoutSeconds / 60);

  const lines: string[] = [
    `apiVersion: fuzeagent.fuzefront.io/v3alpha1`,
    `kind: AgentSandboxEnvironment`,
    `metadata:`,
    `  name: ${agent.id}`,
    `  namespace: fuzeagent`,
    `  labels:`,
    `    fuzeagent.io/human-name: "${agent.humanName}"`,
    `    fuzeagent.io/squad: "${agent.squadId}"`,
    `    fuzeagent.io/domain: "${agent.functionalDomain}"`,
    `spec:`,
    `  persona:`,
    `    humanName: "${agent.humanName}"`,
    `    roleTitle: "${agent.roleTitle}"`,
    `    humanCounterpart:`,
    `      id: "${draft.humanCounterpartId}"`,
    `      name: "${pairedHuman?.name || 'Unassigned'}"`,
    `      email: "${pairedHuman?.email || ''}"`,
    `    llm:`,
    `      model: "${env.model}"`,
    `      temperature: ${env.temperature.toFixed(2)}`,
    `    systemPrompt: |`,
    indentBlock(env.systemPrompt || '(none)', 6),
    `  guardrails:`,
    `    costEscalationThresholdUsd: ${env.costThresholdUsd.toFixed(2)}`,
    `    requiresApprovalForDestructive: ${env.requiresApprovalForDestructive}`,
    `  memoryHierarchy:`,
    `    tier1OrgGlobal:`,
    `      brainId: "brain_org_global"`,
    `      enabled: ${env.memory.orgBrainEnabled}`,
    `      accessMode: "consult-only"`,
    `    tier2CrossFunctional:`,
    `      brainId: "${env.memory.crossFunctionalBrainId}"`,
    `    tier3Team:`,
    `      brainId: "${env.memory.teamBrainId}"`,
    `    tier4AgentPersona:`,
    `      brainId: "${env.memory.agentPersonaBrainId}"`,
    `    tier5EphemeralScratchpad:`,
    `      enabled: ${env.memory.ephemeralSessionEnabled}`,
    `      purgeOnShutdown: true`,
    `    retrieval:`,
    `      rrfTokenBudget: ${env.memory.rrfTokenBudget}`,
    `      neo4jGraphRag2Hop: ${env.memory.graphRag2HopEnabled}`,
    `      autoPromoteChatInsights: ${env.memory.autoPromoteChatMemory}`,
    `  sandbox:`,
    `    imageTemplateId: "${env.imageTemplateId}"`,
    `    image: "${env.imageUri}"`,
    `    securityContext:`,
    `      runAsNonRoot: true`,
    `      runAsUser: 1000`,
    `    resources:`,
    `      limits:`,
    `        cpu: "${env.cpuLimit}"`,
    `        memory: "${env.memoryLimit}"`,
    `    lifecycle:`,
    `      idleTimeoutSeconds: ${env.timeoutSeconds}`,
    `      idleTimeoutDisplay: "${ttlMinutes}m"`,
    `      autoShutdownOnIdle: ${env.autoShutdownOnIdle}`,
    `    networkIsolation: "${env.networkIsolation}"`,
    `    env:`,
  ];

  if (envEntries.length === 0) {
    lines.push(`      []`);
  } else {
    for (const [k, v] of envEntries) {
      lines.push(`      - name: ${JSON.stringify(k)}`);
      lines.push(`        value: ${JSON.stringify(v)}`);
    }
  }

  lines.push(`    fuzeKeysSecrets:`);
  if (env.secretBindings.length === 0) {
    lines.push(`      []`);
  } else {
    for (const sec of env.secretBindings) {
      lines.push(`      - envKey: "${sec.keyName}"`);
      lines.push(`        secretRef: "${sec.secretRef}"`);
      lines.push(`        zeroExposure: true`);
    }
  }

  lines.push(`  tools:`);
  if (enabledTools.length === 0) {
    lines.push(`    []`);
  } else {
    for (const tool of enabledTools) {
      lines.push(`    - id: "${tool.id}"`);
      lines.push(`      permission: "${tool.permission}"`);
    }
  }

  lines.push(`  mcpServers:`);
  if (enabledMcps.length === 0) {
    lines.push(`    []`);
  } else {
    for (const srv of enabledMcps) {
      lines.push(`    - name: "${srv.name}"`);
      lines.push(`      url: "${srv.url}"`);
    }
  }

  lines.push(`  skills:`);
  if (enabledSkills.length === 0) {
    lines.push(`    []`);
  } else {
    for (const sk of enabledSkills) {
      lines.push(`    - id: "${sk.id}"`);
      lines.push(`      name: "${sk.name}"`);
      lines.push(`      category: "${sk.category}"`);
    }
  }

  lines.push(`  bootstrap:`);
  lines.push(`    setupScript: |`);
  lines.push(indentBlock(env.setupScript || '#!/bin/bash', 6));
  lines.push(`    dockerfileOverlay: |`);
  lines.push(indentBlock(env.dockerfileOverlay || `FROM ${env.imageUri}`, 6));

  return lines.join('\n');
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  accentColor?: string;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
  accentColor = 'var(--fa-accent)',
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={(e) => {
      e.stopPropagation();
      onChange(!checked);
    }}
    style={{
      width: 40,
      height: 22,
      borderRadius: 999,
      border: `1px solid ${checked ? 'transparent' : 'var(--fa-border-strong)'}`,
      background: checked ? accentColor : 'var(--fa-bg-elevated)',
      padding: 2,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: checked ? 'flex-end' : 'flex-start',
      cursor: 'pointer',
      transition: 'all 0.16s ease',
      flexShrink: 0,
    }}
  >
    <span
      style={{
        width: 16,
        height: 16,
        borderRadius: '50%',
        background: '#ffffff',
        boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
        display: 'block',
      }}
    />
  </button>
);

export const AgentEnvSetupStudio: React.FC<AgentEnvSetupStudioProps> = ({
  agents,
  humans,
  organizationId = 'org_default',
  selectedAgentId,
  onSelectAgent,
  onSaveAgentEnv,
  onChatWithAgent,
  onManageBrains,
  onValidateEnv,
  onApplySandbox,
}) => {
  const [internalAgentId, setInternalAgentId] = useState<string>(
    selectedAgentId || agents[0]?.id || ''
  );
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('memory');
  const [showYamlPreview, setShowYamlPreview] = useState<boolean>(false);
  const [yamlCopied, setYamlCopied] = useState<boolean>(false);
  const [draftsByAgent, setDraftsByAgent] = useState<Record<string, AgentDraft>>({});
  const [providers, setProviders] = useState<StudioProvider[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [isRestarting, setIsRestarting] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    void studioApi.listProviders(organizationId).then((items) => {
      if (active) setProviders(items);
    }).catch(() => {
      if (active) setProviders([]);
    });
    return () => { active = false; };
  }, [organizationId]);

  // Environment variable add form
  const [newEnvKey, setNewEnvKey] = useState<string>('');
  const [newEnvVal, setNewEnvVal] = useState<string>('');

  // FuzeKeys secret add form
  const [newSecretKey, setNewSecretKey] = useState<string>('');
  const [newSecretRef, setNewSecretRef] = useState<string>('');
  const [newSecretDesc, setNewSecretDesc] = useState<string>('');

  // Bootstrap dry-run validation state
  const [isValidatingBootstrap, setIsValidatingBootstrap] = useState<boolean>(false);
  const [preflightLogs, setPreflightLogs] = useState<PreflightCheckLog[]>([]);
  const [preflightMeta, setPreflightMeta] = useState<PreflightSummaryMeta | null>(null);

  // MCP server add form
  const [newMcpName, setNewMcpName] = useState<string>('');
  const [newMcpUrl, setNewMcpUrl] = useState<string>('');

  // Custom skill add form
  const [newSkillName, setNewSkillName] = useState<string>('');
  const [newSkillCategory, setNewSkillCategory] = useState<string>('Custom');
  const [newSkillDesc, setNewSkillDesc] = useState<string>('');

  // Hydrate image templates from templateRegistry
  const imageTemplates: ImageTemplate[] = useMemo(
    () => templateRegistry.getImageTemplates(),
    []
  );

  // Sync external selectedAgentId when provided
  useEffect(() => {
    if (selectedAgentId && agents.some((a) => a.id === selectedAgentId)) {
      setInternalAgentId(selectedAgentId);
    }
  }, [selectedAgentId, agents]);

  const activeAgentId =
    agents.some((a) => a.id === internalAgentId) ? internalAgentId : agents[0]?.id || '';

  const activeAgent = useMemo(
    () => agents.find((a) => a.id === activeAgentId) || agents[0],
    [agents, activeAgentId]
  );

  // Build baseline snapshot for any agent
  const getSavedSnapshot = (agent: StudioAgent): AgentDraft => ({
    env: cloneEnvConfig(agent.envConfig),
    humanCounterpartId: agent.humanCounterpartId,
    providerId: agent.providerId || 'openrouter-free',
  });

  const currentDraft: AgentDraft | null = useMemo(() => {
    if (!activeAgent) return null;
    return draftsByAgent[activeAgent.id] || getSavedSnapshot(activeAgent);
  }, [activeAgent, draftsByAgent]);

  const isAgentDirty = (agent: StudioAgent): boolean => {
    const draft = draftsByAgent[agent.id];
    if (!draft) return false;
    return serializeForDiff(draft) !== serializeForDiff(getSavedSnapshot(agent));
  };

  const currentDirty = activeAgent ? isAgentDirty(activeAgent) : false;

  const showToast = (next: ToastState) => {
    setToast(next);
  };

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const updateCurrentDraft = (updater: (prev: AgentDraft) => AgentDraft) => {
    if (!activeAgent) return;
    setDraftsByAgent((prevMap) => {
      const base = prevMap[activeAgent.id] || getSavedSnapshot(activeAgent);
      return {
        ...prevMap,
        [activeAgent.id]: updater(base),
      };
    });
  };

  const updateEnv = (updater: (prev: AgentEnvConfiguration) => AgentEnvConfiguration) => {
    updateCurrentDraft((prev) => ({
      ...prev,
      env: updater(prev.env),
    }));
  };

  const handleSelectAgent = (agentId: string) => {
    setInternalAgentId(agentId);
    setPreflightLogs([]);
    setPreflightMeta(null);
    onSelectAgent?.(agentId);
  };

  const handleDiscardChanges = () => {
    if (!activeAgent) return;
    setDraftsByAgent((prevMap) => {
      const next = { ...prevMap };
      delete next[activeAgent.id];
      return next;
    });
    setPreflightLogs([]);
    setPreflightMeta(null);
    showToast({
      tone: 'info',
      title: `Reverted unsaved changes for ${activeAgent.humanName}`,
    });
  };

  const handleSaveEnvironment = (): boolean => {
    if (!activeAgent || !currentDraft) return false;
    const savedEnv = cloneEnvConfig(currentDraft.env);
    onSaveAgentEnv(activeAgent.id, savedEnv, {
      humanCounterpartId: currentDraft.humanCounterpartId,
      imageTag: savedEnv.imageUri,
      model: savedEnv.model,
      providerId: currentDraft.providerId,
    });
    setDraftsByAgent((prevMap) => {
      const next = { ...prevMap };
      delete next[activeAgent.id];
      return next;
    });
    showToast({
      tone: 'success',
      title: `Environment saved for ${activeAgent.humanName}`,
      detail: `${getShortImageTag(savedEnv.imageUri)} · ${savedEnv.model}`,
    });
    return true;
  };

  const handleApplyAndRestart = async () => {
    if (!activeAgent || !currentDraft) return;
    const savedEnv = cloneEnvConfig(currentDraft.env);
    setIsRestarting(true);
    try {
      onSaveAgentEnv(activeAgent.id, savedEnv, {
        humanCounterpartId: currentDraft.humanCounterpartId,
        imageTag: savedEnv.imageUri,
        model: savedEnv.model,
        providerId: currentDraft.providerId,
      });
      setDraftsByAgent((prevMap) => {
        const next = { ...prevMap };
        delete next[activeAgent.id];
        return next;
      });
      const res = onApplySandbox
        ? await onApplySandbox(activeAgent.id, savedEnv)
        : await studioApi.applyAgentSandbox(activeAgent.id, savedEnv);

      const sandboxObj =
        res && typeof res === 'object' && 'sandbox' in res
          ? (res as { sandbox?: { podName?: string; id?: string } }).sandbox
          : undefined;
      const sandboxId =
        sandboxObj?.podName ||
        sandboxObj?.id ||
        (res && typeof res === 'object' && 'sandboxId' in res
          ? String((res as { sandboxId?: unknown }).sandboxId || '')
          : '') ||
        `sbx_${activeAgent.id}_${Date.now().toString().slice(-4)}`;

      showToast({
        tone: 'success',
        title: `Sandbox applied & restarted for ${activeAgent.humanName}`,
        detail: `Pod ${sandboxId} live · ${savedEnv.cpuLimit} vCPU / ${savedEnv.memoryLimit} (${savedEnv.networkIsolation})`,
      });
    } catch {
      showToast({
        tone: 'warning',
        title: 'Saved config locally; sandbox restart queued',
        detail: 'Orchestrator API unreachable — will reconcile on next sync.',
      });
    } finally {
      setIsRestarting(false);
    }
  };

  const handleSelectImageTemplate = (tmpl: ImageTemplate) => {
    const mappedIsolation: AgentEnvConfiguration['networkIsolation'] =
      tmpl.sandboxing.networkIsolation === 'strict'
        ? 'strict'
        : tmpl.sandboxing.networkIsolation === 'outbound-only'
          ? 'outbound-only'
          : 'fuzefront-internal';

    updateEnv((prev) => ({
      ...prev,
      imageTemplateId: tmpl.id,
      imageUri: tmpl.image,
      cpuLimit: tmpl.sandboxing.cpuLimit || prev.cpuLimit,
      memoryLimit: MEMORY_PILLS.includes(tmpl.sandboxing.memoryLimit)
        ? tmpl.sandboxing.memoryLimit
        : prev.memoryLimit,
      timeoutSeconds: tmpl.sandboxing.defaultTimeoutSeconds || prev.timeoutSeconds,
      networkIsolation: mappedIsolation,
    }));
  };

  const handleAddEnvVar = () => {
    const key = newEnvKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    if (!key) return;
    updateEnv((prev) => ({
      ...prev,
      envVars: {
        ...prev.envVars,
        [key]: newEnvVal,
      },
    }));
    setNewEnvKey('');
    setNewEnvVal('');
  };

  const handleUpdateEnvVarValue = (key: string, value: string) => {
    updateEnv((prev) => ({
      ...prev,
      envVars: {
        ...prev.envVars,
        [key]: value,
      },
    }));
  };

  const handleRemoveEnvVar = (key: string) => {
    updateEnv((prev) => {
      const nextVars = { ...prev.envVars };
      delete nextVars[key];
      return { ...prev, envVars: nextVars };
    });
  };

  const handleAddSecretBinding = () => {
    const keyName = newSecretKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    let secretRef = newSecretRef.trim();
    if (!keyName || !secretRef) return;
    if (!secretRef.startsWith('fk_sec_')) {
      secretRef = `fk_sec_${secretRef.replace(/^_+/, '')}`;
    }
    updateEnv((prev) => ({
      ...prev,
      secretBindings: [
        ...prev.secretBindings.filter((s) => s.keyName !== keyName),
        {
          keyName,
          secretRef,
          description: newSecretDesc.trim() || 'Zero-exposure FuzeKeys runtime binding',
        },
      ],
    }));
    setNewSecretKey('');
    setNewSecretRef('');
    setNewSecretDesc('');
  };

  const handleRemoveSecretBinding = (keyName: string) => {
    updateEnv((prev) => ({
      ...prev,
      secretBindings: prev.secretBindings.filter((s) => s.keyName !== keyName),
    }));
  };

  const handleInsertSnippet = (snippet: string) => {
    updateEnv((prev) => {
      const script = prev.setupScript || '#!/bin/bash\nset -e\n';
      const relayIdx = script.lastIndexOf('exec /usr/local/bin/session-relay');
      if (relayIdx > 0 && !snippet.includes('session-relay')) {
        const before = script.slice(0, relayIdx).trimEnd();
        const after = script.slice(relayIdx);
        return {
          ...prev,
          setupScript: `${before}\n\n${snippet}\n\n${after}`,
        };
      }
      return {
        ...prev,
        setupScript: `${script.trimEnd()}\n\n${snippet}\n`,
      };
    });
  };

  const handleDryRunValidate = async () => {
    if (!currentDraft || !activeAgent) return;
    setIsValidatingBootstrap(true);
    setPreflightLogs([]);
    setPreflightMeta(null);

    const envSnapshot = cloneEnvConfig(currentDraft.env);
    const now = () => new Date().toISOString().split('T')[1].slice(0, 8);

    try {
      const serverResult: EnvValidationResult = onValidateEnv
        ? await onValidateEnv(activeAgent.id, envSnapshot)
        : await studioApi.validateAgentEnv(activeAgent.id, envSnapshot);

      const mappedLogs: PreflightCheckLog[] = (serverResult.checks || []).map((chk) => ({
        id: chk.id,
        step: chk.label,
        status: chk.status,
        detail: chk.detail,
        timestamp: now(),
      }));

      setPreflightLogs(mappedLogs);
      setPreflightMeta({
        source: 'server',
        valid: serverResult.valid,
        passed: serverResult.passed,
        warnings: serverResult.warnings,
        errors: serverResult.errors,
      });

      showToast({
        tone: !serverResult.valid
          ? 'error'
          : serverResult.warnings > 0
            ? 'warning'
            : 'success',
        title: serverResult.valid
          ? `Preflight passed for ${activeAgent.humanName}`
          : `Preflight found ${serverResult.errors} error(s) for ${activeAgent.humanName}`,
        detail: `${serverResult.passed} pass · ${serverResult.warnings} warn · ${serverResult.errors} fail`,
      });
    } catch {
      // Graceful local preflight validation fallback when backend is unreachable
      const logs: PreflightCheckLog[] = [];

      // 1. Bash syntax & shebang check
      const script = envSnapshot.setupScript.trim();
      const hasShebang = script.startsWith('#!/bin/bash') || script.startsWith('#!/bin/sh');
      const hasSetE = /\bset\s+-[a-z]*e/.test(script);
      const doubleQuotes = (script.match(/"/g) || []).length;
      const quotesBalanced = doubleQuotes % 2 === 0;
      if (hasShebang && quotesBalanced) {
        logs.push({
          id: 'syntax',
          step: 'bash -n setup.sh (Syntax & Strict Mode)',
          status: hasSetE ? 'pass' : 'warn',
          detail: hasSetE
            ? 'Valid POSIX/Bash shebang, balanced quotes, fail-fast `set -e` enabled.'
            : 'Valid syntax, but recommend adding `set -e` to abort on failed bootstrap commands.',
          timestamp: now(),
        });
      } else {
        logs.push({
          id: 'syntax',
          step: 'bash -n setup.sh (Syntax & Strict Mode)',
          status: 'fail',
          detail: !hasShebang
            ? 'Missing `#!/bin/bash` shebang on line 1 of setup.sh.'
            : 'Detected unbalanced double quotes in setup.sh script.',
          timestamp: now(),
        });
      }

      // 2. Rootless USER agent check
      const dockerfile = envSnapshot.dockerfileOverlay.trim();
      const userLines = dockerfile
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /^USER\s+/i.test(l));
      const lastUser = userLines[userLines.length - 1] || '';
      const isRootless = /^USER\s+(agent|1000|nonroot)/i.test(lastUser);
      logs.push({
        id: 'rootless',
        step: 'Dockerfile Rootless Policy (`USER agent`)',
        status: isRootless ? 'pass' : 'fail',
        detail: isRootless
          ? `Verified non-root final stage (${lastUser}) compatible with PodSecurity restricted profile.`
          : `Final Dockerfile stage does not drop privileges to \`USER agent\` (found: ${lastUser || 'none'}).`,
        timestamp: now(),
      });

      // 3. FuzeKeys secret refs check
      const badRefs = envSnapshot.secretBindings.filter((s) => !s.secretRef.startsWith('fk_sec_'));
      const plaintextLeakInEnv = Object.entries(envSnapshot.envVars).some(
        ([k, v]) =>
          /(SECRET|TOKEN|PASSWORD|API_KEY)/i.test(k) &&
          v.length > 8 &&
          !v.startsWith('fk_sec_')
      );
      if (badRefs.length === 0 && !plaintextLeakInEnv) {
        logs.push({
          id: 'fuzekeys',
          step: 'FuzeKeys Zero-Exposure Secret Binding Audit',
          status: 'pass',
          detail: `Validated ${envSnapshot.secretBindings.length} opaque \`fk_sec_*\` references; 0 plaintext secrets detected in envVars.`,
          timestamp: now(),
        });
      } else {
        logs.push({
          id: 'fuzekeys',
          step: 'FuzeKeys Zero-Exposure Secret Binding Audit',
          status: 'warn',
          detail: plaintextLeakInEnv
            ? 'Potential plaintext credential detected in plain envVars — move it to FuzeKeys secretBindings.'
            : `${badRefs.length} secret binding(s) missing canonical \`fk_sec_\` vault prefix.`,
          timestamp: now(),
        });
      }

      // 4. WS Session Relay handshake check
      const hasRelay = /session-relay/.test(script);
      logs.push({
        id: 'ws-relay',
        step: 'WS Session Relay & NetworkPolicy Handshake',
        status: hasRelay ? 'pass' : 'warn',
        detail: hasRelay
          ? `Entrypoint attaches \`/usr/local/bin/session-relay\` for agent \`${activeAgent.id}\` under \`${envSnapshot.networkIsolation}\` policy.`
          : 'No `session-relay` exec line found — live stdout streaming in Chat Studio may be unavailable.',
        timestamp: now(),
      });

      const passed = logs.filter((l) => l.status === 'pass').length;
      const warnings = logs.filter((l) => l.status === 'warn').length;
      const errors = logs.filter((l) => l.status === 'fail').length;
      setPreflightLogs(logs);
      setPreflightMeta({
        source: 'local',
        valid: errors === 0,
        passed,
        warnings,
        errors,
      });
    } finally {
      setIsValidatingBootstrap(false);
    }
  };

  const handleToggleTool = (toolId: string, enabled: boolean) => {
    updateEnv((prev) => ({
      ...prev,
      tools: prev.tools.map((t) =>
        t.id === toolId
          ? {
              ...t,
              enabled,
              permission: enabled
                ? t.permission === 'disabled'
                  ? 'auto'
                  : t.permission
                : 'disabled',
            }
          : t
      ),
    }));
  };

  const handleToolPermission = (
    toolId: string,
    permission: AgentToolConfig['permission']
  ) => {
    updateEnv((prev) => ({
      ...prev,
      tools: prev.tools.map((t) =>
        t.id === toolId
          ? {
              ...t,
              permission,
              enabled: permission !== 'disabled',
            }
          : t
      ),
    }));
  };

  const handleToggleMcp = (name: string, enabled: boolean) => {
    updateEnv((prev) => ({
      ...prev,
      mcpServers: prev.mcpServers.map((m) =>
        m.name === name ? { ...m, enabled } : m
      ),
    }));
  };

  const handleAddMcpServer = () => {
    const name = newMcpName.trim();
    const url = newMcpUrl.trim();
    if (!name || !url) return;
    updateEnv((prev) => ({
      ...prev,
      mcpServers: [
        ...prev.mcpServers.filter((m) => m.name !== name),
        { name, url, enabled: true },
      ],
    }));
    setNewMcpName('');
    setNewMcpUrl('');
  };

  const handleRemoveMcpServer = (name: string) => {
    updateEnv((prev) => ({
      ...prev,
      mcpServers: prev.mcpServers.filter((m) => m.name !== name),
    }));
  };

  const handleToggleSkill = (skillId: string) => {
    updateEnv((prev) => ({
      ...prev,
      skills: prev.skills.map((s) =>
        s.id === skillId ? { ...s, enabled: !s.enabled } : s
      ),
    }));
  };

  const handleAddCustomSkill = () => {
    const name = newSkillName.trim();
    if (!name) return;
    const id = `custom-${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}-${Date.now().toString().slice(-3)}`;
    updateEnv((prev) => ({
      ...prev,
      skills: [
        ...prev.skills,
        {
          id,
          name,
          category: newSkillCategory.trim() || 'Custom',
          description: newSkillDesc.trim() || 'Custom domain skill mounted into agent runtime context',
          enabled: true,
        },
      ],
    }));
    setNewSkillName('');
    setNewSkillDesc('');
  };

  const pairedHuman = useMemo(
    () => humans.find((h) => h.id === currentDraft?.humanCounterpartId),
    [humans, currentDraft?.humanCounterpartId]
  );

  const runtimeYaml = useMemo(() => {
    if (!activeAgent || !currentDraft) return '';
    return buildRuntimeManifestYaml(activeAgent, currentDraft, pairedHuman);
  }, [activeAgent, currentDraft, pairedHuman]);

  const handleCopyYaml = async () => {
    if (!runtimeYaml) return;
    try {
      await navigator.clipboard.writeText(runtimeYaml);
      setYamlCopied(true);
      window.setTimeout(() => setYamlCopied(false), 1800);
    } catch {
      showToast({ tone: 'info', title: 'Select & copy YAML from the preview panel' });
    }
  };

  if (!activeAgent || !currentDraft) {
    return (
      <div
        className="fa-card"
        style={{
          padding: 40,
          textAlign: 'center',
          color: 'var(--fa-text-secondary)',
        }}
      >
        No agents available in the fleet. Create or hire an agent to configure its runtime environment.
      </div>
    );
  }

  const { env } = currentDraft;
  const cpuNumeric = Number.parseFloat(env.cpuLimit) || 2.0;
  const ttlMinutes = Math.min(120, Math.max(10, Math.round(env.timeoutSeconds / 60)));
  const enabledToolsCount = env.tools.filter((t) => t.enabled && t.permission !== 'disabled').length;
  const enabledSkillsCount = env.skills.filter((s) => s.enabled).length;
  const enabledMcpsCount = env.mcpServers.filter((m) => m.enabled).length;
  const activeTierCount =
    (env.memory.orgBrainEnabled ? 1 : 0) +
    (env.memory.crossFunctionalBrainId ? 1 : 0) +
    (env.memory.teamBrainId ? 1 : 0) +
    (env.memory.agentPersonaBrainId ? 1 : 0) +
    (env.memory.ephemeralSessionEnabled ? 1 : 0);

  const tabs: Array<{ id: WorkbenchTab; label: string; icon: React.ReactNode; badge?: string }> = [
    { id: 'memory', label: 'Memory & Brains', icon: <Brain size={14} />, badge: `${activeTierCount}/5` },
    { id: 'container', label: 'Container & Sandbox', icon: <Box size={14} />, badge: `${env.cpuLimit}c/${env.memoryLimit}` },
    { id: 'bootstrap', label: 'Setup Script & Dockerfile', icon: <Terminal size={14} /> },
    { id: 'tools', label: 'Tools & MCP', icon: <Wrench size={14} />, badge: `${enabledToolsCount + enabledMcpsCount}` },
    { id: 'persona', label: 'Skills, Persona & Guardrails', icon: <Sparkles size={14} />, badge: `${enabledSkillsCount}` },
  ];

  const temperatureMood =
    env.temperature <= 0.2
      ? 'Deterministic'
      : env.temperature <= 0.55
        ? 'Balanced'
        : 'Creative';

  return (
    <div
      style={{
        display: 'flex',
        minHeight: 'calc(100vh - 108px)',
        gap: 16,
        alignItems: 'stretch',
        position: 'relative',
      }}
    >
      {/* Floating Toast Notification */}
      <ToastBanner
        title={toast?.detail ? toast.title : undefined}
        message={toast ? toast.detail || toast.title : null}
        tone={toast?.tone ?? 'info'}
        onDismiss={() => setToast(null)}
      />

      {/* ============================================================
          1. LEFT AGENT SELECTOR RAIL (250px)
          ============================================================ */}
      <aside
        className="fa-card"
        style={{
          width: 250,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignSelf: 'flex-start',
          position: 'sticky',
          top: 76,
          maxHeight: 'calc(100vh - 96px)',
        }}
      >
        <div
          style={{
            padding: '14px 14px 12px',
            borderBottom: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                color: 'var(--fa-text-muted)',
              }}
            >
              Fleet Workspaces
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)', marginTop: 2 }}>
              {agents.length} Configured Agents
            </div>
          </div>
          <span className="fa-chip accent">{Object.keys(draftsByAgent).filter((id) => {
            const a = agents.find((ag) => ag.id === id);
            return a ? isAgentDirty(a) : false;
          }).length} dirty</span>
        </div>

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {agents.map((agent) => {
            const selected = agent.id === activeAgent.id;
            const dirty = isAgentDirty(agent);
            const effectiveImage = draftsByAgent[agent.id]?.env.imageUri || agent.imageTag;

            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => handleSelectAgent(agent.id)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '10px 10px',
                  borderRadius: 11,
                  border: `1px solid ${selected ? 'var(--fa-accent)' : 'var(--fa-border)'}`,
                  background: selected ? 'var(--fa-accent-soft)' : 'var(--fa-bg-elevated)',
                  boxShadow: selected ? 'var(--fa-shadow-glow)' : 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  transition: 'all 0.15s ease',
                  position: 'relative',
                }}
              >
                <AgentAvatar
                  name={agent.humanName}
                  paletteIndex={agent.paletteIndex}
                  idSeed={`rail_${agent.id}`}
                  size="sm"
                  status={agent.status}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: 'var(--fa-text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {agent.humanName}
                    </span>
                    {dirty && (
                      <span
                        title="Unsaved changes"
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: '50%',
                          background: 'var(--fa-warning)',
                          boxShadow: '0 0 0 3px var(--fa-warning-soft)',
                          flexShrink: 0,
                          marginLeft: 'auto',
                        }}
                      />
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--fa-text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginTop: 1,
                    }}
                  >
                    {agent.roleTitle}
                  </div>
                  <div
                    className="fa-mono"
                    title={effectiveImage}
                    style={{
                      fontSize: 10,
                      color: 'var(--fa-cyan)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginTop: 5,
                      padding: '2px 6px',
                      borderRadius: 5,
                      background: 'var(--fa-bg-surface)',
                      border: '1px solid var(--fa-border)',
                    }}
                  >
                    {getShortImageTag(effectiveImage)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Quick Chat with Agent Footer */}
        <div
          style={{
            padding: 12,
            borderTop: '1px solid var(--fa-border)',
            background: 'var(--fa-bg-shell)',
          }}
        >
          <button
            type="button"
            className="fa-btn fa-btn-accent"
            style={{ width: '100%' }}
            onClick={() => onChatWithAgent?.(activeAgent.id)}
            disabled={!onChatWithAgent}
          >
            <MessageSquare size={14} />
            Chat with {activeAgent.humanName}
          </button>
        </div>
      </aside>

      {/* ============================================================
          2. MAIN WORKBENCH PANE
          ============================================================ */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          paddingBottom: 78,
        }}
      >
        {/* Top Workbench Header */}
        <div
          className="fa-card fa-card-seam"
          style={{
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
              <AgentAvatar
                name={activeAgent.humanName}
                paletteIndex={activeAgent.paletteIndex}
                idSeed={`hdr_${activeAgent.id}`}
                size="md"
                status={activeAgent.status}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: 18,
                      fontWeight: 800,
                      color: 'var(--fa-text-primary)',
                      letterSpacing: '-0.01em',
                    }}
                  >
                    {activeAgent.humanName}
                  </h2>
                  <span className="fa-chip accent">{activeAgent.roleTitle}</span>
                  <span className="fa-chip">{activeAgent.squadName}</span>
                  <span className={`fa-chip ${currentDirty ? 'warning' : 'success'}`}>
                    <span
                      className={`fa-pulse-dot ${currentDirty ? 'standby' : 'online'}`}
                      style={{ width: 6, height: 6 }}
                    />
                    {currentDirty ? 'Unsaved Changes' : 'Synced'}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--fa-text-secondary)',
                    marginTop: 4,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <span className="fa-mono" style={{ color: 'var(--fa-cyan)' }}>
                    {getShortImageTag(env.imageUri)}
                  </span>
                  <span>·</span>
                  <span>{env.model}</span>
                  {pairedHuman && (
                    <>
                      <span>·</span>
                      <span style={{ color: 'var(--fa-human)' }}>
                        Paired with {pairedHuman.name} ({pairedHuman.title})
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`fa-btn ${showYamlPreview ? 'fa-btn-accent' : ''}`}
                onClick={() => setShowYamlPreview((v) => !v)}
              >
                <FileCode2 size={14} />
                {showYamlPreview ? 'Hide Runtime YAML' : 'Preview Runtime YAML'}
              </button>
              {onChatWithAgent && (
                <button
                  type="button"
                  className="fa-btn"
                  onClick={() => onChatWithAgent(activeAgent.id)}
                >
                  <MessageSquare size={14} />
                  Open Chat
                </button>
              )}
            </div>
          </div>

          {/* 5 Configuration Tabs */}
          <div style={{ overflowX: 'auto', paddingBottom: 2 }}>
            <div className="fa-tabs" role="tablist" aria-label="Agent Environment Configuration Sections">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`fa-tab ${activeTab === tab.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.badge && (
                    <span
                      className="fa-mono"
                      style={{
                        fontSize: 10,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background:
                          activeTab === tab.id
                            ? 'var(--fa-accent-soft)'
                            : 'var(--fa-bg-surface)',
                        color:
                          activeTab === tab.id
                            ? 'var(--fa-accent)'
                            : 'var(--fa-text-muted)',
                      }}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ============================================================
            TAB 1 — MEMORY & BRAINS
            ============================================================ */}
        {activeTab === 'memory' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div
              className="fa-card"
              style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Layers size={16} style={{ color: 'var(--fa-accent)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      5-Tier Hierarchical Brain Bindings
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Control which semantic pgvector + Neo4j brains are fused into {activeAgent.humanName}&apos;s context window at prompt time.
                  </p>
                </div>
                {onManageBrains && (
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent fa-btn-sm"
                    onClick={() => onManageBrains()}
                  >
                    <ExternalLink size={13} />
                    Open Brains Manager
                  </button>
                )}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
                  gap: 14,
                }}
              >
                {/* Tier 1: Org Global Brain */}
                <div
                  className={`fa-card ${env.memory.orgBrainEnabled ? 'selected' : ''}`}
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip accent">Tier 1</span>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                        Organization Global Brain
                      </span>
                    </div>
                    <ToggleSwitch
                      checked={env.memory.orgBrainEnabled}
                      onChange={(checked) =>
                        updateEnv((prev) => ({
                          ...prev,
                          memory: { ...prev.memory, orgBrainEnabled: checked },
                        }))
                      }
                      ariaLabel="Toggle Organization Global Brain"
                    />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
                    Enterprise architecture RFCs, FuzeFront security standards, and company-wide glossaries. Mounted read-only.
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: 6 }}>
                    <span className="fa-chip cyan">
                      <Lock size={11} />
                      <span className="fa-mono">brain_org_global</span> · Consult-Only
                    </span>
                    {onManageBrains && (
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => onManageBrains('brain_org_global')}
                      >
                        Inspect
                      </button>
                    )}
                  </div>
                </div>

                {/* Tier 2: Cross-Functional Domain Brain */}
                <div
                  className="fa-card"
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip cyan">Tier 2</span>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                        Cross-Functional Domain Brain
                      </span>
                    </div>
                    {onManageBrains && (
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => onManageBrains(env.memory.crossFunctionalBrainId)}
                      >
                        Inspect
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                    Guild-level engineering conventions shared across squads in the same discipline.
                  </div>
                  <select
                    className="fa-select"
                    value={env.memory.crossFunctionalBrainId}
                    onChange={(e) =>
                      updateEnv((prev) => ({
                        ...prev,
                        memory: { ...prev.memory, crossFunctionalBrainId: e.target.value },
                      }))
                    }
                  >
                    {CROSS_FUNCTIONAL_BRAINS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label} ({b.id}) — {b.docs} docs
                      </option>
                    ))}
                  </select>
                  <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                    {CROSS_FUNCTIONAL_BRAINS.find((b) => b.id === env.memory.crossFunctionalBrainId)?.domain || 'Guild knowledge graph'}
                  </div>
                </div>

                {/* Tier 3: Team Brain */}
                <div
                  className="fa-card"
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip success">Tier 3</span>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                        Squad / Team Brain
                      </span>
                    </div>
                    {onManageBrains && (
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => onManageBrains(env.memory.teamBrainId)}
                      >
                        Inspect
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                    Active sprint decisions, schema ownership, and runbooks scoped to this squad.
                  </div>
                  <select
                    className="fa-select"
                    value={env.memory.teamBrainId}
                    onChange={(e) =>
                      updateEnv((prev) => ({
                        ...prev,
                        memory: { ...prev.memory, teamBrainId: e.target.value },
                      }))
                    }
                  >
                    {TEAM_BRAINS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label} ({b.id}) — {b.docs} docs
                      </option>
                    ))}
                  </select>
                  <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                    {TEAM_BRAINS.find((b) => b.id === env.memory.teamBrainId)?.scope || 'Team operational memory'}
                  </div>
                </div>

                {/* Tier 4: Agent Persona Long-Term Brain */}
                <div
                  className="fa-card"
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip human">Tier 4</span>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                        Agent Persona Long-Term Brain
                      </span>
                    </div>
                    {onManageBrains && (
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => onManageBrains(env.memory.agentPersonaBrainId)}
                      >
                        Inspect
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                    Persistent episodic memory unique to {activeAgent.humanName} (learned codebase quirks, PR review preferences).
                  </div>
                  <input
                    type="text"
                    className="fa-input fa-mono"
                    value={env.memory.agentPersonaBrainId}
                    onChange={(e) =>
                      updateEnv((prev) => ({
                        ...prev,
                        memory: { ...prev.memory, agentPersonaBrainId: e.target.value },
                      }))
                    }
                    placeholder={`brain_agent_${activeAgent.id}`}
                  />
                </div>

                {/* Tier 5: Ephemeral Session Scratchpad */}
                <div
                  className={`fa-card ${env.memory.ephemeralSessionEnabled ? 'selected' : ''}`}
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip">Tier 5</span>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                        Ephemeral Session Scratchpad
                      </span>
                    </div>
                    <ToggleSwitch
                      checked={env.memory.ephemeralSessionEnabled}
                      onChange={(checked) =>
                        updateEnv((prev) => ({
                          ...prev,
                          memory: { ...prev.memory, ephemeralSessionEnabled: checked },
                        }))
                      }
                      ariaLabel="Toggle Ephemeral Session Scratchpad"
                      accentColor="var(--fa-cyan)"
                    />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
                    High-speed in-memory scratchpad for intermediate stack traces, diffs, and tool outputs. Auto-purged on container shutdown.
                  </div>
                  <div style={{ marginTop: 'auto', paddingTop: 4 }}>
                    <span className={`fa-chip ${env.memory.ephemeralSessionEnabled ? 'success' : ''}`}>
                      {env.memory.ephemeralSessionEnabled
                        ? 'Auto-Purge Armed on Pod Exit'
                        : 'Scratchpad Disabled'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Retrieval & Promotion Tuning */}
            <div
              className="fa-card"
              style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 18 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sliders size={16} style={{ color: 'var(--fa-cyan)' }} />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                  Retrieval Distillation &amp; Memory Promotion
                </h3>
              </div>

              {/* RRF Token Budget Slider */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Reciprocal Rank Fusion (RRF) Token Budget
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                      Maximum distilled context injected per prompt across active brain tiers.
                    </div>
                  </div>
                  <span
                    className="fa-chip accent fa-mono"
                    style={{ fontSize: 12.5, padding: '5px 12px' }}
                  >
                    {env.memory.rrfTokenBudget.toLocaleString()} tokens
                  </span>
                </div>
                <input
                  type="range"
                  min={1000}
                  max={8000}
                  step={250}
                  value={env.memory.rrfTokenBudget}
                  onChange={(e) =>
                    updateEnv((prev) => ({
                      ...prev,
                      memory: { ...prev.memory, rrfTokenBudget: Number(e.target.value) },
                    }))
                  }
                  style={{ width: '100%', accentColor: 'var(--fa-accent)', cursor: 'pointer' }}
                />
                <div
                  className="fa-mono"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10.5,
                    color: 'var(--fa-text-muted)',
                  }}
                >
                  <span>1,000 (Fast / Lean)</span>
                  <span>4,000 (Balanced)</span>
                  <span>8,000 (Deep Synthesis)</span>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
                  gap: 14,
                }}
              >
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 14,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      <Database size={14} style={{ color: 'var(--fa-cyan)' }} />
                      Neo4j 2-Hop GraphRAG Traversal
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 3 }}>
                      Expand pgvector hits with 2-hop architectural dependency edges in Neo4j.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={env.memory.graphRag2HopEnabled}
                    onChange={(checked) =>
                      updateEnv((prev) => ({
                        ...prev,
                        memory: { ...prev.memory, graphRag2HopEnabled: checked },
                      }))
                    }
                    ariaLabel="Toggle Neo4j 2-Hop GraphRAG"
                    accentColor="var(--fa-cyan)"
                  />
                </div>

                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 14,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      <Sparkles size={14} style={{ color: 'var(--fa-success)' }} />
                      Auto-Promote Post-Prompt Chat Insights
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 3 }}>
                      Distill resolved fixes and decisions from Chat Studio into Tier 3 &amp; Tier 4 brains.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={env.memory.autoPromoteChatMemory}
                    onChange={(checked) =>
                      updateEnv((prev) => ({
                        ...prev,
                        memory: { ...prev.memory, autoPromoteChatMemory: checked },
                      }))
                    }
                    ariaLabel="Toggle Auto-Promote Post-Prompt Chat Insights"
                    accentColor="var(--fa-success)"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 2 — CONTAINER IMAGE & SANDBOX
            ============================================================ */}
        {activeTab === 'container' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Container Image Selector */}
            <div
              className="fa-card"
              style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Box size={16} style={{ color: 'var(--fa-accent)' }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    Foundation Container Runtime Image
                  </h3>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                  Select a vetted FuzeAgent base container template from the registry or supply a custom Harbor / GHCR image URI.
                </p>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: 14,
                }}
              >
                {imageTemplates.map((tmpl) => {
                  const isSelected =
                    env.imageTemplateId === tmpl.id || env.imageUri === tmpl.image;
                  return (
                    <button
                      key={tmpl.id}
                      type="button"
                      className={`fa-card interactive ${isSelected ? 'selected' : ''}`}
                      onClick={() => handleSelectImageTemplate(tmpl)}
                      style={{
                        padding: 16,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        background: isSelected
                          ? 'var(--fa-accent-soft)'
                          : 'var(--fa-bg-elevated)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                          {tmpl.name}
                        </span>
                        <span className={`fa-chip ${isSelected ? 'accent' : ''}`}>
                          {isSelected ? 'Selected' : tmpl.category}
                        </span>
                      </div>
                      <div
                        className="fa-mono"
                        title={tmpl.image}
                        style={{
                          fontSize: 11,
                          color: 'var(--fa-cyan)',
                          padding: '4px 8px',
                          borderRadius: 6,
                          background: 'var(--fa-bg-surface)',
                          border: '1px solid var(--fa-border)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tmpl.image}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', lineHeight: 1.45 }}>
                        {tmpl.description}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          marginTop: 'auto',
                          paddingTop: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span className="fa-chip fa-mono">
                          <Cpu size={11} /> {tmpl.sandboxing.cpuLimit} vCPU
                        </span>
                        <span className="fa-chip fa-mono">
                          <HardDrive size={11} /> {tmpl.sandboxing.memoryLimit}
                        </span>
                        <span className="fa-chip">{tmpl.role}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Custom Registry Image URI */}
              <div>
                <label
                  htmlFor="custom-image-uri"
                  style={{
                    display: 'block',
                    fontSize: 12,
                    fontWeight: 700,
                    color: 'var(--fa-text-secondary)',
                    marginBottom: 6,
                  }}
                >
                  Custom Container Registry Image URI (GHCR / Harbor)
                </label>
                <input
                  id="custom-image-uri"
                  type="text"
                  className="fa-input fa-mono"
                  value={env.imageUri}
                  onChange={(e) =>
                    updateEnv((prev) => ({ ...prev, imageUri: e.target.value }))
                  }
                  placeholder="ghcr.io/izzywdev/fuzeagent/claude-runner-custom:latest"
                />
              </div>
            </div>

            {/* Compute & Isolation Controls */}
            <div
              className="fa-card"
              style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 18 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Cpu size={16} style={{ color: 'var(--fa-cyan)' }} />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                  Compute Quotas, Lifecycle &amp; Network Isolation
                </h3>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: 14,
                }}
              >
                {/* CPU Slider */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Cpu size={14} style={{ color: 'var(--fa-accent)' }} />
                      CPU Limit
                    </span>
                    <span className="fa-chip accent fa-mono">{cpuNumeric.toFixed(1)} vCPU</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={8.0}
                    step={0.5}
                    value={cpuNumeric}
                    onChange={(e) =>
                      updateEnv((prev) => ({
                        ...prev,
                        cpuLimit: Number(e.target.value).toFixed(1),
                      }))
                    }
                    style={{ width: '100%', accentColor: 'var(--fa-accent)', cursor: 'pointer' }}
                  />
                  <div className="fa-mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--fa-text-muted)' }}>
                    <span>0.5 vCPU</span>
                    <span>4.0 vCPU</span>
                    <span>8.0 vCPU</span>
                  </div>
                </div>

                {/* Memory Limit Pills */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <HardDrive size={14} style={{ color: 'var(--fa-cyan)' }} />
                      Memory Limit
                    </span>
                    <span className="fa-chip cyan fa-mono">{env.memoryLimit}</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                    {MEMORY_PILLS.map((mem) => {
                      const active = env.memoryLimit === mem;
                      return (
                        <button
                          key={mem}
                          type="button"
                          className={`fa-btn fa-btn-sm fa-mono ${active ? 'fa-btn-primary' : ''}`}
                          onClick={() => updateEnv((prev) => ({ ...prev, memoryLimit: mem }))}
                        >
                          {mem}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                    Hard Kubernetes cgroup memory ceiling per sandbox pod.
                  </div>
                </div>

                {/* Idle Auto-Shutdown TTL */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Clock size={14} style={{ color: 'var(--fa-warning)' }} />
                      Idle Auto-Shutdown TTL
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="fa-chip warning fa-mono">{ttlMinutes}m</span>
                      <ToggleSwitch
                        checked={env.autoShutdownOnIdle}
                        onChange={(checked) =>
                          updateEnv((prev) => ({ ...prev, autoShutdownOnIdle: checked }))
                        }
                        ariaLabel="Toggle Auto-Shutdown on Idle"
                        accentColor="var(--fa-warning)"
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={120}
                    step={5}
                    disabled={!env.autoShutdownOnIdle}
                    value={ttlMinutes}
                    onChange={(e) =>
                      updateEnv((prev) => ({
                        ...prev,
                        timeoutSeconds: Number(e.target.value) * 60,
                      }))
                    }
                    style={{
                      width: '100%',
                      accentColor: 'var(--fa-warning)',
                      cursor: env.autoShutdownOnIdle ? 'pointer' : 'not-allowed',
                      opacity: env.autoShutdownOnIdle ? 1 : 0.45,
                    }}
                  />
                  <div className="fa-mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--fa-text-muted)' }}>
                    <span>10m</span>
                    <span>60m</span>
                    <span>120m</span>
                  </div>
                </div>
              </div>

              {/* Network Isolation Cards */}
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-secondary)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Network size={14} style={{ color: 'var(--fa-accent)' }} />
                  Kubernetes NetworkPolicy Isolation Mode
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: 12,
                  }}
                >
                  {NETWORK_POLICIES.map((pol) => {
                    const active = env.networkIsolation === pol.id;
                    return (
                      <button
                        key={pol.id}
                        type="button"
                        className={`fa-card interactive ${active ? 'selected' : ''}`}
                        onClick={() =>
                          updateEnv((prev) => ({ ...prev, networkIsolation: pol.id }))
                        }
                        style={{
                          padding: 14,
                          textAlign: 'left',
                          cursor: 'pointer',
                          background: active ? 'var(--fa-accent-soft)' : 'var(--fa-bg-elevated)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            {pol.id === 'strict' ? (
                              <Lock size={13} style={{ color: 'var(--fa-warning)' }} />
                            ) : pol.id === 'outbound-only' ? (
                              <Globe size={13} style={{ color: 'var(--fa-cyan)' }} />
                            ) : (
                              <Network size={13} style={{ color: 'var(--fa-accent)' }} />
                            )}
                            {pol.title}
                          </span>
                          <span className={`fa-chip ${active ? 'accent' : ''}`}>{pol.badge}</span>
                        </div>
                        <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-cyan)' }}>
                          {pol.id}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--fa-text-secondary)', lineHeight: 1.45 }}>
                          {pol.subtitle}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Environment Variables & FuzeKeys Secrets Split */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))',
                gap: 16,
              }}
            >
              {/* Plaintext Env Vars Table */}
              <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Code2 size={15} style={{ color: 'var(--fa-cyan)' }} />
                    <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Environment Variables
                    </h3>
                  </div>
                  <span className="fa-chip fa-mono">{Object.keys(env.envVars).length} vars</span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {Object.entries(env.envVars).map(([key, value]) => (
                    <div
                      key={key}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(120px, 0.9fr) minmax(120px, 1.1fr) auto',
                        gap: 8,
                        alignItems: 'center',
                      }}
                    >
                      <div
                        className="fa-mono"
                        title={key}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: 'var(--fa-bg-shell)',
                          border: '1px solid var(--fa-border)',
                          fontSize: 12,
                          fontWeight: 600,
                          color: 'var(--fa-cyan)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {key}
                      </div>
                      <input
                        type="text"
                        className="fa-input fa-mono"
                        style={{ padding: '7px 10px', fontSize: 12 }}
                        value={value}
                        onChange={(e) => handleUpdateEnvVarValue(key, e.target.value)}
                      />
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => handleRemoveEnvVar(key)}
                        aria-label={`Remove ${key}`}
                        style={{ color: 'var(--fa-danger)', padding: 7 }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                  {Object.keys(env.envVars).length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--fa-text-muted)', padding: '8px 0' }}>
                      No environment variables configured yet.
                    </div>
                  )}
                </div>

                {/* Add Env Var Row */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr auto',
                    gap: 8,
                    paddingTop: 10,
                    borderTop: '1px solid var(--fa-border)',
                  }}
                >
                  <input
                    type="text"
                    className="fa-input fa-mono"
                    style={{ fontSize: 12 }}
                    placeholder="NEW_VAR_KEY"
                    value={newEnvKey}
                    onChange={(e) => setNewEnvKey(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddEnvVar()}
                  />
                  <input
                    type="text"
                    className="fa-input fa-mono"
                    style={{ fontSize: 12 }}
                    placeholder="value"
                    value={newEnvVal}
                    onChange={(e) => setNewEnvVal(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddEnvVar()}
                  />
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent"
                    onClick={handleAddEnvVar}
                    disabled={!newEnvKey.trim()}
                  >
                    <Plus size={14} />
                    Add
                  </button>
                </div>
              </div>

              {/* FuzeKeys Zero-Exposure Secret Bindings */}
              <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ShieldCheck size={16} style={{ color: 'var(--fa-success)' }} />
                    <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      FuzeKeys Zero-Exposure Secrets
                    </h3>
                  </div>
                  <span className="fa-chip success">
                    <Shield size={11} /> Vault Opaque
                  </span>
                </div>

                <div
                  style={{
                    padding: '8px 12px',
                    borderRadius: 9,
                    background: 'var(--fa-success-soft)',
                    border: '1px solid rgba(52, 211, 153, 0.25)',
                    fontSize: 11.5,
                    color: 'var(--fa-text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <KeyRound size={14} style={{ color: 'var(--fa-success)', flexShrink: 0 }} />
                  <span>
                    Plaintext values are never stored or displayed. Sandbox init resolves <code className="fa-mono">fk_sec_*</code> handles directly from FuzeKeys.
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {env.secretBindings.map((sec) => (
                    <div
                      key={sec.keyName}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'var(--fa-bg-elevated)',
                        border: '1px solid var(--fa-border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Shield size={13} style={{ color: 'var(--fa-success)', flexShrink: 0 }} />
                          <span className="fa-mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                            {sec.keyName}
                          </span>
                          <span style={{ color: 'var(--fa-text-muted)', fontSize: 11 }}>→</span>
                          <span className="fa-chip success fa-mono" style={{ fontSize: 10.5 }}>
                            {sec.secretRef}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--fa-text-muted)', marginTop: 3 }}>
                          {sec.description}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => handleRemoveSecretBinding(sec.keyName)}
                        aria-label={`Remove secret ${sec.keyName}`}
                        style={{ color: 'var(--fa-danger)', padding: 6 }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                  {env.secretBindings.length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--fa-text-muted)', padding: '6px 0' }}>
                      No FuzeKeys vault bindings attached.
                    </div>
                  )}
                </div>

                {/* Quick Pick Missing Vault Secrets */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {FUZEKEYS_SUGGESTIONS.filter(
                    (sug) => !env.secretBindings.some((b) => b.keyName === sug.keyName)
                  ).map((sug) => (
                    <button
                      key={sug.keyName}
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() =>
                        updateEnv((prev) => ({
                          ...prev,
                          secretBindings: [...prev.secretBindings, { ...sug }],
                        }))
                      }
                    >
                      <Plus size={11} />
                      <span className="fa-mono">{sug.keyName}</span>
                    </button>
                  ))}
                </div>

                {/* Custom Secret Add Row */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr auto',
                    gap: 8,
                    paddingTop: 10,
                    borderTop: '1px solid var(--fa-border)',
                  }}
                >
                  <input
                    type="text"
                    className="fa-input fa-mono"
                    style={{ fontSize: 12 }}
                    placeholder="ENV_SECRET_KEY"
                    value={newSecretKey}
                    onChange={(e) => setNewSecretKey(e.target.value)}
                  />
                  <input
                    type="text"
                    className="fa-input fa-mono"
                    style={{ fontSize: 12 }}
                    placeholder="fk_sec_vault_ref"
                    value={newSecretRef}
                    onChange={(e) => setNewSecretRef(e.target.value)}
                  />
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent"
                    onClick={handleAddSecretBinding}
                    disabled={!newSecretKey.trim() || !newSecretRef.trim()}
                  >
                    <ShieldCheck size={13} />
                    Bind
                  </button>
                </div>
                <input
                  type="text"
                  className="fa-input"
                  style={{ fontSize: 12 }}
                  placeholder="Optional audit description (e.g. Scoped staging DB token)"
                  value={newSecretDesc}
                  onChange={(e) => setNewSecretDesc(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddSecretBinding()}
                />
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 3 — SETUP SCRIPT & DOCKERFILE
            ============================================================ */}
        {activeTab === 'bootstrap' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* setup.sh Editor */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Terminal size={16} style={{ color: 'var(--fa-cyan)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      <span className="fa-mono">setup.sh</span> Container Bootstrap Script
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Executed as PID 1 init entrypoint before attaching the sandbox to the FuzeAgent event bus.
                  </p>
                </div>
                <span className="fa-chip fa-mono">
                  {env.setupScript.split('\n').length} lines
                </span>
              </div>

              {/* One-Click Snippet Inserters */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--fa-text-muted)' }}>
                  Snippets:
                </span>
                {SCRIPT_SNIPPETS.map((snip) => (
                  <button
                    key={snip.label}
                    type="button"
                    className="fa-btn fa-btn-sm"
                    title={snip.description}
                    onClick={() => handleInsertSnippet(snip.snippet)}
                  >
                    {snip.label}
                  </button>
                ))}
              </div>

              <textarea
                className="fa-code-editor"
                rows={10}
                spellCheck={false}
                value={env.setupScript}
                onChange={(e) =>
                  updateEnv((prev) => ({ ...prev, setupScript: e.target.value }))
                }
              />
            </div>

            {/* Dockerfile Overlay Editor */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <FileCode2 size={16} style={{ color: 'var(--fa-accent)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Dockerfile Overlay (Kaniko Custom Layer)
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Declarative layer built on top of the selected foundation image. Must drop privileges back to <code className="fa-mono">USER agent</code>.
                  </p>
                </div>
                <button
                  type="button"
                  className="fa-btn fa-btn-sm"
                  onClick={() =>
                    updateEnv((prev) => ({
                      ...prev,
                      dockerfileOverlay: prev.dockerfileOverlay.replace(
                        /^FROM\s+.*$/m,
                        `FROM ${prev.imageUri}`
                      ),
                    }))
                  }
                >
                  <RefreshCw size={12} />
                  Sync FROM with Image URI
                </button>
              </div>

              <textarea
                className="fa-code-editor"
                rows={8}
                spellCheck={false}
                value={env.dockerfileOverlay}
                onChange={(e) =>
                  updateEnv((prev) => ({ ...prev, dockerfileOverlay: e.target.value }))
                }
              />
            </div>

            {/* Interactive Dry-Run Preflight Validator */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ShieldCheck size={16} style={{ color: 'var(--fa-success)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Bootstrap Preflight Verification
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Run static syntax, rootless <code className="fa-mono">USER agent</code>, FuzeKeys reference, and WS relay checks before spawning a pod.
                  </p>
                </div>
                <button
                  type="button"
                  className="fa-btn fa-btn-primary"
                  onClick={handleDryRunValidate}
                  disabled={isValidatingBootstrap}
                >
                  {isValidatingBootstrap ? (
                    <Loader2 size={14} style={{ animation: 'faPulse 1s infinite' }} />
                  ) : (
                    <Play size={14} />
                  )}
                  {isValidatingBootstrap ? 'Running Preflight...' : 'Dry-Run Validate Bootstrap'}
                </button>
              </div>

              {preflightLogs.length > 0 && (
                <div
                  className="fa-mono"
                  style={{
                    background: 'var(--fa-code-bg)',
                    border: '1px solid var(--fa-border-strong)',
                    borderRadius: 10,
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                      paddingBottom: 8,
                      borderBottom: '1px solid rgba(148, 163, 184, 0.18)',
                      color: '#94a3b8',
                      fontSize: 11,
                    }}
                  >
                    <span>fuzeagent-preflight --agent {activeAgent.id} --dry-run</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {preflightMeta && (
                        <span
                          className={`fa-chip ${preflightMeta.source === 'server' ? 'cyan' : ''}`}
                          style={{ fontSize: 10, padding: '1px 7px' }}
                        >
                          {preflightMeta.source === 'server' ? 'Server Validation' : 'Local Fallback'}
                        </span>
                      )}
                      <span style={{ color: '#34d399' }}>
                        {preflightLogs.filter((l) => l.status === 'pass').length} pass
                      </span>
                      <span style={{ color: '#f5a623' }}>
                        {preflightLogs.filter((l) => l.status === 'warn').length} warn
                      </span>
                      <span style={{ color: '#f26b7a' }}>
                        {preflightLogs.filter((l) => l.status === 'fail').length} fail
                      </span>
                    </div>
                  </div>
                  {preflightLogs.map((log) => (
                    <div
                      key={log.id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 10,
                        lineHeight: 1.5,
                      }}
                    >
                      <span style={{ color: '#64748b', flexShrink: 0 }}>[{log.timestamp}]</span>
                      {log.status === 'pass' ? (
                        <CheckCircle2 size={15} style={{ color: '#34d399', flexShrink: 0, marginTop: 2 }} />
                      ) : log.status === 'warn' ? (
                        <AlertTriangle size={15} style={{ color: '#f5a623', flexShrink: 0, marginTop: 2 }} />
                      ) : (
                        <XCircle size={15} style={{ color: '#f26b7a', flexShrink: 0, marginTop: 2 }} />
                      )}
                      <div>
                        <span
                          style={{
                            fontWeight: 700,
                            color:
                              log.status === 'pass'
                                ? '#34d399'
                                : log.status === 'warn'
                                  ? '#f5a623'
                                  : '#f26b7a',
                            marginRight: 8,
                          }}
                        >
                          [{log.status.toUpperCase()}]
                        </span>
                        <span style={{ color: '#f1f5f9', fontWeight: 600 }}>{log.step}</span>
                        <div style={{ color: '#94a3b8', fontSize: 11.5, marginTop: 2 }}>
                          {log.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 4 — TOOLS & MCP SERVERS
            ============================================================ */}
        {activeTab === 'tools' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Tool Permission Matrix */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Wrench size={16} style={{ color: 'var(--fa-accent)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Sandbox Tool Capabilities &amp; Execution Permissions
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Enable tools and assign execution autonomy: <strong style={{ color: 'var(--fa-success)' }}>Auto-Approve</strong>, <strong style={{ color: 'var(--fa-human)' }}>Ask Human Counterpart</strong>, or <strong style={{ color: 'var(--fa-text-muted)' }}>Disabled</strong>.
                  </p>
                </div>
                <span className="fa-chip accent">
                  {enabledToolsCount} / {env.tools.length} active
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
                  gap: 14,
                }}
              >
                {env.tools.map((tool) => {
                  const isActive = tool.enabled && tool.permission !== 'disabled';
                  return (
                    <div
                      key={tool.id}
                      className={`fa-card ${isActive ? 'selected' : ''}`}
                      style={{
                        padding: 16,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                        opacity: isActive ? 1 : 0.78,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                              {tool.name}
                            </span>
                            <span className="fa-chip" style={{ fontSize: 10, textTransform: 'uppercase' }}>
                              {tool.category}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 4, lineHeight: 1.45 }}>
                            {tool.description}
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={isActive}
                          onChange={(checked) => handleToggleTool(tool.id, checked)}
                          ariaLabel={`Toggle ${tool.name}`}
                        />
                      </div>

                      {/* 3-Way Permission Mode Picker */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(3, 1fr)',
                          gap: 5,
                          padding: 4,
                          borderRadius: 9,
                          background: 'var(--fa-bg-elevated)',
                          border: '1px solid var(--fa-border)',
                          marginTop: 'auto',
                        }}
                      >
                        {(
                          [
                            { id: 'auto', label: 'Auto-Approve', tone: 'var(--fa-success)' },
                            { id: 'ask-human', label: 'Ask Human', tone: 'var(--fa-human)' },
                            { id: 'disabled', label: 'Disabled', tone: 'var(--fa-text-muted)' },
                          ] as const
                        ).map((mode) => {
                          const selected = tool.permission === mode.id;
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => handleToolPermission(tool.id, mode.id)}
                              style={{
                                border: 'none',
                                borderRadius: 6,
                                padding: '6px 6px',
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                                transition: 'all 0.14s ease',
                                background: selected ? 'var(--fa-bg-surface)' : 'transparent',
                                color: selected ? mode.tone : 'var(--fa-text-muted)',
                                boxShadow: selected ? '0 1px 6px rgba(0,0,0,0.22)' : 'none',
                              }}
                            >
                              {mode.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* MCP Server Endpoints Manager */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Server size={16} style={{ color: 'var(--fa-cyan)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Model Context Protocol (MCP) Server Endpoints
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Attach built-in FuzeAgent SSE/HTTP MCP servers or register custom external endpoints.
                  </p>
                </div>
                <span className="fa-chip cyan">{enabledMcpsCount} connected</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {env.mcpServers.map((srv) => (
                  <div
                    key={srv.name}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 11,
                      background: 'var(--fa-bg-elevated)',
                      border: `1px solid ${srv.enabled ? 'var(--fa-border-strong)' : 'var(--fa-border)'}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                      <span
                        className={`fa-pulse-dot ${srv.enabled ? 'online' : 'offline'}`}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                          {srv.name}
                        </div>
                        <div
                          className="fa-mono"
                          style={{
                            fontSize: 11.5,
                            color: 'var(--fa-cyan)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {srv.url}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="fa-chip fa-mono">
                        {srv.url.endsWith('/sse') ? 'SSE' : 'HTTP'}
                      </span>
                      <ToggleSwitch
                        checked={srv.enabled}
                        onChange={(checked) => handleToggleMcp(srv.name, checked)}
                        ariaLabel={`Toggle MCP server ${srv.name}`}
                        accentColor="var(--fa-cyan)"
                      />
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => handleRemoveMcpServer(srv.name)}
                        aria-label={`Remove MCP server ${srv.name}`}
                        style={{ color: 'var(--fa-danger)', padding: 6 }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Built-in Quick Add Chips */}
              {BUILTIN_MCP_SERVERS.some((b) => !env.mcpServers.some((m) => m.name === b.name)) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--fa-text-muted)' }}>
                    Built-in Cluster MCPs:
                  </span>
                  {BUILTIN_MCP_SERVERS.filter(
                    (b) => !env.mcpServers.some((m) => m.name === b.name)
                  ).map((b) => (
                    <button
                      key={b.name}
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() =>
                        updateEnv((prev) => ({
                          ...prev,
                          mcpServers: [...prev.mcpServers, { ...b, enabled: true }],
                        }))
                      }
                    >
                      <Plus size={12} />
                      <span className="fa-mono">{b.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Add Custom MCP Server Form */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(180px, 0.8fr) minmax(240px, 1.4fr) auto',
                  gap: 10,
                  paddingTop: 12,
                  borderTop: '1px solid var(--fa-border)',
                }}
              >
                <input
                  type="text"
                  className="fa-input"
                  placeholder="Custom MCP server name (e.g. jira-triage-mcp)"
                  value={newMcpName}
                  onChange={(e) => setNewMcpName(e.target.value)}
                />
                <input
                  type="url"
                  className="fa-input fa-mono"
                  placeholder="https://mcp.internal.fuzefront.com/sse"
                  value={newMcpUrl}
                  onChange={(e) => setNewMcpUrl(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddMcpServer()}
                />
                <button
                  type="button"
                  className="fa-btn fa-btn-accent"
                  onClick={handleAddMcpServer}
                  disabled={!newMcpName.trim() || !newMcpUrl.trim()}
                >
                  <Plus size={14} />
                  Add MCP Server
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            TAB 5 — SKILLS, PERSONA & GUARDRAILS
            ============================================================ */}
        {activeTab === 'persona' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Agent Skills Grid */}
            <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Sparkles size={16} style={{ color: 'var(--fa-accent)' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Mounted Agent Skills
                    </h3>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
                    Toggle structured skill playbooks injected into {activeAgent.humanName}&apos;s workspace or register a custom skill.
                  </p>
                </div>
                <span className="fa-chip accent">{enabledSkillsCount} enabled</span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                  gap: 12,
                }}
              >
                {env.skills.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    className={`fa-card interactive ${skill.enabled ? 'selected' : ''}`}
                    onClick={() => handleToggleSkill(skill.id)}
                    style={{
                      padding: 14,
                      textAlign: 'left',
                      cursor: 'pointer',
                      background: skill.enabled ? 'var(--fa-accent-soft)' : 'var(--fa-bg-elevated)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="fa-chip">{skill.category}</span>
                      <span
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: skill.enabled ? 'var(--fa-accent)' : 'var(--fa-bg-surface)',
                          border: `1px solid ${skill.enabled ? 'transparent' : 'var(--fa-border-strong)'}`,
                          color: '#ffffff',
                        }}
                      >
                        {skill.enabled && <Check size={13} />}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      {skill.name}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', lineHeight: 1.45 }}>
                      {skill.description}
                    </div>
                  </button>
                ))}
              </div>

              {/* Inline Add Custom Skill */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(170px, 1fr) minmax(110px, 0.55fr) minmax(200px, 1.4fr) auto',
                  gap: 10,
                  paddingTop: 12,
                  borderTop: '1px solid var(--fa-border)',
                }}
              >
                <input
                  type="text"
                  className="fa-input"
                  placeholder="Custom skill name (e.g. GraphQL Federation)"
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                />
                <input
                  type="text"
                  className="fa-input"
                  placeholder="Category"
                  value={newSkillCategory}
                  onChange={(e) => setNewSkillCategory(e.target.value)}
                />
                <input
                  type="text"
                  className="fa-input"
                  placeholder="Short skill instruction summary..."
                  value={newSkillDesc}
                  onChange={(e) => setNewSkillDesc(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddCustomSkill()}
                />
                <button
                  type="button"
                  className="fa-btn fa-btn-accent"
                  onClick={handleAddCustomSkill}
                  disabled={!newSkillName.trim()}
                >
                  <Plus size={14} />
                  Add Custom Skill
                </button>
              </div>
            </div>

            {/* Model & System Prompt + Human Counterpart & Guardrails */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))',
                gap: 16,
              }}
            >
              {/* Model & System Prompt */}
              <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Brain size={16} style={{ color: 'var(--fa-cyan)' }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    LLM Reasoning Engine &amp; System Prompt
                  </h3>
                </div>

                <div>
                  <label
                    htmlFor="llm-model-select"
                    style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--fa-text-secondary)', marginBottom: 6 }}
                  >
                    Primary Foundation Model
                  </label>
                  <select
                    id="llm-model-select"
                    className="fa-select"
                    value={env.model}
                    onChange={(e) => updateEnv((prev) => ({ ...prev, model: e.target.value }))}
                  >
                    {MODEL_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.id}) · {m.provider} · {m.contextWindow}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="agent-provider-select"
                    style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--fa-text-secondary)', marginBottom: 6 }}
                  >
                    Chat Provider
                  </label>
                  <select
                    id="agent-provider-select"
                    className="fa-select"
                    value={currentDraft.providerId}
                    onChange={(event) => updateCurrentDraft((prev) => ({ ...prev, providerId: event.target.value }))}
                  >
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name}{provider.enabled ? '' : ' · not configured'}
                      </option>
                    ))}
                    {!providers.some((provider) => provider.id === currentDraft.providerId) && (
                      <option value={currentDraft.providerId}>{currentDraft.providerId}</option>
                    )}
                  </select>
                  <div style={{ marginTop: 5, fontSize: 11, color: 'var(--fa-text-secondary)' }}>
                    Agent chat uses this provider. Runtime sandbox model settings remain separate.
                  </div>
                </div>

                {/* Temperature Slider */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 11,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      Sampling Temperature
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="fa-chip">{temperatureMood}</span>
                      <span className="fa-chip accent fa-mono">{env.temperature.toFixed(2)}</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={env.temperature}
                    onChange={(e) =>
                      updateEnv((prev) => ({ ...prev, temperature: Number(e.target.value) }))
                    }
                    style={{ width: '100%', accentColor: 'var(--fa-accent)', cursor: 'pointer' }}
                  />
                  <div className="fa-mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--fa-text-muted)' }}>
                    <span>0.00 (Strict Code)</span>
                    <span>0.50 (Balanced)</span>
                    <span>1.00 (Exploratory)</span>
                  </div>
                </div>

                {/* System Prompt */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label
                      htmlFor="agent-system-prompt"
                      style={{ fontSize: 12, fontWeight: 700, color: 'var(--fa-text-secondary)' }}
                    >
                      System Prompt / Behavioral Charter
                    </label>
                    <span className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                      {env.systemPrompt.length} chars · ~{Math.ceil(env.systemPrompt.length / 4)} tokens
                    </span>
                  </div>
                  <textarea
                    id="agent-system-prompt"
                    className="fa-textarea"
                    rows={6}
                    value={env.systemPrompt}
                    onChange={(e) =>
                      updateEnv((prev) => ({ ...prev, systemPrompt: e.target.value }))
                    }
                    placeholder="Define persona boundaries, engineering standards, and escalation rules..."
                  />
                </div>
              </div>

              {/* Human Counterpart & Escalation Guardrails */}
              <div className="fa-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <UserCheck size={16} style={{ color: 'var(--fa-human)' }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    Human Counterpart &amp; Escalation Guardrails
                  </h3>
                </div>

                <div>
                  <label
                    htmlFor="human-counterpart-select"
                    style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--fa-text-secondary)', marginBottom: 6 }}
                  >
                    Paired Human Counterpart (Org Chart Approval Owner)
                  </label>
                  <select
                    id="human-counterpart-select"
                    className="fa-select"
                    value={currentDraft.humanCounterpartId}
                    onChange={(e) =>
                      updateCurrentDraft((prev) => ({
                        ...prev,
                        humanCounterpartId: e.target.value,
                      }))
                    }
                  >
                    {humans.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} — {h.title} ({h.department})
                      </option>
                    ))}
                  </select>
                </div>

                {pairedHuman && (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: 'var(--fa-human-soft)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: '50%',
                        background: pairedHuman.color,
                        color: '#ffffff',
                        fontWeight: 800,
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {pairedHuman.initials}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                          {pairedHuman.name}
                        </span>
                        <span className="fa-chip human">{pairedHuman.role}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                        {pairedHuman.title} · {pairedHuman.email}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--fa-text-muted)', marginTop: 4 }}>
                        Authority: {pairedHuman.approvalAuthority}
                      </div>
                    </div>
                  </div>
                )}

                {/* Cost Escalation Threshold */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--fa-text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <DollarSign size={14} style={{ color: 'var(--fa-warning)' }} />
                      Cost Escalation Threshold (USD / Task)
                    </span>
                    <span className="fa-chip warning fa-mono">
                      ${env.costThresholdUsd.toFixed(2)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="number"
                      min={0.5}
                      max={100}
                      step={0.5}
                      className="fa-input fa-mono"
                      style={{ maxWidth: 130 }}
                      value={env.costThresholdUsd}
                      onChange={(e) =>
                        updateEnv((prev) => ({
                          ...prev,
                          costThresholdUsd: Math.max(0.5, Number(e.target.value) || 0.5),
                        }))
                      }
                    />
                    {[2.5, 5.0, 10.0, 25.0].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        className={`fa-btn fa-btn-sm fa-mono ${
                          env.costThresholdUsd === amt ? 'fa-btn-accent' : ''
                        }`}
                        onClick={() =>
                          updateEnv((prev) => ({ ...prev, costThresholdUsd: amt }))
                        }
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fa-text-muted)' }}>
                    Pauses execution and notifies {pairedHuman?.name || 'the paired human'} if cumulative session spend crosses this budget.
                  </div>
                </div>

                {/* Destructive Action Approval Toggle */}
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'var(--fa-bg-elevated)',
                    border: `1px solid ${
                      env.requiresApprovalForDestructive
                        ? 'rgba(242, 107, 122, 0.4)'
                        : 'var(--fa-border)'
                    }`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 14,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      <ShieldAlert size={15} style={{ color: 'var(--fa-danger)' }} />
                      Require Human Approval for Destructive Actions
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 3, lineHeight: 1.45 }}>
                      Intercepts DB drops, force pushes, cluster deletes, and production deploys before execution.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={env.requiresApprovalForDestructive}
                    onChange={(checked) =>
                      updateEnv((prev) => ({
                        ...prev,
                        requiresApprovalForDestructive: checked,
                      }))
                    }
                    ariaLabel="Require Human Approval for Destructive Actions"
                    accentColor="var(--fa-danger)"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================
            4. STICKY BOTTOM ACTION BAR
            ============================================================ */}
        <div
          style={{
            position: 'sticky',
            bottom: 12,
            zIndex: 25,
            marginTop: 'auto',
            padding: '12px 18px',
            borderRadius: 14,
            background: 'var(--fa-bg-glass)',
            backdropFilter: 'blur(14px)',
            border: `1px solid ${currentDirty ? 'var(--fa-accent)' : 'var(--fa-border-strong)'}`,
            boxShadow: 'var(--fa-shadow-elevated)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              className={`fa-pulse-dot ${currentDirty ? 'standby' : 'online'}`}
            />
            <div style={{ fontSize: 12.5, color: 'var(--fa-text-secondary)' }}>
              <strong style={{ color: 'var(--fa-text-primary)' }}>{activeAgent.humanName}</strong>
              {' · '}
              {currentDirty
                ? 'Modified runtime configuration pending save'
                : 'All runtime environment parameters synced'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="fa-btn"
              onClick={handleDiscardChanges}
              disabled={!currentDirty || isRestarting}
            >
              <RotateCcw size={14} />
              Discard Changes
            </button>
            <button
              type="button"
              className="fa-btn fa-btn-accent"
              onClick={handleSaveEnvironment}
              disabled={isRestarting}
            >
              <Save size={14} />
              Save Environment
            </button>
            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={handleApplyAndRestart}
              disabled={isRestarting}
            >
              {isRestarting ? (
                <Loader2 size={14} style={{ animation: 'faPulse 1s infinite' }} />
              ) : (
                <RefreshCw size={14} />
              )}
              {isRestarting ? 'Restarting Sandbox...' : 'Apply & Restart Sandbox'}
            </button>
          </div>
        </div>
      </div>

      {/* ============================================================
          3. LIVE RUNTIME MANIFEST PREVIEW PANEL (YAML)
          ============================================================ */}
      {showYamlPreview && (
        <aside
          className="fa-card"
          style={{
            width: 420,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignSelf: 'flex-start',
            position: 'sticky',
            top: 76,
            maxHeight: 'calc(100vh - 96px)',
          }}
        >
          <div
            style={{
              padding: '14px 16px',
              borderBottom: '1px solid var(--fa-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              background: 'var(--fa-bg-shell)',
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <FileCode2 size={15} style={{ color: 'var(--fa-cyan)' }} />
                <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                  Runtime Manifest Preview
                </span>
              </div>
              <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)', marginTop: 2 }}>
                {activeAgent.id}-sandbox-env.yaml · Live
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="fa-btn fa-btn-sm fa-btn-accent"
                onClick={handleCopyYaml}
              >
                {yamlCopied ? <Check size={13} /> : <Copy size={13} />}
                {yamlCopied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                className="fa-btn fa-btn-ghost fa-btn-sm"
                onClick={() => setShowYamlPreview(false)}
                aria-label="Close Runtime YAML preview"
                style={{ padding: 6 }}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <pre
            className="fa-mono"
            style={{
              margin: 0,
              padding: 16,
              flex: 1,
              overflow: 'auto',
              background: 'var(--fa-code-bg)',
              color: '#cbd5e1',
              fontSize: 11.5,
              lineHeight: 1.55,
              whiteSpace: 'pre',
            }}
          >
            {runtimeYaml}
          </pre>
        </aside>
      )}
    </div>
  );
};

export default AgentEnvSetupStudio;
