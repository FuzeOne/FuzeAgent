import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { IntegrationsAndCodingStudio } from '../IntegrationsAndCodingStudio';
import { studioApi } from '../../services/studioApi';
import type {
  CodingRunRecord,
  GitHubRepoSummary,
  IntegrationsStatusResponse,
} from '../../services/studioApi';
import { DEFAULT_STUDIO_AGENTS } from '../studioTypes';

const DISCONNECTED_STATUS: IntegrationsStatusResponse = {
  organization_id: 'org_default',
  github: {
    connected: false,
    source: 'none',
  },
  claude: {
    connected: false,
    source: 'none',
  },
  oauth_config: {
    github_oauth_configured: true,
    github_client_id: 'Ov23liTestClient',
    public_base_url: 'https://fuzeagent.prod.fuzefront.com',
  },
};

const CONNECTED_STATUS: IntegrationsStatusResponse = {
  organization_id: 'org_default',
  github: {
    connected: true,
    source: 'vault',
    auth_mode: 'pat',
    masked_token: 'ghp_••••9f2a',
    metadata: {
      login: 'izzywdev',
      scopes: ['repo', 'read:user'],
    },
    updated_at: '2026-12-17T10:00:00Z',
  },
  claude: {
    connected: true,
    source: 'vault',
    auth_mode: 'oauth_token',
    masked_token: 'sk-ant-oat01-••••8821',
    metadata: {
      model: 'claude-sonnet-4-20250514',
    },
    updated_at: '2026-12-17T10:05:00Z',
  },
  oauth_config: {
    github_oauth_configured: true,
    github_client_id: 'Ov23liTestClient',
    public_base_url: 'https://fuzeagent.prod.fuzefront.com',
  },
};

const SAMPLE_REPOS: GitHubRepoSummary[] = [
  {
    full_name: 'FuzeOne/FuzeAgent',
    name: 'FuzeAgent',
    owner: 'FuzeOne',
    private: true,
    default_branch: 'main',
    html_url: 'https://github.com/FuzeOne/FuzeAgent',
    updated_at: '2026-12-17T09:00:00Z',
  },
  {
    full_name: 'FuzeOne/FuzeFront',
    name: 'FuzeFront',
    owner: 'FuzeOne',
    private: true,
    default_branch: 'main',
    html_url: 'https://github.com/FuzeOne/FuzeFront',
    updated_at: '2026-12-16T18:00:00Z',
  },
];

const OPENED_PR_RUN: CodingRunRecord = {
  id: 'run_pr_42',
  organization_id: 'org_default',
  repo: 'FuzeOne/FuzeAgent',
  base_branch: 'main',
  feature_branch: 'feat/studio-shortcuts-modal',
  title: 'feat(studio): add keyboard shortcuts cheat-sheet modal',
  prompt: 'Add a keyboard shortcuts cheat-sheet modal triggered with ? key.',
  agent_id: 'python-dev',
  model: 'claude-sonnet-4-20250514',
  execution_target: 'k8s-sandbox',
  status: 'pr_opened',
  step: 'Pull Request #42 opened on GitHub',
  pod_name: 'agent-sbx-python-dev-7x9k',
  commit_sha: 'a1b2c3d4e5f67890',
  pr_url: 'https://github.com/FuzeOne/FuzeAgent/pull/42',
  pr_number: 42,
  files_changed: [
    'services/ui-react/src/fuzeagent-ui/ShortcutsModal.tsx',
    'services/ui-react/src/fuzeagent-ui/__tests__/shortcuts.test.tsx',
  ],
  diff_stat: ' 2 files changed, 148 insertions(+), 4 deletions(-)',
  error: null,
  logs: [
    '[00:01] Cloning FuzeOne/FuzeAgent (branch: main)...',
    '[00:08] Claude SDK editing ShortcutsModal.tsx...',
    '[00:24] Running pytest -q ... 12 passed',
    '[00:31] Opened PR #42: https://github.com/FuzeOne/FuzeAgent/pull/42',
  ],
  created_at: '2026-12-17T10:15:00Z',
  updated_at: '2026-12-17T10:15:31Z',
};

describe('IntegrationsAndCodingStudio', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders KPI cards, GitHub OAuth/Device/PAT tabs, Claude OAuth/API Key tabs, and Autonomous PR Launcher', async () => {
    vi.spyOn(studioApi, 'getIntegrationsStatus').mockResolvedValue(DISCONNECTED_STATUS);
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    await waitFor(() => {
      expect(studioApi.getIntegrationsStatus).toHaveBeenCalledWith('org_default');
    });

    // 4 KPI cards
    expect(screen.getByText('GitHub Access')).toBeInTheDocument();
    expect(screen.getByText('Claude SDK Auth')).toBeInTheDocument();
    expect(screen.getByText('Accessible Repos')).toBeInTheDocument();
    expect(screen.getByText('Autonomous PRs Opened')).toBeInTheDocument();

    // GitHub tabs
    expect(screen.getByRole('tab', { name: /GitHub OAuth/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Device Flow/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Personal Access Token/i })).toBeInTheDocument();

    // Claude tabs
    expect(screen.getByRole('tab', { name: /Claude OAuth Token/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Anthropic API Key/i })).toBeInTheDocument();

    // Autonomous PR Launcher
    expect(screen.getByText('Autonomous Feature & Pull Request Launcher')).toBeInTheDocument();
    expect(screen.getByLabelText('Target Repository')).toHaveValue('FuzeOne/FuzeAgent');
    expect(screen.getByLabelText('Base Branch')).toHaveValue('main');
    expect(
      screen.getByRole('button', { name: /Develop Feature & Open PR/i })
    ).toBeInTheDocument();

    // Empty runs state
    expect(screen.getByText('No Autonomous Coding Runs Yet')).toBeInTheDocument();
  });

  it('connects GitHub PAT via studioApi.connectGitHubToken and updates connected status & repo picker', async () => {
    const getStatusSpy = vi
      .spyOn(studioApi, 'getIntegrationsStatus')
      .mockResolvedValueOnce(DISCONNECTED_STATUS)
      .mockResolvedValueOnce({
        ...DISCONNECTED_STATUS,
        github: CONNECTED_STATUS.github,
      });
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);
    const connectGithubSpy = vi
      .spyOn(studioApi, 'connectGitHubToken')
      .mockResolvedValue({ connected: true });
    const listReposSpy = vi.spyOn(studioApi, 'listGitHubRepos').mockResolvedValue(SAMPLE_REPOS);

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    await waitFor(() => {
      expect(getStatusSpy).toHaveBeenCalledTimes(1);
    });

    // Switch to Personal Access Token tab
    fireEvent.click(screen.getByRole('tab', { name: /Personal Access Token/i }));

    const patInput = screen.getByLabelText('GitHub Personal Access Token');
    fireEvent.change(patInput, { target: { value: 'ghp_exampleSuperSecretToken12345' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Save Encrypted/i }));

    await waitFor(() => {
      expect(connectGithubSpy).toHaveBeenCalledWith(
        'ghp_exampleSuperSecretToken12345',
        'org_default',
        'pat'
      );
    });

    await waitFor(() => {
      expect(listReposSpy).toHaveBeenCalledWith('org_default', undefined);
      expect(screen.getByText('@izzywdev')).toBeInTheDocument();
      expect(screen.getByText('Connected · @izzywdev')).toBeInTheDocument();
      expect(screen.getByText('FuzeOne/FuzeAgent')).toBeInTheDocument();
    });
  });

  it('connects Claude OAuth token with auth_mode oauth_token and supports live SDK ping', async () => {
    const getStatusSpy = vi
      .spyOn(studioApi, 'getIntegrationsStatus')
      .mockResolvedValueOnce(DISCONNECTED_STATUS)
      .mockResolvedValueOnce({
        ...DISCONNECTED_STATUS,
        claude: CONNECTED_STATUS.claude,
      });
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);
    const connectClaudeSpy = vi
      .spyOn(studioApi, 'connectClaudeCredential')
      .mockResolvedValue({ connected: true });
    const testClaudeSpy = vi.spyOn(studioApi, 'testClaudeConnection').mockResolvedValue({
      ok: true,
      connected: true,
      model: 'claude-sonnet-4-20250514',
      latency_ms: 184,
    });

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    await waitFor(() => {
      expect(getStatusSpy).toHaveBeenCalledTimes(1);
    });

    // Claude OAuth Token tab is selected by default
    const oauthInput = screen.getByLabelText('Claude OAuth Token (CLAUDE_CODE_OAUTH_TOKEN)');
    fireEvent.change(oauthInput, { target: { value: 'sk-ant-oat01-live-test-token-9999' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Claude OAuth Token/i }));

    await waitFor(() => {
      expect(connectClaudeSpy).toHaveBeenCalledWith({
        token: 'sk-ant-oat01-live-test-token-9999',
        auth_mode: 'oauth_token',
        model: 'claude-sonnet-4-20250514',
        organization_id: 'org_default',
        verify: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('sk-ant-oat01-••••8821')).toBeInTheDocument();
    });

    // Run live SDK ping
    fireEvent.click(screen.getByRole('button', { name: /Test Claude SDK/i }));

    await waitFor(() => {
      expect(testClaudeSpy).toHaveBeenCalledWith('org_default');
      expect(screen.getByText('184ms')).toBeInTheDocument();
    });
  });

  it('launches an autonomous coding run, renders PR opened card with clickable PR link, and inspects logs', async () => {
    vi.spyOn(studioApi, 'getIntegrationsStatus').mockResolvedValue(CONNECTED_STATUS);
    vi.spyOn(studioApi, 'listGitHubRepos').mockResolvedValue(SAMPLE_REPOS);
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);
    const launchRunSpy = vi.spyOn(studioApi, 'launchCodingRun').mockResolvedValue(OPENED_PR_RUN);

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    await waitFor(() => {
      expect(screen.getByText('@izzywdev')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Pull Request Title'), {
      target: { value: 'feat(studio): add keyboard shortcuts cheat-sheet modal' },
    });
    fireEvent.change(screen.getByLabelText('Optional Test Command'), {
      target: { value: 'pytest -q' },
    });
    fireEvent.change(screen.getByLabelText('Feature Specification'), {
      target: { value: 'Add a keyboard shortcuts cheat-sheet modal triggered with ? key.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Develop Feature & Open PR/i }));

    await waitFor(() => {
      expect(launchRunSpy).toHaveBeenCalledWith({
        repo: 'FuzeOne/FuzeAgent',
        base_branch: 'main',
        title: 'feat(studio): add keyboard shortcuts cheat-sheet modal',
        prompt: 'Add a keyboard shortcuts cheat-sheet modal triggered with ? key.',
        agent_id: 'python-dev',
        model: 'claude-sonnet-4-20250514',
        execution_target: 'k8s-sandbox',
        test_command: 'pytest -q',
        organization_id: 'org_default',
      });
    });

    // Live run card & clickable PR link
    const prLink = await screen.findByRole('link', { name: /Open PR #42/i });
    expect(prLink).toHaveAttribute('href', 'https://github.com/FuzeOne/FuzeAgent/pull/42');
    expect(prLink).toHaveAttribute('target', '_blank');
    expect(screen.getByText('K8s Pod: agent-sbx-python-dev-7x9k')).toBeInTheDocument();
    expect(
      screen.getByText('services/ui-react/src/fuzeagent-ui/ShortcutsModal.tsx')
    ).toBeInTheDocument();

    // Inspect live logs drawer
    fireEvent.click(screen.getByRole('button', { name: /Inspect Live Logs/i }));
    await waitFor(() => {
      expect(screen.getByText(/Git Diff Summary/i)).toBeInTheDocument();
      expect(screen.getByText(/2 files changed, 148 insertions/)).toBeInTheDocument();
      expect(screen.getByText(/Opened PR #42/)).toBeInTheDocument();
    });
  });

  it('warns via toast instead of launching when GitHub or Claude is not connected', async () => {
    vi.spyOn(studioApi, 'getIntegrationsStatus').mockResolvedValue(DISCONNECTED_STATUS);
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([]);
    const launchRunSpy = vi.spyOn(studioApi, 'launchCodingRun');

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    await waitFor(() => {
      expect(studioApi.getIntegrationsStatus).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: /Develop Feature & Open PR/i }));

    await waitFor(() => {
      expect(screen.getByText('Complete integrations before launching')).toBeInTheDocument();
    });
    expect(launchRunSpy).not.toHaveBeenCalled();
  });

  it('inspects live PR CI checks & file diffs and retries a completed run via modal', async () => {
    vi.spyOn(studioApi, 'getIntegrationsStatus').mockResolvedValue(CONNECTED_STATUS);
    vi.spyOn(studioApi, 'listGitHubRepos').mockResolvedValue(SAMPLE_REPOS);
    vi.spyOn(studioApi, 'listCodingRuns').mockResolvedValue([OPENED_PR_RUN]);
    const prStatusSpy = vi.spyOn(studioApi, 'getCodingRunPrStatus').mockResolvedValue({
      run_id: OPENED_PR_RUN.id,
      repo: 'FuzeOne/FuzeAgent',
      pr_number: 42,
      title: OPENED_PR_RUN.title,
      html_url: 'https://github.com/FuzeOne/FuzeAgent/pull/42',
      state: 'open',
      draft: false,
      merged: false,
      mergeable: true,
      mergeable_state: 'clean',
      head_ref: OPENED_PR_RUN.feature_branch,
      head_sha: 'a1b2c3d4e5f6',
      base_ref: 'main',
      additions: 148,
      deletions: 4,
      changed_files: 2,
      checks_summary: { total: 2, passed: 2, failed: 0, pending: 0 },
      checks: [
        {
          name: 'lint-and-test-frontend',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/FuzeOne/FuzeAgent/runs/101',
        },
        {
          name: 'CodeQL',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/FuzeOne/FuzeAgent/runs/102',
        },
      ],
      files: [
        {
          filename: 'services/ui-react/src/fuzeagent-ui/ShortcutsModal.tsx',
          status: 'added',
          additions: 140,
          deletions: 0,
          changes: 140,
          patch: '@@ -0,0 +1,2 @@\n+export const ShortcutsModal = () => null;',
          patch_truncated: false,
        },
      ],
    });

    const retryRunSpy = vi.spyOn(studioApi, 'retryCodingRun').mockResolvedValue({
      ...OPENED_PR_RUN,
      id: 'run-retry-99',
      feature_branch: 'fuzeagent/shortcuts-retry99',
      status: 'queued',
      pr_number: null,
      pr_url: null,
      retried_from_run_id: OPENED_PR_RUN.id,
    });

    render(<IntegrationsAndCodingStudio agents={DEFAULT_STUDIO_AGENTS} />);

    // Open PR & Diff inspector directly from run card
    const prDiffBtn = await screen.findByRole('button', { name: /PR & Diff/i });
    fireEvent.click(prDiffBtn);

    await waitFor(() => {
      expect(prStatusSpy).toHaveBeenCalledWith(OPENED_PR_RUN.id);
      expect(screen.getByText(/CI & Security Checks \(2\/2 passed\)/i)).toBeInTheDocument();
      expect(screen.getByText('lint-and-test-frontend')).toBeInTheDocument();
      expect(screen.getByText('+export const ShortcutsModal = () => null;')).toBeInTheDocument();
    });

    // Open Retry modal from drawer footer and submit retry
    fireEvent.click(screen.getByRole('button', { name: /Retry Run/i }));
    await waitFor(() => {
      expect(screen.getByText('Retry Autonomous Coding Run')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Launch Retry Run/i }));

    await waitFor(() => {
      expect(retryRunSpy).toHaveBeenCalledWith(OPENED_PR_RUN.id, {
        title: OPENED_PR_RUN.title,
        prompt: OPENED_PR_RUN.prompt,
        model: OPENED_PR_RUN.model,
        execution_target: 'k8s-sandbox',
      });
    });
  });
});
