import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { OrgChartFlowCanvas } from '../OrgChartFlowCanvas';
import { AgentsGridView } from '../AgentsGridView';
import { TemplatesAndImagesGrid } from '../TemplatesAndImagesGrid';
import { OrchestratorChatStudio } from '../OrchestratorChatStudio';
import { AgentEnvSetupStudio } from '../AgentEnvSetupStudio';
import { CommandPalette } from '../CommandPalette';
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

  it('renders AgentsGridView with KPI strip, agent grid cards, and human counterpart badges', () => {
    const onChat = vi.fn();
    const onEnv = vi.fn();
    render(
      <AgentsGridView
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

    const chatButtons = screen.getAllByRole('button', { name: /Chat/i });
    fireEvent.click(chatButtons[0]);
    expect(onChat).toHaveBeenCalledWith('python-dev');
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

  it('renders AgentEnvSetupStudio with Memory, Image, Setup Script, Tools & Skills tabs', () => {
    const onSave = vi.fn();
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

    const scriptTab = screen.getAllByText(/Setup Script/i)[0];
    fireEvent.click(scriptTab);
    expect(screen.getAllByText(/Dry-Run/i).length).toBeGreaterThan(0);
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
});

