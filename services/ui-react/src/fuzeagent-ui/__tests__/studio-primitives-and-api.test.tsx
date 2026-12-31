import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import {
  AgentAvatar,
  StatusBadge,
  KpiCard,
  SearchFilterBar,
  SlideOverDrawer,
  StudioModal,
  ToastBanner,
  EmptyState,
} from '../components';
import { useStudioState } from '../hooks/useStudioState';
import { studioApi, studioHttp, type StudioTaskRecord } from '../../services/studioApi';
import {
  DEFAULT_HUMAN_COUNTERPARTS,
  DEFAULT_SQUADS,
  DEFAULT_STUDIO_AGENTS,
} from '../studioTypes';
import { DEFAULT_AGENT_TEMPLATES } from '../../services/templateRegistry';

describe('FuzeAgent Studio 3.0 Reusable Primitives', () => {
  it('renders AgentAvatar safely as a data-URI <img> without inline raw SVG injection', () => {
    const { container } = render(
      <AgentAvatar name="John" idSeed="python-dev" paletteIndex={0} size="md" />
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(img?.getAttribute('width')).toBe('44');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('renders StatusBadge, KpiCard, SearchFilterBar, ToastBanner, and EmptyState', () => {
    const onSearchChange = vi.fn();
    const onDismiss = vi.fn();
    const onAction = vi.fn();

    render(
      <div>
        <StatusBadge status="running" label="Running" pulse />
        <KpiCard label="Active Pods" value={12} subtitle="All healthy" />
        <SearchFilterBar
          searchQuery=""
          onSearchChange={onSearchChange}
          searchPlaceholder="Filter agents..."
          filters={[
            { id: 'all', label: 'All', count: 5 },
            { id: 'backend', label: 'Backend', count: 2 },
          ]}
          activeFilter="all"
          onFilterChange={() => {}}
        />
        <ToastBanner
          message="Saved environment config"
          tone="success"
          title="Synced"
          onDismiss={onDismiss}
        />
        <EmptyState
          title="No Matching Sandboxes"
          description="Try clearing your filter criteria."
          actionLabel="Reset Filters"
          onAction={onAction}
        />
      </div>
    );

    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText('Active Pods')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('Saved environment config')).toBeTruthy();
    expect(screen.getByText('No Matching Sandboxes')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Filter agents...'), {
      target: { value: 'John' },
    });
    expect(onSearchChange).toHaveBeenCalledWith('John');

    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('supports SlideOverDrawer and StudioModal open/close semantics', () => {
    const onCloseDrawer = vi.fn();
    const onCloseModal = vi.fn();

    render(
      <div>
        <SlideOverDrawer open title="Agent Inspector" onClose={onCloseDrawer}>
          <div>Inspector Body</div>
        </SlideOverDrawer>
        <StudioModal open title="Create Counterpart" onClose={onCloseModal}>
          <div>Modal Body</div>
        </StudioModal>
      </div>
    );

    expect(screen.getByText('Agent Inspector')).toBeTruthy();
    expect(screen.getByText('Inspector Body')).toBeTruthy();
    expect(screen.getByText('Create Counterpart')).toBeTruthy();
    expect(screen.getByText('Modal Body')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseDrawer).toHaveBeenCalled();
    expect(onCloseModal).toHaveBeenCalled();
  });
});

describe('studioApi Contract Alignment & useStudioState Hook', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scopes task status updates to the selected organization', async () => {
    const patchSpy = vi.spyOn(studioHttp, 'patch').mockResolvedValueOnce({
      data: { id: 'task-1', status: 'completed' },
    });

    await studioApi.updateTask('task-1', { status: 'completed' }, 'org-tenant-1');

    expect(patchSpy).toHaveBeenCalledWith(
      '/studio/tasks/task-1',
      expect.objectContaining({ status: 'completed' }),
      { params: { organization_id: 'org-tenant-1' } }
    );
  });

  it('posts sendChatMessage to /studio/chat/send with thread_id', async () => {
    const postSpy = vi.spyOn(studioHttp, 'post').mockResolvedValueOnce({
      data: {
        user_message: {
          id: 'm1',
          threadId: 'orchestrator',
          role: 'user',
          senderName: 'You',
          content: '@john review API',
          timestamp: '10:00 UTC',
        },
        reply_message: {
          id: 'm2',
          threadId: 'orchestrator',
          role: 'orchestrator',
          senderName: 'FuzeAgent Orchestrator',
          content: 'Dispatched subtask to @john',
          timestamp: '10:00 UTC',
        },
        created_tasks: [],
        promoted_insights: [],
      },
    } as never);

    const res = await studioApi.sendChatMessage({
      threadId: 'orchestrator',
      content: '@john review API',
      mention_agent_ids: ['python-dev'],
    });

    expect(postSpy).toHaveBeenCalledWith(
      '/studio/chat/send',
      expect.objectContaining({
        thread_id: 'orchestrator',
        content: '@john review API',
        mention_agent_ids: ['python-dev'],
      })
    );
    expect(res.reply_message.content).toContain('@john');
  });

  it('encodes uploadS3Direct as JSON S3DirectUploadRequest', async () => {
    const postSpy = vi.spyOn(studioHttp, 'post').mockResolvedValueOnce({
      data: {
        s3_uri: 's3://fuzeagent-org-default/brains/brain_agent_python-dev/avatars/john.svg',
      },
    } as never);

    const res = await studioApi.uploadS3Direct({
      organization_id: 'org_default',
      brain_id: 'brain_agent_python-dev',
      filename: 'john.svg',
      content_type: 'image/svg+xml',
      category: 'avatars',
      content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });

    expect(postSpy).toHaveBeenCalledWith(
      '/s3/upload',
      expect.objectContaining({
        organization_id: 'org_default',
        brain_id: 'brain_agent_python-dev',
        filename: 'john.svg',
        content_text: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        category: 'avatars',
      })
    );
    expect(res.s3_uri).toContain('john.svg');
  });

  it('hydrates useStudioState from studioApi.bootstrap and persists addHuman', async () => {
    vi.spyOn(studioApi, 'bootstrap').mockResolvedValueOnce({
      organization_id: 'org_default',
      squads: DEFAULT_SQUADS,
      humans: DEFAULT_HUMAN_COUNTERPARTS,
      agents: DEFAULT_STUDIO_AGENTS,
      blueprints: DEFAULT_AGENT_TEMPLATES,
      tasks: [],
      stats: { total_agents: DEFAULT_STUDIO_AGENTS.length },
      storage_mode: 'postgres',
    });

    vi.spyOn(studioApi, 'createHuman').mockResolvedValueOnce({
      id: 'human-elena-vance',
      name: 'Elena Vance',
      title: 'Principal Architect',
      department: 'Platform',
      email: 'elena@fuzeone.io',
      initials: 'EV',
      color: '#10B981',
      role: 'lead',
      overseesSquadIds: ['squad-platform'],
      pairedAgentIds: [],
      approvalAuthority: 'Architecture Sign-off',
      status: 'online',
    });

    const { result } = renderHook(() => useStudioState('org_default'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.backendConnected).toBe(true);
    expect(result.current.storageMode).toBe('postgres');

    await act(async () => {
      await result.current.addHuman({ name: 'Elena Vance', title: 'Principal Architect' });
    });

    expect(result.current.humans.some((h) => h.id === 'human-elena-vance')).toBe(true);
  });

  it('keeps an offline task dispatch pending instead of reporting it as running', async () => {
    vi.spyOn(studioApi, 'bootstrap').mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(studioApi, 'createTask').mockRejectedValueOnce(new Error('offline'));

    const { result } = renderHook(() => useStudioState('org_default'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let task: StudioTaskRecord | undefined;
    await act(async () => {
      task = await result.current.dispatchTask({
        title: 'Synthetic team task',
        description: 'Verify truthful offline status',
        assignedAgentId: 'python-dev',
      });
    });

    expect(task?.status).toBe('pending');
    expect(task?.progress).toBe(0);
    expect(task?.logs[0]).toContain('not started');
    expect(result.current.toast?.message).toContain('was not started');
  });

  it('keeps a persisted Studio task pending when no runtime agent is linked', async () => {
    const persistedTask = {
      id: 'studio-task-unmapped',
      title: 'Synthetic team task',
      description: 'Verify unmapped runtime status',
      priority: 'HIGH',
      executionMode: 'Sequential Pipeline',
      memoryScope: 'Tier 1-4 Full Hierarchy',
      assignedPods: ['python-dev'],
      assignedAgentId: 'python-dev',
      status: 'pending',
      progress: 0,
      logs: [],
      createdAt: '2026-12-28T00:00:00Z',
      updatedAt: '2026-12-28T00:00:00Z',
    };
    vi.spyOn(studioApi, 'bootstrap').mockResolvedValueOnce({
      organization_id: 'org_default',
      squads: DEFAULT_SQUADS,
      humans: DEFAULT_HUMAN_COUNTERPARTS,
      agents: DEFAULT_STUDIO_AGENTS,
      blueprints: DEFAULT_AGENT_TEMPLATES,
      tasks: [],
      stats: {},
      storage_mode: 'postgres',
    });
    const createTaskSpy = vi
      .spyOn(studioApi, 'createTask')
      .mockResolvedValueOnce(persistedTask);

    const { result } = renderHook(() => useStudioState('org_default'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let task: StudioTaskRecord | undefined;
    await act(async () => {
      task = await result.current.dispatchTask({
        title: persistedTask.title,
        description: persistedTask.description,
        assignedAgentId: 'python-dev',
        assignedPods: ['python-dev'],
      });
    });

    expect(task?.id).toBe(persistedTask.id);
    expect(task?.status).toBe('pending');
    expect(task?.progress).toBe(0);
    expect(result.current.toast?.message).toContain('Runtime agent is not linked');
    expect(result.current.toast?.message).toContain('it was not started');
    expect(createTaskSpy).toHaveBeenCalledTimes(1);
  });
});
