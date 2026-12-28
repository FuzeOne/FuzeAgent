import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProjectsWorkspace } from '../ProjectsWorkspace';
import { IntegrationsAndCodingStudio } from '../IntegrationsAndCodingStudio';
import { studioApi } from '../../services/studioApi';
import type {
  BootstrapRepoProjectPayload,
  BootstrapRepoProjectResponse,
  CodingRunRecord,
  IntegrationsStatusResponse,
} from '../../services/studioApi';
import {
  DEFAULT_SQUADS,
  DEFAULT_STUDIO_AGENTS,
  type StudioAgent,
  type StudioProject,
  type StudioSquad,
} from '../studioTypes';

const FUZEFRONT_SQUAD: StudioSquad = {
  id: 'squad-fuzefront',
  name: 'FuzeFront Team',
  domain: 'frontend',
  description: 'Dedicated team for FuzeOne/FuzeFront',
  leadHumanId: 'human-vp-eng',
  teamBrainId: 'brain_team_fuzefront',
  color: '#6366F1',
};

const FUZEFRONT_AGENT: StudioAgent = {
  ...DEFAULT_STUDIO_AGENTS[0],
  id: 'agent-fuzefront-general',
  humanName: 'General Coding Agent',
  roleTitle: 'General Coding Agent',
  squadId: FUZEFRONT_SQUAD.id,
  squadName: FUZEFRONT_SQUAD.name,
  model: 'claude-sonnet-4-20250514',
};

const FUZEFRONT_PROJECT: StudioProject = {
  id: 'proj-fuzefront',
  name: 'FuzeFront',
  repo: 'FuzeOne/FuzeFront',
  defaultBranch: 'master',
  description: 'Module Federation frontend portal',
  squadId: FUZEFRONT_SQUAD.id,
  defaultAgentId: FUZEFRONT_AGENT.id,
  ownerEmail: 'izzy.weinberg@gmail.com',
  fuzekeysSecretRef: 'fk_claude_oauth_izzy_weinberg_gmail_com',
  claudeModel: 'claude-sonnet-4-20250514',
  createdAt: '2026-12-28T07:00:00Z',
  updatedAt: '2026-12-28T07:00:00Z',
};

const CONNECTED_STATUS: IntegrationsStatusResponse = {
  organization_id: 'org_default',
  github: {
    connected: true,
    source: 'vault',
    auth_mode: 'pat',
    masked_token: 'ghp_••••1234',
    metadata: { login: 'izzywdev', scopes: ['repo'] },
  },
  claude: {
    connected: true,
    source: 'vault',
    auth_mode: 'oauth_token',
    masked_token: 'sk-ant-oat01-••••9999',
    metadata: { model: 'claude-sonnet-4-20250514' },
  },
  oauth_config: {
    github_oauth_configured: true,
    github_client_id: 'Ov23liTestClient',
    public_base_url: 'https://fuzeagent.prod.fuzefront.com',
  },
};

describe('ProjectsWorkspace & FuzeKeys Coding Studio integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('onboards FuzeOne/FuzeFront (creating Project + Team + General Coding Agent) and launches Develop & Push PR', async () => {
    const onBootstrapRepoProject = vi
      .fn<(payload: BootstrapRepoProjectPayload) => Promise<BootstrapRepoProjectResponse>>()
      .mockResolvedValue({
        project: FUZEFRONT_PROJECT,
        squad: FUZEFRONT_SQUAD,
        agent: FUZEFRONT_AGENT,
      });
    const onDeleteProject = vi.fn().mockResolvedValue(undefined);
    const onLaunchProjectPr = vi.fn();

    const { rerender } = render(
      <ProjectsWorkspace
        projects={[]}
        squads={DEFAULT_SQUADS}
        agents={DEFAULT_STUDIO_AGENTS}
        organizationId="org_default"
        onBootstrapRepoProject={onBootstrapRepoProject}
        onDeleteProject={onDeleteProject}
        onLaunchProjectPr={onLaunchProjectPr}
      />
    );

    // KPI strip is rendered
    expect(screen.getByText('Projects Connected')).toBeInTheDocument();
    expect(screen.getByText('Dedicated Teams')).toBeInTheDocument();
    expect(screen.getByText('Coding Agents')).toBeInTheDocument();
    expect(screen.getByText('FuzeKeys Vault Identities')).toBeInTheDocument();

    // Open Add Repository Project modal
    fireEvent.click(screen.getAllByRole('button', { name: /add repository project/i })[0]);

    // Fill in FuzeOne/FuzeFront onboarding form
    fireEvent.change(screen.getByLabelText(/github repository/i), {
      target: { value: 'FuzeOne/FuzeFront' },
    });
    fireEvent.change(screen.getByLabelText(/default branch/i), {
      target: { value: 'master' },
    });
    fireEvent.change(screen.getByLabelText(/new team name/i), {
      target: { value: 'FuzeFront Team' },
    });
    fireEvent.change(screen.getByLabelText(/general coding agent name/i), {
      target: { value: 'General Coding Agent' },
    });
    fireEvent.change(screen.getByLabelText(/fuzekeys vault identity email/i), {
      target: { value: 'izzy.weinberg@gmail.com' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create project & team/i }));

    await waitFor(() => {
      expect(onBootstrapRepoProject).toHaveBeenCalledTimes(1);
    });

    expect(onBootstrapRepoProject).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: 'FuzeOne/FuzeFront',
        name: 'FuzeFront',
        default_branch: 'master',
        team_name: 'FuzeFront Team',
        agent_name: 'General Coding Agent',
        owner_email: 'izzy.weinberg@gmail.com',
        claude_model: 'claude-sonnet-4-20250514',
        organization_id: 'org_default',
      })
    );

    // Re-render with the newly provisioned project, team, and general coding agent
    rerender(
      <ProjectsWorkspace
        projects={[FUZEFRONT_PROJECT]}
        squads={[...DEFAULT_SQUADS, FUZEFRONT_SQUAD]}
        agents={[...DEFAULT_STUDIO_AGENTS, FUZEFRONT_AGENT]}
        organizationId="org_default"
        onBootstrapRepoProject={onBootstrapRepoProject}
        onDeleteProject={onDeleteProject}
        onLaunchProjectPr={onLaunchProjectPr}
      />
    );

    expect(screen.getByText('FuzeFront')).toBeInTheDocument();
    expect(screen.getByText('FuzeOne/FuzeFront')).toBeInTheDocument();
    expect(screen.getByText('master')).toBeInTheDocument();
    expect(screen.getByText('FuzeFront Team')).toBeInTheDocument();
    expect(screen.getByText('General Coding Agent')).toBeInTheDocument();
    expect(screen.getByText('fk_claude_oauth_izzy_weinberg_gmail_com')).toBeInTheDocument();

    // Click Develop & Push PR
    fireEvent.click(screen.getByRole('button', { name: /develop & push pr/i }));
    expect(onLaunchProjectPr).toHaveBeenCalledTimes(1);
    expect(onLaunchProjectPr).toHaveBeenCalledWith(FUZEFRONT_PROJECT);
  });

  it('pre-fills IntegrationsAndCodingStudio from prefillProject and forwards FuzeKeys identity fields', async () => {
    vi.spyOn(studioApi, 'getIntegrationsStatus').mockResolvedValue(CONNECTED_STATUS);
    vi.spyOn(studioApi, 'listGitHubRepos').mockResolvedValue([]);
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);

    const connectClaudeSpy = vi
      .spyOn(studioApi, 'connectClaudeCredential')
      .mockResolvedValue({ connected: true });

    const launchedRun: CodingRunRecord = {
      id: 'run_ff_1',
      organization_id: 'org_default',
      repo: 'FuzeOne/FuzeFront',
      base_branch: 'master',
      feature_branch: 'feat/fuzefront-banner',
      title: 'feat: add FuzeFront status banner',
      prompt: 'Add a status banner to the FuzeFront shell.',
      agent_id: FUZEFRONT_AGENT.id,
      model: 'claude-sonnet-4-20250514',
      execution_target: 'k8s-sandbox',
      status: 'queued',
      files_changed: [],
      logs: [],
      created_at: '2026-12-28T07:10:00Z',
      updated_at: '2026-12-28T07:10:00Z',
    };
    const launchRunSpy = vi
      .spyOn(studioApi, 'launchCodingRun')
      .mockResolvedValue(launchedRun);

    render(
      <IntegrationsAndCodingStudio
        agents={[...DEFAULT_STUDIO_AGENTS, FUZEFRONT_AGENT]}
        organizationId="org_default"
        prefillProject={FUZEFRONT_PROJECT}
      />
    );

    // Wait for status hydration
    await waitFor(() => {
      expect(studioApi.getIntegrationsStatus).toHaveBeenCalled();
    });

    // Verify pre-populated fields
    expect(screen.getByLabelText(/target repository/i)).toHaveValue('FuzeOne/FuzeFront');
    expect(screen.getByLabelText(/base branch/i)).toHaveValue('master');
    expect(screen.getByLabelText(/specialist agent/i)).toHaveValue(FUZEFRONT_AGENT.id);
    expect(screen.getByLabelText(/fuzekeys identity email/i)).toHaveValue(
      'izzy.weinberg@gmail.com'
    );
    expect(screen.getByLabelText(/store in fuzekeys vault/i)).toBeChecked();

    // Save Claude OAuth token with FuzeKeys Vault options
    fireEvent.change(screen.getByLabelText(/claude oauth token/i), {
      target: { value: 'sk-ant-oat01-test-token' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save claude oauth token/i }));

    await waitFor(() => {
      expect(connectClaudeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          token: 'sk-ant-oat01-test-token',
          auth_mode: 'oauth_token',
          user_email: 'izzy.weinberg@gmail.com',
          store_in_fuzekeys: true,
        })
      );
    });

    // Launch Autonomous Coding Run and verify project_id, user_email, fuzekeys_secret_ref
    fireEvent.change(screen.getByLabelText(/pull request title/i), {
      target: { value: 'feat: add FuzeFront status banner' },
    });
    fireEvent.change(screen.getByLabelText(/feature specification/i), {
      target: { value: 'Add a status banner to the FuzeFront shell.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /develop feature & open pr/i }));

    await waitFor(() => {
      expect(launchRunSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          repo: 'FuzeOne/FuzeFront',
          base_branch: 'master',
          agent_id: FUZEFRONT_AGENT.id,
          project_id: FUZEFRONT_PROJECT.id,
          user_email: 'izzy.weinberg@gmail.com',
          fuzekeys_secret_ref: 'fk_claude_oauth_izzy_weinberg_gmail_com',
        })
      );
    });
  });
});
