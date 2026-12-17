import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_HUMAN_COUNTERPARTS,
  DEFAULT_SQUADS,
  DEFAULT_STUDIO_AGENTS,
  DEFAULT_SKILLS_CATALOG,
  DEFAULT_TOOLS_CATALOG,
} from '../studioTypes';
import type {
  AgentEnvConfiguration,
  HumanCounterpart,
  StudioAgent,
  StudioSquad,
} from '../studioTypes';
import { DEFAULT_AGENT_TEMPLATES } from '../../services/templateRegistry';
import type { AgentBlueprintTemplate } from '../../services/templateRegistry';
import { studioApi } from '../../services/studioApi';
import type {
  CreateStudioTaskPayload,
  EnvValidationCheck,
  EnvValidationResult,
  StudioTaskRecord,
} from '../../services/studioApi';
import type { ToastTone } from '../components/ToastBanner';

export interface StudioToastState {
  message: string;
  tone: ToastTone;
  title?: string;
}

export interface AgentEnvMetaPatch {
  humanCounterpartId?: string;
  imageTag?: string;
  model?: string;
}

export interface UseStudioStateResult {
  organizationId: string;
  squads: StudioSquad[];
  humans: HumanCounterpart[];
  agents: StudioAgent[];
  blueprints: AgentBlueprintTemplate[];
  tasks: StudioTaskRecord[];
  storageMode: string;
  loading: boolean;
  syncing: boolean;
  backendConnected: boolean;
  toast: StudioToastState | null;
  showToast: (message: string, tone?: ToastTone, title?: string) => void;
  dismissToast: () => void;
  refresh: () => Promise<void>;
  addHuman: (
    human: Partial<HumanCounterpart> & { name: string }
  ) => Promise<HumanCounterpart>;
  removeHuman: (humanId: string) => Promise<void>;
  deployAgent: (
    agent: Partial<StudioAgent> & { humanName: string }
  ) => Promise<StudioAgent>;
  saveAgentEnv: (
    agentId: string,
    envConfig: AgentEnvConfiguration,
    meta?: AgentEnvMetaPatch
  ) => Promise<StudioAgent | null>;
  validateAgentEnv: (
    agentId: string,
    envConfig: AgentEnvConfiguration
  ) => Promise<EnvValidationResult>;
  applyAgentSandbox: (
    agentId: string,
    envConfig: AgentEnvConfiguration
  ) => Promise<Record<string, unknown>>;
  addBlueprint: (
    blueprint: Partial<AgentBlueprintTemplate> & { name: string }
  ) => Promise<AgentBlueprintTemplate>;
  removeBlueprint: (blueprintId: string) => Promise<void>;
  dispatchTask: (payload: CreateStudioTaskPayload) => Promise<StudioTaskRecord>;
  updateTaskStatus: (
    taskId: string,
    status: StudioTaskRecord['status'],
    progress?: number,
    logLine?: string
  ) => Promise<StudioTaskRecord | null>;
}

function buildInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || '')
      .join('') || 'HU'
  );
}

function buildFallbackEnvConfig(
  agentId: string,
  humanName: string,
  model = 'claude-sonnet-4-20250514',
  imageTag = 'ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest'
): AgentEnvConfiguration {
  return {
    imageTemplateId: 'python-dev',
    imageUri: imageTag,
    model,
    temperature: 0.2,
    cpuLimit: '2.0',
    memoryLimit: '4Gi',
    timeoutSeconds: 1800,
    networkIsolation: 'fuzefront-internal',
    autoShutdownOnIdle: true,
    setupScript: `#!/bin/bash\nset -e\necho "[init] Bootstrapping ${humanName} (${agentId}) sandbox..."\nexec /usr/local/bin/session-relay --agent ${agentId} "$@"`,
    dockerfileOverlay: `FROM ${imageTag}\nUSER agent`,
    envVars: { LOG_LEVEL: 'INFO' },
    secretBindings: [
      {
        keyName: 'ANTHROPIC_API_KEY',
        secretRef: 'fk_sec_anthropic_prod',
        description: 'Zero-exposure Anthropic LLM token via FuzeKeys',
      },
    ],
    memory: {
      orgBrainEnabled: true,
      crossFunctionalBrainId: 'brain_cross_backend',
      teamBrainId: 'brain_team_platform',
      agentPersonaBrainId: `brain_agent_${agentId}`,
      ephemeralSessionEnabled: true,
      rrfTokenBudget: 4000,
      graphRag2HopEnabled: true,
      autoPromoteChatMemory: true,
    },
    tools: DEFAULT_TOOLS_CATALOG.map((tool) => ({ ...tool })),
    skills: DEFAULT_SKILLS_CATALOG.map((skill) => ({ ...skill })),
    mcpServers: [],
    systemPrompt: `You are ${humanName}, an autonomous FuzeAgent specialist.`,
    costThresholdUsd: 5.0,
    requiresApprovalForDestructive: true,
  };
}

function runLocalEnvValidation(envConfig: AgentEnvConfiguration): EnvValidationResult {
  const checks: EnvValidationCheck[] = [];

  if (envConfig.imageUri && envConfig.imageUri.includes('/')) {
    checks.push({
      id: 'image-uri',
      label: 'Container Image Reference',
      status: 'pass',
      detail: `Resolved image URI ${envConfig.imageUri}`,
    });
  } else {
    checks.push({
      id: 'image-uri',
      label: 'Container Image Reference',
      status: 'fail',
      detail: 'Image URI must include a registry/repository path.',
    });
  }

  const secretRefsValid = envConfig.secretBindings.every(
    (binding) => Boolean(binding.keyName?.trim()) && Boolean(binding.secretRef?.trim())
  );
  checks.push({
    id: 'fuzekeys-secrets',
    label: 'FuzeKeys Zero-Exposure Bindings',
    status: secretRefsValid ? 'pass' : 'fail',
    detail: secretRefsValid
      ? `${envConfig.secretBindings.length} secret bindings use opaque FuzeKeys refs.`
      : 'Every secret binding must specify both keyName and secretRef.',
  });

  if (envConfig.timeoutSeconds >= 60 && envConfig.timeoutSeconds <= 7200) {
    checks.push({
      id: 'sandbox-timeout',
      label: 'Sandbox TTL & Limits',
      status: 'pass',
      detail: `Timeout ${envConfig.timeoutSeconds}s (${envConfig.cpuLimit} vCPU / ${envConfig.memoryLimit})`,
    });
  } else {
    checks.push({
      id: 'sandbox-timeout',
      label: 'Sandbox TTL & Limits',
      status: 'warn',
      detail: 'Recommended sandbox timeout is between 60s and 7200s.',
    });
  }

  const enabledTools = envConfig.tools.filter((tool) => tool.enabled).length;
  checks.push({
    id: 'tools-catalog',
    label: 'Agent Tool Permissions',
    status: enabledTools > 0 ? 'pass' : 'warn',
    detail: `${enabledTools} runtime tools enabled.`,
  });

  const passed = checks.filter((c) => c.status === 'pass').length;
  const warnings = checks.filter((c) => c.status === 'warn').length;
  const errors = checks.filter((c) => c.status === 'fail').length;

  return {
    valid: errors === 0,
    passed,
    warnings,
    errors,
    checks,
  };
}

export function useStudioState(organizationId = 'org_default'): UseStudioStateResult {
  const [squads, setSquads] = useState<StudioSquad[]>(DEFAULT_SQUADS);
  const [humans, setHumans] = useState<HumanCounterpart[]>(DEFAULT_HUMAN_COUNTERPARTS);
  const [agents, setAgents] = useState<StudioAgent[]>(DEFAULT_STUDIO_AGENTS);
  const [blueprints, setBlueprints] = useState<AgentBlueprintTemplate[]>(
    DEFAULT_AGENT_TEMPLATES
  );
  const [tasks, setTasks] = useState<StudioTaskRecord[]>([]);
  const [storageMode, setStorageMode] = useState<string>('local-fallback');
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  const [toast, setToast] = useState<StudioToastState | null>(null);

  const agentsRef = useRef<StudioAgent[]>(agents);
  agentsRef.current = agents;
  const tasksRef = useRef<StudioTaskRecord[]>(tasks);
  tasksRef.current = tasks;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback(
    (message: string, tone: ToastTone = 'info', title?: string) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      setToast({ message, tone, title });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 4500);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const hydrate = useCallback(
    async (isInitial: boolean) => {
      if (isInitial) {
        setLoading(true);
      } else {
        setSyncing(true);
      }
      try {
        const data = await studioApi.bootstrap(organizationId);
        if (Array.isArray(data.squads) && data.squads.length > 0) {
          setSquads(data.squads);
        }
        if (Array.isArray(data.humans) && data.humans.length > 0) {
          setHumans(data.humans);
        }
        if (Array.isArray(data.agents) && data.agents.length > 0) {
          setAgents(data.agents);
        }
        if (Array.isArray(data.blueprints) && data.blueprints.length > 0) {
          setBlueprints(data.blueprints);
        }
        if (Array.isArray(data.tasks)) {
          setTasks(data.tasks);
        }
        setStorageMode(data.storage_mode || 'postgres');
        setBackendConnected(true);
      } catch {
        setBackendConnected(false);
        setStorageMode('local-fallback');
      } finally {
        if (isInitial) {
          setLoading(false);
        } else {
          setSyncing(false);
        }
      }
    },
    [organizationId]
  );

  useEffect(() => {
    void hydrate(true);
  }, [hydrate]);

  const refresh = useCallback(async () => {
    await hydrate(false);
  }, [hydrate]);

  const addHuman = useCallback(
    async (
      input: Partial<HumanCounterpart> & { name: string }
    ): Promise<HumanCounterpart> => {
      const slug = input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const localRecord: HumanCounterpart = {
        id: input.id ?? `human-${slug || Date.now()}`,
        name: input.name,
        title: input.title ?? 'Engineering Lead',
        department: input.department ?? 'Platform Engineering',
        email: input.email ?? `${slug || 'member'}@fuzeone.io`,
        initials: input.initials ?? buildInitials(input.name),
        color: input.color ?? '#3B82F6',
        role: input.role ?? 'lead',
        overseesSquadIds: input.overseesSquadIds ?? [],
        pairedAgentIds: input.pairedAgentIds ?? [],
        approvalAuthority: input.approvalAuthority ?? 'PR Merge & Task Review',
        status: input.status ?? 'online',
      };

      setSyncing(true);
      try {
        const persisted = await studioApi.createHuman(localRecord);
        const finalRecord = persisted?.id ? persisted : localRecord;
        setHumans((prev) => [...prev.filter((h) => h.id !== finalRecord.id), finalRecord]);
        setBackendConnected(true);
        showToast(`${finalRecord.name} added to human counterparts.`, 'success');
        return finalRecord;
      } catch {
        setHumans((prev) => [...prev.filter((h) => h.id !== localRecord.id), localRecord]);
        showToast(
          `${localRecord.name} saved locally (orchestrator offline).`,
          'warning'
        );
        return localRecord;
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const removeHuman = useCallback(
    async (humanId: string): Promise<void> => {
      setSyncing(true);
      setHumans((prev) => prev.filter((h) => h.id !== humanId));
      try {
        await studioApi.deleteHuman(humanId);
        setBackendConnected(true);
        showToast('Human counterpart removed.', 'info');
      } catch {
        showToast('Human counterpart removed locally (orchestrator offline).', 'warning');
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const deployAgent = useCallback(
    async (
      input: Partial<StudioAgent> & { humanName: string }
    ): Promise<StudioAgent> => {
      const slug = input.humanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const id = input.id ?? `agent-${slug || Date.now()}-${Date.now().toString(36).slice(-4)}`;
      const model = input.model ?? 'claude-sonnet-4-20250514';
      const imageTag =
        input.imageTag ?? 'ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest';
      const squadId = input.squadId ?? squads[0]?.id ?? 'squad-platform';
      const matchedSquad = squads.find((s) => s.id === squadId);

      const localAgent: StudioAgent = {
        id,
        humanName: input.humanName,
        roleTitle: input.roleTitle ?? 'Autonomous AI Engineer',
        technicalRole: input.technicalRole ?? 'Full-Stack & Sandbox Execution',
        squadId,
        squadName: input.squadName ?? matchedSquad?.name ?? 'Platform Backend Squad',
        functionalDomain: input.functionalDomain ?? 'backend',
        status: input.status ?? 'active',
        currentTask: input.currentTask ?? 'Initialized and ready for dispatch',
        humanCounterpartId:
          input.humanCounterpartId ?? humans[0]?.id ?? 'human-vp-eng',
        colorTheme: input.colorTheme ?? '#6366F1',
        paletteIndex: input.paletteIndex ?? agents.length % 5,
        bio:
          input.bio ??
          `Autonomous ${input.roleTitle ?? 'AI Engineer'} deployed via FuzeAgent Studio 3.0.`,
        templateId: input.templateId ?? 'tmpl-fullstack-dev',
        imageTag,
        model,
        mountedBrainIds: input.mountedBrainIds ?? [
          'brain_org_global',
          `brain_agent_${id}`,
        ],
        tools: input.tools ?? ['bash_sandbox', 'git_ops', 'pytest_runner'],
        skills: input.skills ?? ['fastapi-microservices'],
        metrics: input.metrics ?? {
          activeTasks: 0,
          completedTasks: 0,
          tokensToday: '0',
          sandboxCpu: '0.2 / 2.0 vCPU',
          sandboxMem: '512Mi / 4Gi',
          ttlRemainingMin: 30,
        },
        envConfig:
          input.envConfig ?? buildFallbackEnvConfig(id, input.humanName, model, imageTag),
      };

      setSyncing(true);
      try {
        const persisted = await studioApi.createAgent(localAgent);
        const finalAgent = persisted?.id ? persisted : localAgent;
        setAgents((prev) => [...prev.filter((a) => a.id !== finalAgent.id), finalAgent]);
        setBackendConnected(true);
        showToast(`Deployed ${finalAgent.humanName} (${finalAgent.roleTitle}).`, 'success');
        return finalAgent;
      } catch {
        setAgents((prev) => [...prev.filter((a) => a.id !== localAgent.id), localAgent]);
        showToast(
          `Deployed ${localAgent.humanName} locally (orchestrator offline).`,
          'warning'
        );
        return localAgent;
      } finally {
        setSyncing(false);
      }
    },
    [agents.length, humans, showToast, squads]
  );

  const saveAgentEnv = useCallback(
    async (
      agentId: string,
      envConfig: AgentEnvConfiguration,
      meta?: AgentEnvMetaPatch
    ): Promise<StudioAgent | null> => {
      const existing = agentsRef.current.find((agent) => agent.id === agentId);
      let updatedLocal: StudioAgent | null = existing
        ? {
            ...existing,
            envConfig,
            humanCounterpartId: meta?.humanCounterpartId ?? existing.humanCounterpartId,
            imageTag: meta?.imageTag ?? envConfig.imageUri ?? existing.imageTag,
            model: meta?.model ?? envConfig.model ?? existing.model,
            tools: envConfig.tools.filter((t) => t.enabled).map((t) => t.id),
            skills: envConfig.skills.filter((s) => s.enabled).map((s) => s.id),
          }
        : null;

      if (updatedLocal) {
        const nextAgent = updatedLocal;
        setAgents((prev) =>
          prev.map((agent) => (agent.id === agentId ? nextAgent : agent))
        );
      }

      setSyncing(true);
      try {
        const res = await studioApi.saveAgentEnv(agentId, {
          envConfig,
          humanCounterpartId: meta?.humanCounterpartId,
          imageTag: meta?.imageTag ?? envConfig.imageUri,
          model: meta?.model ?? envConfig.model,
          organization_id: organizationId,
        });
        if (res.agent) {
          setAgents((prev) =>
            prev.map((agent) => (agent.id === agentId ? res.agent! : agent))
          );
          updatedLocal = res.agent;
        }
        setBackendConnected(true);
        showToast('Agent environment & runtime configuration saved.', 'success');
        return updatedLocal;
      } catch {
        showToast('Environment saved locally (orchestrator offline).', 'warning');
        return updatedLocal;
      } finally {
        setSyncing(false);
      }
    },
    [organizationId, showToast]
  );

  const validateAgentEnv = useCallback(
    async (
      agentId: string,
      envConfig: AgentEnvConfiguration
    ): Promise<EnvValidationResult> => {
      setSyncing(true);
      try {
        const result = await studioApi.validateAgentEnv(agentId, envConfig);
        setBackendConnected(true);
        showToast(
          result.valid
            ? `Environment passed ${result.passed} validation checks.`
            : `Validation reported ${result.errors} error(s) and ${result.warnings} warning(s).`,
          result.valid ? 'success' : 'error'
        );
        return result;
      } catch {
        const fallback = runLocalEnvValidation(envConfig);
        showToast(
          fallback.valid
            ? `Validated locally: ${fallback.passed} checks passed.`
            : `Local validation found ${fallback.errors} error(s).`,
          fallback.valid ? 'info' : 'error'
        );
        return fallback;
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const applyAgentSandbox = useCallback(
    async (
      agentId: string,
      envConfig: AgentEnvConfiguration
    ): Promise<Record<string, unknown>> => {
      setSyncing(true);
      try {
        const result = await studioApi.applyAgentSandbox(agentId, envConfig);
        setBackendConnected(true);
        showToast(`Sandbox rollout triggered for ${agentId}.`, 'success');
        return result;
      } catch {
        const fallback = {
          status: 'applied-local',
          agentId,
          imageUri: envConfig.imageUri,
          appliedAt: new Date().toISOString(),
        };
        showToast(`Sandbox config staged locally for ${agentId}.`, 'warning');
        return fallback;
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const addBlueprint = useCallback(
    async (
      input: Partial<AgentBlueprintTemplate> & { name: string }
    ): Promise<AgentBlueprintTemplate> => {
      const slug = input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const localBlueprint: AgentBlueprintTemplate = {
        id: input.id ?? `bp-${slug || Date.now()}`,
        name: input.name,
        role: input.role ?? 'Specialist Agent',
        category: input.category ?? 'development',
        description:
          input.description ?? 'Reusable FuzeAgent blueprint with mounted brains & tools.',
        imageTemplateId: input.imageTemplateId ?? 'python-dev',
        imageTemplateName: input.imageTemplateName ?? 'Python Developer Runtime',
        networkPolicy: input.networkPolicy ?? 'fuzefront-internal',
        connectors: input.connectors ?? [],
        brains: input.brains ?? [],
        defaultGoal: input.defaultGoal ?? 'Execute assigned engineering workflows reliably.',
        defaultBackstory:
          input.defaultBackstory ?? 'Experienced specialist operating inside isolated sandboxes.',
        systemPrompt:
          input.systemPrompt ?? `You are ${input.name}, operating in FuzeAgent Studio 3.0.`,
        tools: input.tools ?? ['bash_sandbox', 'git_ops'],
        skills: input.skills ?? ['Python 3.12'],
        defaultModel: input.defaultModel ?? 'claude-sonnet-4-20250514',
        defaultTemperature: input.defaultTemperature ?? 0.2,
        created_at: input.created_at ?? new Date().toISOString(),
      };

      setSyncing(true);
      try {
        const persisted = await studioApi.createBlueprint(localBlueprint);
        const finalBp = persisted?.id ? persisted : localBlueprint;
        setBlueprints((prev) => [finalBp, ...prev.filter((bp) => bp.id !== finalBp.id)]);
        setBackendConnected(true);
        showToast(`Blueprint "${finalBp.name}" saved.`, 'success');
        return finalBp;
      } catch {
        setBlueprints((prev) => [
          localBlueprint,
          ...prev.filter((bp) => bp.id !== localBlueprint.id),
        ]);
        showToast(
          `Blueprint "${localBlueprint.name}" saved locally (orchestrator offline).`,
          'warning'
        );
        return localBlueprint;
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const removeBlueprint = useCallback(
    async (blueprintId: string): Promise<void> => {
      setSyncing(true);
      setBlueprints((prev) => prev.filter((bp) => bp.id !== blueprintId));
      try {
        await studioApi.deleteBlueprint(blueprintId);
        setBackendConnected(true);
        showToast('Blueprint removed.', 'info');
      } catch {
        showToast('Blueprint removed locally (orchestrator offline).', 'warning');
      } finally {
        setSyncing(false);
      }
    },
    [showToast]
  );

  const dispatchTask = useCallback(
    async (payload: CreateStudioTaskPayload): Promise<StudioTaskRecord> => {
      const now = new Date().toISOString();
      const localTask: StudioTaskRecord = {
        id: `task-${Date.now().toString(36)}`,
        title: payload.title,
        description: payload.description,
        priority: payload.priority ?? 'HIGH',
        executionMode: payload.executionMode ?? 'Parallel Fan-Out',
        memoryScope: payload.memoryScope ?? 'Tier 1-4 Full Hierarchy',
        assignedPods: payload.assignedPods ?? [],
        assignedAgentId: payload.assignedAgentId,
        assignedAgentName: payload.assignedAgentName,
        status: 'running',
        progress: 10,
        branch: payload.branch ?? 'feat/agent-dispatch',
        logs: [`[${now}] Dispatched task "${payload.title}"`],
        createdAt: now,
        updatedAt: now,
      };

      setSyncing(true);
      try {
        const persisted = await studioApi.createTask({
          ...payload,
          organization_id: payload.organization_id ?? organizationId,
        });
        const finalTask = persisted?.id ? persisted : localTask;
        setTasks((prev) => [finalTask, ...prev.filter((t) => t.id !== finalTask.id)]);
        setBackendConnected(true);
        showToast(`Dispatched task "${finalTask.title}".`, 'success');
        return finalTask;
      } catch {
        setTasks((prev) => [localTask, ...prev]);
        showToast(
          `Task "${localTask.title}" queued locally (orchestrator offline).`,
          'warning'
        );
        return localTask;
      } finally {
        setSyncing(false);
      }
    },
    [organizationId, showToast]
  );

  const updateTaskStatus = useCallback(
    async (
      taskId: string,
      status: StudioTaskRecord['status'],
      progress?: number,
      logLine?: string
    ): Promise<StudioTaskRecord | null> => {
      const now = new Date().toISOString();
      const existing = tasksRef.current.find((task) => task.id === taskId);
      let updatedLocal: StudioTaskRecord | null = existing
        ? {
            ...existing,
            status,
            progress:
              typeof progress === 'number'
                ? progress
                : status === 'completed'
                  ? 100
                  : existing.progress,
            logs: logLine ? [...existing.logs, `[${now}] ${logLine}`] : existing.logs,
            updatedAt: now,
          }
        : null;

      if (updatedLocal) {
        const nextTask = updatedLocal;
        setTasks((prev) =>
          prev.map((task) => (task.id === taskId ? nextTask : task))
        );
      }

      setSyncing(true);
      try {
        const persisted = await studioApi.updateTask(taskId, {
          status,
          ...(typeof progress === 'number' ? { progress } : {}),
          ...(updatedLocal ? { logs: updatedLocal.logs } : {}),
        });
        if (persisted?.id) {
          setTasks((prev) => prev.map((t) => (t.id === taskId ? persisted : t)));
          updatedLocal = persisted;
        }
        setBackendConnected(true);
        return updatedLocal;
      } catch {
        return updatedLocal;
      } finally {
        setSyncing(false);
      }
    },
    []
  );

  return {
    organizationId,
    squads,
    humans,
    agents,
    blueprints,
    tasks,
    storageMode,
    loading,
    syncing,
    backendConnected,
    toast,
    showToast,
    dismissToast,
    refresh,
    addHuman,
    removeHuman,
    deployAgent,
    saveAgentEnv,
    validateAgentEnv,
    applyAgentSandbox,
    addBlueprint,
    removeBlueprint,
    dispatchTask,
    updateTaskStatus,
  };
}
