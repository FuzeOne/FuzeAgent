import React, { useMemo, useState } from 'react';
import {
  Bot,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  BootstrapRepoProjectPayload,
  BootstrapRepoProjectResponse,
} from '../services/studioApi';
import type { StudioAgent, StudioProject, StudioSquad } from './studioTypes';
import {
  EmptyState,
  KpiCard,
  StatusBadge,
  StudioModal,
  ToastBanner,
} from './components';
import type { ToastTone } from './components';
import './studio.css';

export interface ProjectsWorkspaceProps {
  projects: StudioProject[];
  squads: StudioSquad[];
  agents: StudioAgent[];
  organizationId?: string;
  onBootstrapRepoProject: (
    payload: BootstrapRepoProjectPayload
  ) => Promise<BootstrapRepoProjectResponse>;
  onDeleteProject: (projectId: string) => Promise<void>;
  onLaunchProjectPr: (project: StudioProject) => void;
  onConfigureAgentEnv?: (agentId: string) => void;
}

const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-4-20250514';

const CLAUDE_MODEL_OPTIONS: Array<{ id: string; label: string }> = [
  {
    id: 'claude-sonnet-4-20250514',
    label: 'Claude Sonnet 4 (claude-sonnet-4-20250514)',
  },
  {
    id: 'claude-opus-4-20250514',
    label: 'Claude Opus 4 (claude-opus-4-20250514)',
  },
  {
    id: 'claude-haiku-4-5-20251001',
    label: 'Claude Haiku 4.5 (claude-haiku-4-5-20251001)',
  },
];

function deriveRepoName(repo: string): string {
  const parts = repo.trim().split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

export const ProjectsWorkspace: React.FC<ProjectsWorkspaceProps> = ({
  projects,
  squads,
  agents,
  organizationId = 'org_default',
  onBootstrapRepoProject,
  onDeleteProject,
  onLaunchProjectPr,
  onConfigureAgentEnv,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [repoInput, setRepoInput] = useState('');
  const [defaultBranchInput, setDefaultBranchInput] = useState('master');
  const [projectNameInput, setProjectNameInput] = useState('');
  const [teamNameInput, setTeamNameInput] = useState('');
  const [agentNameInput, setAgentNameInput] = useState('General Coding Agent');
  const [ownerEmailInput, setOwnerEmailInput] = useState('');
  const [claudeModelInput, setClaudeModelInput] = useState(DEFAULT_CLAUDE_MODEL);
  const [descriptionInput, setDescriptionInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [localToast, setLocalToast] = useState<{
    message: string;
    tone: ToastTone;
    title?: string;
  } | null>(null);

  const squadById = useMemo(() => {
    const map = new Map<string, StudioSquad>();
    for (const squad of squads) {
      map.set(squad.id, squad);
    }
    return map;
  }, [squads]);

  const agentById = useMemo(() => {
    const map = new Map<string, StudioAgent>();
    for (const agent of agents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [agents]);

  const kpis = useMemo(() => {
    const teamIds = new Set<string>();
    const agentIds = new Set<string>();
    const identities = new Set<string>();

    for (const project of projects) {
      if (project.squadId) teamIds.add(project.squadId);
      if (project.defaultAgentId) agentIds.add(project.defaultAgentId);
      const identity = (project.ownerEmail || project.fuzekeysSecretRef || '').trim();
      if (identity) identities.add(identity.toLowerCase());
    }

    return {
      projectsCount: projects.length,
      teamsCount: teamIds.size,
      agentsCount: agentIds.size,
      vaultIdentitiesCount: identities.size,
    };
  }, [projects]);

  const derivedRepoName = useMemo(() => deriveRepoName(repoInput), [repoInput]);

  const resetForm = () => {
    setRepoInput('');
    setDefaultBranchInput('master');
    setProjectNameInput('');
    setTeamNameInput('');
    setAgentNameInput('General Coding Agent');
    setOwnerEmailInput('');
    setClaudeModelInput(DEFAULT_CLAUDE_MODEL);
    setDescriptionInput('');
  };

  const handleOpenModal = () => {
    setLocalToast(null);
    setModalOpen(true);
  };

  const handleCloseModal = () => {
    if (isSubmitting) return;
    setModalOpen(false);
  };

  const handleSubmitProject = async (event: React.FormEvent) => {
    event.preventDefault();
    const repoClean = repoInput.trim();
    if (!repoClean || !repoClean.includes('/')) {
      setLocalToast({
        tone: 'warning',
        title: 'Repository required',
        message: 'Enter a GitHub repository in owner/repo format (for example, FuzeOne/FuzeFront).',
      });
      return;
    }

    const derivedName = projectNameInput.trim() || deriveRepoName(repoClean);
    const derivedTeam = teamNameInput.trim() || `${derivedName} Team`;
    const derivedAgent = agentNameInput.trim() || 'General Coding Agent';
    const branchClean = defaultBranchInput.trim() || 'master';
    const ownerClean = ownerEmailInput.trim();

    setIsSubmitting(true);
    try {
      const result = await onBootstrapRepoProject({
        repo: repoClean,
        name: derivedName,
        default_branch: branchClean,
        description: descriptionInput.trim() || undefined,
        team_name: derivedTeam,
        agent_name: derivedAgent,
        owner_email: ownerClean || undefined,
        claude_model: claudeModelInput,
        organization_id: organizationId,
      });
      setModalOpen(false);
      resetForm();
      setLocalToast({
        tone: 'success',
        title: 'Repository project onboarded',
        message: `${result.project.name} provisioned with ${result.squad.name} and ${result.agent.humanName}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to onboard repository project.';
      setLocalToast({
        tone: 'error',
        title: 'Project onboarding failed',
        message: msg,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (project: StudioProject) => {
    setDeletingProjectId(project.id);
    try {
      await onDeleteProject(project.id);
      setLocalToast({
        tone: 'info',
        title: 'Project removed',
        message: `${project.name} (${project.repo}) was removed from Projects.`,
      });
    } finally {
      setDeletingProjectId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <ToastBanner
        message={localToast?.message ?? null}
        tone={localToast?.tone}
        title={localToast?.title}
        onDismiss={() => setLocalToast(null)}
      />

      {/* Header Action Strip */}
      <div
        className="fa-card fa-card-seam"
        style={{
          padding: '18px 22px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <span
            style={{
              width: 40,
              height: 40,
              borderRadius: 11,
              background: 'var(--fa-seam)',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <FolderGit2 size={20} />
          </span>
          <div style={{ minWidth: 0 }}>
            <h1
              style={{
                margin: 0,
                fontSize: 18,
                fontWeight: 800,
                color: 'var(--fa-text-primary)',
                letterSpacing: '-0.02em',
              }}
            >
              Repository Projects &amp; Autonomous Teams
            </h1>
            <p
              style={{
                margin: '3px 0 0',
                fontSize: 12.5,
                color: 'var(--fa-text-secondary)',
              }}
            >
              Onboard a GitHub repository to automatically provision a dedicated team, General
              Coding Agent, and FuzeKeys Vault identity for one-click PR runs.
            </p>
          </div>
        </div>

        <button
          type="button"
          className="fa-btn fa-btn-primary"
          onClick={handleOpenModal}
        >
          <Plus size={15} />
          <span>Add Repository Project</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 14,
        }}
      >
        <KpiCard
          label="Projects Connected"
          value={kpis.projectsCount}
          subtitle="GitHub repositories onboarded"
          icon={<FolderGit2 size={16} />}
          accentColor="var(--fa-accent)"
        />
        <KpiCard
          label="Dedicated Teams"
          value={kpis.teamsCount}
          subtitle={`${squads.length} total studio squads`}
          icon={<Users size={16} />}
          accentColor="var(--fa-cyan)"
        />
        <KpiCard
          label="Coding Agents"
          value={kpis.agentsCount}
          subtitle="General coding agents assigned"
          icon={<Bot size={16} />}
          accentColor="var(--fa-success)"
        />
        <KpiCard
          label="FuzeKeys Vault Identities"
          value={kpis.vaultIdentitiesCount}
          subtitle="Scoped Claude OAuth secret refs"
          icon={<KeyRound size={16} />}
          accentColor="var(--fa-warning)"
        />
      </div>

      {/* Projects Grid or Empty State */}
      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderGit2 size={24} />}
          title="No repository projects onboarded yet"
          description="Connect a GitHub repository like FuzeOne/FuzeFront to spin up a dedicated team, a General Coding Agent, and a FuzeKeys Vault identity ready to develop & push PRs."
          actionLabel="Add Repository Project"
          actionIcon={<Plus size={15} />}
          onAction={handleOpenModal}
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
            gap: 16,
          }}
        >
          {projects.map((project) => {
            const linkedSquad = squadById.get(project.squadId);
            const linkedAgent = agentById.get(project.defaultAgentId);
            const isDeleting = deletingProjectId === project.id;

            return (
              <article
                key={project.id}
                className="fa-card fa-card-seam"
                aria-label={`Project ${project.name}`}
                style={{
                  padding: 20,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                {/* Card Header */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <h2
                        style={{
                          margin: 0,
                          fontSize: 16,
                          fontWeight: 800,
                          color: 'var(--fa-text-primary)',
                        }}
                      >
                        {project.name}
                      </h2>
                      <StatusBadge status="active" label="Connected" size="sm" />
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        marginTop: 6,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span className="fa-chip cyan fa-mono">
                        <FolderGit2 size={11} />
                        <span>{project.repo}</span>
                      </span>
                      <span className="fa-chip fa-mono">
                        <GitBranch size={11} />
                        <span>{project.defaultBranch}</span>
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="fa-btn fa-btn-ghost fa-btn-sm"
                    aria-label={`Delete project ${project.name}`}
                    onClick={() => void handleDelete(project)}
                    disabled={isDeleting}
                    style={{ color: 'var(--fa-danger)', padding: '6px 8px' }}
                    title="Delete project"
                  >
                    {isDeleting ? <Loader2 size={14} /> : <Trash2 size={14} />}
                  </button>
                </div>

                {project.description && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: 12.5,
                      color: 'var(--fa-text-secondary)',
                      lineHeight: 1.5,
                    }}
                  >
                    {project.description}
                  </p>
                )}

                {/* Linked Team & General Coding Agent */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 10,
                    padding: 12,
                    borderRadius: 10,
                    background: 'var(--fa-bg-elevated)',
                    border: '1px solid var(--fa-border)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--fa-text-muted)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Users size={11} />
                      <span>Linked Team</span>
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 13,
                        fontWeight: 700,
                        color: 'var(--fa-text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {linkedSquad?.name || project.squadId}
                    </div>
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--fa-text-muted)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Bot size={11} />
                      <span>Coding Agent</span>
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 13,
                        fontWeight: 700,
                        color: 'var(--fa-text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {linkedAgent?.humanName || project.defaultAgentId}
                    </div>
                  </div>
                </div>

                {/* FuzeKeys Secret Ref & Model Badges */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span
                    className="fa-chip accent fa-mono"
                    title="FuzeKeys Vault secret reference"
                  >
                    <ShieldCheck size={11} />
                    <span>{project.fuzekeysSecretRef}</span>
                  </span>
                  {project.ownerEmail && (
                    <span className="fa-chip" title="FuzeKeys Vault identity email">
                      <KeyRound size={11} />
                      <span>{project.ownerEmail}</span>
                    </span>
                  )}
                  <span className="fa-chip fa-mono">
                    <Sparkles size={11} />
                    <span>{project.claudeModel}</span>
                  </span>
                </div>

                {/* Primary Actions */}
                <div
                  style={{
                    marginTop: 'auto',
                    paddingTop: 10,
                    borderTop: '1px solid var(--fa-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  {onConfigureAgentEnv && linkedAgent ? (
                    <button
                      type="button"
                      className="fa-btn fa-btn-ghost fa-btn-sm"
                      onClick={() => onConfigureAgentEnv(linkedAgent.id)}
                    >
                      <Sliders size={13} />
                      <span>Agent Env</span>
                    </button>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--fa-text-muted)' }}>
                      Ready for autonomous PRs
                    </span>
                  )}

                  <button
                    type="button"
                    className="fa-btn fa-btn-primary"
                    onClick={() => onLaunchProjectPr(project)}
                  >
                    <GitPullRequest size={14} />
                    <span>Develop &amp; Push PR</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add Repository Project Modal */}
      <StudioModal
        open={modalOpen}
        onClose={handleCloseModal}
        title="Add Repository Project"
        subtitle="Provision a repository workspace, dedicated engineering team, General Coding Agent, and FuzeKeys Vault identity in one step."
        maxWidth={580}
        footer={
          <>
            <button
              type="button"
              className="fa-btn"
              onClick={handleCloseModal}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="fa-add-project-form"
              className="fa-btn fa-btn-primary"
              disabled={isSubmitting}
            >
              {isSubmitting ? <Loader2 size={14} /> : <Plus size={14} />}
              <span>{isSubmitting ? 'Onboarding Project...' : 'Create Project & Team'}</span>
            </button>
          </>
        }
      >
        <form
          id="fa-add-project-form"
          onSubmit={(e) => void handleSubmitProject(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '2fr 1fr',
              gap: 12,
            }}
          >
            <div>
              <label
                htmlFor="fa-project-repo"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                GitHub Repository (owner/repo)
              </label>
              <input
                id="fa-project-repo"
                type="text"
                className="fa-input fa-mono"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="FuzeOne/FuzeFront"
                required
              />
            </div>

            <div>
              <label
                htmlFor="fa-project-branch"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Default Branch
              </label>
              <input
                id="fa-project-branch"
                type="text"
                className="fa-input fa-mono"
                value={defaultBranchInput}
                onChange={(e) => setDefaultBranchInput(e.target.value)}
                placeholder="master"
              />
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 12,
            }}
          >
            <div>
              <label
                htmlFor="fa-project-name"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                Project Name
              </label>
              <input
                id="fa-project-name"
                type="text"
                className="fa-input"
                value={projectNameInput}
                onChange={(e) => setProjectNameInput(e.target.value)}
                placeholder={derivedRepoName || 'Auto-derived from repo'}
              />
            </div>

            <div>
              <label
                htmlFor="fa-project-team"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                New Team Name
              </label>
              <input
                id="fa-project-team"
                type="text"
                className="fa-input"
                value={teamNameInput}
                onChange={(e) => setTeamNameInput(e.target.value)}
                placeholder={
                  derivedRepoName ? `${derivedRepoName} Team` : 'FuzeFront Team'
                }
              />
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 12,
            }}
          >
            <div>
              <label
                htmlFor="fa-project-agent"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                General Coding Agent Name
              </label>
              <input
                id="fa-project-agent"
                type="text"
                className="fa-input"
                value={agentNameInput}
                onChange={(e) => setAgentNameInput(e.target.value)}
                placeholder="General Coding Agent"
              />
            </div>

            <div>
              <label
                htmlFor="fa-project-email"
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 6,
                }}
              >
                FuzeKeys Vault Identity Email
              </label>
              <input
                id="fa-project-email"
                type="email"
                className="fa-input"
                value={ownerEmailInput}
                onChange={(e) => setOwnerEmailInput(e.target.value)}
                placeholder="izzy.weinberg@gmail.com"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="fa-project-model"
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
              id="fa-project-model"
              className="fa-select"
              value={claudeModelInput}
              onChange={(e) => setClaudeModelInput(e.target.value)}
            >
              {CLAUDE_MODEL_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="fa-project-description"
              style={{
                display: 'block',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                marginBottom: 6,
              }}
            >
              Description (optional)
            </label>
            <input
              id="fa-project-description"
              type="text"
              className="fa-input"
              value={descriptionInput}
              onChange={(e) => setDescriptionInput(e.target.value)}
              placeholder="Frontend Module Federation portal & shared design system"
            />
          </div>
        </form>
      </StudioModal>
    </div>
  );
};
