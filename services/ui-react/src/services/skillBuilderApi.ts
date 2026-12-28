import { authHeader, hostedTenantSelector } from '../lib/security/client';
import { ORCHESTRATOR_API_BASE } from './studioApi';

const API_ROOT = `${ORCHESTRATOR_API_BASE}/skillbuilder`;

export type SkillScope = 'owned' | 'shared';
export type SkillPermission = 'owner' | 'manager' | 'view' | 'use' | 'edit' | null;
export type SkillFieldType = 'text' | 'number' | 'boolean' | 'date' | 'single_choice' | 'multi_choice' | 'link';
export interface SkillFieldOption { id: string; label: string; }
export interface SkillFieldDefinition {
  id: string; name: string; type: SkillFieldType; required?: boolean;
  options?: SkillFieldOption[]; value?: unknown; [key: string]: unknown;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  ownerType: 'person' | 'agent' | 'organization';
  ownerId?: string;
  ownerName?: string;
  state: 'draft' | 'published' | 'archived' | 'deleted';
  revision: number;
  updatedAt?: string;
  permission: SkillPermission;
  isOwner: boolean;
  canManage: boolean;
  canEdit: boolean;
  canPublish: boolean;
  canCopy: boolean;
  latestVersion?: number | null;
}

export interface SkillVersion {
  version: number;
  document: string;
  note?: string;
  createdAt?: string;
}

export interface SkillRecord extends SkillSummary {
  document: string;
  versions: SkillVersion[];
}

export interface SkillListResponse {
  items: SkillSummary[];
  nextCursor?: string | null;
}

export interface SkillBuilderAvailability { enabled: boolean; flag: 'fuzeagent.skill-builder.enabled'; }

function isTenantScopedPath(path: string): boolean {
  return path === '/skills' || path.startsWith('/skills?') || path.startsWith('/skills/');
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(authHeader())) headers.set(key, value);
  // The host bridge value is an untrusted tenant selector. Backend auth must
  // verify it with FuzeFront Security before using the returned tenant ID.
  // Strip caller-supplied values so only the host session can populate it.
  headers.delete('X-Fuze-Tenant');
  if (isTenantScopedPath(path)) {
    const tenantSelector = hostedTenantSelector();
    if (tenantSelector) headers.set('X-Fuze-Tenant', tenantSelector);
  }
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${API_ROOT}${path}`, { ...init, headers });
  if (!response.ok) {
    let detail = '';
    try {
      const payload = await response.json();
      detail = typeof payload.detail === 'string' ? payload.detail
        : payload.error === 'feature_disabled' || payload.detail?.error === 'feature_disabled' ? 'feature_disabled' : '';
    } catch {
      // Keep the status as the authoritative error when the server has no JSON body.
    }
    const error = new Error(detail === 'feature_disabled' ? 'SkillBuilder is disabled by the current release flag.' : detail || `SkillBuilder request failed (${response.status})`);
    Object.assign(error, { status: response.status });
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function normalizeSummary(raw: any): SkillSummary {
  return {
    id: raw.id,
    name: raw.fields?.name ?? raw.name ?? '',
    description: raw.fields?.description ?? raw.description ?? '',
    ownerType: raw.owner?.type ?? raw.owner_type ?? 'person',
    ownerId: raw.owner?.id ?? raw.owner_id,
    ownerName: raw.owner_name,
    state: raw.state,
    revision: raw.revision,
    updatedAt: raw.updated_at ?? raw.updatedAt,
    permission: raw.permission ?? null,
    isOwner: Boolean(raw.is_owner ?? raw.isOwner),
    canManage: Boolean(raw.can_manage ?? raw.canManage),
    canEdit: Boolean(raw.can_edit ?? raw.canEdit),
    canPublish: Boolean(raw.can_publish ?? raw.canPublish),
    canCopy: Boolean(raw.can_copy ?? raw.canCopy),
    latestVersion: raw.latest_version ?? raw.latestVersion ?? null,
  };
}

function normalizeVersion(raw: any): SkillVersion {
  return { version: raw.version, document: raw.document, note: raw.note, createdAt: raw.created_at ?? raw.createdAt };
}

function normalizeSkill(raw: any, versions: SkillVersion[] = []): SkillRecord {
  const normalizedVersions = (raw.versions ?? versions).map(normalizeVersion);
  const summary = normalizeSummary(raw);
  return {
    ...summary,
    latestVersion: summary.latestVersion ?? normalizedVersions.at(-1)?.version ?? null,
    document: raw.document,
    versions: normalizedVersions,
  };
}

async function loadVersions(id: string): Promise<SkillVersion[]> {
  const result = await request<{ items: any[] }>(`/skills/${encodeURIComponent(id)}/versions`);
  return result.items.map(normalizeVersion);
}

async function normalizeWithVersions(raw: any): Promise<SkillRecord> {
  const versions = await loadVersions(raw.id);
  return normalizeSkill(raw, versions);
}

export const skillBuilderApi = {
  availability: () => request<SkillBuilderAvailability>('/status'),
  customFieldCatalog: async () => request<{ items: SkillFieldDefinition[] }>('/catalog/custom-fields'),
  list: async (scope: SkillScope) => {
    const result = await request<{ items: any[]; next_cursor?: string | null }>(`/skills?scope=${scope}`);
    return { items: result.items.map(normalizeSummary), nextCursor: result.next_cursor } satisfies SkillListResponse;
  },
  get: async (id: string) => {
    const raw = await request<any>(`/skills/${encodeURIComponent(id)}`);
    return normalizeWithVersions(raw);
  },
  create: async (document: string, owner?: { type: 'person' | 'agent' | 'organization'; id?: string }) =>
    normalizeSkill(await request<any>('/skills', {
      method: 'POST', body: JSON.stringify({ document, owner: owner ?? { type: 'person' } }),
    })),
  copy: async (id: string, version?: number) => normalizeSkill(await request<any>(`/skills/${encodeURIComponent(id)}/copy`, {
    method: 'POST', body: JSON.stringify(version ? { version } : {}),
  })),
  saveDraft: async (id: string, document: string, expectedRevision: number) =>
    normalizeWithVersions(await request<any>(`/skills/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ document, expected_revision: expectedRevision }),
    })),
  publish: async (id: string, expectedRevision: number) =>
    normalizeWithVersions(await request<any>(`/skills/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision }),
    })),
  restore: async (id: string, version: number, note: string, mode: 'draft' | 'publish', expectedRevision: number) =>
    normalizeWithVersions(await request<any>(`/skills/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ version, note, mode, expected_revision: expectedRevision }),
    })),
  lifecycle: async (id: string, action: 'archive' | 'unarchive' | 'delete', expectedRevision: number) => {
    if (action === 'delete') {
      await request<void>(`/skills/${encodeURIComponent(id)}/delete`, {
        method: 'POST', body: JSON.stringify({ expected_revision: expectedRevision }),
      });
      return undefined;
    }
    return normalizeWithVersions(await request<any>(`/skills/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision }),
    }));
  },
};
