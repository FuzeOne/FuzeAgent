import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OrgChartFlowCanvas } from '../OrgChartFlowCanvas';
import { AgentsGridView } from '../AgentsGridView';
import { TemplatesAndImagesGrid } from '../TemplatesAndImagesGrid';
import { OrchestratorChatStudio } from '../OrchestratorChatStudio';
import { AgentEnvSetupStudio } from '../AgentEnvSetupStudio';
import { ProvidersTab } from '../ProvidersTab';
import { CommandPalette } from '../CommandPalette';
import { studioApi } from '../../services/studioApi';
import {
  DEFAULT_STUDIO_AGENTS,
  DEFAULT_HUMAN_COUNTERPARTS,
  DEFAULT_SQUADS,
} from '../studioTypes';

beforeAll(() => {
  // Class-based ResizeObserver polyfill required by @xyflow/react in jsdom
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as any).ResizeObserver = MockResizeObserver;
  if (typeof window !== 'undefined') {
    (window as any).ResizeObserver = MockResizeObserver;
  }
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

vi.mock('../../services/api', () => {
  const mockApi = {
    getTemplates: vi.fn().mockResolvedValue([]),
    saveTemplate: vi.fn().mockResolvedValue({ status: 'saved' }),
    launchSandbox: vi.fn().mockResolvedValue({ status: 'launched', sandbox: { id: 'sbx-test-01' } }),
    getS3StorageQuota: vi.fn().mockResolvedValue({
      organization_id: 'org_default',
      bucket_name: 'fuzeagent-org-default',
      used_bytes: 1000,
      quota_bytes: 5368709120,
      percentage_used: 1.0,
      file_count: 1,
    }),
  };
  return { api: mockApi, apiClient: mockApi };
});

describe('FuzeAgent Studio 3.0 Components', () => {
  it('renders ReactFlow OrgChartFlowCanvas with Orchestrator, Human Counterparts, Squads & AI Agents', () => {
    render(
      <OrgChartFlowCanvas
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        squads={DEFAULT_SQUADS}
        organizationName="FuzeOne Engineering"
      />
    );
    expect(screen.getAllByText(/Org Hierarchy/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Human-AI Pairs/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Add Human/i).length).toBeGreaterThan(0);
  });

  it('renders provider and model assignments on AgentsGridView cards', async () => {
    const onChat = vi.fn();
    const onEnv = vi.fn();
    vi.spyOn(studioApi, 'listProviders').mockResolvedValue([
      {
        id: 'openrouter-free',
        organization_id: 'org_default',
        name: 'OpenRouter Free',
        provider_type: 'openrouter',
        model: 'openrouter/free',
        enabled: true,
      },
    ]);
    render(
      <AgentsGridView
        organizationId="org_default"
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        squads={DEFAULT_SQUADS}
        onChatWithAgent={onChat}
        onConfigureEnv={onEnv}
        onAssignTask={vi.fn()}
        onViewInOrgChart={vi.fn()}
        onManageBrains={vi.fn()}
        onCreateAgent={vi.fn()}
      />
    );
    expect(screen.getAllByText(/John/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Sarah/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Maya Chen/i).length).toBeGreaterThan(0);
    expect(await screen.findAllByText('OpenRouter Free · openrouter/free')).toHaveLength(
      DEFAULT_STUDIO_AGENTS.length
    );

    const chatButtons = screen.getAllByRole('button', { name: /Chat/i });
    fireEvent.click(chatButtons[0]);
    expect(onChat).toHaveBeenCalledWith('python-dev');
    vi.restoreAllMocks();
  });

  it('shows provider assignment unavailable when provider lookup fails', async () => {
    vi.spyOn(studioApi, 'listProviders').mockRejectedValue(new Error('offline'));
    render(
      <AgentsGridView
        organizationId="org_default"
        agents={[DEFAULT_STUDIO_AGENTS[0]]}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        squads={DEFAULT_SQUADS}
        onChatWithAgent={vi.fn()}
        onConfigureEnv={vi.fn()}
        onAssignTask={vi.fn()}
        onViewInOrgChart={vi.fn()}
        onManageBrains={vi.fn()}
        onCreateAgent={vi.fn()}
      />
    );
    expect(await screen.findByLabelText('Chat provider status unavailable')).toHaveTextContent(
      'Provider status unavailable'
    );
    vi.restoreAllMocks();
  });

  it('renders TemplatesAndImagesGrid with Agent Templates and Container Images grid cards', () => {
    render(<TemplatesAndImagesGrid />);
    expect(screen.getAllByText(/Agent Templates/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Container Images/i).length).toBeGreaterThan(0);

    const imagesTab = screen.getByRole('tab', { name: /Container Images/i });
    fireEvent.click(imagesTab);
    expect(screen.getAllByText(/claude-runner-python-dev/i).length).toBeGreaterThan(0);
  });

  it('renders OrchestratorChatStudio with # Orchestrator Command and agent threads', () => {
    render(
      <OrchestratorChatStudio
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        initialThreadId="orchestrator"
      />
    );
    expect(screen.getAllByText(/Orchestrator/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/John/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Split Grid/i).length).toBeGreaterThan(0);
  });

  it('opens and dismisses the mobile thread and context drawers', () => {
    const { container } = render(
      <OrchestratorChatStudio
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        initialThreadId="orchestrator"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Show conversation threads' }));
    expect(screen.getByRole('button', { name: 'Close conversation threads' })).toBeTruthy();
    expect(container.querySelector('.fa-chat-thread-drawer.open')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close conversation threads' }));
    expect(container.querySelector('.fa-chat-thread-drawer.open')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show context inspector' }));
    expect(screen.getByRole('button', { name: 'Close context inspector' })).toBeTruthy();
    expect(container.querySelector('.fa-chat-inspector.mobile-open')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close context inspector' }));
    expect(container.querySelector('.fa-chat-inspector.mobile-open')).toBeNull();
  });

  it('keeps Studio Chat single-column and viewport-safe at phone widths', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/fuzeagent-ui/studio.css'), 'utf8');
    const mobileRules = css.split('@media (max-width: 768px)')[1]?.split('@media (max-width: 420px)')[0] || '';

    expect(mobileRules).toContain('height: calc(100dvh - 92px) !important');
    expect(mobileRules).toContain('min-height: 0 !important');
    expect(mobileRules).toContain('.fa-chat-thread-drawer.open');
    expect(mobileRules).toContain('.fa-chat-inspector.mobile-open');
    expect(mobileRules).toContain('grid-template-columns: minmax(0, 1fr) !important');
    expect(mobileRules).toContain('env(safe-area-inset-bottom, 0px)');
  });

  it.each([320, 390])('keeps the standalone shell and chat width-constrained at %ipx', (width) => {
    const css = readFileSync(resolve(process.cwd(), 'src/fuzeagent-ui/studio.css'), 'utf8');
    const appCss = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const mobileRules = css.split('@media (max-width: 768px)')[1]?.split('@media (max-width: 420px)')[0] || '';

    expect(width).toBeLessThanOrEqual(768);
    expect(width).toBeLessThanOrEqual(420);
    expect(mobileRules).toContain('overflow-x: clip');
    expect(mobileRules).toContain('.fa-sidebar:not(.collapsed)');
    expect(mobileRules).toContain('.fa-topbar-actions');
    expect(mobileRules).toContain('min-width: 34px !important');
    expect(appCss).toContain('fa-mobile-nav-toggle');
    expect(appCss).toContain('fa-mobile-sidebar-backdrop');
  });

  it('renders AgentEnvSetupStudio with Memory, Image, Setup Script, Tools & Skills tabs', () => {
    const onSave = vi.fn();
    vi.spyOn(studioApi, 'listProviders').mockResolvedValue([
      {
        id: 'openrouter-free',
        organization_id: 'org_default',
        name: 'OpenRouter Free',
        provider_type: 'openrouter',
        model: 'openrouter/free',
        enabled: true,
      },
    ]);
    render(
      <AgentEnvSetupStudio
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        selectedAgentId="python-dev"
        onSaveAgentEnv={onSave}
      />
    );
    expect(screen.getAllByText(/Memory & Brains/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Setup Script/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Tools & MCP/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Skills/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: /Skills, Persona & Guardrails/i }));
    expect(screen.getByLabelText(/Chat Provider/i)).toHaveValue('openrouter-free');

    const scriptTab = screen.getAllByText(/Setup Script/i)[0];
    fireEvent.click(scriptTab);
    expect(screen.getAllByText(/Dry-Run/i).length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  });

  it('renders CommandPalette when open and dispatches navigation', () => {
    const onNav = vi.fn();
    const onClose = vi.fn();
    render(
      <CommandPalette
        open={true}
        onClose={onClose}
        agents={DEFAULT_STUDIO_AGENTS}
        onNavigate={onNav}
        onChatWithAgent={vi.fn()}
        onChatWithOrchestrator={vi.fn()}
        onConfigureAgentEnv={vi.fn()}
        onCreateAgent={vi.fn()}
      />
    );
    const orgOption = screen.getByText(/Organization Chart \(ReactFlow\)/i);
    fireEvent.click(orgOption);
    expect(onNav).toHaveBeenCalledWith('org-chart');
    expect(onClose).toHaveBeenCalled();
  });

  it('renders provider catalog and agent assignments', async () => {
    vi.spyOn(studioApi, 'listProviders').mockResolvedValue([
      {
        id: 'default',
        organization_id: 'org_default',
        name: 'Default (unconfigured)',
        provider_type: 'default',
        enabled: false,
      },
      {
        id: 'openrouter-free',
        organization_id: 'org_default',
        name: 'OpenRouter Free',
        provider_type: 'openrouter',
        model: 'openrouter/free',
        credential_provider: 'openrouter',
        enabled: true,
      },
    ]);
    render(<ProvidersTab organizationId="org_default" agents={[DEFAULT_STUDIO_AGENTS[0]]} />);
    expect((await screen.findAllByText('OpenRouter Free')).length).toBeGreaterThan(0);
    expect(screen.getByText('Default (unconfigured)')).toBeInTheDocument();
    expect(screen.getAllByText('John').length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  });

  it('runs a provider connection test and shows a safe success summary', async () => {
    vi.spyOn(studioApi, 'listProviders').mockResolvedValue([
      {
        id: 'openrouter-free',
        organization_id: 'org_default',
        name: 'OpenRouter Free',
        provider_type: 'openrouter',
        model: 'openrouter/free',
        enabled: true,
      },
    ]);
    const testProvider = vi.spyOn(studioApi, 'testProvider').mockResolvedValue({
      ok: true,
      provider_id: 'openrouter-free',
      model: 'openrouter/free',
      latency_ms: 238,
    });
    render(<ProvidersTab organizationId="org_default" agents={DEFAULT_STUDIO_AGENTS} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test OpenRouter Free connection' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Connection succeeded in 238 ms.');
    expect(testProvider).toHaveBeenCalledWith('org_default', 'openrouter-free');
    vi.restoreAllMocks();
  });

  it('shows provider configuration failures without exposing credential data', async () => {
    vi.spyOn(studioApi, 'listProviders').mockResolvedValue([
      {
        id: 'default',
        organization_id: 'org_default',
        name: 'Default (unconfigured)',
        provider_type: 'default',
        enabled: false,
      },
    ]);
    vi.spyOn(studioApi, 'testProvider').mockRejectedValue({
      response: { data: { detail: 'The assigned chat provider is not configured.' } },
    });
    render(<ProvidersTab organizationId="org_default" agents={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test Default (unconfigured) connection' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The assigned chat provider is not configured.'
    );
    vi.restoreAllMocks();
  });
});

