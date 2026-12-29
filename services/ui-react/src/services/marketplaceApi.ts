import { authHeader, hostedTenantSelector } from '../lib/security/client';
import { ORCHESTRATOR_API_BASE } from './studioApi';

const API_ROOT = `${ORCHESTRATOR_API_BASE}/marketplace`;

export type MarketplaceCapabilityName = 'view' | 'copy' | 'use' | 'edit' | 'publish' | 'public';
export interface MarketplaceCapabilities extends Record<MarketplaceCapabilityName, boolean> {
  readPublished: boolean;
}
export type MarketplaceScanStatus = 'not_scanned' | 'unavailable' | 'pending' | 'passed' | 'failed';

export interface MarketplaceAvailability {
  enabled: boolean;
  flag: 'fuzeagent.marketplace.enabled';
}

export interface MarketplaceListing {
  id: string;
  type: 'skill';
  title: string;
  summary: string;
  publisher: { id: string; displayName: string };
  source: { id: string; version: number; digest: string };
  sourceCapabilities: MarketplaceCapabilities;
  effectiveCapabilities: MarketplaceCapabilities;
  requiredConfiguration: unknown;
  compatibility: unknown;
  scan: { status: MarketplaceScanStatus; scanner?: string | null; scannedAt?: string | null };
  tags: string[];
  publishedAt?: string;
  canWithdraw: boolean;
  snapshot?: { document: string };
}

export interface MarketplaceListResponse {
  items: MarketplaceListing[];
  nextCursor: string | null;
}

export interface MarketplaceInstall {
  installId: string;
  listingId: string;
  type: 'skill';
  source: { id: string; version: number; digest: string };
  installedAsset: { id: string; type: 'skill' };
  installedAt: string;
  idempotentReplay?: boolean;
}

export interface MarketplacePublishRequest {
  source: { type: 'skill'; id: string; version: number };
  visibility: 'public';
  metadata?: { title?: string; summary?: string; tags?: string[] };
}

export class MarketplaceApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = 'MarketplaceApiError';
  }
}

function normalizeCapabilities(raw: unknown): MarketplaceCapabilities {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    view: value.view === true,
    readPublished: value.read_published === true || value.readPublished === true,
    copy: value.copy === true,
    use: value.use === true,
    edit: value.edit === true,
    publish: value.publish === true,
    public: value.public === true,
  };
}

function normalizeListing(raw: any): MarketplaceListing {
  return {
    id: String(raw.id),
    type: 'skill',
    title: String(raw.title ?? ''),
    summary: String(raw.summary ?? ''),
    publisher: {
      id: String(raw.publisher?.id ?? ''),
      displayName: String(raw.publisher?.display_name ?? raw.publisher?.displayName ?? 'FuzeAgent user'),
    },
    source: {
      id: String(raw.source?.id ?? ''),
      version: Number(raw.source?.version ?? 0),
      digest: String(raw.source?.digest ?? ''),
    },
    sourceCapabilities: normalizeCapabilities(raw.source_capabilities),
    effectiveCapabilities: normalizeCapabilities(raw.effective_capabilities),
    requiredConfiguration: raw.required_configuration ?? {},
    compatibility: raw.compatibility ?? {},
    scan: {
      status: (raw.scan?.status ?? 'unavailable') as MarketplaceScanStatus,
      scanner: raw.scan?.scanner ?? null,
      scannedAt: raw.scan?.scanned_at ?? raw.scan?.scannedAt ?? null,
    },
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    publishedAt: raw.published_at ?? raw.publishedAt,
    canWithdraw: raw.can_withdraw === true,
    snapshot: raw.snapshot && typeof raw.snapshot.document === 'string'
      ? { document: raw.snapshot.document }
      : undefined,
  };
}

function normalizeInstall(raw: any): MarketplaceInstall {
  return {
    installId: String(raw.install_id),
    listingId: String(raw.listing_id),
    type: 'skill',
    source: {
      id: String(raw.source?.id ?? ''),
      version: Number(raw.source?.version ?? 0),
      digest: String(raw.source?.digest ?? ''),
    },
    installedAsset: {
      id: String(raw.installed_asset?.id ?? ''),
      type: 'skill',
    },
    installedAt: String(raw.installed_at ?? ''),
    idempotentReplay: raw.idempotent_replay === true,
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(authHeader())) headers.set(key, value);
  // This is only a host-provided tenant selector. The service must verify it
  // against the authenticated FuzeFront session before using it.
  headers.delete('X-Fuze-Tenant');
  const tenant = hostedTenantSelector();
  if (tenant) headers.set('X-Fuze-Tenant', tenant);
  headers.set('Accept', 'application/json');
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  let response: Response;
  try {
    response = await fetch(`${API_ROOT}${path}`, { ...init, headers });
  } catch {
    throw new MarketplaceApiError('Marketplace is unreachable. Your changes were not saved.', 0);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const payload = await response.json();
      detail = typeof payload.detail === 'string' ? payload.detail
        : typeof payload.error === 'string' ? payload.error : '';
    } catch {
      // Keep HTTP status as the authoritative failure when no JSON is returned.
    }
    throw new MarketplaceApiError(detail || `Marketplace request failed (${response.status}).`, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const marketplaceApi = {
  availability: (): Promise<MarketplaceAvailability> =>
    request<MarketplaceAvailability>('/status'),

  list: async (query = '', cursor?: string | null, limit = 25): Promise<MarketplaceListResponse> => {
    const params = new URLSearchParams({ type: 'skill', limit: String(limit) });
    if (query.trim()) params.set('q', query.trim());
    if (cursor) params.set('cursor', cursor);
    const raw = await request<{ items: any[]; next_cursor?: string | null }>(`/listings?${params.toString()}`);
    return { items: raw.items.map(normalizeListing), nextCursor: raw.next_cursor ?? null };
  },

  get: async (id: string): Promise<MarketplaceListing> =>
    normalizeListing(await request<any>(`/listings/${encodeURIComponent(id)}`)),

  publish: async (input: MarketplacePublishRequest): Promise<MarketplaceListing> =>
    normalizeListing(await request<any>('/listings', {
      method: 'POST',
      body: JSON.stringify(input),
    })),

  install: async (id: string, idempotencyKey: string): Promise<MarketplaceInstall> =>
    normalizeInstall(await request<any>(`/listings/${encodeURIComponent(id)}/installs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({}),
    })),

  installs: async (cursor?: string | null, limit = 25): Promise<{ items: MarketplaceInstall[]; nextCursor: string | null }> => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    const raw = await request<{ items: any[]; next_cursor?: string | null }>(`/installs?${params.toString()}`);
    return { items: raw.items.map(normalizeInstall), nextCursor: raw.next_cursor ?? null };
  },

  withdraw: (id: string): Promise<void> => request<void>(`/listings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
