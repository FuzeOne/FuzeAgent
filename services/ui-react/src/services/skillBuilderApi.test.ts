import { afterEach, describe, expect, it, vi } from 'vitest';
import { request, skillBuilderApi } from './skillBuilderApi';

describe('SkillBuilder API contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__;
  });

  it('reads runtime availability while the feature gate is off', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      enabled: false, flag: 'fuzeagent.skill-builder.enabled',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(skillBuilderApi.availability()).resolves.toEqual({
      enabled: false, flag: 'fuzeagent.skill-builder.enabled',
    });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/skillbuilder\/status$/);
  });

  it('forwards only the host session tenant as a selector hint for product requests', async () => {
    (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__ = {
      session: { tenantId: 'tenant-from-host' },
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.list('owned');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/skillbuilder\/skills\?scope=owned$/);
    expect(new Headers(init.headers).get('X-Fuze-Tenant')).toBe('tenant-from-host');
  });

  it('omits the tenant selector when the host session tenant is absent', async () => {
    (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__ = { session: {} };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.list('owned');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has('X-Fuze-Tenant')).toBe(false);
  });

  it('replaces a forged tenant selector with the host session selector', async () => {
    (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__ = {
      session: { tenantId: ' tenant-from-host ' },
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await request('/skills?scope=owned', { headers: { 'X-Fuze-Tenant': 'tenant-forged' } });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('X-Fuze-Tenant')).toBe('tenant-from-host');
  });

  it('removes a forged tenant selector when the host session tenant is absent', async () => {
    (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__ = { session: {} };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await request('/skills?scope=owned', { headers: { 'X-Fuze-Tenant': 'tenant-forged' } });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has('X-Fuze-Tenant')).toBe(false);
  });

  it('sends tenant selectors only to product endpoints, not status or catalog', async () => {
    (window as unknown as Record<string, unknown>).__FRONTFUSE_CONTEXT__ = {
      session: { tenantId: 'tenant-from-host' },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ enabled: true, flag: 'fuzeagent.skill-builder.enabled' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.availability();
    await skillBuilderApi.customFieldCatalog();
    await skillBuilderApi.list('owned');
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has('X-Fuze-Tenant')).toBe(false);
    expect(new Headers(fetchMock.mock.calls[1][1].headers).has('X-Fuze-Tenant')).toBe(false);
    expect(new Headers(fetchMock.mock.calls[2][1].headers).get('X-Fuze-Tenant')).toBe('tenant-from-host');
  });

  it('uses shared scope and the server copy endpoint with the selected version', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'copy-1', state: 'draft', revision: 1, document: '---\nname: Copied\n---\nBody',
        owner: { type: 'person', id: 'user-1' }, is_owner: true, can_manage: false,
        can_edit: true, can_publish: true, can_copy: false,
      }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.list('shared');
    const copy = await skillBuilderApi.copy('skill-1', 4);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/skillbuilder\/skills\?scope=shared$/);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/skillbuilder\/skills\/skill-1\/copy$/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ version: 4 });
    expect(copy).toMatchObject({ isOwner: true, canEdit: true, canPublish: true, canCopy: false });
  });

  it('loads canonical detail and version history, deriving latestVersion from returned versions', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'skill-1', state: 'published', revision: 2, document: '---\nname: Skill\n---\nBody',
        owner: { type: 'organization', id: 'org-1' }, permission: 'manager',
        is_owner: false, can_manage: true, can_edit: true, can_publish: true, can_copy: true,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [
        { version: 1, document: 'v1', created_at: '2026-01-01T00:00:00Z' },
        { version: 2, document: 'v2', note: 'Current', created_at: '2026-01-02T00:00:00Z' },
      ] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const skill = await skillBuilderApi.get('skill-1');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      expect.stringMatching(/\/skills\/skill-1$/), expect.stringMatching(/\/skills\/skill-1\/versions$/),
    ]);
    expect(skill).toMatchObject({ permission: 'manager', isOwner: false, canManage: true, canEdit: true,
      canPublish: true, canCopy: true, latestVersion: 2, versions: [{ version: 1 }, { version: 2, note: 'Current' }] });
  });

  it('matches create, draft, publish, and restore methods and request bodies', async () => {
    const document = '---\nname: Skill\n---\nBody';
    const skillResponse = (state = 'draft') => new Response(JSON.stringify({
      id: 'skill-1', state, revision: 2, document, owner: { type: 'person', id: 'user-1' },
      permission: 'owner', is_owner: true, can_manage: false, can_edit: true,
      can_publish: true, can_copy: true, latest_version: state === 'published' ? 2 : null,
    }), { status: 201 });
    const versionsResponse = () => new Response(JSON.stringify({ items: [
      { version: 1, document: 'v1' }, { version: 2, document: 'v2' },
    ] }), { status: 200 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(skillResponse())
      .mockResolvedValueOnce(skillResponse())
      .mockResolvedValueOnce(versionsResponse())
      .mockResolvedValueOnce(skillResponse('published'))
      .mockResolvedValueOnce(versionsResponse())
      .mockResolvedValueOnce(skillResponse())
      .mockResolvedValueOnce(versionsResponse());
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.create(document);
    const draft = await skillBuilderApi.saveDraft('skill-1', document, 1);
    expect(draft.latestVersion).toBe(2);
    await skillBuilderApi.publish('skill-1', 2);
    await skillBuilderApi.restore('skill-1', 1, 'Rollback', 'draft', 3);
    const requests = fetchMock.mock.calls;
    expect(requests.map(call => [String(call[0]).replace(/^.*\/api\/skillbuilder/, ''), call[1]?.method ?? 'GET'])).toEqual([
      ['/skills', 'POST'], ['/skills/skill-1/draft', 'PUT'], ['/skills/skill-1/versions', 'GET'],
      ['/skills/skill-1/publish', 'POST'], ['/skills/skill-1/versions', 'GET'],
      ['/skills/skill-1/restore', 'POST'], ['/skills/skill-1/versions', 'GET'],
    ]);
    expect(JSON.parse(requests[0][1].body)).toEqual({ document, owner: { type: 'person' } });
    expect(JSON.parse(requests[1][1].body)).toEqual({ document, expected_revision: 1 });
    expect(JSON.parse(requests[3][1].body)).toEqual({ expected_revision: 2 });
    expect(JSON.parse(requests[5][1].body)).toEqual({ version: 1, note: 'Rollback', mode: 'draft', expected_revision: 3 });
  });

  it('matches archive, unarchive, and soft-delete routes with revision bodies', async () => {
    const skill = { id: 'skill-1', state: 'archived', revision: 3, document: '---\nname: Skill\n---\nBody',
      owner: { type: 'person', id: 'user-1' }, permission: 'owner', is_owner: true,
      can_manage: false, can_edit: true, can_publish: true, can_copy: false };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(skill), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ version: 1, document: 'v1' }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...skill, state: 'published' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ version: 1, document: 'v1' }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await skillBuilderApi.lifecycle('skill-1', 'archive', 2);
    await skillBuilderApi.lifecycle('skill-1', 'unarchive', 3);
    await skillBuilderApi.lifecycle('skill-1', 'delete', 4);
    const requests = fetchMock.mock.calls;
    expect(requests.map(call => [String(call[0]).replace(/^.*\/api\/skillbuilder/, ''), call[1]?.method ?? 'GET'])).toEqual([
      ['/skills/skill-1/archive', 'POST'], ['/skills/skill-1/versions', 'GET'],
      ['/skills/skill-1/unarchive', 'POST'], ['/skills/skill-1/versions', 'GET'],
      ['/skills/skill-1/delete', 'POST'],
    ]);
    expect(JSON.parse(requests[0][1].body)).toEqual({ expected_revision: 2 });
    expect(JSON.parse(requests[2][1].body)).toEqual({ expected_revision: 3 });
    expect(JSON.parse(requests[4][1].body)).toEqual({ expected_revision: 4 });
  });

  it('surfaces disabled responses as 503 without treating them as success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'feature_disabled' }), { status: 503 })));
    await expect(skillBuilderApi.list('owned')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('disabled') });
  });

  it('keeps network failures as rejected requests', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(skillBuilderApi.list('shared')).rejects.toThrow('Failed to fetch');
  });
});
