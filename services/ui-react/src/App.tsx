import './index.css';
import './fuzeagent-ui/studio.css';
import './components/agentChatPanel.css';
import reactFlowStyles from '@xyflow/react/dist/style.css?inline';
import studioStyles from './fuzeagent-ui/studio.css?inline';
import skillBuilderStyles from './fuzeagent-ui/skillBuilder.css?inline';
import marketplaceStyles from './fuzeagent-ui/marketplace.css?inline';
import agentChatPanelStyles from './components/agentChatPanel.css?inline';
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Network,
  MessageSquare,
  Bot,
  Layers,
  Sliders,
  Brain,
  ListTodo,
  Shield,
  Palette,
  AlertTriangle,
  Search,
  Plus,
  RefreshCw,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  GitPullRequest,
  FolderGit2,
  BookOpenCheck,
  Store,
  Cpu,
} from 'lucide-react';
import CreateAgentModal from './components/CreateAgentModal';
import AgentChatPanel from './components/AgentChatPanel';
import TasksView from './components/TasksView';
import BrainsMemoryHierarchy from './components/BrainsMemoryHierarchy';
import SandboxesView from './components/SandboxesView';
import EscalationsView from './components/EscalationsView';
import AssignTaskModal from './components/AssignTaskModal';
import { OrgProvider, useOrgContext } from './context/OrgContext';
import { usePortalTheme } from './design-system';
import { api, createWebSocket } from './config/api';
import {
  OrgChartFlowCanvas,
  AgentsGridView,
  TemplatesAndImagesGrid,
  OrchestratorChatStudio,
  AgentEnvSetupStudio,
  IntegrationsAndCodingStudio,
  ProjectsWorkspace,
  AgentPersonaAvatarStudio,
  SkillBuilder,
  Marketplace,
  ProvidersTab,
  CommandPalette,
  ToastBanner,
  useStudioState,
} from './fuzeagent-ui';
import type {
  HumanCounterpart,
  AgentEnvConfiguration,
  StudioNavSection,
  StudioProject,
} from './fuzeagent-ui';
import type { Agent, Task, AgentTemplate, Organization, Team } from './types';

const NAV_META: Record<
  StudioNavSection,
  { title: string; subtitle: string; group: 'Command' | 'Studio' | 'Operations' }
> = {
  'org-chart': {
    title: 'Organization Chart',
    subtitle: 'Interactive Human Counterparts, Squads, Orchestrator & AI Agent Topology',
    group: 'Command',
  },
  chat: {
    title: 'Orchestrator & Agent Chat',
    subtitle: 'Direct multi-agent streaming, @mentions, reasoning traces & tool calls',
    group: 'Command',
  },
  agents: {
    title: 'Agents Fleet',
    subtitle: 'Grid cards for active AI agents, paired human leads & sandbox telemetry',
    group: 'Command',
  },
  projects: {
    title: 'Projects',
    subtitle: 'Onboard GitHub repositories, dedicated teams, coding agents & FuzeKeys identities',
    group: 'Command',
  },
  coding: {
    title: 'GitHub & Claude PR Studio',
    subtitle: 'Connect GitHub OAuth & Claude SDK auth, clone repos, code features & submit PRs',
    group: 'Command',
  },
  templates: {
    title: 'Templates & Container Images',
    subtitle: 'Agent blueprint templates and hardened container images with Dockerfiles',
    group: 'Studio',
  },
  'env-setup': {
    title: 'Agent Environment Setup',
    subtitle: 'Configure memory tiers, container image, setup.sh, tools & skills',
    group: 'Studio',
  },
  brains: {
    title: 'Brains & Memory Pipeline',
    subtitle: '4-tier pgvector + Neo4j GraphRAG, S3 multimodal storage & wiki explorer',
    group: 'Studio',
  },
  personas: {
    title: 'Persona & Avatar Studio',
    subtitle: 'Human names, role titles & deterministic SVG avatars persisted to S3',
    group: 'Studio',
  },
  'skill-builder': {
    title: 'SkillBuilder',
    subtitle: 'Create, edit, publish, and manage reusable skills',
    group: 'Studio',
  },
  marketplace: {
    title: 'Marketplace',
    subtitle: 'Discover and install published SkillBuilder skills',
    group: 'Studio',
  },
  providers: {
    title: 'Chat Providers',
    subtitle: 'Organization provider records and per-agent chat assignments',
    group: 'Studio',
  },
  tasks: {
    title: 'Task Orchestration',
    subtitle: 'Multi-pod parallel task assignment, priorities & live execution terminal',
    group: 'Operations',
  },
  sandboxes: {
    title: 'Active Sandboxes',
    subtitle: 'Ephemeral Kubernetes runner pods, TTL countdowns & FuzeKeys secrets',
    group: 'Operations',
  },
  escalations: {
    title: 'Human Escalations',
    subtitle: 'Real-time approvals for destructive operations & cost threshold alerts',
    group: 'Operations',
  },
};

const OPTIONAL_TAB_FLAGS: Partial<Record<StudioNavSection, string>> = {
  chat: 'fuzeagent.tab.chat',
  projects: 'fuzeagent.tab.projects',
  coding: 'fuzeagent.tab.coding',
  templates: 'fuzeagent.tab.templates',
  'env-setup': 'fuzeagent.tab.env-setup',
  brains: 'fuzeagent.tab.brains',
  personas: 'fuzeagent.tab.personas',
  tasks: 'fuzeagent.tab.tasks',
  sandboxes: 'fuzeagent.tab.sandboxes',
  escalations: 'fuzeagent.tab.escalations',
};

function hostFeatureEnabled(flag: string): boolean {
  const bridge = typeof window !== 'undefined' ? (window as any).__FUZEFRONT__ : null;
  try {
    return Boolean(
      bridge?.features?.isEnabled?.(flag) ?? bridge?.unleash?.isEnabled?.(flag) ?? false
    );
  } catch {
    return false;
  }
}

function FuzeAgentDashboard() {
  // Backend-hydrated state
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrganization, setCurrentOrganization] = useState<Organization | null>(null);
  const [currentTeam, setCurrentTeam] = useState<Team | null>(null);
  const [apiAgents, setApiAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);

  // Studio 3.0 Unified Backend-Hydrated State (PostgreSQL via /api/studio/bootstrap)
  const {
    squads,
    humans,
    agents: studioAgents,
    tasks: studioTasks,
    projects,
    backendConnected,
    syncing: studioSyncing,
    toast: studioToast,
    dismissToast,
    refresh: refreshStudio,
    addHuman,
    deployAgent,
    saveAgentEnv,
    validateAgentEnv,
    applyAgentSandbox,
    dispatchTask,
    bootstrapRepoProject,
    deleteProject,
  } = useStudioState(currentOrganization?.id || 'org_default');

  // Navigation & Deep-Link State
  const [activeSection, setActiveSection] = useState<StudioNavSection>('org-chart');
  const [skillBuilderEnabled, setSkillBuilderEnabled] = useState(false);
  const [marketplaceEnabled, setMarketplaceEnabled] = useState(false);
  const [prefillProject, setPrefillProject] = useState<StudioProject | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 768px)').matches
  );
  const [chatThreadId, setChatThreadId] = useState<string>('orchestrator');
  const [chatPanelAgentId, setChatPanelAgentId] = useState<string | null>(null);
  const [envAgentId, setEnvAgentId] = useState<string>('python-dev');
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  // Modals & Notifications
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [assignModalAgentId, setAssignModalAgentId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const { isPlatformMode } = useOrgContext();
  const isEmbedded =
    isPlatformMode ||
    (typeof window !== 'undefined' &&
      (Boolean((window as any).__FUZEFRONT__) || window.self !== window.top));
  const { theme, isDark, toggleTheme } = usePortalTheme();

  // Runtime availability mirrors the orchestrator release flag. Missing auth,
  // unsupported endpoint, or network failure leaves the tab hidden (default OFF).
  useEffect(() => {
    let live = true;
    void import('./services/skillBuilderApi').then(({ skillBuilderApi }) => skillBuilderApi.availability())
      .then(result => { if (live) setSkillBuilderEnabled(result.enabled && result.flag === 'fuzeagent.skill-builder.enabled'); })
      .catch(() => { if (live) setSkillBuilderEnabled(false); });
    return () => { live = false; };
  }, []);

  const sectionIsEnabled = useCallback((section: StudioNavSection) => {
    if (section === 'org-chart' || section === 'agents' || section === 'providers') return true;
    if (section === 'skill-builder') return skillBuilderEnabled;
    if (section === 'marketplace') return marketplaceEnabled;
    const flag = OPTIONAL_TAB_FLAGS[section];
    return flag ? hostFeatureEnabled(flag) : false;
  }, [marketplaceEnabled, skillBuilderEnabled]);

  const navigateTo = useCallback((section: StudioNavSection) => {
    if (sectionIsEnabled(section)) setActiveSection(section);
  }, [sectionIsEnabled]);

  useEffect(() => {
    if (!sectionIsEnabled(activeSection)) setActiveSection('org-chart');
  }, [activeSection, sectionIsEnabled]);

  useEffect(() => {
    let live = true;
    void import('./services/marketplaceApi').then(({ marketplaceApi }) => marketplaceApi.availability())
      .then(result => { if (live) setMarketplaceEnabled(result.enabled && result.flag === 'fuzeagent.marketplace.enabled'); })
      .catch(() => { if (live) setMarketplaceEnabled(false); });
    return () => { live = false; };
  }, []);

  // Federation exposes JavaScript without attaching its extracted CSS. Keep the
  // app's styles with the embedded module so the host can render it correctly.
  useEffect(() => {
    if (!isEmbedded) return;
    const style = document.createElement('style');
    style.dataset.fuzeagentStyles = 'embedded';
    style.textContent = `${reactFlowStyles}\n${studioStyles}\n${skillBuilderStyles}\n${marketplaceStyles}\n${agentChatPanelStyles}`;
    document.head.appendChild(style);
    return () => style.remove();
  }, [isEmbedded]);

  // Global Cmd+K / Ctrl+K Command Palette Shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // FuzeFront Host Bridge Registration & Deep-Link Listener
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? (window as any).__FUZEFRONT__ : null;
    if (bridge?.menu) {
      bridge.menu.add('fuzeagent', [
        { id: 'org-chart', label: 'Org Chart', icon: '🕸️', order: 1 },
        { id: 'chat', label: 'Orchestrator & Chat', icon: '💬', order: 2 },
        { id: 'agents', label: 'Agents Fleet', icon: '🤖', order: 3 },
        { id: 'projects', label: 'Projects', icon: '📁', order: 4 },
        { id: 'coding', label: 'GitHub & PR Studio', icon: '🚀', order: 5 },
        { id: 'templates', label: 'Templates & Images', icon: '📦', order: 6 },
        { id: 'env-setup', label: 'Agent Env Setup', icon: '⚙️', order: 7 },
        { id: 'brains', label: 'Brains & Memory', icon: '🧠', order: 8 },
        { id: 'personas', label: 'Persona Studio', icon: '🎨', order: 9 },
        { id: 'tasks', label: 'Tasks', icon: '📋', order: 10 },
        { id: 'sandboxes', label: 'Sandboxes', icon: '🛡️', order: 11 },
        { id: 'escalations', label: 'Escalations', icon: '⚡', order: 12 },
        ...(skillBuilderEnabled ? [{ id: 'skill-builder', label: 'SkillBuilder', icon: '📚', order: 13 }] : []),
        ...(marketplaceEnabled ? [{ id: 'marketplace', label: 'Marketplace', icon: '🛍️', order: 14 }] : []),
        { id: 'providers', label: 'Providers', icon: '⚡', order: 15 },
      ].filter(item => sectionIsEnabled(item.id as StudioNavSection)));
    }

    const legacyMap: Record<string, StudioNavSection> = {
      overview: 'agents',
      workspace: 'chat',
      teams: 'org-chart',
      builds: 'templates',
    };

    const handleHostNav = (e: any) => {
      const target = e.detail?.section || e.detail?.id || e.detail;
      if (typeof target === 'string') {
        const clean = target.replace(/^\/?(app\/)?fuzeagent\/?/, '').replace(/^\//, '');
        if (clean in NAV_META) {
          navigateTo(clean as StudioNavSection);
        } else if (clean in legacyMap) {
          navigateTo(legacyMap[clean]);
        } else if (clean === '') {
          navigateTo('org-chart');
        }
      }
    };

    const handleOrgSwitch = (e: any) => {
      const org = e.detail?.organization;
      if (org?.id && organizations.length > 0) {
        const found = organizations.find((o) => o.id === org.id || o.name === org.name);
        if (found) setCurrentOrganization(found);
      }
    };

    window.addEventListener('fuzefront:navigate', handleHostNav);
    window.addEventListener('fuzefront:org-switched', handleOrgSwitch);
    window.addEventListener('fuzefront:organization-switched', handleOrgSwitch);
    return () => {
      window.removeEventListener('fuzefront:navigate', handleHostNav);
      window.removeEventListener('fuzefront:org-switched', handleOrgSwitch);
      window.removeEventListener('fuzefront:organization-switched', handleOrgSwitch);
      if (bridge?.menu) {
        bridge.menu.remove('fuzeagent');
      }
    };
  }, [organizations, marketplaceEnabled, navigateTo, sectionIsEnabled, skillBuilderEnabled]);

  // Background API Hydration (non-blocking so Studio renders instantly!)
  const loadData = useCallback(async () => {
    try {
      setRefreshing(true);
      const [orgsRes, tmplsRes, tasksRes] = await Promise.allSettled([
        api.hierarchy.get('/organizations'),
        api.orchestrator.get('/templates').then((res: any) => (Array.isArray(res) ? res : res?.templates || [])),
        api.orchestrator.get('/tasks'),
        refreshStudio(),
      ]);

      const fetchedOrgs: Organization[] = orgsRes.status === 'fulfilled' && Array.isArray(orgsRes.value) ? orgsRes.value : [];
      const fetchedTemplates: AgentTemplate[] = tmplsRes.status === 'fulfilled' && Array.isArray(tmplsRes.value) ? tmplsRes.value : [];
      const fetchedTasks: Task[] = tasksRes.status === 'fulfilled' && Array.isArray(tasksRes.value) ? tasksRes.value : [];

      if (fetchedOrgs.length > 0) {
        setOrganizations(fetchedOrgs);
        const org = currentOrganization || fetchedOrgs[0];
        if (!currentOrganization) setCurrentOrganization(org);
        try {
          const fetchedTeams: Team[] = await api.hierarchy.get(`/teams?organization_id=${org.id}`);
          if (Array.isArray(fetchedTeams)) {
            const team = currentTeam || fetchedTeams[0] || null;
            if (!currentTeam && team) setCurrentTeam(team);
            if (team) {
              const fetchedAgents: Agent[] = await api.hierarchy.get(`/agents?team_id=${team.id}`);
              if (Array.isArray(fetchedAgents)) {
                setApiAgents(fetchedAgents);
              }
            }
          }
        } catch {
          // graceful offline fallback
        }
      }

      if (fetchedTemplates.length > 0) setTemplates(fetchedTemplates);
      if (fetchedTasks.length > 0) setTasks(fetchedTasks);
    } catch {
      // Studio operates seamlessly with default/persisted fleet when APIs are offline
    } finally {
      setRefreshing(false);
    }
  }, [currentOrganization, currentTeam, refreshStudio]);

  useEffect(() => {
    loadData();
  }, []);

  // Optional live WebSocket sync
  useEffect(() => {
    let ws: WebSocket | null = null;
    try {
      ws = createWebSocket('/ws');
      ws.onmessage = () => {
        // Keep lightweight; avoid aggressive full reloads
      };
      ws.onerror = () => {
        // Ignore when orchestrator is offline locally
      };
    } catch {
      return;
    }
    return () => {
      ws?.close();
    };
  }, []);

  // Cross-view navigation helpers
  const handleChatWithAgent = useCallback((agentId: string) => {
    setChatThreadId(agentId);
    setChatPanelAgentId(agentId);
  }, []);

  const handleChatWithOrchestrator = useCallback(() => {
    setChatThreadId('orchestrator');
    setChatPanelAgentId('orchestrator');
  }, []);

  const handleConfigureAgentEnv = useCallback((agentId: string) => {
    setEnvAgentId(agentId);
    navigateTo('env-setup');
  }, [navigateTo]);

  const handleManageBrains = useCallback(() => {
    navigateTo('brains');
  }, [navigateTo]);

  const handleViewOrgChart = useCallback(() => {
    navigateTo('org-chart');
  }, [navigateTo]);

  const handleLaunchProjectPr = useCallback((project: StudioProject) => {
    setPrefillProject(project);
    navigateTo('coding');
  }, [navigateTo]);

  const handleSaveAgentEnv = useCallback(
    (
      agentId: string,
      updatedEnv: AgentEnvConfiguration,
      updatedMeta?: { humanCounterpartId?: string; imageTag?: string; model?: string; providerId?: string }
    ) => {
      void saveAgentEnv(agentId, updatedEnv, updatedMeta);
    },
    [saveAgentEnv]
  );

  const handleAddHumanCounterpart = useCallback(
    (human: HumanCounterpart) => {
      void addHuman(human);
    },
    [addHuman]
  );

  const handleCreateAgent = useCallback(
    async (agentData: any) => {
      await deployAgent({
        humanName: agentData?.name || 'Nova',
        roleTitle: agentData?.role || 'Autonomous Engineer',
        technicalRole: agentData?.type || 'Full-Stack Specialist',
        status: 'active',
        currentTask: 'Initialized sandbox — ready for instructions',
        templateId: agentData?.template_id || 'custom',
      });

      if (currentTeam) {
        try {
          const payload = { ...agentData, team_id: currentTeam.id };
          if (agentData.template_id) {
            await api.orchestrator.post('/agents/from-template', payload);
          } else {
            await api.orchestrator.post('/agents', payload);
          }
        } catch {
          // persisted in Studio 3.0 backend store
        }
      }
      setShowCreateModal(false);
    },
    [currentTeam, deployAgent]
  );

  const handleAssignTaskSubmit = useCallback(
    async (taskData: any) => {
      if (!assignModalAgentId) return;
      const target = studioAgents.find((a) => a.id === assignModalAgentId);
      await dispatchTask({
        title: taskData?.title || 'Executing assigned task',
        description: taskData?.description || taskData?.objective || 'Assigned via FuzeAgent Studio 3.0',
        priority: taskData?.priority || 'HIGH',
        executionMode: taskData?.executionMode || 'Sequential Pipeline',
        memoryScope: taskData?.memoryScope || 'Tier 1-4 Full Hierarchy',
        assignedPods: [assignModalAgentId],
        assignedAgentId: assignModalAgentId,
        assignedAgentName: target?.humanName || assignModalAgentId,
        branch: taskData?.branch || 'feat/agent-dispatch',
      });
      setAssignModalAgentId(null);
    },
    [assignModalAgentId, studioAgents, dispatchTask]
  );

  const activeExecutingCount = useMemo(
    () => studioAgents.filter((a) => a.status === 'active' || a.status === 'executing').length,
    [studioAgents]
  );

  const currentMeta = NAV_META[activeSection];

  const allNavGroups: Array<{
    label: string;
    items: Array<{
      id: StudioNavSection;
      label: string;
      icon: React.ReactNode;
      badge?: string;
      badgeTone?: 'default' | 'live' | 'warn';
    }>;
  }> = [
    {
      label: 'Command Center',
      items: [
        {
          id: 'org-chart',
          label: 'Org Chart',
          icon: <Network size={16} />,
          badge: `${humans.length}H·${studioAgents.length}A`,
        },
        {
          id: 'chat',
          label: 'Orchestrator & Chat',
          icon: <MessageSquare size={16} />,
          badge: 'LIVE',
          badgeTone: 'live',
        },
        {
          id: 'agents',
          label: 'Agents Fleet',
          icon: <Bot size={16} />,
          badge: String(studioAgents.length),
        },
        {
          id: 'projects',
          label: 'Projects',
          icon: <FolderGit2 size={16} />,
          badge: String(projects.length),
        },
        {
          id: 'coding',
          label: 'GitHub & PR Studio',
          icon: <GitPullRequest size={16} />,
          badge: 'SDK',
          badgeTone: 'live',
        },
      ],
    },
    {
      label: 'Studio & Setup',
      items: [
        { id: 'templates', label: 'Templates & Images', icon: <Layers size={16} /> },
        { id: 'env-setup', label: 'Agent Env Setup', icon: <Sliders size={16} /> },
        { id: 'brains', label: 'Brains & Memory', icon: <Brain size={16} />, badge: '4-Tier' },
        { id: 'personas', label: 'Persona Studio', icon: <Palette size={16} /> },
        ...(skillBuilderEnabled ? [{ id: 'skill-builder' as const, label: 'SkillBuilder', icon: <BookOpenCheck size={16} /> }] : []),
        ...(marketplaceEnabled ? [{ id: 'marketplace' as const, label: 'Marketplace', icon: <Store size={16} /> }] : []),
        { id: 'providers', label: 'Providers', icon: <Cpu size={16} /> },
      ],
    },
    {
      label: 'Operations',
      items: [
        { id: 'tasks', label: 'Task Orchestration', icon: <ListTodo size={16} /> },
        {
          id: 'sandboxes',
          label: 'Active Sandboxes',
          icon: <Shield size={16} />,
          badge: String(activeExecutingCount),
          badgeTone: 'live',
        },
        {
          id: 'escalations',
          label: 'Escalations',
          icon: <AlertTriangle size={16} />,
          badge: '2',
          badgeTone: 'warn',
        },
      ],
    },
  ];

  const navGroups = allNavGroups.map(group => ({ ...group, items: group.items.filter(item => sectionIsEnabled(item.id)) }))
    .filter(group => group.items.length > 0);

  const legacyAgentsForTasks = useMemo<Agent[]>(() => {
    if (apiAgents.length > 0) return apiAgents;
    return studioAgents.map((a) => ({
      id: a.id,
      team_id: a.squadId,
      name: `${a.humanName} (${a.roleTitle})`,
      role: a.roleTitle,
      type: a.functionalDomain,
      template_id: a.templateId,
      status: a.status === 'executing' ? 'busy' : a.status === 'active' ? 'active' : 'inactive',
      config: {
        model: a.model,
        tools: a.tools,
        skills: a.skills,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      team_name: a.squadName,
    }));
  }, [apiAgents, studioAgents]);

  const chatPanelAgent = useMemo(() => {
    if (!chatPanelAgentId) return null;
    if (chatPanelAgentId === 'orchestrator') {
      return { id: 'orchestrator', humanName: 'FuzeAgent', roleTitle: 'Assistant' };
    }
    const selected = studioAgents.find((candidate) => candidate.id === chatPanelAgentId);
    return selected
      ? { id: selected.id, humanName: selected.humanName, roleTitle: selected.roleTitle }
      : null;
  }, [chatPanelAgentId, studioAgents]);

  return (
    <div className={`fa-shell ${isDark ? 'dark' : 'light'} ${isEmbedded ? 'embedded' : ''}`} data-theme={isDark ? 'dark' : 'light'}>
      {/* Left Rail Navigation Sidebar */}
      {!isEmbedded && <aside className={`fa-sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="fa-sidebar-brand">
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', minWidth: 0 }}
            onClick={() => navigateTo('org-chart')}
          >
            <div className="fa-brand-logo">FA</div>
            {!sidebarCollapsed && (
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontWeight: 800,
                    fontSize: 14.5,
                    letterSpacing: '-0.02em',
                    color: 'var(--fa-text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  FuzeAgent
                  <span className="fa-chip accent fa-mono" style={{ fontSize: 9.5, padding: '1px 6px' }}>
                    3.0
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--fa-text-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {currentOrganization?.name || 'FuzeOne Engineering'}
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            style={{ padding: 6 }}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>

        <nav className="fa-nav-scroll" aria-label="FuzeAgent Workspace Navigation">
          {navGroups.map((group) => (
            <div key={group.label}>
              {!sidebarCollapsed && <div className="fa-nav-group-label">{group.label}</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {group.items.map((item) => {
                  const isActive = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`fa-nav-item ${isActive ? 'active' : ''}`}
                      onClick={() => navigateTo(item.id)}
                      title={sidebarCollapsed ? item.label : undefined}
                      style={{ justifyContent: sidebarCollapsed ? 'center' : 'flex-start' }}
                    >
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          color: isActive ? 'var(--fa-accent)' : 'inherit',
                          flexShrink: 0,
                        }}
                      >
                        {item.icon}
                      </span>
                      {!sidebarCollapsed && (
                        <>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                          {item.badge && (
                            <span
                              className={`fa-nav-badge ${
                                item.badgeTone === 'live'
                                  ? 'live'
                                  : item.badgeTone === 'warn'
                                  ? 'warn'
                                  : ''
                              }`}
                            >
                              {item.badge}
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom Orchestrator Quick Launch */}
        <div
          style={{
            padding: 12,
            borderTop: '1px solid var(--fa-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <button
            type="button"
            className="fa-btn fa-btn-accent"
            onClick={handleChatWithOrchestrator}
            style={{
              width: '100%',
              justifyContent: sidebarCollapsed ? 'center' : 'flex-start',
              padding: sidebarCollapsed ? '9px' : '9px 12px',
            }}
            title="Open Orchestrator Command Chat"
          >
            <Sparkles size={15} />
            {!sidebarCollapsed && <span>Ask Orchestrator</span>}
          </button>
          {!sidebarCollapsed && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11,
                color: 'var(--fa-text-muted)',
                padding: '0 4px',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className={`fa-pulse-dot ${backendConnected ? 'online' : 'warn'}`} />
                {backendConnected ? 'Backend Synced' : 'Local Fallback'}
              </span>
              <span className="fa-mono">{activeExecutingCount}/{studioAgents.length} active</span>
            </div>
          )}
        </div>
      </aside>}

      {!isEmbedded && !sidebarCollapsed && (
        <button
          type="button"
          className="fa-mobile-sidebar-backdrop"
          aria-label="Close navigation"
          onClick={() => setSidebarCollapsed(true)}
        />
      )}

      {/* Main Content Area */}
      <div className="fa-main">
        {/* Sticky Topbar */}
        <header className="fa-topbar">
          {!isEmbedded && (
            <button
              type="button"
              className="fa-btn fa-btn-ghost fa-btn-sm fa-mobile-nav-toggle"
              onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
              aria-label={sidebarCollapsed ? 'Open navigation' : 'Close navigation'}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>
          )}
          <div className="fa-topbar-title-group" style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  color: 'var(--fa-text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span className="fa-topbar-title-text">{currentMeta.title}</span>
                <span className="fa-chip" style={{ fontSize: 10 }}>
                  {currentMeta.group}
                </span>
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--fa-text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {currentMeta.subtitle}
              </div>
            </div>
          </div>

          <div className="fa-topbar-actions" style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {/* Cmd+K Search Trigger */}
            <button
              type="button"
              className="fa-btn fa-topbar-search"
              onClick={() => setCmdPaletteOpen(true)}
              style={{
                minWidth: 210,
                justifyContent: 'space-between',
                color: 'var(--fa-text-secondary)',
                fontWeight: 500,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Search size={13} />
                <span className="fa-topbar-search-label">Jump or run command...</span>
              </span>
              <span className="fa-chip fa-mono fa-topbar-search-shortcut" style={{ fontSize: 10, padding: '1px 6px' }}>
                Ctrl K
              </span>
            </button>

            {!isEmbedded && (
              <button
                type="button"
                className="fa-btn"
                onClick={toggleTheme}
                title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                style={{ padding: '8px 10px' }}
              >
                {isDark ? <Sun size={15} /> : <Moon size={15} />}
                <span className="fa-mono fa-theme-label" style={{ fontSize: 11, textTransform: 'capitalize' }}>
                  {theme}
                </span>
              </button>
            )}

            <button
              type="button"
              className="fa-btn"
              onClick={loadData}
              disabled={refreshing || studioSyncing}
              title="Sync live orchestrator & hierarchy state"
              style={{ padding: '8px 10px' }}
            >
              <RefreshCw size={14} style={{ animation: refreshing || studioSyncing ? 'spin 1s linear infinite' : undefined }} />
            </button>

            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus size={15} />
              <span className="fa-deploy-label">Deploy Agent</span>
            </button>
          </div>
        </header>

        {/* Live Toast Banner */}
        <ToastBanner
          message={studioToast?.message ?? null}
          tone={studioToast?.tone}
          title={studioToast?.title}
          onDismiss={dismissToast}
        />

        {/* Active View Surface */}
        <main className={`fa-content ${activeSection === 'org-chart' || activeSection === 'chat' ? 'flush' : ''}`}>
          {activeSection === 'org-chart' && (
            <OrgChartFlowCanvas
              agents={studioAgents}
              humans={humans}
              squads={squads}
              organizationName={currentOrganization?.name || 'FuzeOne Engineering'}
              onChatWithAgent={handleChatWithAgent}
              onChatWithOrchestrator={handleChatWithOrchestrator}
              onConfigureAgentEnv={handleConfigureAgentEnv}
              onManageBrains={handleManageBrains}
              onAssignTask={(agentId) => setAssignModalAgentId(agentId)}
              onCreateAgent={() => setShowCreateModal(true)}
              onAddHumanCounterpart={handleAddHumanCounterpart}
            />
          )}

          {activeSection === 'chat' && (
            <OrchestratorChatStudio
              agents={studioAgents}
              humans={humans}
              initialThreadId={chatThreadId}
              onConfigureAgentEnv={handleConfigureAgentEnv}
              onManageBrains={handleManageBrains}
              onViewOrgChart={handleViewOrgChart}
            />
          )}

          {activeSection === 'agents' && (
            <AgentsGridView
              organizationId={currentOrganization?.id || 'org_default'}
              agents={studioAgents}
              humans={humans}
              squads={squads}
              onChatWithAgent={handleChatWithAgent}
              onConfigureEnv={handleConfigureAgentEnv}
              onAssignTask={(agentId) => setAssignModalAgentId(agentId)}
              onViewInOrgChart={handleViewOrgChart}
              onManageBrains={handleManageBrains}
              onCreateAgent={() => setShowCreateModal(true)}
            />
          )}

          {activeSection === 'projects' && (
            <ProjectsWorkspace
              projects={projects}
              squads={squads}
              agents={studioAgents}
              organizationId={currentOrganization?.id || 'org_default'}
              onBootstrapRepoProject={bootstrapRepoProject}
              onDeleteProject={deleteProject}
              onLaunchProjectPr={handleLaunchProjectPr}
              onConfigureAgentEnv={handleConfigureAgentEnv}
            />
          )}

          {activeSection === 'coding' && (
            <IntegrationsAndCodingStudio
              agents={studioAgents}
              organizationId={currentOrganization?.id || 'org_default'}
              prefillProject={prefillProject}
            />
          )}

          {activeSection === 'templates' && (
            <TemplatesAndImagesGrid
              onDeployFromBlueprint={() => setShowCreateModal(true)}
              onConfigureEnvFromImage={() => navigateTo('env-setup')}
            />
          )}

          {activeSection === 'env-setup' && (
            <AgentEnvSetupStudio
              agents={studioAgents}
              humans={humans}
              organizationId={currentOrganization?.id || 'org_default'}
              selectedAgentId={envAgentId}
              onSelectAgent={setEnvAgentId}
              onSaveAgentEnv={handleSaveAgentEnv}
              onValidateEnv={validateAgentEnv}
              onApplySandbox={applyAgentSandbox}
              onChatWithAgent={handleChatWithAgent}
              onManageBrains={handleManageBrains}
            />
          )}

          {activeSection === 'brains' && <BrainsMemoryHierarchy />}
          {activeSection === 'personas' && <AgentPersonaAvatarStudio />}
          {activeSection === 'skill-builder' && skillBuilderEnabled && <SkillBuilder organization={currentOrganization} agents={studioAgents.map(agent => ({ id: agent.id, name: agent.humanName }))} />}
          {activeSection === 'marketplace' && marketplaceEnabled && <Marketplace />}
          {activeSection === 'providers' && <ProvidersTab organizationId={currentOrganization?.id || 'org_default'} agents={studioAgents} />}
          {activeSection === 'tasks' && (
            <TasksView
              tasks={
                tasks.length > 0
                  ? tasks
                  : studioTasks.map((t): Task => ({
                      id: t.id,
                      title: t.title,
                      description: t.description,
                      type: t.executionMode || 'orchestrated',
                      assigned_to: t.assignedAgentId || t.assignedPods[0] || 'orchestrator',
                      assigned_agent_name:
                        t.assignedAgentName || t.assignedPods[0] || 'FuzeAgent Orchestrator',
                      status:
                        t.status === 'running'
                          ? 'in_progress'
                          : t.status === 'queued'
                            ? 'pending'
                            : t.status === 'completed' || t.status === 'failed' || t.status === 'pending'
                              ? t.status
                              : 'in_progress',
                      priority:
                        t.priority === 'CRITICAL'
                          ? 10
                          : t.priority === 'HIGH'
                            ? 8
                            : t.priority === 'LOW'
                              ? 2
                              : 5,
                      created_at: t.createdAt,
                    }))
              }
              agents={legacyAgentsForTasks}
            />
          )}
          {activeSection === 'sandboxes' && <SandboxesView />}
          {activeSection === 'escalations' && <EscalationsView />}
        </main>
      </div>

      {/* Global Command Palette */}
      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        agents={studioAgents}
        isSectionEnabled={sectionIsEnabled}
        onNavigate={navigateTo}
        onChatWithAgent={handleChatWithAgent}
        onChatWithOrchestrator={handleChatWithOrchestrator}
        onConfigureAgentEnv={handleConfigureAgentEnv}
        onCreateAgent={() => setShowCreateModal(true)}
      />

      {/* Deploy New Agent Modal */}
      {showCreateModal && (
        <CreateAgentModal
          templates={templates}
          currentTeam={currentTeam}
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreateAgent}
          onOpenTemplatesHub={() => {
            setShowCreateModal(false);
            navigateTo('templates');
          }}
        />
      )}

      {/* Assign Task Modal */}
      {assignModalAgentId && (
        <AssignTaskModal
          agentId={assignModalAgentId}
          agentName={studioAgents.find((a) => a.id === assignModalAgentId)?.humanName || assignModalAgentId}
          onClose={() => setAssignModalAgentId(null)}
          onSubmit={handleAssignTaskSubmit}
        />
      )}

      <AgentChatPanel
        agent={chatPanelAgent}
        organizationId={currentOrganization?.id || 'org_default'}
        onClose={() => setChatPanelAgentId(null)}
      />
    </div>
  );
}

export default function App() {
  return (
    <OrgProvider>
      <FuzeAgentDashboard />
    </OrgProvider>
  );
}
