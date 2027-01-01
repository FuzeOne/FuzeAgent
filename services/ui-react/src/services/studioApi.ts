import axios from 'axios';
import type { AxiosInstance } from 'axios';
import { authHeader, getToken, hostedTenantSelector } from '../lib/security/client';
import type {
  AgentEnvConfiguration,
  HumanCounterpart,
  StudioAgent,
  StudioProvider,
  StudioProject,
  StudioSquad,
} from '../fuzeagent-ui/studioTypes';
import type {
  AgentBlueprintTemplate,
  ImageTemplate,
} from './templateRegistry';

const IS_LOCAL =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

/**
 * Orchestrator API base URL.
 * - Local dev (localhost / 127.0.0.1): direct to FastAPI on port 8000.
 * - Production / FuzeFront MFE ingress: proxied via /apps/fuzeagent/api.
 */
export const ORCHESTRATOR_API_BASE = IS_LOCAL
  ? 'http://localhost:8000/api'
  : '/apps/fuzeagent/api';

/**
 * Dedicated axios instance for FuzeAgent Studio 3.0 APIs.
 * Attaches FuzeFront bearer auth headers on every outbound request.
 */
export const studioHttp: AxiosInstance = axios.create({
  baseURL: ORCHESTRATOR_API_BASE,
  timeout: 15000,
  headers: {
    Accept: 'application/json',
  },
});

studioHttp.interceptors.request.use((config) => {
  const auth = authHeader();
  if (auth.Authorization) {
    if (
      config.headers &&
      typeof (config.headers as { set?: unknown }).set === 'function'
    ) {
      (config.headers as { set: (name: string, value: string) => void }).set(
        'Authorization',
        auth.Authorization
      );
    } else {
      config.headers = Object.assign(config.headers ?? {}, auth);
    }
  }
  return config;
});

// ---------------------------------------------------------------------------
// Strongly-Typed Studio 3.0 API Contracts
// ---------------------------------------------------------------------------

export interface StudioStats {
  total_agents?: number;
  active_agents?: number;
  executing_agents?: number;
  total_humans?: number;
  total_squads?: number;
  total_blueprints?: number;
  total_tasks?: number;
  running_tasks?: number;
  [key: string]: number | string | undefined;
}

export interface AgentEnvironmentStatus {
  agentId: string;
  organizationId: string;
  podName: string;
  image: string;
  phase: string;
  ready: boolean;
  security: {
    network: string;
    runAsNonRoot: boolean;
    capabilities: string;
    serviceAccountToken: boolean;
    readOnlyRootFilesystem: boolean;
  };
  workspacePersistence: string;
}

export interface AgentTerminal {
  id: string;
  created?: string;
  attached?: string;
}

export interface StudioConnector {
  id: string;
  name: string;
  type: 'mcp' | 'webhook';
  endpoint: string;
  description: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StudioTaskRecord {
  id: string;
  title: string;
  description: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | string;
  executionMode: string;
  memoryScope: string;
  assignedPods: string[];
  assignedAgentId?: string | null;
  assignedAgentName?: string | null;
  agentId?: string | null;
  agent_id?: string | null;
  archivedAt?: string | null;
  status: 'pending' | 'queued' | 'running' | 'in_progress' | 'completed' | 'failed' | string;
  progress: number;
  branch?: string;
  logs: string[];
  result?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudioBootstrapResponse {
  organization_id: string;
  squads: StudioSquad[];
  humans: HumanCounterpart[];
  agents: StudioAgent[];
  blueprints: AgentBlueprintTemplate[];
  tasks: StudioTaskRecord[];
  projects?: StudioProject[];
  stats: StudioStats;
  storage_mode: string;
}

export interface BootstrapRepoProjectPayload {
  repo: string;
  name?: string;
  default_branch?: string;
  description?: string;
  team_name?: string;
  agent_name?: string;
  owner_email?: string;
  fuzekeys_secret_ref?: string;
  claude_model?: string;
  organization_id?: string;
}

export interface BootstrapRepoProjectResponse {
  project: StudioProject;
  squad: StudioSquad;
  agent: StudioAgent;
}

export interface EnvValidationCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface EnvValidationResult {
  valid: boolean;
  passed: number;
  warnings: number;
  errors: number;
  checks: EnvValidationCheck[];
}

export interface StudioChatToolCall {
  id?: string;
  toolName: string;
  command?: string;
  durationMs?: number;
  status?: 'success' | 'running' | 'error' | string;
  output?: string;
}

export interface StudioChatRagCitation {
  brainId: string;
  tierLabel?: string;
  score?: number;
  snippet?: string;
}

export interface StudioChatDelegation {
  agentId: string;
  mention?: string;
  agentName: string;
  roleTitle?: string;
  task: string;
  status: 'completed' | 'running' | 'queued' | string;
  progress?: number;
}

export interface StudioChatMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant' | 'orchestrator' | 'system';
  senderName: string;
  senderRole?: string;
  content: string;
  timestamp: string;
  thoughtSteps?: string[];
  toolCalls?: StudioChatToolCall[];
  ragCitations?: StudioChatRagCitation[];
  delegations?: StudioChatDelegation[];
}

export interface StudioChatSendResponse {
  user_message: StudioChatMessage;
  reply_message: StudioChatMessage;
  created_tasks: StudioTaskRecord[];
  promoted_insights: Array<{
    id?: string;
    tier?: string;
    brain_id?: string;
    summary?: string;
    content?: string;
    [key: string]: unknown;
  }>;
}

export interface S3AssetRecord {
  key: string;
  filename: string;
  s3_uri: string;
  bucket: string;
  brain_id: string;
  category: string;
  size_bytes: number;
  content_type: string;
  etag: string;
  uploaded_at: string;
  vector_chunks: number;
}

export interface S3QuotaResponse {
  organization_id: string;
  bucket_name: string;
  used_bytes: number;
  used_mb: number;
  quota_bytes: number;
  quota_mb: number;
  percentage_used: number;
  file_count: number;
  remaining_bytes: number;
}

export interface S3MultipartInitPayload {
  organization_id?: string;
  brain_id: string;
  filename: string;
  total_size_bytes: number;
  content_type?: string;
  category?: string;
}

export interface S3MultipartCompletePayload {
  organization_id?: string;
  s3_key: string;
  upload_id: string;
  parts: Array<{ PartNumber: number; ETag: string }>;
}

export interface S3DirectUploadPayload {
  organization_id?: string;
  brain_id: string;
  filename: string;
  content_type?: string;
  category?: string;
  content?: string;
  content_text?: string;
  content_base64?: string;
  file?: File | Blob;
}

export interface S3RangeDownloadResult {
  status: number;
  contentRange: string;
  etag: string;
  bytesLength: number;
  previewText: string;
  latencyMs: number;
}

export interface AgentEnvSavePayload {
  envConfig: AgentEnvConfiguration;
  humanCounterpartId?: string;
  imageTag?: string;
  model?: string;
  providerId?: string;
  organization_id?: string;
}

export interface CreateStudioTaskPayload {
  title: string;
  description: string;
  priority?: StudioTaskRecord['priority'];
  executionMode?: string;
  memoryScope?: string;
  assignedPods?: string[];
  assignedAgentId?: string;
  assignedAgentName?: string | null;
  agentId?: string | null;
  status?: StudioTaskRecord['status'];
  progress?: number;
  logs?: string[];
  branch?: string;
  organization_id?: string;
}

export interface SendStudioChatPayload {
  threadId?: string;
  thread_id?: string;
  content: string;
  mention_agent_ids?: string[];
  senderName?: string;
  senderRole?: string;
  agentId?: string;
  agent_id?: string;
  organization_id?: string;
  autoPromoteMemory?: boolean;
}

export interface KanikoBuildResponse {
  status: string;
  build_id?: string;
  template_id?: string;
  destination_image?: string;
  logs?: string[];
  [key: string]: unknown;
}

export interface SandboxLaunchResponse {
  status?: string;
  success?: boolean;
  sandboxId?: string;
  sandbox?: Record<string, unknown>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Integrations (GitHub OAuth/PAT + Claude OAuth/API Key) & Autonomous PR Runs
// ---------------------------------------------------------------------------

export interface IntegrationProviderStatus {
  connected: boolean;
  source: 'vault' | 'cluster_env' | 'none' | string;
  auth_mode?: string;
  masked_token?: string;
  metadata?: Record<string, unknown>;
  updated_at?: string;
}

export interface IntegrationsStatusResponse {
  organization_id: string;
  github: IntegrationProviderStatus;
  claude: IntegrationProviderStatus;
  openrouter?: IntegrationProviderStatus;
  oauth_config: {
    github_oauth_configured: boolean;
    github_client_id?: string | null;
    public_base_url: string;
  };
}

export interface GitHubRepoSummary {
  full_name: string;
  name: string;
  owner: string;
  private: boolean;
  default_branch: string;
  html_url: string;
  updated_at?: string;
}

export interface CodingRunRecord {
  id: string;
  organization_id: string;
  repo: string;
  base_branch: string;
  feature_branch: string;
  title: string;
  prompt: string;
  agent_id: string;
  model: string;
  execution_target: 'k8s-sandbox' | 'orchestrator-worker' | string;
  status:
    | 'queued'
    | 'cloning'
    | 'coding'
    | 'testing'
    | 'pushing'
    | 'pr_opened'
    | 'failed'
    | 'cancelled'
    | string;
  step?: string;
  pod_name?: string | null;
  commit_sha?: string | null;
  pr_url?: string | null;
  pr_number?: number | null;
  files_changed: string[];
  diff_stat?: string | null;
  error?: string | null;
  logs: string[];
  retried_from_run_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface GitHubOAuthStartResponse {
  authorize_url?: string;
  url?: string;
  state?: string;
  configured?: boolean;
  detail?: string;
  [key: string]: unknown;
}

export interface GitHubDeviceStartResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in?: number;
  interval?: number;
  [key: string]: unknown;
}

export interface GitHubDevicePollResponse {
  status: 'authorized' | 'connected' | 'pending' | 'slow_down' | 'expired' | 'error' | string;
  connected?: boolean;
  interval?: number;
  detail?: string;
  github?: IntegrationProviderStatus;
  [key: string]: unknown;
}

export interface ConnectClaudeCredentialPayload {
  token: string;
  auth_mode: 'oauth_token' | 'api_key';
  model?: string;
  organization_id?: string;
  verify?: boolean;
  user_email?: string;
  store_in_fuzekeys?: boolean;
}

export interface ClaudeConnectionTestResponse {
  ok?: boolean;
  connected?: boolean;
  status?: string;
  auth_mode?: string;
  model?: string;
  latency_ms?: number;
  response_preview?: string;
  detail?: string;
  error?: string;
  [key: string]: unknown;
}

export interface LaunchCodingRunPayload {
  repo: string;
  base_branch?: string;
  title: string;
  prompt: string;
  agent_id?: string;
  model?: string;
  execution_target?: 'k8s-sandbox' | 'orchestrator-worker';
  test_command?: string;
  organization_id?: string;
  project_id?: string;
  user_email?: string;
  fuzekeys_secret_ref?: string;
}

export interface RetryCodingRunPayload {
  title?: string;
  prompt?: string;
  base_branch?: string;
  model?: string;
  execution_target?: 'k8s-sandbox' | 'orchestrator-worker';
  test_command?: string;
}

export interface CodingRunPrCheck {
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface CodingRunPrFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string | null;
  patch_truncated?: boolean;
}

export interface CodingRunPrStatusResponse {
  run_id: string;
  repo: string;
  pr_number: number;
  title: string;
  html_url: string;
  state: 'open' | 'closed' | 'merged' | string;
  draft: boolean;
  merged: boolean;
  mergeable: boolean | null;
  mergeable_state: string;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  additions: number;
  deletions: number;
  changed_files: number;
  updated_at?: string | null;
  checks_summary: {
    total: number;
    passed: number;
    failed: number;
    pending: number;
  };
  checks: CodingRunPrCheck[];
  files: CodingRunPrFile[];
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function extractList<T>(data: unknown, fallbackKey?: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && fallbackKey) {
    const candidate = (data as Record<string, unknown>)[fallbackKey];
    if (Array.isArray(candidate)) return candidate as T[];
  }
  return [];
}

function decodeRangeBuffer(data: unknown): { bytesLength: number; previewText: string } {
  if (data instanceof ArrayBuffer) {
    const bytes = new Uint8Array(data);
    const previewBytes = bytes.slice(0, 1024);
    const previewText =
      typeof TextDecoder !== 'undefined'
        ? new TextDecoder('utf-8', { fatal: false }).decode(previewBytes)
        : Array.from(previewBytes, (b) => String.fromCharCode(b)).join('');
    return { bytesLength: bytes.byteLength, previewText };
  }
  if (data instanceof Uint8Array) {
    const previewBytes = data.slice(0, 1024);
    const previewText =
      typeof TextDecoder !== 'undefined'
        ? new TextDecoder('utf-8', { fatal: false }).decode(previewBytes)
        : Array.from(previewBytes, (b) => String.fromCharCode(b)).join('');
    return { bytesLength: data.byteLength, previewText };
  }
  if (typeof data === 'string') {
    return { bytesLength: data.length, previewText: data.slice(0, 1024) };
  }
  if (data !== null && data !== undefined) {
    const serialized = JSON.stringify(data);
    return { bytesLength: serialized.length, previewText: serialized.slice(0, 1024) };
  }
  return { bytesLength: 0, previewText: '' };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function normalizeTaskStatus(
  status?: string
): 'pending' | 'in_progress' | 'completed' | 'failed' | undefined {
  if (!status) return undefined;
  if (status === 'running') return 'in_progress';
  if (status === 'queued') return 'pending';
  if (
    status === 'pending' ||
    status === 'in_progress' ||
    status === 'completed' ||
    status === 'failed'
  ) {
    return status;
  }
  return 'in_progress';
}

async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed reading file'));
      reader.readAsDataURL(blob);
    });
  }
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return typeof btoa === 'function' ? btoa(binary) : '';
}

// ---------------------------------------------------------------------------
// Typed Studio API Client
// ---------------------------------------------------------------------------

export const studioApi = {
  // Bootstrap
  async bootstrap(organizationId = 'org_default'): Promise<StudioBootstrapResponse> {
    const res = await studioHttp.get<StudioBootstrapResponse>('/studio/bootstrap', {
      params: { organization_id: organizationId },
    });
    return res.data;
  },

  // Humans
  async listHumans(organizationId = 'org_default'): Promise<HumanCounterpart[]> {
    const res = await studioHttp.get('/studio/humans', {
      params: { organization_id: organizationId },
    });
    return extractList<HumanCounterpart>(res.data, 'humans');
  },

  async createHuman(human: Partial<HumanCounterpart>): Promise<HumanCounterpart> {
    const res = await studioHttp.post<HumanCounterpart | { human: HumanCounterpart }>(
      '/studio/humans',
      human
    );
    return 'human' in res.data ? res.data.human : res.data;
  },

  async updateHuman(
    id: string,
    patch: Partial<HumanCounterpart>
  ): Promise<HumanCounterpart> {
    const res = await studioHttp.put<HumanCounterpart | { human: HumanCounterpart }>(
      `/studio/humans/${encodeURIComponent(id)}`,
      patch
    );
    return 'human' in res.data ? res.data.human : res.data;
  },

  async deleteHuman(id: string): Promise<{ deleted: boolean; id: string }> {
    const res = await studioHttp.delete<{ deleted?: boolean; id?: string }>(
      `/studio/humans/${encodeURIComponent(id)}`
    );
    return { deleted: res.data?.deleted ?? true, id: res.data?.id ?? id };
  },

  // Squads
  async listSquads(organizationId = 'org_default'): Promise<StudioSquad[]> {
    const res = await studioHttp.get('/studio/squads', {
      params: { organization_id: organizationId },
    });
    return extractList<StudioSquad>(res.data, 'squads');
  },

  async createSquad(squad: Partial<StudioSquad>): Promise<StudioSquad> {
    const res = await studioHttp.post<StudioSquad | { squad: StudioSquad }>(
      '/studio/squads',
      squad
    );
    return 'squad' in res.data ? res.data.squad : res.data;
  },

  // Agents
  async listProviders(organizationId = 'org_default'): Promise<StudioProvider[]> {
    const res = await studioHttp.get<StudioProvider[] | { providers: StudioProvider[] }>(
      '/studio/providers',
      { params: { organization_id: organizationId } }
    );
    return Array.isArray(res.data) ? res.data : res.data.providers;
  },

  async testProvider(organizationId: string, providerId: string): Promise<{
    ok: boolean;
    provider_id: string;
    model: string | null;
    latency_ms: number;
  }> {
    const res = await studioHttp.post<{
      ok: boolean;
      provider_id: string;
      model: string | null;
      latency_ms: number;
    }>(`/studio/providers/${encodeURIComponent(providerId)}/test`, null, {
      params: { organization_id: organizationId },
    });
    return res.data;
  },

  async createProvider(payload: {
    name: string;
    model: string;
    credential_provider?: string | null;
    enabled?: boolean;
  }, organizationId = 'org_default'): Promise<StudioProvider> {
    const res = await studioHttp.post<StudioProvider>('/studio/providers', payload, {
      params: { organization_id: organizationId },
    });
    return res.data;
  },

  async updateProvider(
    providerId: string,
    patch: Partial<Pick<StudioProvider, 'name' | 'model' | 'credential_provider' | 'enabled'>>,
    organizationId = 'org_default'
  ): Promise<StudioProvider> {
    const res = await studioHttp.patch<StudioProvider>(
      `/studio/providers/${encodeURIComponent(providerId)}`,
      patch,
      { params: { organization_id: organizationId } }
    );
    return res.data;
  },

  async deleteProvider(providerId: string, organizationId = 'org_default'): Promise<{ deleted: boolean; id: string }> {
    const res = await studioHttp.delete<{ deleted: boolean; id: string }>(
      `/studio/providers/${encodeURIComponent(providerId)}`,
      { params: { organization_id: organizationId } }
    );
    return res.data;
  },

  async listConnectors(organizationId = 'org_default'): Promise<StudioConnector[]> {
    const res = await studioHttp.get<StudioConnector[]>('/studio/connectors', {
      params: { organization_id: organizationId },
    });
    return res.data;
  },

  async createConnector(payload: Pick<StudioConnector, 'name' | 'type' | 'endpoint' | 'description'>, organizationId = 'org_default'): Promise<StudioConnector> {
    const res = await studioHttp.post<StudioConnector>('/studio/connectors', payload, {
      params: { organization_id: organizationId },
    });
    return res.data;
  },

  async listAgents(organizationId = 'org_default'): Promise<StudioAgent[]> {
    const res = await studioHttp.get('/studio/agents', {
      params: { organization_id: organizationId },
    });
    return extractList<StudioAgent>(res.data, 'agents');
  },

  async createAgent(agent: Partial<StudioAgent>): Promise<StudioAgent> {
    const res = await studioHttp.post<StudioAgent | { agent: StudioAgent }>(
      '/studio/agents',
      agent
    );
    return 'agent' in res.data ? res.data.agent : res.data;
  },

  async updateAgent(
    id: string,
    patch: Partial<StudioAgent>
  ): Promise<StudioAgent> {
    const res = await studioHttp.put<StudioAgent | { agent: StudioAgent }>(
      `/studio/agents/${encodeURIComponent(id)}`,
      patch
    );
    return 'agent' in res.data ? res.data.agent : res.data;
  },

  async deleteAgent(id: string): Promise<{ deleted: boolean; id: string }> {
    const res = await studioHttp.delete<{ deleted?: boolean; id?: string }>(
      `/studio/agents/${encodeURIComponent(id)}`
    );
    return { deleted: res.data?.deleted ?? true, id: res.data?.id ?? id };
  },

  async getAgentEnvironment(agentId: string, organizationId = 'org_default'): Promise<AgentEnvironmentStatus> {
    const res = await studioHttp.get<AgentEnvironmentStatus>(
      `/studio/agents/${encodeURIComponent(agentId)}/environment`,
      { params: { organization_id: organizationId } }
    );
    return res.data;
  },

  async listAgentTerminals(agentId: string, organizationId = 'org_default'): Promise<AgentTerminal[]> {
    const res = await studioHttp.get<{ terminals: AgentTerminal[] }>(
      `/studio/agents/${encodeURIComponent(agentId)}/environment/terminals`,
      { params: { organization_id: organizationId } }
    );
    return res.data.terminals;
  },

  async openAgentTerminal(agentId: string, terminalId: string, organizationId = 'org_default'): Promise<void> {
    await studioHttp.post(
      `/studio/agents/${encodeURIComponent(agentId)}/environment/terminals`,
      { terminal_id: terminalId },
      { params: { organization_id: organizationId } }
    );
  },

  async runAgentTerminalCommand(agentId: string, terminalId: string, command: string, organizationId = 'org_default'): Promise<string> {
    const res = await studioHttp.post<{ output: string }>(
      `/studio/agents/${encodeURIComponent(agentId)}/environment/terminals/${encodeURIComponent(terminalId)}/commands`,
      { command },
      { params: { organization_id: organizationId } }
    );
    return res.data.output;
  },

  async getAgentTerminalOutput(agentId: string, terminalId: string, organizationId = 'org_default'): Promise<string> {
    const res = await studioHttp.get<{ output: string }>(
      `/studio/agents/${encodeURIComponent(agentId)}/environment/terminals/${encodeURIComponent(terminalId)}/output`,
      { params: { organization_id: organizationId } }
    );
    return res.data.output;
  },

  async closeAgentTerminal(agentId: string, terminalId: string, organizationId = 'org_default'): Promise<void> {
    await studioHttp.delete(
      `/studio/agents/${encodeURIComponent(agentId)}/environment/terminals/${encodeURIComponent(terminalId)}`,
      { params: { organization_id: organizationId } }
    );
  },

  // Agent Environment & Sandbox Configuration
  async getAgentEnv(agentId: string): Promise<AgentEnvConfiguration> {
    const res = await studioHttp.get<
      AgentEnvConfiguration | { envConfig: AgentEnvConfiguration }
    >(`/studio/agents/${encodeURIComponent(agentId)}/env`);
    return 'envConfig' in res.data ? res.data.envConfig : res.data;
  },

  async saveAgentEnv(
    agentId: string,
    payload: AgentEnvSavePayload
  ): Promise<{ status: string; agent?: StudioAgent; envConfig: AgentEnvConfiguration }> {
    const res = await studioHttp.put<
      StudioAgent | { status?: string; agent?: StudioAgent; envConfig?: AgentEnvConfiguration }
    >(`/studio/agents/${encodeURIComponent(agentId)}/env`, payload);
    const data = res.data;
    const isDirectAgent =
      Boolean(data) &&
      typeof data === 'object' &&
      'id' in data &&
      'humanName' in data;
    const agent = isDirectAgent
      ? (data as StudioAgent)
      : (data as { agent?: StudioAgent })?.agent;
    const envConfig =
      agent?.envConfig ??
      (data as { envConfig?: AgentEnvConfiguration })?.envConfig ??
      payload.envConfig;
    return {
      status: isDirectAgent ? 'saved' : ((data as { status?: string })?.status ?? 'saved'),
      agent,
      envConfig,
    };
  },

  async validateAgentEnv(
    agentId: string,
    envConfig: AgentEnvConfiguration
  ): Promise<EnvValidationResult> {
    const res = await studioHttp.post<EnvValidationResult>(
      `/studio/agents/${encodeURIComponent(agentId)}/env/validate`,
      { envConfig }
    );
    return res.data;
  },

  async applyAgentSandbox(
    agentId: string,
    envConfig: AgentEnvConfiguration
  ): Promise<Record<string, unknown>> {
    const res = await studioHttp.post<Record<string, unknown>>(
      `/studio/agents/${encodeURIComponent(agentId)}/sandbox/apply`,
      { envConfig }
    );
    return res.data;
  },

  // Agent Blueprints
  async listBlueprints(organizationId = 'org_default'): Promise<AgentBlueprintTemplate[]> {
    const res = await studioHttp.get('/studio/blueprints', {
      params: { organization_id: organizationId },
    });
    return extractList<AgentBlueprintTemplate>(res.data, 'blueprints');
  },

  async createBlueprint(
    bp: Partial<AgentBlueprintTemplate>
  ): Promise<AgentBlueprintTemplate> {
    const res = await studioHttp.post<
      AgentBlueprintTemplate | { blueprint: AgentBlueprintTemplate }
    >('/studio/blueprints', bp);
    return 'blueprint' in res.data ? res.data.blueprint : res.data;
  },

  async deleteBlueprint(id: string): Promise<{ deleted: boolean; id: string }> {
    const res = await studioHttp.delete<{ deleted?: boolean; id?: string }>(
      `/studio/blueprints/${encodeURIComponent(id)}`
    );
    return { deleted: res.data?.deleted ?? true, id: res.data?.id ?? id };
  },

  // Foundation Image Templates, Kaniko Builds & Sandboxes
  async listImageTemplates(): Promise<ImageTemplate[]> {
    const res = await studioHttp.get('/templates');
    return extractList<ImageTemplate>(res.data, 'templates');
  },

  async saveImageTemplate(
    tmpl: ImageTemplate
  ): Promise<{ status: string; template: ImageTemplate }> {
    const res = await studioHttp.post<{ status?: string; template?: ImageTemplate }>(
      '/templates',
      tmpl
    );
    return {
      status: res.data?.status ?? 'saved',
      template: res.data?.template ?? tmpl,
    };
  },

  async triggerKanikoBuild(templateId: string): Promise<KanikoBuildResponse> {
    const res = await studioHttp.post<KanikoBuildResponse>(
      `/templates/${encodeURIComponent(templateId)}/build`
    );
    return res.data;
  },

  async launchSandbox(
    templateId: string,
    agentName?: string
  ): Promise<SandboxLaunchResponse> {
    const res = await studioHttp.post<SandboxLaunchResponse>('/sandboxes/launch', {
      templateId,
      ...(agentName ? { agentName } : {}),
    });
    return res.data;
  },

  // Studio Tasks
  async listTasks(organizationId = 'org_default', includeArchived = false): Promise<StudioTaskRecord[]> {
    const res = await studioHttp.get('/studio/tasks', {
      params: { organization_id: organizationId, include_archived: includeArchived },
    });
    return extractList<StudioTaskRecord>(res.data, 'tasks');
  },

  async createTask(payload: CreateStudioTaskPayload): Promise<StudioTaskRecord> {
    const res = await studioHttp.post<StudioTaskRecord | { task: StudioTaskRecord }>(
      '/studio/tasks',
      payload
    );
    return 'task' in res.data ? res.data.task : res.data;
  },

  async updateTask(
    taskId: string,
    patch: Partial<StudioTaskRecord>,
    organizationId = 'org_default'
  ): Promise<StudioTaskRecord> {
    const normalizedPatch = {
      ...patch,
      ...(patch.status ? { status: normalizeTaskStatus(patch.status) } : {}),
    };
    const res = await studioHttp.patch<StudioTaskRecord | { task: StudioTaskRecord }>(
      `/studio/tasks/${encodeURIComponent(taskId)}`,
      normalizedPatch,
      { params: { organization_id: organizationId } }
    );
    return 'task' in res.data ? res.data.task : res.data;
  },

  async deleteTask(taskId: string, organizationId = 'org_default'): Promise<{ status: 'archived'; id: string }> {
    const res = await studioHttp.delete<{ status: 'archived'; id: string }>(
      `/studio/tasks/${encodeURIComponent(taskId)}`,
      { params: { organization_id: organizationId } }
    );
    return res.data;
  },

  async restoreTask(taskId: string, organizationId = 'org_default'): Promise<StudioTaskRecord> {
    const res = await studioHttp.post<StudioTaskRecord>(
      `/studio/tasks/${encodeURIComponent(taskId)}/restore`,
      null,
      { params: { organization_id: organizationId } }
    );
    return res.data;
  },

  // Studio Chat Threads
  async listChatMessages(threadId: string): Promise<StudioChatMessage[]> {
    const res = await studioHttp.get(
      `/studio/chat/${encodeURIComponent(threadId)}/messages`
    );
    return extractList<StudioChatMessage>(res.data, 'messages');
  },

  async sendChatMessage(
    payload: SendStudioChatPayload
  ): Promise<StudioChatSendResponse> {
    const threadId = payload.thread_id || payload.threadId || 'orchestrator';
    const res = await studioHttp.post<StudioChatSendResponse>('/studio/chat/send', {
      thread_id: threadId,
      content: payload.content,
      ...(payload.mention_agent_ids ? { mention_agent_ids: payload.mention_agent_ids } : {}),
      ...(payload.agent_id ? { agent_id: payload.agent_id } : {}),
      ...(payload.organization_id ? { organization_id: payload.organization_id } : {}),
    });
    return res.data;
  },

  async clearChatMessages(threadId: string): Promise<{ cleared: boolean; threadId: string }> {
    const res = await studioHttp.delete<{ cleared?: boolean; threadId?: string }>(
      `/studio/chat/${encodeURIComponent(threadId)}/messages`
    );
    return { cleared: res.data?.cleared ?? true, threadId: res.data?.threadId ?? threadId };
  },

  // Plain model conversation for an agent identity. These endpoints do not
  // enter the legacy RAG, task delegation, tool, or skill chat path.
  async listPlainAgentChatMessages(agentId: string, organizationId = 'org_default'): Promise<StudioChatMessage[]> {
    const tenantSelector = hostedTenantSelector();
    const res = await studioHttp.get(
      `/studio/agent-chat/${encodeURIComponent(agentId)}/messages`,
      {
        params: { organization_id: organizationId },
        ...(tenantSelector ? { headers: { 'X-Fuze-Tenant': tenantSelector } } : {}),
      }
    );
    return extractList<StudioChatMessage>(res.data, 'messages');
  },

  async sendPlainAgentChatMessage(
    agentId: string,
    content: string,
    organizationId = 'org_default'
  ): Promise<{ user_message: StudioChatMessage; reply_message: StudioChatMessage }> {
    const tenantSelector = hostedTenantSelector();
    const res = await studioHttp.post<{ user_message: StudioChatMessage; reply_message: StudioChatMessage }>(
      `/studio/agent-chat/${encodeURIComponent(agentId)}/send`,
      { content, organization_id: organizationId },
      tenantSelector ? { headers: { 'X-Fuze-Tenant': tenantSelector } } : undefined
    );
    return res.data;
  },

  // Multimodal S3 Storage & Byte-Range Streaming
  async getS3Quota(orgId = 'org_default'): Promise<S3QuotaResponse> {
    const res = await studioHttp.get<S3QuotaResponse>('/s3/quota', {
      params: { organization_id: orgId },
    });
    return res.data;
  },

  async listS3Assets(orgId = 'org_default', brainId?: string): Promise<S3AssetRecord[]> {
    const res = await studioHttp.get('/s3/assets', {
      params: {
        organization_id: orgId,
        ...(brainId ? { brain_id: brainId } : {}),
      },
    });
    return extractList<S3AssetRecord>(res.data, 'assets');
  },

  async initiateS3Multipart(
    payload: S3MultipartInitPayload
  ): Promise<Record<string, unknown>> {
    const res = await studioHttp.post<Record<string, unknown>>(
      '/s3/multipart/initiate',
      payload
    );
    return res.data;
  },

  async completeS3Multipart(
    payload: S3MultipartCompletePayload
  ): Promise<Record<string, unknown>> {
    const res = await studioHttp.post<Record<string, unknown>>(
      '/s3/multipart/complete',
      payload
    );
    return res.data;
  },

  async uploadS3Direct(
    payload: S3DirectUploadPayload | FormData
  ): Promise<S3AssetRecord | Record<string, unknown>> {
    if (typeof FormData !== 'undefined' && payload instanceof FormData) {
      const formFile = payload.get('file');
      const filename =
        (typeof payload.get('filename') === 'string' && String(payload.get('filename'))) ||
        (formFile instanceof File ? formFile.name : 'upload.bin');
      const body: Record<string, unknown> = {
        organization_id: String(payload.get('organization_id') || 'org_default'),
        brain_id: String(payload.get('brain_id') || 'brain_org_global'),
        filename,
        category: String(payload.get('category') || 'artifacts'),
        content_type:
          (formFile instanceof Blob && formFile.type) ||
          String(payload.get('content_type') || 'application/octet-stream'),
      };
      if (formFile instanceof Blob) {
        body.content_base64 = await blobToBase64(formFile);
      } else if (typeof formFile === 'string') {
        body.content_text = formFile;
      }
      const res = await studioHttp.post<S3AssetRecord | Record<string, unknown>>(
        '/s3/upload',
        body
      );
      return res.data;
    }

    const typedPayload = payload as S3DirectUploadPayload;
    const body: Record<string, unknown> = {
      organization_id: typedPayload.organization_id ?? 'org_default',
      brain_id: typedPayload.brain_id,
      filename: typedPayload.filename,
      content_type:
        typedPayload.content_type ??
        (typedPayload.file instanceof Blob && typedPayload.file.type
          ? typedPayload.file.type
          : 'application/octet-stream'),
      category: typedPayload.category ?? 'artifacts',
    };

    if (typedPayload.content_base64) {
      body.content_base64 = typedPayload.content_base64;
    } else if (typedPayload.content_text ?? typedPayload.content) {
      body.content_text = typedPayload.content_text ?? typedPayload.content;
    } else if (typedPayload.file instanceof Blob) {
      body.content_base64 = await blobToBase64(typedPayload.file);
    }

    const res = await studioHttp.post<S3AssetRecord | Record<string, unknown>>(
      '/s3/upload',
      body
    );
    return res.data;
  },

  async downloadS3Range(
    s3Key: string,
    startByte: number,
    endByte: number,
    orgId = 'org_default'
  ): Promise<S3RangeDownloadResult> {
    const started = nowMs();
    const res = await studioHttp.get<ArrayBuffer>('/s3/download', {
      params: {
        s3_key: s3Key,
        key: s3Key,
        organization_id: orgId,
      },
      headers: {
        Range: `bytes=${startByte}-${endByte}`,
      },
      responseType: 'arraybuffer',
      validateStatus: (status) => status >= 200 && status < 400,
    });
    const latencyMs = Math.max(1, Math.round(nowMs() - started));
    const { bytesLength, previewText } = decodeRangeBuffer(res.data);
    const headers = res.headers ?? {};
    const contentRange =
      String(headers['content-range'] ?? headers['Content-Range'] ?? '') ||
      `bytes ${startByte}-${Math.max(startByte, startByte + bytesLength - 1)}/*`;
    const etag = String(headers['etag'] ?? headers['ETag'] ?? '');

    return {
      status: res.status,
      contentRange,
      etag,
      bytesLength,
      previewText,
      latencyMs,
    };
  },

  // Authenticated WebSocket URL builder
  getWebSocketUrl(path = '/ws/multi-agent'): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    let base: string;
    if (IS_LOCAL) {
      base = `ws://localhost:8000/api${normalizedPath}`;
    } else if (typeof window !== 'undefined') {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      base = `${protocol}//${window.location.host}/apps/fuzeagent/api${normalizedPath}`;
    } else {
      base = `ws://localhost:8000/api${normalizedPath}`;
    }

    const token = getToken();
    if (!token) return base;
    const separator = base.includes('?') ? '&' : '?';
    return `${base}${separator}token=${encodeURIComponent(token)}`;
  },

  // Integrations (GitHub OAuth / Device Flow / PAT & Claude OAuth / API Key)
  async getIntegrationsStatus(orgId = 'org_default'): Promise<IntegrationsStatusResponse> {
    const res = await studioHttp.get<IntegrationsStatusResponse>('/integrations/status', {
      params: { organization_id: orgId },
    });
    return res.data;
  },

  async startGitHubOAuth(orgId = 'org_default'): Promise<GitHubOAuthStartResponse> {
    const res = await studioHttp.get<GitHubOAuthStartResponse>('/integrations/github/oauth/start', {
      params: { organization_id: orgId },
    });
    return res.data;
  },

  async startGitHubDeviceFlow(
    clientId?: string,
    orgId = 'org_default'
  ): Promise<GitHubDeviceStartResponse> {
    const res = await studioHttp.post<GitHubDeviceStartResponse>('/integrations/github/device/start', {
      organization_id: orgId,
      ...(clientId ? { client_id: clientId } : {}),
    });
    return res.data;
  },

  async pollGitHubDeviceFlow(
    deviceCode: string,
    clientId?: string,
    orgId = 'org_default'
  ): Promise<GitHubDevicePollResponse> {
    const res = await studioHttp.post<GitHubDevicePollResponse>('/integrations/github/device/poll', {
      device_code: deviceCode,
      organization_id: orgId,
      ...(clientId ? { client_id: clientId } : {}),
    });
    return res.data;
  },

  async connectGitHubToken(
    token: string,
    orgId = 'org_default',
    authMode = 'pat'
  ): Promise<Record<string, unknown>> {
    const res = await studioHttp.post<Record<string, unknown>>('/integrations/github/connect', {
      token,
      organization_id: orgId,
      auth_mode: authMode,
    });
    return res.data;
  },

  async listGitHubRepos(orgId = 'org_default', q?: string): Promise<GitHubRepoSummary[]> {
    const res = await studioHttp.get('/integrations/github/repos', {
      params: {
        organization_id: orgId,
        ...(q ? { q } : {}),
      },
    });
    const repos = extractList<GitHubRepoSummary>(res.data, 'repos');
    return repos.length > 0 ? repos : extractList<GitHubRepoSummary>(res.data, 'repositories');
  },

  async connectClaudeCredential(
    payload: ConnectClaudeCredentialPayload
  ): Promise<Record<string, unknown>> {
    const res = await studioHttp.post<Record<string, unknown>>('/integrations/claude/connect', {
      organization_id: payload.organization_id ?? 'org_default',
      ...payload,
    });
    return res.data;
  },

  async testClaudeConnection(orgId = 'org_default'): Promise<ClaudeConnectionTestResponse> {
    const res = await studioHttp.post<ClaudeConnectionTestResponse>('/integrations/claude/test', {
      organization_id: orgId,
    });
    return res.data;
  },

  async disconnectIntegration(
    provider: 'github' | 'claude' | 'openrouter',
    orgId = 'org_default'
  ): Promise<{ disconnected: boolean; provider: string }> {
    const res = await studioHttp.delete<{ disconnected?: boolean; provider?: string }>(
      `/integrations/${provider}`,
      {
        params: { organization_id: orgId },
      }
    );
    return {
      disconnected: res.data?.disconnected ?? true,
      provider: res.data?.provider ?? provider,
    };
  },

  // Autonomous Coding & Pull Request Runs
  async listCodingRuns(orgId = 'org_default'): Promise<CodingRunRecord[]> {
    const res = await studioHttp.get('/coding/runs', {
      params: { organization_id: orgId },
    });
    return extractList<CodingRunRecord>(res.data, 'runs');
  },

  async getCodingRun(runId: string, orgId = 'org_default'): Promise<CodingRunRecord> {
    const res = await studioHttp.get<CodingRunRecord | { run: CodingRunRecord }>(
      `/coding/runs/${encodeURIComponent(runId)}`,
      {
        params: { organization_id: orgId },
      }
    );
    return 'run' in res.data ? res.data.run : res.data;
  },

  async launchCodingRun(payload: LaunchCodingRunPayload): Promise<CodingRunRecord> {
    const res = await studioHttp.post<CodingRunRecord | { run: CodingRunRecord }>('/coding/runs', {
      organization_id: payload.organization_id ?? 'org_default',
      ...payload,
    });
    return 'run' in res.data ? res.data.run : res.data;
  },

  async cancelCodingRun(runId: string, orgId = 'org_default'): Promise<CodingRunRecord> {
    const res = await studioHttp.post<CodingRunRecord | { run: CodingRunRecord }>(
      `/coding/runs/${encodeURIComponent(runId)}/cancel`,
      { organization_id: orgId }
    );
    return 'run' in res.data ? res.data.run : res.data;
  },

  async retryCodingRun(
    runId: string,
    payload: RetryCodingRunPayload = {}
  ): Promise<CodingRunRecord> {
    const res = await studioHttp.post<CodingRunRecord | { run: CodingRunRecord }>(
      `/coding/runs/${encodeURIComponent(runId)}/retry`,
      payload
    );
    return 'run' in res.data ? res.data.run : res.data;
  },

  async getCodingRunPrStatus(runId: string): Promise<CodingRunPrStatusResponse> {
    const res = await studioHttp.get<CodingRunPrStatusResponse>(
      `/coding/runs/${encodeURIComponent(runId)}/pr-status`
    );
    return res.data;
  },

  // Studio Repository Projects (Repo + Team + General Coding Agent + FuzeKeys Identity)
  async listProjects(organizationId = 'org_default'): Promise<StudioProject[]> {
    const res = await studioHttp.get('/studio/projects', {
      params: { organization_id: organizationId },
    });
    return extractList<StudioProject>(res.data, 'projects');
  },

  async bootstrapRepoProject(
    payload: BootstrapRepoProjectPayload
  ): Promise<BootstrapRepoProjectResponse> {
    const res = await studioHttp.post<BootstrapRepoProjectResponse>(
      '/studio/projects/bootstrap-repo',
      {
        organization_id: payload.organization_id ?? 'org_default',
        ...payload,
      }
    );
    return res.data;
  },

  async deleteProject(projectId: string): Promise<{ deleted: boolean; id: string }> {
    const res = await studioHttp.delete<{ deleted?: boolean; id?: string }>(
      `/studio/projects/${encodeURIComponent(projectId)}`
    );
    return { deleted: res.data?.deleted ?? true, id: res.data?.id ?? projectId };
  },
};
