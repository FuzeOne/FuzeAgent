import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Unlink,
  XCircle,
} from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type {
  ClaudeConnectionTestResponse,
  CodingRunRecord,
  GitHubDeviceStartResponse,
  GitHubRepoSummary,
  IntegrationProviderStatus,
  IntegrationsStatusResponse,
  RetryCodingRunPayload,
} from '../services/studioApi';
import type { StudioAgent, StudioProject } from './studioTypes';
import {
  AgentAvatar,
  EmptyState,
  KpiCard,
  SlideOverDrawer,
  StatusBadge,
  StudioModal,
  ToastBanner,
} from './components';
import type { StudioStatusValue, ToastTone } from './components';
import { CodingRunRetryModal, PrStatusAndDiffPanel } from './coding';
import './studio.css';

export interface IntegrationsAndCodingStudioProps {
  agents: StudioAgent[];
  organizationId?: string;
  prefillProject?: StudioProject | null;
}

type GitHubAuthTab = 'oauth' | 'device' | 'pat';
type ClaudeAuthTab = 'oauth_token' | 'api_key';
type ExecutionTarget = 'k8s-sandbox' | 'orchestrator-worker';

interface ToastState {
  tone: ToastTone;
  title?: string;
  message: string;
}

const DEFAULT_REPO = 'FuzeOne/FuzeAgent';
const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-4-20250514';

const CLAUDE_MODEL_OPTIONS: Array<{ id: string; label: string; hint: string }> = [
  {
    id: 'claude-sonnet-4-20250514',
    label: 'Claude Sonnet 4 (claude-sonnet-4-20250514)',
    hint: 'Recommended · Balanced speed & precision',
  },
  {
    id: 'claude-opus-4-20250514',
    label: 'Claude Opus 4 (claude-opus-4-20250514)',
    hint: 'Deep architecture & complex multi-file features',
  },
  {
    id: 'claude-haiku-4-5-20251001',
    label: 'Claude Haiku 4.5 (claude-haiku-4-5-20251001)',
    hint: 'Fast iteration & targeted fixes',
  },
];

const PIPELINE_STAGES: Array<{ id: string; label: string }> = [
  { id: 'queued', label: 'Queued' },
  { id: 'cloning', label: 'Cloning' },
  { id: 'coding', label: 'Claude SDK Coding' },
  { id: 'testing', label: 'Testing' },
  { id: 'pushing', label: 'Pushing' },
  { id: 'pr_opened', label: 'PR Opened' },
];

const ACTIVE_RUN_STATUSES = new Set<string>([
  'queued',
  'cloning',
  'coding',
  'testing',
  'pushing',
]);

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const maybeResp = (err as { response?: { data?: Record<string, unknown> } }).response;
    const data = maybeResp?.data;
    if (data) {
      const detail = data.detail ?? data.message ?? data.error;
      if (typeof detail === 'string' && detail.trim()) {
        return detail;
      }
    }
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg;
    }
  }
  return fallback;
}

function getGitHubMeta(provider?: IntegrationProviderStatus): {
  login: string;
  scopes: string[];
} {
  const meta = provider?.metadata ?? {};
  const rawLogin = meta.login ?? meta.username ?? meta.user ?? '';
  const login = typeof rawLogin === 'string' ? rawLogin.replace(/^@/, '') : '';
  const rawScopes = meta.scopes ?? meta.scope;
  let scopes: string[] = [];
  if (Array.isArray(rawScopes)) {
    scopes = rawScopes.map((item) => String(item).trim()).filter(Boolean);
  } else if (typeof rawScopes === 'string') {
    scopes = rawScopes
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return { login, scopes };
}

function getClaudeMeta(provider?: IntegrationProviderStatus): {
  model: string;
  authLabel: string;
} {
  const meta = provider?.metadata ?? {};
  const model =
    typeof meta.model === 'string' && meta.model.trim()
      ? meta.model.trim()
      : DEFAULT_CLAUDE_MODEL;
  const mode = (provider?.auth_mode ?? '').toLowerCase();
  const authLabel =
    mode === 'oauth_token' || mode === 'oauth'
      ? 'Claude OAuth'
      : mode === 'api_key'
        ? 'Anthropic API Key'
        : provider?.connected
          ? 'Connected'
          : 'Not Connected';
  return { model, authLabel };
}

function formatSourceLabel(source?: string): string {
  if (source === 'vault') return 'FuzeKeys Vault';
  if (source === 'cluster_env') return 'Cluster Env';
  return 'Not Configured';
}

function mapRunStatusToBadge(status: string): {
  badgeStatus: StudioStatusValue;
  label: string;
  pulse: boolean;
} {
  switch (status) {
    case 'queued':
      return { badgeStatus: 'standby', label: 'Queued', pulse: true };
    case 'cloning':
      return { badgeStatus: 'running', label: 'Cloning', pulse: true };
    case 'coding':
      return { badgeStatus: 'executing', label: 'Claude SDK Coding', pulse: true };
    case 'testing':
      return { badgeStatus: 'building', label: 'Testing', pulse: true };
    case 'pushing':
      return { badgeStatus: 'running', label: 'Pushing', pulse: true };
    case 'pr_opened':
      return { badgeStatus: 'completed', label: 'PR Opened', pulse: false };
    case 'failed':
      return { badgeStatus: 'failed', label: 'Failed', pulse: false };
    case 'cancelled':
      return { badgeStatus: 'offline', label: 'Cancelled', pulse: false };
    default:
      return { badgeStatus: 'running', label: status, pulse: false };
  }
}

function getStageIndex(status: string): number {
  const idx = PIPELINE_STAGES.findIndex((stage) => stage.id === status);
  return idx;
}

function formatTimestamp(iso?: string): string {
  if (!iso) return 'Just now';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shortenImageTag(imageTag?: string): string {
  if (!imageTag) return 'claude-runner-python-dev';
  const parts = imageTag.split('/');
  const last = parts[parts.length - 1] || imageTag;
  return last.replace(/:latest$/, '');
}

export const IntegrationsAndCodingStudio: React.FC<IntegrationsAndCodingStudioProps> = ({
  agents,
  organizationId = 'org_default',
  prefillProject = null,
}) => {
  const [status, setStatus] = useState<IntegrationsStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(true);
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState<boolean>(false);
  const [repoFilter, setRepoFilter] = useState<string>('');
  const [runs, setRuns] = useState<CodingRunRecord[]>([]);
  const [isLoadingRuns, setIsLoadingRuns] = useState<boolean>(true);
  const [toast, setToast] = useState<ToastState | null>(null);

  // GitHub setup state
  const [githubTab, setGithubTab] = useState<GitHubAuthTab>('oauth');
  const [isStartingOAuth, setIsStartingOAuth] = useState<boolean>(false);
  const [deviceClientId, setDeviceClientId] = useState<string>('');
  const [deviceSession, setDeviceSession] = useState<GitHubDeviceStartResponse | null>(null);
  const [isStartingDevice, setIsStartingDevice] = useState<boolean>(false);
  const [isPollingDevice, setIsPollingDevice] = useState<boolean>(false);
  const [autoPollDevice, setAutoPollDevice] = useState<boolean>(false);
  const [copiedDeviceCode, setCopiedDeviceCode] = useState<boolean>(false);
  const [githubPatInput, setGithubPatInput] = useState<string>('');
  const [isConnectingGitHub, setIsConnectingGitHub] = useState<boolean>(false);
  const [isDisconnectingGitHub, setIsDisconnectingGitHub] = useState<boolean>(false);

  // Claude setup state
  const [claudeTab, setClaudeTab] = useState<ClaudeAuthTab>('oauth_token');
  const [claudeOAuthInput, setClaudeOAuthInput] = useState<string>('');
  const [claudeApiKeyInput, setClaudeApiKeyInput] = useState<string>('');
  const [claudeSetupModel, setClaudeSetupModel] = useState<string>(DEFAULT_CLAUDE_MODEL);
  const [claudeUserEmail, setClaudeUserEmail] = useState<string>(
    prefillProject?.ownerEmail || ''
  );
  const [storeInFuzeKeys, setStoreInFuzeKeys] = useState<boolean>(true);
  const [isConnectingClaude, setIsConnectingClaude] = useState<boolean>(false);
  const [isTestingClaude, setIsTestingClaude] = useState<boolean>(false);
  const [claudeTestResult, setClaudeTestResult] = useState<ClaudeConnectionTestResponse | null>(
    null
  );
  const [isDisconnectingClaude, setIsDisconnectingClaude] = useState<boolean>(false);

  // Autonomous PR launcher form state
  const [targetRepo, setTargetRepo] = useState<string>(prefillProject?.repo || DEFAULT_REPO);
  const [baseBranch, setBaseBranch] = useState<string>(prefillProject?.defaultBranch || 'main');
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    prefillProject?.defaultAgentId || agents[0]?.id || 'python-dev'
  );
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>('k8s-sandbox');
  const [runModel, setRunModel] = useState<string>(
    prefillProject?.claudeModel || DEFAULT_CLAUDE_MODEL
  );
  const [prTitle, setPrTitle] = useState<string>('');
  const [testCommand, setTestCommand] = useState<string>('');
  const [featurePrompt, setFeaturePrompt] = useState<string>('');
  const [isLaunchingRun, setIsLaunchingRun] = useState<boolean>(false);

  // Drawer & modal state
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<'logs' | 'pr'>('logs');
  const [isRefreshingInspectedRun, setIsRefreshingInspectedRun] = useState<boolean>(false);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [retryTargetRun, setRetryTargetRun] = useState<CodingRunRecord | null>(null);
  const [isRetryingRun, setIsRetryingRun] = useState<boolean>(false);
  const [showGuideModal, setShowGuideModal] = useState<boolean>(false);

  const launcherRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((next: ToastState) => {
    setToast(next);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Keep selectedAgentId aligned if agents prop updates
  useEffect(() => {
    if (
      agents.length > 0 &&
      !agents.some((agent) => agent.id === selectedAgentId) &&
      !(prefillProject?.defaultAgentId && selectedAgentId === prefillProject.defaultAgentId)
    ) {
      setSelectedAgentId(agents[0].id);
    }
  }, [agents, prefillProject?.defaultAgentId, selectedAgentId]);

  // Pre-populate launcher & FuzeKeys identity when jumped from ProjectsWorkspace
  useEffect(() => {
    if (!prefillProject) return;
    if (prefillProject.repo) setTargetRepo(prefillProject.repo);
    if (prefillProject.defaultBranch) setBaseBranch(prefillProject.defaultBranch);
    if (prefillProject.defaultAgentId) setSelectedAgentId(prefillProject.defaultAgentId);
    if (prefillProject.claudeModel) setRunModel(prefillProject.claudeModel);
    if (prefillProject.ownerEmail) setClaudeUserEmail(prefillProject.ownerEmail);
  }, [prefillProject]);

  const loadRepos = useCallback(
    async (query?: string) => {
      setIsLoadingRepos(true);
      try {
        const list = await studioApi.listGitHubRepos(organizationId, query);
        setRepos(list);
      } catch {
        setRepos([]);
      } finally {
        setIsLoadingRepos(false);
      }
    },
    [organizationId]
  );

  const refreshIntegrations = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const nextStatus = await studioApi.getIntegrationsStatus(organizationId);
      setStatus(nextStatus);
      const defaultClientId = nextStatus.oauth_config?.github_client_id;
      if (defaultClientId) {
        setDeviceClientId((prev) => prev || defaultClientId);
      }
      const claudeModelMeta = nextStatus.claude?.metadata?.model;
      if (typeof claudeModelMeta === 'string' && claudeModelMeta.trim()) {
        setClaudeSetupModel(claudeModelMeta.trim());
        setRunModel(claudeModelMeta.trim());
      }
      if (nextStatus.github?.connected) {
        await loadRepos();
      } else {
        setRepos([]);
      }
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Unable to load integrations status',
        message: extractErrorMessage(err, 'Orchestrator integrations endpoint did not respond.'),
      });
    } finally {
      setIsLoadingStatus(false);
    }
  }, [loadRepos, organizationId, showToast]);

  const refreshRuns = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoadingRuns(true);
      try {
        const list = await studioApi.listCodingRuns(organizationId);
        setRuns(list);
      } catch (err) {
        if (!silent) {
          showToast({
            tone: 'warning',
            title: 'Could not load coding runs',
            message: extractErrorMessage(err, 'Check orchestrator connectivity.'),
          });
        }
      } finally {
        if (!silent) setIsLoadingRuns(false);
      }
    },
    [organizationId, showToast]
  );

  // Initial hydration
  useEffect(() => {
    void refreshIntegrations();
    void refreshRuns(false);
  }, [refreshIntegrations, refreshRuns]);

  // Listen for GitHub OAuth popup completion postMessage
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin && event.origin !== window.location.origin) return;
      const payload = event.data as
        | string
        | { type?: string; success?: boolean; error?: string; login?: string }
        | null
        | undefined;
      const isMatch =
        payload === 'fuzeagent:github-oauth-complete' ||
        (payload !== null &&
          typeof payload === 'object' &&
          payload.type === 'fuzeagent:github-oauth-complete');
      if (!isMatch) return;

      if (payload !== null && typeof payload === 'object' && payload.error) {
        showToast({
          tone: 'error',
          title: 'GitHub OAuth failed',
          message: payload.error,
        });
        return;
      }

      const loginSuffix =
        payload !== null && typeof payload === 'object' && payload.login
          ? ` as @${payload.login}`
          : '';
      showToast({
        tone: 'success',
        title: 'GitHub connected via OAuth',
        message: `Repository credentials stored securely${loginSuffix}.`,
      });
      void refreshIntegrations();
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [refreshIntegrations, showToast]);

  // Derived states
  const githubConnected = Boolean(status?.github?.connected);
  const claudeConnected = Boolean(status?.claude?.connected);
  const openrouterConnected = Boolean(status?.openrouter?.connected);
  const githubMeta = useMemo(() => getGitHubMeta(status?.github), [status?.github]);
  const claudeMeta = useMemo(() => getClaudeMeta(status?.claude), [status?.claude]);
  const hasActiveRuns = useMemo(
    () => runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status)),
    [runs]
  );
  const openedPrCount = useMemo(
    () => runs.filter((run) => run.status === 'pr_opened').length,
    [runs]
  );
  const activeRunsCount = useMemo(
    () => runs.filter((run) => ACTIVE_RUN_STATUSES.has(run.status)).length,
    [runs]
  );

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === selectedAgentId) ?? agents[0],
    [agents, selectedAgentId]
  );

  const agentById = useMemo(() => {
    const map = new Map<string, StudioAgent>();
    for (const agent of agents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [agents]);

  const inspectedRun = useMemo(
    () => (inspectedRunId ? runs.find((run) => run.id === inspectedRunId) ?? null : null),
    [inspectedRunId, runs]
  );

  const filteredRepos = useMemo(() => {
    const q = repoFilter.trim().toLowerCase();
    const sorted = [...repos].sort((a, b) => {
      if (a.full_name.toLowerCase() === DEFAULT_REPO.toLowerCase()) return -1;
      if (b.full_name.toLowerCase() === DEFAULT_REPO.toLowerCase()) return 1;
      return a.full_name.localeCompare(b.full_name);
    });
    if (!q) return sorted;
    return sorted.filter(
      (repo) =>
        repo.full_name.toLowerCase().includes(q) || repo.default_branch.toLowerCase().includes(q)
    );
  }, [repos, repoFilter]);

  // Auto-poll coding runs every 3s while any run is active
  useEffect(() => {
    if (!hasActiveRuns) return;
    const intervalId = window.setInterval(() => {
      void refreshRuns(true);
    }, 3000);
    return () => window.clearInterval(intervalId);
  }, [hasActiveRuns, refreshRuns]);

  // Poll GitHub Device Flow
  const handlePollDeviceFlow = useCallback(
    async (silentPending = false) => {
      if (!deviceSession?.device_code) return;
      setIsPollingDevice(true);
      try {
        const res = await studioApi.pollGitHubDeviceFlow(
          deviceSession.device_code,
          deviceClientId.trim() || undefined,
          organizationId
        );
        if (res.connected || res.status === 'authorized' || res.status === 'connected') {
          setAutoPollDevice(false);
          setDeviceSession(null);
          showToast({
            tone: 'success',
            title: 'GitHub Device Flow authorized',
            message: 'Your GitHub token has been saved securely in the vault.',
          });
          await refreshIntegrations();
        } else if (res.status === 'expired' || res.status === 'error') {
          setAutoPollDevice(false);
          showToast({
            tone: 'error',
            title: 'Device authorization expired',
            message: res.detail || 'Start a new device login code to try again.',
          });
        } else if (!silentPending) {
          showToast({
            tone: 'info',
            title: 'Waiting for GitHub approval',
            message: res.detail || 'Complete verification in the GitHub browser tab, then retry.',
          });
        }
      } catch (err) {
        setAutoPollDevice(false);
        showToast({
          tone: 'error',
          title: 'Device poll failed',
          message: extractErrorMessage(err, 'Unable to verify GitHub device code.'),
        });
      } finally {
        setIsPollingDevice(false);
      }
    },
    [deviceClientId, deviceSession, organizationId, refreshIntegrations, showToast]
  );

  useEffect(() => {
    if (!autoPollDevice || !deviceSession?.device_code) return;
    const intervalMs = Math.max(3, deviceSession.interval ?? 5) * 1000;
    const timer = window.setInterval(() => {
      void handlePollDeviceFlow(true);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoPollDevice, deviceSession, handlePollDeviceFlow]);

  // Handlers — GitHub
  const handleStartGitHubOAuth = async () => {
    setIsStartingOAuth(true);
    try {
      const res = await studioApi.startGitHubOAuth(organizationId);
      const authUrl = res.authorize_url || res.url;
      if (!authUrl) {
        showToast({
          tone: 'warning',
          title: 'GitHub OAuth not configured on cluster',
          message:
            res.detail ||
            'Use Device Flow or Personal Access Token, or configure GITHUB_OAUTH_CLIENT_ID.',
        });
        return;
      }
      const popup = window.open(
        authUrl,
        'fuzeagent-github-oauth',
        'width=640,height=760,noopener=no'
      );
      if (!popup) {
        showToast({
          tone: 'warning',
          title: 'Popup blocked by browser',
          message: 'Allow popups for this site to finish GitHub OAuth sign-in.',
        });
      } else {
        showToast({
          tone: 'info',
          title: 'GitHub OAuth popup opened',
          message: 'Approve access in the GitHub window — Studio will refresh automatically.',
        });
      }
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Failed to launch GitHub OAuth',
        message: extractErrorMessage(err, 'Check orchestrator OAuth configuration.'),
      });
    } finally {
      setIsStartingOAuth(false);
    }
  };

  const handleStartGitHubDeviceFlow = async () => {
    setIsStartingDevice(true);
    setAutoPollDevice(false);
    try {
      const res = await studioApi.startGitHubDeviceFlow(
        deviceClientId.trim() || undefined,
        organizationId
      );
      setDeviceSession(res);
      showToast({
        tone: 'info',
        title: 'GitHub device code generated',
        message: `Enter code ${res.user_code} at GitHub to authorize FuzeAgent.`,
      });
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Could not start GitHub Device Flow',
        message: extractErrorMessage(err, 'Verify your GitHub OAuth App Client ID.'),
      });
    } finally {
      setIsStartingDevice(false);
    }
  };

  const handleCopyDeviceCode = async () => {
    if (!deviceSession?.user_code) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(deviceSession.user_code);
      }
      setCopiedDeviceCode(true);
      window.setTimeout(() => setCopiedDeviceCode(false), 1800);
    } catch {
      showToast({
        tone: 'info',
        title: 'Copy code manually',
        message: deviceSession.user_code,
      });
    }
  };

  const handleConnectGitHubPat = async (event: React.FormEvent) => {
    event.preventDefault();
    const token = githubPatInput.trim();
    if (!token) {
      showToast({
        tone: 'warning',
        title: 'Token required',
        message: 'Paste a GitHub Personal Access Token (ghp_... or github_pat_...).',
      });
      return;
    }
    setIsConnectingGitHub(true);
    try {
      await studioApi.connectGitHubToken(token, organizationId, 'pat');
      setGithubPatInput('');
      showToast({
        tone: 'success',
        title: 'GitHub PAT verified & encrypted',
        message: 'Fetching accessible repositories...',
      });
      await refreshIntegrations();
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'GitHub token verification failed',
        message: extractErrorMessage(err, 'Ensure the token has repo and pull request access.'),
      });
    } finally {
      setIsConnectingGitHub(false);
    }
  };

  const handleDisconnectProvider = async (provider: 'github' | 'claude') => {
    if (provider === 'github') setIsDisconnectingGitHub(true);
    else setIsDisconnectingClaude(true);
    try {
      await studioApi.disconnectIntegration(provider, organizationId);
      if (provider === 'claude') {
        setClaudeTestResult(null);
      } else {
        setDeviceSession(null);
        setAutoPollDevice(false);
      }
      showToast({
        tone: 'info',
        title: `${provider === 'github' ? 'GitHub' : 'Claude'} disconnected`,
        message: 'Stored credential removed from vault.',
      });
      await refreshIntegrations();
    } catch (err) {
      showToast({
        tone: 'error',
        title: `Failed to disconnect ${provider}`,
        message: extractErrorMessage(err, 'Try again in a moment.'),
      });
    } finally {
      if (provider === 'github') setIsDisconnectingGitHub(false);
      else setIsDisconnectingClaude(false);
    }
  };

  // Handlers — Claude
  const handleConnectClaude = async (event: React.FormEvent) => {
    event.preventDefault();
    const rawToken =
      claudeTab === 'oauth_token' ? claudeOAuthInput.trim() : claudeApiKeyInput.trim();
    if (!rawToken) {
      showToast({
        tone: 'warning',
        title: claudeTab === 'oauth_token' ? 'Claude OAuth token required' : 'API key required',
        message:
          claudeTab === 'oauth_token'
            ? 'Run `claude setup-token` and paste the sk-ant-oat01-... token.'
            : 'Paste your Anthropic API key (sk-ant-api03-...).',
      });
      return;
    }

    setIsConnectingClaude(true);
    setClaudeTestResult(null);
    try {
      const userEmailClean = claudeUserEmail.trim();
      await studioApi.connectClaudeCredential({
        token: rawToken,
        auth_mode: claudeTab,
        model: claudeSetupModel,
        organization_id: organizationId,
        verify: true,
        ...(userEmailClean
          ? { user_email: userEmailClean, store_in_fuzekeys: storeInFuzeKeys }
          : !storeInFuzeKeys
            ? { store_in_fuzekeys: false }
            : {}),
      });
      if (claudeTab === 'oauth_token') {
        setClaudeOAuthInput('');
      } else {
        setClaudeApiKeyInput('');
      }
      setRunModel(claudeSetupModel);
      showToast({
        tone: 'success',
        title:
          claudeTab === 'oauth_token'
            ? 'Claude OAuth token saved'
            : 'Anthropic API key verified & saved',
        message: `Active model set to ${claudeSetupModel}.`,
      });
      await refreshIntegrations();
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Failed to save Claude credential',
        message: extractErrorMessage(err, 'Verify your token format and network access.'),
      });
    } finally {
      setIsConnectingClaude(false);
    }
  };

  const handleTestClaudeConnection = async () => {
    setIsTestingClaude(true);
    try {
      const res = await studioApi.testClaudeConnection(organizationId);
      setClaudeTestResult(res);
      const passed = res.ok !== false && res.connected !== false && res.status !== 'error';
      showToast({
        tone: passed ? 'success' : 'error',
        title: passed ? 'Claude SDK live ping succeeded' : 'Claude SDK ping failed',
        message: passed
          ? `${res.model || claudeMeta.model} responded${res.latency_ms ? ` in ${res.latency_ms}ms` : ''}.`
          : res.error || res.detail || 'Claude SDK could not authenticate.',
      });
    } catch (err) {
      const msg = extractErrorMessage(err, 'Unable to reach Claude SDK test endpoint.');
      setClaudeTestResult({ ok: false, error: msg });
      showToast({
        tone: 'error',
        title: 'Claude SDK connection test failed',
        message: msg,
      });
    } finally {
      setIsTestingClaude(false);
    }
  };

  // Handlers — Autonomous Coding Run
  const handleLaunchCodingRun = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!githubConnected || !claudeConnected) {
      const missing: string[] = [];
      if (!githubConnected) missing.push('GitHub repository access');
      if (!claudeConnected) missing.push('Claude SDK credentials');
      showToast({
        tone: 'warning',
        title: 'Complete integrations before launching',
        message: `Connect ${missing.join(' and ')} above to run autonomous feature PRs.`,
      });
      return;
    }

    const repoClean = targetRepo.trim();
    const titleClean = prTitle.trim();
    const promptClean = featurePrompt.trim();

    if (!repoClean || !titleClean || !promptClean) {
      showToast({
        tone: 'warning',
        title: 'Missing run fields',
        message: 'Provide a repository (owner/repo), PR title, and feature specification.',
      });
      return;
    }

    setIsLaunchingRun(true);
    try {
      const createdRun = await studioApi.launchCodingRun({
        repo: repoClean,
        base_branch: baseBranch.trim() || 'main',
        title: titleClean,
        prompt: promptClean,
        agent_id: selectedAgent?.id || selectedAgentId,
        model: runModel,
        execution_target: executionTarget,
        ...(testCommand.trim() ? { test_command: testCommand.trim() } : {}),
        ...(prefillProject?.id ? { project_id: prefillProject.id } : {}),
        ...(prefillProject?.ownerEmail || claudeUserEmail.trim()
          ? { user_email: prefillProject?.ownerEmail || claudeUserEmail.trim() }
          : {}),
        ...(prefillProject?.fuzekeysSecretRef
          ? { fuzekeys_secret_ref: prefillProject.fuzekeysSecretRef }
          : {}),
        organization_id: organizationId,
      });
      setRuns((prev) => [createdRun, ...prev.filter((r) => r.id !== createdRun.id)]);
      setPrTitle('');
      setFeaturePrompt('');
      showToast({
        tone: 'success',
        title: 'Autonomous coding run launched',
        message: `${createdRun.repo} → ${createdRun.feature_branch} (${
          createdRun.execution_target === 'k8s-sandbox'
            ? 'K8s Sandbox Pod'
            : 'Orchestrator Claude SDK Worker'
        })`,
      });
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Failed to launch autonomous coding run',
        message: extractErrorMessage(err, 'Check sandbox quota and integration tokens.'),
      });
    } finally {
      setIsLaunchingRun(false);
    }
  };

  const handleRetryCodingRun = async (runId: string, overrides: RetryCodingRunPayload) => {
    setIsRetryingRun(true);
    try {
      const retriedRun = await studioApi.retryCodingRun(runId, overrides);
      setRuns((prev) => [retriedRun, ...prev.filter((r) => r.id !== retriedRun.id)]);
      setRetryTargetRun(null);
      setInspectedRunId(retriedRun.id);
      setDrawerTab('logs');
      showToast({
        tone: 'success',
        title: 'Retry coding run launched',
        message: `${retriedRun.repo} → ${retriedRun.feature_branch || retriedRun.id}`,
      });
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Failed to retry coding run',
        message: extractErrorMessage(err, 'Check integration credentials and retry.'),
      });
    } finally {
      setIsRetryingRun(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setCancellingRunId(runId);
    try {
      const updated = await studioApi.cancelCodingRun(runId, organizationId);
      setRuns((prev) => prev.map((run) => (run.id === runId ? updated : run)));
      showToast({
        tone: 'info',
        title: 'Run cancelled',
        message: `Run ${runId} cancellation requested.`,
      });
    } catch (err) {
      showToast({
        tone: 'error',
        title: 'Unable to cancel run',
        message: extractErrorMessage(err, 'The run may have already finished.'),
      });
    } finally {
      setCancellingRunId(null);
    }
  };

  const handleRefreshInspectedRun = async () => {
    if (!inspectedRun) return;
    setIsRefreshingInspectedRun(true);
    try {
      const latest = await studioApi.getCodingRun(inspectedRun.id, organizationId);
      setRuns((prev) => prev.map((run) => (run.id === latest.id ? latest : run)));
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not refresh run logs',
        message: extractErrorMessage(err, 'Try again shortly.'),
      });
    } finally {
      setIsRefreshingInspectedRun(false);
    }
  };

  const handleSelectRepo = (repo: GitHubRepoSummary) => {
    setTargetRepo(repo.full_name);
    if (repo.default_branch) {
      setBaseBranch(repo.default_branch);
    }
    showToast({
      tone: 'info',
      title: `Selected ${repo.full_name}`,
      message: `Target branch set to ${repo.default_branch || 'main'}.`,
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Studio Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1
              style={{
                margin: 0,
                fontSize: 22,
                fontWeight: 800,
                color: 'var(--fa-text-primary)',
                letterSpacing: '-0.02em',
              }}
            >
              Integrations &amp; Autonomous PR Studio
            </h1>
            <span className="fa-chip accent">
              <Sparkles size={11} />
              <span>Claude SDK + GitHub</span>
            </span>
          </div>
          <p
            style={{
              margin: '6px 0 0',
              fontSize: 13,
              color: 'var(--fa-text-secondary)',
              lineHeight: 1.5,
            }}
          >
            Connect GitHub (OAuth, Device Flow, or PAT) and Claude (OAuth Token or API Key), then
            dispatch autonomous feature branches &amp; Pull Requests inside Kubernetes sandbox pods
            or the Orchestrator worker.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="fa-btn fa-btn-ghost"
            onClick={() => setShowGuideModal(true)}
          >
            <BookOpen size={14} />
            <span>Setup Guide</span>
          </button>
          <button
            type="button"
            className="fa-btn"
            onClick={() => {
              void refreshIntegrations();
              void refreshRuns(false);
            }}
            disabled={isLoadingStatus}
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 1. Top KPI Strip */}
      <div className="fa-kpi-grid">
        <KpiCard
          label="GitHub Access"
          value={
            githubConnected
              ? githubMeta.login
                ? `Connected · @${githubMeta.login}`
                : 'Connected'
              : 'Not Connected'
          }
          subtitle={
            githubConnected
              ? `${formatSourceLabel(status?.github?.source)} · ${status?.github?.auth_mode || 'token'}`
              : 'Connect via OAuth, Device Flow, or PAT'
          }
          icon={<GitBranch size={16} />}
          accentColor={githubConnected ? 'var(--fa-success)' : 'var(--fa-warning)'}
          chip={
            <StatusBadge
              status={githubConnected ? 'active' : 'offline'}
              label={githubConnected ? 'Connected' : 'Pending'}
              size="sm"
            />
          }
        />

        <KpiCard
          label="Claude SDK Auth"
          value={claudeConnected ? claudeMeta.authLabel : 'Not Connected'}
          subtitle={
            claudeConnected
              ? `${claudeMeta.model} · ${formatSourceLabel(status?.claude?.source)}`
              : 'CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY'
          }
          icon={<KeyRound size={16} />}
          accentColor={claudeConnected ? 'var(--fa-accent)' : 'var(--fa-warning)'}
          chip={
            <StatusBadge
              status={claudeConnected ? 'active' : 'offline'}
              label={claudeConnected ? 'Ready' : 'Pending'}
              size="sm"
            />
          }
        />

        <KpiCard
          label="Accessible Repos"
          value={repos.length}
          subtitle={
            repos.some((r) => r.full_name.toLowerCase() === DEFAULT_REPO.toLowerCase())
              ? `${DEFAULT_REPO} ready for autonomous PRs`
              : githubConnected
                ? 'Select a repository below or type owner/repo'
                : 'Connect GitHub to browse repositories'
          }
          icon={<FolderGit2 size={16} />}
          accentColor="var(--fa-cyan)"
        />

        <KpiCard
          label="Autonomous PRs Opened"
          value={openedPrCount}
          subtitle={`${activeRunsCount} active · ${runs.length} total coding runs`}
          icon={<GitPullRequest size={16} />}
          accentColor="var(--fa-success)"
          chip={
            activeRunsCount > 0 ? (
              <StatusBadge status="executing" label={`${activeRunsCount} Live`} size="sm" />
            ) : undefined
          }
        />
      </div>

      {/* 2. Two-Column Integrations Setup Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))',
          gap: 18,
          alignItems: 'start',
        }}
      >
        {/* Left Card — GitHub Repository Access (OAuth + PAT) */}
        <section
          className="fa-card fa-card-seam"
          aria-label="GitHub Repository Access"
          style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--fa-cyan)',
                  flexShrink: 0,
                }}
              >
                <GitBranch size={18} />
              </span>
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: 15.5,
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  GitHub Repository Access
                </h2>
                <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                  OAuth 2.0 Web Flow, Device Flow, or Encrypted Personal Access Token
                </div>
              </div>
            </div>
            <StatusBadge
              status={githubConnected ? 'active' : 'offline'}
              label={githubConnected ? 'Connected' : 'Not Connected'}
              size="sm"
            />
          </div>

          {/* Connected GitHub Summary */}
          {githubConnected && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 10,
                background: 'var(--fa-success-soft)',
                border: '1px solid rgba(52, 211, 153, 0.3)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <ShieldCheck size={16} style={{ color: 'var(--fa-success)' }} />
                  <strong style={{ fontSize: 13, color: 'var(--fa-text-primary)' }}>
                    {githubMeta.login ? `@${githubMeta.login}` : 'GitHub Account Connected'}
                  </strong>
                  {status?.github?.masked_token && (
                    <span className="fa-chip fa-mono">{status.github.masked_token}</span>
                  )}
                  <span className="fa-chip success">{formatSourceLabel(status?.github?.source)}</span>
                </div>
                <button
                  type="button"
                  className="fa-btn fa-btn-ghost fa-btn-sm"
                  onClick={() => void handleDisconnectProvider('github')}
                  disabled={isDisconnectingGitHub}
                  style={{ color: 'var(--fa-danger)' }}
                >
                  <Unlink size={13} />
                  <span>{isDisconnectingGitHub ? 'Disconnecting...' : 'Disconnect'}</span>
                </button>
              </div>
              {githubMeta.scopes.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11, color: 'var(--fa-text-secondary)' }}>Scopes:</span>
                  {githubMeta.scopes.map((scope) => (
                    <span key={scope} className="fa-chip fa-mono">
                      {scope}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* GitHub Auth Mode Tabs */}
          <div className="fa-tabs" role="tablist" aria-label="GitHub authentication methods">
            <button
              type="button"
              role="tab"
              aria-selected={githubTab === 'oauth'}
              className={`fa-tab ${githubTab === 'oauth' ? 'active' : ''}`}
              onClick={() => setGithubTab('oauth')}
            >
              <Globe size={13} />
              <span>GitHub OAuth</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={githubTab === 'device'}
              className={`fa-tab ${githubTab === 'device' ? 'active' : ''}`}
              onClick={() => setGithubTab('device')}
            >
              <Terminal size={13} />
              <span>Device Flow</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={githubTab === 'pat'}
              className={`fa-tab ${githubTab === 'pat' ? 'active' : ''}`}
              onClick={() => setGithubTab('pat')}
            >
              <KeyRound size={13} />
              <span>Personal Access Token</span>
            </button>
          </div>

          {/* GitHub Tab 1: OAuth 2.0 Web Flow */}
          {githubTab === 'oauth' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p
                style={{
                  margin: 0,
                  fontSize: 12.5,
                  color: 'var(--fa-text-secondary)',
                  lineHeight: 1.5,
                }}
              >
                Authorize FuzeAgent via GitHub OAuth 2.0 popup with scoped repository &amp; PR
                permissions. Studio automatically refreshes when authorization finishes.
              </p>

              {status?.oauth_config && !status.oauth_config.github_oauth_configured && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--fa-warning-soft)',
                    border: '1px solid rgba(245, 166, 35, 0.35)',
                    fontSize: 12,
                    color: 'var(--fa-text-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700 }}>
                    <AlertTriangle size={14} style={{ color: 'var(--fa-warning)' }} />
                    <span>GitHub OAuth App not configured on cluster yet</span>
                  </div>
                  <div style={{ color: 'var(--fa-text-secondary)', lineHeight: 1.45 }}>
                    Set <code className="fa-mono">GITHUB_OAUTH_CLIENT_ID</code> &amp;{' '}
                    <code className="fa-mono">GITHUB_OAUTH_CLIENT_SECRET</code> with callback{' '}
                    <code className="fa-mono">
                      {status.oauth_config.public_base_url}/api/integrations/github/oauth/callback
                    </code>
                    , or connect right away with Device Flow or a Personal Access Token.
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() => setGithubTab('device')}
                    >
                      Switch to Device Flow
                    </button>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() => setGithubTab('pat')}
                    >
                      Use Personal Access Token
                    </button>
                  </div>
                </div>
              )}

              <div>
                <button
                  type="button"
                  className="fa-btn fa-btn-primary"
                  onClick={() => void handleStartGitHubOAuth()}
                  disabled={isStartingOAuth}
                >
                  {isStartingOAuth ? <Loader2 size={14} /> : <ExternalLink size={14} />}
                  <span>
                    {isStartingOAuth ? 'Opening GitHub OAuth...' : 'Connect with GitHub OAuth'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* GitHub Tab 2: Device Flow */}
          {githubTab === 'device' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label
                  htmlFor="fa-github-device-client-id"
                  style={{
                    display: 'block',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--fa-text-secondary)',
                    marginBottom: 6,
                  }}
                >
                  GitHub OAuth App Client ID (optional if configured on server)
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    id="fa-github-device-client-id"
                    type="text"
                    className="fa-input fa-mono"
                    value={deviceClientId}
                    onChange={(e) => setDeviceClientId(e.target.value)}
                    placeholder="Ov23li..."
                  />
                  <button
                    type="button"
                    className="fa-btn fa-btn-primary"
                    onClick={() => void handleStartGitHubDeviceFlow()}
                    disabled={isStartingDevice}
                  >
                    {isStartingDevice ? <Loader2 size={14} /> : <Terminal size={14} />}
                    <span>Start Device Login</span>
                  </button>
                </div>
              </div>

              {deviceSession && (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 11,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border-strong)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                    1. Copy this one-time verification code and authorize on GitHub:
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '10px 14px',
                      borderRadius: 9,
                      background: 'var(--fa-code-bg)',
                      border: '1px solid var(--fa-border)',
                    }}
                  >
                    <span
                      className="fa-mono"
                      style={{
                        fontSize: 22,
                        fontWeight: 800,
                        letterSpacing: '0.16em',
                        color: 'var(--fa-cyan)',
                      }}
                    >
                      {deviceSession.user_code}
                    </span>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() => void handleCopyDeviceCode()}
                    >
                      {copiedDeviceCode ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedDeviceCode ? 'Copied' : 'Copy Code'}</span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <a
                      href={deviceSession.verification_uri_complete || deviceSession.verification_uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="fa-btn fa-btn-accent fa-btn-sm"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} />
                      <span>Open {deviceSession.verification_uri}</span>
                    </a>
                    <button
                      type="button"
                      className="fa-btn fa-btn-primary fa-btn-sm"
                      onClick={() => void handlePollDeviceFlow(false)}
                      disabled={isPollingDevice}
                    >
                      {isPollingDevice ? <Loader2 size={13} /> : <CheckCircle2 size={13} />}
                      <span>Check Authorization</span>
                    </button>
                    <button
                      type="button"
                      className={`fa-btn fa-btn-sm ${autoPollDevice ? 'fa-btn-accent' : ''}`}
                      onClick={() => setAutoPollDevice((prev) => !prev)}
                    >
                      <RefreshCw size={13} />
                      <span>{autoPollDevice ? 'Auto-Polling...' : 'Auto-Poll'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* GitHub Tab 3: Personal Access Token */}
          {githubTab === 'pat' && (
            <form
              onSubmit={(e) => void handleConnectGitHubPat(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div>
                <label
                  htmlFor="fa-github-pat-input"
                  style={{
                    display: 'block',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--fa-text-secondary)',
                    marginBottom: 6,
                  }}
                >
                  GitHub Personal Access Token
                </label>
                <input
                  id="fa-github-pat-input"
                  type="password"
                  className="fa-input fa-mono"
                  value={githubPatInput}
                  onChange={(e) => setGithubPatInput(e.target.value)}
                  placeholder="ghp_... or github_pat_..."
                  autoComplete="off"
                />
                <div style={{ fontSize: 11.5, color: 'var(--fa-text-muted)', marginTop: 5 }}>
                  Requires <code className="fa-mono">repo</code> (Classic) or Contents + Pull
                  Requests Read/Write (Fine-grained). Stored encrypted at rest.
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="fa-btn fa-btn-primary"
                  disabled={isConnectingGitHub}
                >
                  {isConnectingGitHub ? <Loader2 size={14} /> : <Lock size={14} />}
                  <span>
                    {isConnectingGitHub ? 'Verifying & Encrypting...' : 'Verify & Save Encrypted'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* Compact Accessible Repositories Picker */}
          {githubConnected && (
            <div
              style={{
                borderTop: '1px solid var(--fa-border)',
                paddingTop: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  Accessible Repositories ({repos.length})
                </span>
                <button
                  type="button"
                  className="fa-btn fa-btn-ghost fa-btn-sm"
                  onClick={() => void loadRepos(repoFilter.trim() || undefined)}
                  disabled={isLoadingRepos}
                >
                  <RefreshCw size={12} />
                  <span>{isLoadingRepos ? 'Loading...' : 'Reload Repos'}</span>
                </button>
              </div>

              <div style={{ position: 'relative' }}>
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 11,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--fa-text-muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="text"
                  className="fa-input"
                  value={repoFilter}
                  onChange={(e) => setRepoFilter(e.target.value)}
                  placeholder="Filter accessible repositories..."
                  aria-label="Filter accessible repositories"
                  style={{ paddingLeft: 32, paddingTop: 7, paddingBottom: 7, fontSize: 12 }}
                />
              </div>

              <div
                style={{
                  maxHeight: 196,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {filteredRepos.length === 0 ? (
                  <div
                    style={{
                      padding: '12px 10px',
                      fontSize: 12,
                      color: 'var(--fa-text-muted)',
                      textAlign: 'center',
                    }}
                  >
                    {isLoadingRepos ? 'Loading GitHub repositories...' : 'No repositories matched.'}
                  </div>
                ) : (
                  filteredRepos.slice(0, 12).map((repo) => {
                    const isPrimary = repo.full_name.toLowerCase() === DEFAULT_REPO.toLowerCase();
                    const isSelected =
                      repo.full_name.toLowerCase() === targetRepo.trim().toLowerCase();
                    return (
                      <button
                        key={repo.full_name}
                        type="button"
                        onClick={() => handleSelectRepo(repo)}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 10px',
                          borderRadius: 9,
                          border: `1px solid ${
                            isSelected || isPrimary ? 'var(--fa-accent)' : 'var(--fa-border)'
                          }`,
                          background: isSelected
                            ? 'var(--fa-accent-soft)'
                            : 'var(--fa-bg-elevated)',
                          color: 'var(--fa-text-primary)',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <FolderGit2
                            size={14}
                            style={{
                              color: isPrimary ? 'var(--fa-cyan)' : 'var(--fa-text-secondary)',
                              flexShrink: 0,
                            }}
                          />
                          <span
                            className="fa-mono"
                            style={{
                              fontSize: 12,
                              fontWeight: isPrimary ? 700 : 600,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {repo.full_name}
                          </span>
                          {isPrimary && <span className="fa-chip cyan">Primary</span>}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <span className="fa-chip fa-mono">{repo.default_branch}</span>
                          <span className="fa-chip">{repo.private ? 'Private' : 'Public'}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right Card — Claude SDK Authentication (OAuth + API Key) */}
        <section
          className="fa-card fa-card-seam"
          aria-label="Claude SDK Authentication"
          style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  background: 'var(--fa-accent-soft)',
                  border: '1px solid rgba(110, 92, 255, 0.35)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--fa-accent)',
                  flexShrink: 0,
                }}
              >
                <Sparkles size={18} />
              </span>
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: 15.5,
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  Claude SDK Authentication
                </h2>
                <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                  Claude OAuth Token (<code className="fa-mono">CLAUDE_CODE_OAUTH_TOKEN</code>) or
                  Anthropic API Key
                </div>
              </div>
            </div>
            <StatusBadge
              status={claudeConnected ? 'active' : 'offline'}
              label={claudeConnected ? 'Connected' : 'Not Connected'}
              size="sm"
            />
          </div>

          {/* Connected Claude Summary */}
          {claudeConnected && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 10,
                background: 'var(--fa-accent-soft)',
                border: '1px solid rgba(110, 92, 255, 0.32)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <span className="fa-chip accent">{claudeMeta.authLabel}</span>
                  {status?.claude?.masked_token && (
                    <span className="fa-chip fa-mono">{status.claude.masked_token}</span>
                  )}
                  <span className="fa-chip fa-mono">{claudeMeta.model}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent fa-btn-sm"
                    onClick={() => void handleTestClaudeConnection()}
                    disabled={isTestingClaude}
                  >
                    {isTestingClaude ? <Loader2 size={13} /> : <CheckCircle2 size={13} />}
                    <span>{isTestingClaude ? 'Testing...' : 'Test Claude SDK'}</span>
                  </button>
                  <button
                    type="button"
                    className="fa-btn fa-btn-ghost fa-btn-sm"
                    onClick={() => void handleDisconnectProvider('claude')}
                    disabled={isDisconnectingClaude}
                    style={{ color: 'var(--fa-danger)' }}
                  >
                    <Unlink size={13} />
                    <span>{isDisconnectingClaude ? 'Removing...' : 'Disconnect'}</span>
                  </button>
                </div>
              </div>

              {claudeTestResult && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background:
                      claudeTestResult.ok !== false && claudeTestResult.connected !== false
                        ? 'var(--fa-success-soft)'
                        : 'var(--fa-danger-soft)',
                    border: `1px solid ${
                      claudeTestResult.ok !== false && claudeTestResult.connected !== false
                        ? 'rgba(52, 211, 153, 0.35)'
                        : 'rgba(242, 107, 122, 0.35)'
                    }`,
                    fontSize: 12,
                    color: 'var(--fa-text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {claudeTestResult.ok !== false && claudeTestResult.connected !== false ? (
                      <CheckCircle2 size={14} style={{ color: 'var(--fa-success)' }} />
                    ) : (
                      <XCircle size={14} style={{ color: 'var(--fa-danger)' }} />
                    )}
                    <span>
                      {claudeTestResult.ok !== false && claudeTestResult.connected !== false
                        ? `Live SDK ping verified (${claudeTestResult.model || claudeMeta.model})`
                        : claudeTestResult.error ||
                          claudeTestResult.detail ||
                          'Claude SDK verification failed'}
                    </span>
                  </span>
                  {typeof claudeTestResult.latency_ms === 'number' && (
                    <span className="fa-chip fa-mono success">{claudeTestResult.latency_ms}ms</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Claude Auth Mode Tabs */}
          <div className="fa-tabs" role="tablist" aria-label="Claude authentication methods">
            <button
              type="button"
              role="tab"
              aria-selected={claudeTab === 'oauth_token'}
              className={`fa-tab ${claudeTab === 'oauth_token' ? 'active' : ''}`}
              onClick={() => setClaudeTab('oauth_token')}
            >
              <Sparkles size={13} />
              <span>Claude OAuth Token</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={claudeTab === 'api_key'}
              className={`fa-tab ${claudeTab === 'api_key' ? 'active' : ''}`}
              onClick={() => setClaudeTab('api_key')}
            >
              <KeyRound size={13} />
              <span>Anthropic API Key</span>
            </button>
          </div>

          <form
            onSubmit={(e) => void handleConnectClaude(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            {claudeTab === 'oauth_token' ? (
              <>
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                    fontSize: 12,
                    color: 'var(--fa-text-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    2-Step Claude Code OAuth Setup
                  </div>
                  <div>
                    1. Run <code className="fa-mono">claude setup-token</code> locally to generate a
                    long-lived Claude subscription OAuth token.
                  </div>
                  <div>
                    2. Paste the <code className="fa-mono">sk-ant-oat01-...</code> token below —
                    injected into sandboxes as <code className="fa-mono">CLAUDE_CODE_OAUTH_TOKEN</code>.
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="fa-claude-oauth-input"
                    style={{
                      display: 'block',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--fa-text-secondary)',
                      marginBottom: 6,
                    }}
                  >
                    Claude OAuth Token (CLAUDE_CODE_OAUTH_TOKEN)
                  </label>
                  <input
                    id="fa-claude-oauth-input"
                    type="password"
                    className="fa-input fa-mono"
                    value={claudeOAuthInput}
                    onChange={(e) => setClaudeOAuthInput(e.target.value)}
                    placeholder="sk-ant-oat01-..."
                    autoComplete="off"
                  />
                </div>

                <div>
                  <label
                    htmlFor="fa-claude-fuzekeys-email"
                    style={{
                      display: 'block',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--fa-text-secondary)',
                      marginBottom: 6,
                    }}
                  >
                    FuzeKeys Identity Email
                  </label>
                  <input
                    id="fa-claude-fuzekeys-email"
                    type="email"
                    className="fa-input"
                    value={claudeUserEmail}
                    onChange={(e) => setClaudeUserEmail(e.target.value)}
                    placeholder="izzy.weinberg@gmail.com"
                  />
                </div>

                <label
                  htmlFor="fa-claude-store-fuzekeys"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--fa-text-primary)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    id="fa-claude-store-fuzekeys"
                    type="checkbox"
                    checked={storeInFuzeKeys}
                    onChange={(e) => setStoreInFuzeKeys(e.target.checked)}
                  />
                  <span>Store in FuzeKeys Vault</span>
                </label>
              </>
            ) : (
              <div>
                <label
                  htmlFor="fa-claude-apikey-input"
                  style={{
                    display: 'block',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--fa-text-secondary)',
                    marginBottom: 6,
                  }}
                >
                  Anthropic API Key (ANTHROPIC_API_KEY)
                </label>
                <input
                  id="fa-claude-apikey-input"
                  type="password"
                  className="fa-input fa-mono"
                  value={claudeApiKeyInput}
                  onChange={(e) => setClaudeApiKeyInput(e.target.value)}
                  placeholder="sk-ant-api03-..."
                  autoComplete="off"
                />
                <div style={{ fontSize: 11.5, color: 'var(--fa-text-muted)', marginTop: 5 }}>
                  Verified against Anthropic Messages API and stored encrypted in FuzeKeys Vault.
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="fa-claude-setup-model"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Default Claude Model
              </label>
              <select
                id="fa-claude-setup-model"
                className="fa-select"
                value={claudeSetupModel}
                onChange={(e) => setClaudeSetupModel(e.target.value)}
              >
                {CLAUDE_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <button
                type="submit"
                className="fa-btn fa-btn-primary"
                disabled={isConnectingClaude}
              >
                {isConnectingClaude ? <Loader2 size={14} /> : <Lock size={14} />}
                <span>
                  {isConnectingClaude
                    ? 'Saving Credential...'
                    : claudeTab === 'oauth_token'
                      ? 'Save Claude OAuth Token'
                      : 'Verify & Save API Key'}
                </span>
              </button>
            </div>
          </form>
        </section>

        <section
          className="fa-card fa-card-seam"
          aria-label="OpenRouter Free Chat Provider"
          style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  background: 'var(--fa-accent-soft)',
                  border: '1px solid rgba(110, 92, 255, 0.35)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--fa-accent)',
                  flexShrink: 0,
                }}
              >
                <Sparkles size={18} />
              </span>
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: 15.5,
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  OpenRouter Free Chat
                </h2>
                <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                  Uses the free-model router for plain agent chat
                </div>
              </div>
            </div>
            <StatusBadge
              status={openrouterConnected ? 'active' : 'offline'}
              label={openrouterConnected ? 'Connected' : 'Not Configured'}
              size="sm"
            />
          </div>
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 12,
              color: 'var(--fa-text-secondary)',
              lineHeight: 1.45,
            }}
          >
            {openrouterConnected ? (
              <>
                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="fa-chip accent fa-mono">openrouter/free</span>
                  {status?.openrouter?.masked_token && (
                    <span className="fa-chip fa-mono">{status.openrouter.masked_token}</span>
                  )}
                  <span className="fa-chip">{formatSourceLabel(status?.openrouter?.source)}</span>
                </div>
                <span>
                  Free endpoints can have capacity limits. Chat uses this route first and does not
                  silently switch to a paid model.
                </span>
              </>
            ) : (
              <span>
                Configure <code className="fa-mono">OPENROUTER_API_KEY</code> in the deployment
                secret to enable free-model chat.
              </span>
            )}
          </div>
        </section>
      </div>

      {/* 3. Autonomous Feature & Pull Request Launcher */}
      <section
        ref={launcherRef}
        className="fa-card fa-card-seam"
        aria-label="Autonomous Feature and Pull Request Launcher"
        style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 18 }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'var(--fa-seam)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                flexShrink: 0,
              }}
            >
              <Rocket size={18} />
            </span>
            <div>
              <h2
                style={{
                  margin: 0,
                  fontSize: 16.5,
                  fontWeight: 800,
                  color: 'var(--fa-text-primary)',
                }}
              >
                Autonomous Feature &amp; Pull Request Launcher
              </h2>
              <div style={{ fontSize: 12.5, color: 'var(--fa-text-secondary)', marginTop: 2 }}>
                Clone repo, implement feature with Claude SDK, run verification tests, push branch,
                and open a GitHub Pull Request end-to-end.
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {prefillProject && (
              <span className="fa-chip accent fa-mono">
                <FolderGit2 size={11} />
                <span>Project: {prefillProject.name}</span>
              </span>
            )}
            <span className={`fa-chip ${githubConnected ? 'success' : 'warning'}`}>
              <GitBranch size={11} />
              <span>GitHub: {githubConnected ? 'Ready' : 'Not Connected'}</span>
            </span>
            <span className={`fa-chip ${claudeConnected ? 'success' : 'warning'}`}>
              <Sparkles size={11} />
              <span>Claude SDK: {claudeConnected ? 'Ready' : 'Not Connected'}</span>
            </span>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleLaunchCodingRun(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {/* Row 1: Repository & Base Branch */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 14,
            }}
          >
            <div>
              <label
                htmlFor="fa-run-repo-input"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Target Repository
              </label>
              <input
                id="fa-run-repo-input"
                list="fa-github-repos-datalist"
                type="text"
                className="fa-input fa-mono"
                value={targetRepo}
                onChange={(e) => setTargetRepo(e.target.value)}
                placeholder="FuzeOne/FuzeAgent"
              />
              <datalist id="fa-github-repos-datalist">
                <option value={DEFAULT_REPO} />
                {repos.map((repo) => (
                  <option key={repo.full_name} value={repo.full_name} />
                ))}
              </datalist>
            </div>

            <div>
              <label
                htmlFor="fa-run-branch-input"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Base Branch
              </label>
              <input
                id="fa-run-branch-input"
                type="text"
                className="fa-input fa-mono"
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                placeholder="main"
              />
            </div>
          </div>

          {/* Row 2: Specialist Agent & Claude Model */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 14,
            }}
          >
            <div>
              <label
                htmlFor="fa-run-agent-select"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Specialist Agent
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {selectedAgent && (
                  <AgentAvatar
                    name={selectedAgent.humanName}
                    paletteIndex={selectedAgent.paletteIndex}
                    idSeed={selectedAgent.id}
                    status={selectedAgent.status}
                    size="sm"
                  />
                )}
                <select
                  id="fa-run-agent-select"
                  className="fa-select"
                  value={selectedAgentId}
                  onChange={(e) => setSelectedAgentId(e.target.value)}
                >
                  {agents.length > 0 ? (
                    agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.humanName} — {agent.roleTitle} ({shortenImageTag(agent.imageTag)})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="python-dev">John — Backend (claude-runner-python-dev)</option>
                      <option value="react-dev">Sarah — Frontend (claude-runner-react-dev)</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="fa-run-model-select"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Claude Model
              </label>
              <select
                id="fa-run-model-select"
                className="fa-select"
                value={runModel}
                onChange={(e) => setRunModel(e.target.value)}
              >
                {CLAUDE_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row 3: Execution Runtime Toggle */}
          <div>
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                marginBottom: 8,
              }}
            >
              Execution Runtime
            </div>
            <div
              role="radiogroup"
              aria-label="Execution Runtime"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                gap: 12,
              }}
            >
              <button
                type="button"
                role="radio"
                aria-checked={executionTarget === 'k8s-sandbox'}
                onClick={() => setExecutionTarget('k8s-sandbox')}
                style={{
                  padding: '12px 14px',
                  borderRadius: 11,
                  border: `1px solid ${
                    executionTarget === 'k8s-sandbox' ? 'var(--fa-accent)' : 'var(--fa-border)'
                  }`,
                  background:
                    executionTarget === 'k8s-sandbox'
                      ? 'var(--fa-accent-soft)'
                      : 'var(--fa-bg-elevated)',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                }}
              >
                <Server
                  size={17}
                  style={{
                    color:
                      executionTarget === 'k8s-sandbox'
                        ? 'var(--fa-accent)'
                        : 'var(--fa-text-secondary)',
                    marginTop: 2,
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: 'var(--fa-text-primary)',
                    }}
                  >
                    Kubernetes Sandbox Pod (claude-runner)
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--fa-text-secondary)',
                      marginTop: 3,
                      lineHeight: 1.4,
                    }}
                  >
                    Ephemeral rootless pod ({shortenImageTag(selectedAgent?.imageTag)}) with full
                    test toolchain isolation.
                  </div>
                </div>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={executionTarget === 'orchestrator-worker'}
                onClick={() => setExecutionTarget('orchestrator-worker')}
                style={{
                  padding: '12px 14px',
                  borderRadius: 11,
                  border: `1px solid ${
                    executionTarget === 'orchestrator-worker'
                      ? 'var(--fa-cyan)'
                      : 'var(--fa-border)'
                  }`,
                  background:
                    executionTarget === 'orchestrator-worker'
                      ? 'var(--fa-cyan-soft)'
                      : 'var(--fa-bg-elevated)',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                }}
              >
                <Cpu
                  size={17}
                  style={{
                    color:
                      executionTarget === 'orchestrator-worker'
                        ? 'var(--fa-cyan)'
                        : 'var(--fa-text-secondary)',
                    marginTop: 2,
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: 'var(--fa-text-primary)',
                    }}
                  >
                    Orchestrator Claude SDK Worker
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--fa-text-secondary)',
                      marginTop: 3,
                      lineHeight: 1.4,
                    }}
                  >
                    Zero cold-start execution directly inside the Orchestrator Claude SDK worker
                    pool.
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Row 4: PR Title & Optional Test Command */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 14,
            }}
          >
            <div>
              <label
                htmlFor="fa-run-title-input"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Pull Request Title
              </label>
              <input
                id="fa-run-title-input"
                type="text"
                className="fa-input"
                value={prTitle}
                onChange={(e) => setPrTitle(e.target.value)}
                placeholder="feat(studio): add keyboard shortcuts cheat-sheet modal"
              />
            </div>

            <div>
              <label
                htmlFor="fa-run-testcmd-input"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Optional Test Command
              </label>
              <input
                id="fa-run-testcmd-input"
                type="text"
                className="fa-input fa-mono"
                value={testCommand}
                onChange={(e) => setTestCommand(e.target.value)}
                placeholder="pytest -q"
              />
            </div>
          </div>

          {/* Row 5: Feature Specification */}
          <div>
            <label
              htmlFor="fa-run-prompt-input"
              style={{
                display: 'block',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                marginBottom: 6,
              }}
            >
              Feature Specification
            </label>
            <textarea
              id="fa-run-prompt-input"
              className="fa-textarea"
              rows={4}
              value={featurePrompt}
              onChange={(e) => setFeaturePrompt(e.target.value)}
              placeholder="Describe the feature requirements, target files, edge cases, and expected unit test coverage..."
            />
          </div>

          {/* Submit Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              paddingTop: 4,
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--fa-text-muted)' }}>
              {githubConnected && claudeConnected
                ? `Will branch from ${baseBranch || 'main'} on ${targetRepo || DEFAULT_REPO} and open a GitHub PR.`
                : 'Connect both GitHub and Claude SDK above to launch live autonomous PR runs.'}
            </div>

            <button
              type="submit"
              className="fa-btn fa-btn-primary"
              disabled={isLaunchingRun}
              style={{ padding: '10px 18px', fontSize: 13 }}
            >
              {isLaunchingRun ? <Loader2 size={15} /> : <GitPullRequest size={15} />}
              <span>{isLaunchingRun ? 'Launching Run...' : 'Develop Feature & Open PR'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* 4. Autonomous Coding Runs & Pull Requests Feed */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2
              style={{
                margin: 0,
                fontSize: 16.5,
                fontWeight: 800,
                color: 'var(--fa-text-primary)',
              }}
            >
              Autonomous Coding Runs &amp; Pull Requests
            </h2>
            <span className="fa-chip">{runs.length} runs</span>
            {hasActiveRuns && (
              <span className="fa-chip cyan">
                <span className="fa-pulse-dot executing" />
                <span>Live polling (3s)</span>
              </span>
            )}
          </div>

          <button
            type="button"
            className="fa-btn fa-btn-sm"
            onClick={() => void refreshRuns(false)}
            disabled={isLoadingRuns}
          >
            <RefreshCw size={13} />
            <span>Refresh Feed</span>
          </button>
        </div>

        {runs.length === 0 ? (
          <EmptyState
            icon={<GitPullRequest size={24} />}
            title="No Autonomous Coding Runs Yet"
            description="Connect GitHub and Claude SDK above, describe a feature for FuzeOne/FuzeAgent, and launch your first autonomous PR run."
            actionLabel="Go to PR Launcher"
            actionIcon={<Rocket size={14} />}
            onAction={() => {
              launcherRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
            }}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {runs.map((run) => {
              const badge = mapRunStatusToBadge(run.status);
              const isActive = ACTIVE_RUN_STATUSES.has(run.status);
              const currentStageIdx = getStageIndex(run.status);
              const runAgent = agentById.get(run.agent_id);
              const borderAccent =
                run.status === 'pr_opened'
                  ? 'var(--fa-success)'
                  : run.status === 'failed'
                    ? 'var(--fa-danger)'
                    : isActive
                      ? 'var(--fa-cyan)'
                      : 'var(--fa-text-muted)';

              return (
                <article
                  key={run.id}
                  className="fa-card"
                  style={{
                    padding: '18px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: 0,
                      width: 3,
                      background: borderAccent,
                    }}
                  />

                  {/* Top Row: Status, Title, Actions */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 14,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <StatusBadge
                          status={badge.badgeStatus}
                          label={badge.label}
                          pulse={badge.pulse}
                          size="sm"
                        />
                        <h3
                          style={{
                            margin: 0,
                            fontSize: 15,
                            fontWeight: 700,
                            color: 'var(--fa-text-primary)',
                          }}
                        >
                          {run.title}
                        </h3>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <span className="fa-chip fa-mono">
                          <FolderGit2 size={11} />
                          <span>{run.repo}</span>
                        </span>
                        <span className="fa-chip fa-mono">
                          <GitBranch size={11} />
                          <span>
                            {run.base_branch} ← {run.feature_branch}
                          </span>
                        </span>
                        <span className="fa-chip accent fa-mono">
                          {run.execution_target === 'k8s-sandbox' ? (
                            <Server size={11} />
                          ) : (
                            <Cpu size={11} />
                          )}
                          <span>
                            {run.execution_target === 'k8s-sandbox'
                              ? `K8s Pod: ${run.pod_name || 'scheduling...'}`
                              : 'Orchestrator Worker'}
                          </span>
                        </span>
                        <span className="fa-chip fa-mono">{run.model}</span>
                        {runAgent && (
                          <span className="fa-chip">
                            <AgentAvatar
                              name={runAgent.humanName}
                              paletteIndex={runAgent.paletteIndex}
                              idSeed={runAgent.id}
                              size="xs"
                            />
                            <span>{runAgent.humanName}</span>
                          </span>
                        )}
                        <span className="fa-chip">
                          <Clock size={11} />
                          <span>{formatTimestamp(run.created_at)}</span>
                        </span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {run.pr_url && (
                        <a
                          href={run.pr_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="fa-btn fa-btn-primary fa-btn-sm"
                          style={{ textDecoration: 'none' }}
                        >
                          <GitPullRequest size={13} />
                          <span>
                            {run.pr_number ? `Open PR #${run.pr_number}` : 'Open Pull Request'}
                          </span>
                          <ExternalLink size={12} />
                        </a>
                      )}
                      <button
                        type="button"
                        className="fa-btn fa-btn-sm"
                        onClick={() => {
                          setDrawerTab('logs');
                          setInspectedRunId(run.id);
                        }}
                      >
                        <Terminal size={13} />
                        <span>Inspect Live Logs</span>
                      </button>
                      {run.pr_number && (
                        <button
                          type="button"
                          className="fa-btn fa-btn-ghost fa-btn-sm"
                          onClick={() => {
                            setDrawerTab('pr');
                            setInspectedRunId(run.id);
                          }}
                        >
                          <GitPullRequest size={13} />
                          <span>PR & Diff</span>
                        </button>
                      )}
                      {!isActive && (
                        <button
                          type="button"
                          className="fa-btn fa-btn-ghost fa-btn-sm"
                          onClick={() => setRetryTargetRun(run)}
                        >
                          <RotateCcw size={12} />
                          <span>Retry</span>
                        </button>
                      )}
                      {isActive && (
                        <button
                          type="button"
                          className="fa-btn fa-btn-ghost fa-btn-sm"
                          onClick={() => void handleCancelRun(run.id)}
                          disabled={cancellingRunId === run.id}
                          style={{ color: 'var(--fa-danger)' }}
                        >
                          <Square size={12} />
                          <span>{cancellingRunId === run.id ? 'Cancelling...' : 'Cancel'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Stage Progression Stepper */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flexWrap: 'wrap',
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'var(--fa-bg-elevated)',
                      border: '1px solid var(--fa-border)',
                    }}
                  >
                    {PIPELINE_STAGES.map((stage, idx) => {
                      const isDone =
                        run.status === 'pr_opened' ||
                        (currentStageIdx >= 0 && idx < currentStageIdx);
                      const isCurrent = currentStageIdx === idx && run.status !== 'pr_opened';
                      const isFailedStage = run.status === 'failed' && idx === Math.max(0, currentStageIdx);

                      const chipClass = isDone
                        ? 'fa-chip success'
                        : isCurrent
                          ? 'fa-chip cyan'
                          : isFailedStage
                            ? 'fa-chip danger'
                            : 'fa-chip';

                      return (
                        <React.Fragment key={stage.id}>
                          <span className={chipClass}>
                            {isDone && <Check size={11} />}
                            {isCurrent && <span className="fa-pulse-dot executing" />}
                            {isFailedStage && <XCircle size={11} />}
                            <span>{stage.label}</span>
                          </span>
                          {idx < PIPELINE_STAGES.length - 1 && (
                            <span
                              aria-hidden="true"
                              style={{ color: 'var(--fa-text-muted)', fontSize: 11 }}
                            >
                              →
                            </span>
                          )}
                        </React.Fragment>
                      );
                    })}
                    {run.step && (
                      <span
                        style={{
                          marginLeft: 'auto',
                          fontSize: 11.5,
                          color: 'var(--fa-text-secondary)',
                        }}
                      >
                        {run.step}
                      </span>
                    )}
                  </div>

                  {/* Error Detail */}
                  {run.error && (
                    <div
                      style={{
                        padding: '9px 12px',
                        borderRadius: 9,
                        background: 'var(--fa-danger-soft)',
                        border: '1px solid rgba(242, 107, 122, 0.35)',
                        color: 'var(--fa-danger)',
                        fontSize: 12,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <XCircle size={14} style={{ flexShrink: 0 }} />
                      <span>{run.error}</span>
                    </div>
                  )}

                  {/* Changed Files Chips */}
                  {run.files_changed && run.files_changed.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: 'var(--fa-text-muted)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <FileCode2 size={12} />
                        <span>Files changed:</span>
                      </span>
                      {run.files_changed.slice(0, 6).map((filePath) => (
                        <span key={filePath} className="fa-chip fa-mono">
                          {filePath}
                        </span>
                      ))}
                      {run.files_changed.length > 6 && (
                        <span className="fa-chip">+{run.files_changed.length - 6} more</span>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* SlideOverDrawer — Live Logs & Diff Stat Inspector */}
      <SlideOverDrawer
        open={Boolean(inspectedRun)}
        onClose={() => setInspectedRunId(null)}
        title={inspectedRun?.title || 'Autonomous Coding Run Logs'}
        subtitle={
          inspectedRun
            ? `${inspectedRun.repo} · ${inspectedRun.base_branch} ← ${inspectedRun.feature_branch}`
            : undefined
        }
        badge={
          inspectedRun ? (
            <StatusBadge
              status={mapRunStatusToBadge(inspectedRun.status).badgeStatus}
              label={mapRunStatusToBadge(inspectedRun.status).label}
              pulse={mapRunStatusToBadge(inspectedRun.status).pulse}
              size="sm"
            />
          ) : undefined
        }
        maxWidth={680}
        headerActions={
          inspectedRun ? (
            <button
              type="button"
              className="fa-btn fa-btn-ghost fa-btn-sm"
              onClick={() => void handleRefreshInspectedRun()}
              disabled={isRefreshingInspectedRun}
            >
              <RefreshCw size={13} />
              <span>{isRefreshingInspectedRun ? 'Syncing...' : 'Refresh'}</span>
            </button>
          ) : undefined
        }
        footer={
          inspectedRun ? (
            <>
              {inspectedRun.pr_url && (
                <a
                  href={inspectedRun.pr_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="fa-btn fa-btn-primary fa-btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  <GitPullRequest size={13} />
                  <span>
                    {inspectedRun.pr_number
                      ? `Open PR #${inspectedRun.pr_number}`
                      : 'Open Pull Request'}
                  </span>
                  <ExternalLink size={12} />
                </a>
              )}
              {ACTIVE_RUN_STATUSES.has(inspectedRun.status) ? (
                <button
                  type="button"
                  className="fa-btn fa-btn-sm"
                  onClick={() => void handleCancelRun(inspectedRun.id)}
                  disabled={cancellingRunId === inspectedRun.id}
                  style={{ color: 'var(--fa-danger)' }}
                >
                  <Square size={12} />
                  <span>Cancel Run</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="fa-btn fa-btn-sm"
                  onClick={() => setRetryTargetRun(inspectedRun)}
                >
                  <RotateCcw size={12} />
                  <span>Retry Run</span>
                </button>
              )}
              <button
                type="button"
                className="fa-btn fa-btn-sm"
                onClick={() => setInspectedRunId(null)}
              >
                Close
              </button>
            </>
          ) : undefined
        }
      >
        {inspectedRun && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Drawer View Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className={
                  drawerTab === 'logs' ? 'fa-btn fa-btn-primary fa-btn-sm' : 'fa-btn fa-btn-ghost fa-btn-sm'
                }
                onClick={() => setDrawerTab('logs')}
              >
                <Terminal size={13} />
                <span>Execution Logs</span>
              </button>
              <button
                type="button"
                className={
                  drawerTab === 'pr' ? 'fa-btn fa-btn-primary fa-btn-sm' : 'fa-btn fa-btn-ghost fa-btn-sm'
                }
                onClick={() => setDrawerTab('pr')}
              >
                <GitPullRequest size={13} />
                <span>
                  {inspectedRun.pr_number
                    ? `PR #${inspectedRun.pr_number} Checks & Diff`
                    : 'PR Checks & Diff'}
                </span>
              </button>
            </div>

            {drawerTab === 'pr' ? (
              <PrStatusAndDiffPanel
                runId={inspectedRun.id}
                prNumber={inspectedRun.pr_number}
                prUrl={inspectedRun.pr_url}
              />
            ) : (
              <>
            {/* Metadata Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 10,
              }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                }}
              >
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>
                  Runtime Target
                </div>
                <div className="fa-mono" style={{ fontSize: 12, marginTop: 4, color: 'var(--fa-text-primary)' }}>
                  {inspectedRun.execution_target === 'k8s-sandbox'
                    ? inspectedRun.pod_name || 'k8s-sandbox'
                    : 'orchestrator-worker'}
                </div>
              </div>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                }}
              >
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>
                  Claude Model
                </div>
                <div className="fa-mono" style={{ fontSize: 12, marginTop: 4, color: 'var(--fa-text-primary)' }}>
                  {inspectedRun.model}
                </div>
              </div>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                }}
              >
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>
                  Commit SHA
                </div>
                <div className="fa-mono" style={{ fontSize: 12, marginTop: 4, color: 'var(--fa-text-primary)' }}>
                  {inspectedRun.commit_sha ? inspectedRun.commit_sha.slice(0, 10) : 'Pending'}
                </div>
              </div>
            </div>

            {/* Diff Stat */}
            {inspectedRun.diff_stat && (
              <div>
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: 'var(--fa-text-secondary)',
                    marginBottom: 6,
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                  }}
                >
                  Git Diff Summary
                </div>
                <pre
                  className="fa-mono"
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 10,
                    background: 'var(--fa-code-bg)',
                    border: '1px solid var(--fa-border)',
                    color: '#a7f3d0',
                    fontSize: 11.5,
                    lineHeight: 1.55,
                    overflowX: 'auto',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {inspectedRun.diff_stat}
                </pre>
              </div>
            )}

            {/* Streaming Terminal Logs */}
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: 'var(--fa-text-secondary)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                  }}
                >
                  Streaming Execution Logs ({inspectedRun.logs.length} lines)
                </span>
                <span className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                  Run ID: {inspectedRun.id}
                </span>
              </div>
              <pre
                className="fa-mono"
                style={{
                  margin: 0,
                  padding: 14,
                  borderRadius: 10,
                  background: 'var(--fa-code-bg)',
                  border: '1px solid var(--fa-border)',
                  color: '#e2e8f0',
                  fontSize: 11.5,
                  lineHeight: 1.6,
                  maxHeight: 420,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {inspectedRun.logs.length > 0
                  ? inspectedRun.logs.join('\n')
                  : '[waiting for sandbox stdout stream...]'}
              </pre>
            </div>
              </>
            )}
          </div>
        )}
      </SlideOverDrawer>

      {/* Retry Autonomous Coding Run Modal */}
      <CodingRunRetryModal
        run={retryTargetRun}
        modelOptions={CLAUDE_MODEL_OPTIONS}
        isSubmitting={isRetryingRun}
        onClose={() => setRetryTargetRun(null)}
        onConfirm={handleRetryCodingRun}
      />

      {/* Setup Guide Modal */}
      <StudioModal
        open={showGuideModal}
        onClose={() => setShowGuideModal(false)}
        title="GitHub OAuth, Claude OAuth & K8s Sandbox Setup"
        subtitle="Reference configuration for FuzeAgent Studio 3.0 autonomous PR execution"
        maxWidth={600}
        footer={
          <button
            type="button"
            className="fa-btn fa-btn-primary fa-btn-sm"
            onClick={() => setShowGuideModal(false)}
          >
            Got It
          </button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
            }}
          >
            <strong style={{ color: 'var(--fa-text-primary)' }}>1. GitHub OAuth Callback URL</strong>
            <p style={{ margin: '6px 0 0', color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
              Register a GitHub OAuth App with callback URL{' '}
              <code className="fa-mono">
                {(status?.oauth_config?.public_base_url || 'https://fuzeagent.prod.fuzefront.com')}
                /api/integrations/github/oauth/callback
              </code>{' '}
              or use GitHub Device Flow / encrypted Personal Access Token with{' '}
              <code className="fa-mono">repo</code> scope.
            </p>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
            }}
          >
            <strong style={{ color: 'var(--fa-text-primary)' }}>
              2. Claude OAuth Token vs Anthropic API Key
            </strong>
            <p style={{ margin: '6px 0 0', color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
              Run <code className="fa-mono">claude setup-token</code> to mint a Claude Code OAuth
              token (<code className="fa-mono">CLAUDE_CODE_OAUTH_TOKEN</code>) backed by your Claude
              subscription, or supply an <code className="fa-mono">ANTHROPIC_API_KEY</code>.
            </p>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
            }}
          >
            <strong style={{ color: 'var(--fa-text-primary)' }}>
              3. Autonomous Sandbox Execution Targets
            </strong>
            <p style={{ margin: '6px 0 0', color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
              Choose <strong>Kubernetes Sandbox Pod</strong> to run inside isolated rootless{' '}
              <code className="fa-mono">claude-runner-python-dev</code> or{' '}
              <code className="fa-mono">claude-runner-react-dev</code> pods, or{' '}
              <strong>Orchestrator Claude SDK Worker</strong> for immediate low-latency PR runs.
            </p>
          </div>
        </div>
      </StudioModal>

      {/* Live Toast Notifications */}
      <ToastBanner
        message={toast?.message ?? null}
        tone={toast?.tone ?? 'info'}
        title={toast?.title}
        onDismiss={() => setToast(null)}
      />
    </div>
  );
};
