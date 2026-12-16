import './index.css';
import './fuzeagent-ui/studio.css';
import reactFlowStyles from '@xyflow/react/dist/style.css?inline';
import studioStyles from './fuzeagent-ui/studio.css?inline';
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
  CheckCircle2,
} from 'lucide-react';
import CreateAgentModal from './components/CreateAgentModal';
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
  AgentPersonaAvatarStudio,
  CommandPalette,
  DEFAULT_STUDIO_AGENTS,
  DEFAULT_HUMAN_COUNTERPARTS,
  DEFAULT_SQUADS,
} from './fuzeagent-ui';
import type {
  StudioAgent,
  HumanCounterpart,
  AgentEnvConfiguration,
  StudioNavSection,
} from './fuzeagent-ui';
import type { Agent, Task, AgentTemplate, Organization, Team } from './types';

const STORAGE_AGENTS_KEY = 'fuzeagent_studio_agents_v3';
const STORAGE_HUMANS_KEY = 'fuzeagent_studio_humans_v3';

function loadStoredAgents(): StudioAgent[] {
  try {
    const raw = localStorage.getItem(STORAGE_AGENTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_STUDIO_AGENTS;
}

function loadStoredHumans(): HumanCounterpart[] {
  try {
    const raw = localStorage.getItem(STORAGE_HUMANS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_HUMAN_COUNTERPARTS;
}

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

function FuzeAgentDashboard() {
  // Backend-hydrated state
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrganization, setCurrentOrganization] = useState<Organization | null>(null);
  const [currentTeam, setCurrentTeam] = useState<Team | null>(null);
  const [apiAgents, setApiAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);

  // Studio 3.0 Unified State
  const [studioAgents, setStudioAgents] = useState<StudioAgent[]>(loadStoredAgents);
  const [humans, setHumans] = useState<HumanCounterpart[]>(loadStoredHumans);
  const [squads] = useState(DEFAULT_SQUADS);

  // Navigation & Deep-Link State
  const [activeSection, setActiveSection] = useState<StudioNavSection>('org-chart');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [chatThreadId, setChatThreadId] = useState<string>('orchestrator');
  const [envAgentId, setEnvAgentId] = useState<string>('python-dev');
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  // Modals & Notifications
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [assignModalAgentId, setAssignModalAgentId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const { isPlatformMode } = useOrgContext();
  const isEmbedded =
    isPlatformMode ||
    (typeof window !== 'undefined' &&
      (Boolean((window as any).__FUZEFRONT__) || window.self !== window.top));
  const { theme, isDark, toggleTheme } = usePortalTheme();

  // Federation exposes JavaScript without attaching its extracted CSS. Keep the
  // app's styles with the embedded module so the host can render it correctly.
  useEffect(() => {
    if (!isEmbedded) return;
    const style = document.createElement('style');
    style.dataset.fuzeagentStyles = 'embedded';
    style.textContent = `${reactFlowStyles}\n${studioStyles}`;
    document.head.appendChild(style);
    return () => style.remove();
  }, [isEmbedded]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 4200);
  }, []);

  // Persist Studio Agents & Humans
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_AGENTS_KEY, JSON.stringify(studioAgents));
    } catch {
      // ignore storage quota
    }
  }, [studioAgents]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_HUMANS_KEY, JSON.stringify(humans));
    } catch {
      // ignore storage quota
    }
  }, [humans]);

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
        { id: 'templates', label: 'Templates & Images', icon: '📦', order: 4 },
        { id: 'env-setup', label: 'Agent Env Setup', icon: '⚙️', order: 5 },
        { id: 'brains', label: 'Brains & Memory', icon: '🧠', order: 6 },
        { id: 'personas', label: 'Persona Studio', icon: '🎨', order: 7 },
        { id: 'tasks', label: 'Tasks', icon: '📋', order: 8 },
        { id: 'sandboxes', label: 'Sandboxes', icon: '🛡️', order: 9 },
        { id: 'escalations', label: 'Escalations', icon: '⚡', order: 10 },
      ]);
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
          setActiveSection(clean as StudioNavSection);
        } else if (clean in legacyMap) {
          setActiveSection(legacyMap[clean]);
        } else if (clean === '') {
          setActiveSection('org-chart');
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
  }, [organizations]);

  // Background API Hydration (non-blocking so Studio renders instantly!)
  const loadData = useCallback(async () => {
    try {
      setRefreshing(true);
      const [orgsRes, tmplsRes, tasksRes] = await Promise.allSettled([
        api.hierarchy.get('/organizations'),
        api.orchestrator.get('/templates').then((res: any) => (Array.isArray(res) ? res : res?.templates || [])),
        api.orchestrator.get('/tasks'),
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
  }, [currentOrganization, currentTeam]);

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
    setActiveSection('chat');
  }, []);

  const handleChatWithOrchestrator = useCallback(() => {
    setChatThreadId('orchestrator');
    setActiveSection('chat');
  }, []);

  const handleConfigureAgentEnv = useCallback((agentId: string) => {
    setEnvAgentId(agentId);
    setActiveSection('env-setup');
  }, []);

  const handleManageBrains = useCallback(() => {
    setActiveSection('brains');
  }, []);

  const handleViewOrgChart = useCallback(() => {
    setActiveSection('org-chart');
  }, []);

  const handleSaveAgentEnv = useCallback(
    (
      agentId: string,
      updatedEnv: AgentEnvConfiguration,
      updatedMeta?: { humanCounterpartId?: string; imageTag?: string; model?: string }
    ) => {
      setStudioAgents((prev) =>
        prev.map((a) => {
          if (a.id !== agentId) return a;
          const mountedBrainIds = [
            ...(updatedEnv.memory.orgBrainEnabled ? ['brain_org_global'] : []),
            updatedEnv.memory.crossFunctionalBrainId,
            updatedEnv.memory.teamBrainId,
            updatedEnv.memory.agentPersonaBrainId,
          ].filter(Boolean);
          return {
            ...a,
            humanCounterpartId: updatedMeta?.humanCounterpartId ?? a.humanCounterpartId,
            imageTag: updatedMeta?.imageTag ?? updatedEnv.imageUri,
            model: updatedMeta?.model ?? updatedEnv.model,
            mountedBrainIds,
            tools: updatedEnv.tools.filter((t) => t.enabled).map((t) => t.id),
            skills: updatedEnv.skills.filter((s) => s.enabled).map((s) => s.id),
            envConfig: updatedEnv,
          };
        })
      );
      const name = studioAgents.find((a) => a.id === agentId)?.humanName || agentId;
      showToast(`Saved environment configuration for ${name} (memory, image, setup.sh, tools & skills synced).`);
    },
    [studioAgents, showToast]
  );

  const handleAddHumanCounterpart = useCallback(
    (human: HumanCounterpart) => {
      setHumans((prev) => [...prev, human]);
      showToast(`Added human counterpart ${human.name} (${human.title}) to the Organization Chart.`);
    },
    [showToast]
  );

  const handleCreateAgent = useCallback(
    async (agentData: any) => {
      const id = `agent-${Date.now().toString(36)}`;
      const base = DEFAULT_STUDIO_AGENTS[0];
      const newStudioAgent: StudioAgent = {
        ...base,
        id,
        humanName: agentData?.name || 'Nova',
        roleTitle: agentData?.role || 'Autonomous Engineer',
        technicalRole: agentData?.type || 'Full-Stack Specialist',
        status: 'active',
        currentTask: 'Initialized sandbox — ready for instructions',
        templateId: agentData?.template_id || 'custom',
        paletteIndex: studioAgents.length % 5,
        metrics: {
          activeTasks: 0,
          completedTasks: 0,
          tokensToday: '0.0k',
          sandboxCpu: '0.2 / 2.0 vCPU',
          sandboxMem: '384Mi / 4Gi',
          ttlRemainingMin: 30,
        },
      };
      setStudioAgents((prev) => [newStudioAgent, ...prev]);

      if (currentTeam) {
        try {
          const payload = { ...agentData, team_id: currentTeam.id };
          if (agentData.template_id) {
            await api.orchestrator.post('/agents/from-template', payload);
          } else {
            await api.orchestrator.post('/agents', payload);
          }
        } catch {
          // persisted in local Studio state even when offline
        }
      }
      setShowCreateModal(false);
      showToast(`Deployed new agent ${newStudioAgent.humanName} (${newStudioAgent.roleTitle}).`);
    },
    [currentTeam, studioAgents.length, showToast]
  );

  const handleAssignTaskSubmit = useCallback(
    async (taskData: any) => {
      if (!assignModalAgentId) return;
      const target = studioAgents.find((a) => a.id === assignModalAgentId);
      setStudioAgents((prev) =>
        prev.map((a) =>
          a.id === assignModalAgentId
            ? {
                ...a,
                status: 'executing',
                currentTask: taskData?.title || 'Executing assigned task',
                metrics: { ...a.metrics, activeTasks: a.metrics.activeTasks + 1 },
              }
            : a
        )
      );
      try {
        await api.orchestrator.post(`/agents/${assignModalAgentId}/tasks`, taskData);
      } catch {
        // graceful local update
      }
      setAssignModalAgentId(null);
      showToast(`Dispatched "${taskData?.title || 'Task'}" to ${target?.humanName || assignModalAgentId}.`);
    },
    [assignModalAgentId, studioAgents, showToast]
  );

  const activeExecutingCount = useMemo(
    () => studioAgents.filter((a) => a.status === 'active' || a.status === 'executing').length,
    [studioAgents]
  );

  const currentMeta = NAV_META[activeSection];

  const navGroups: Array<{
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
      ],
    },
    {
      label: 'Studio & Setup',
      items: [
        { id: 'templates', label: 'Templates & Images', icon: <Layers size={16} /> },
        { id: 'env-setup', label: 'Agent Env Setup', icon: <Sliders size={16} /> },
        { id: 'brains', label: 'Brains & Memory', icon: <Brain size={16} />, badge: '4-Tier' },
        { id: 'personas', label: 'Persona Studio', icon: <Palette size={16} /> },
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

  return (
    <div className={`fa-shell ${isDark ? 'dark' : 'light'} ${isEmbedded ? 'embedded' : ''}`} data-theme={isDark ? 'dark' : 'light'}>
      {/* Left Rail Navigation Sidebar */}
      {!isEmbedded && <aside className={`fa-sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="fa-sidebar-brand">
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', minWidth: 0 }}
            onClick={() => setActiveSection('org-chart')}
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
                      onClick={() => setActiveSection(item.id)}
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
                <span className="fa-pulse-dot online" />
                Bus Connected
              </span>
              <span className="fa-mono">{activeExecutingCount}/{studioAgents.length} active</span>
            </div>
          )}
        </div>
      </aside>}

      {/* Main Content Area */}
      <div className="fa-main">
        {/* Sticky Topbar */}
        <header className="fa-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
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
                <span>{currentMeta.title}</span>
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

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {/* Cmd+K Search Trigger */}
            <button
              type="button"
              className="fa-btn"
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
                <span>Jump or run command...</span>
              </span>
              <span className="fa-chip fa-mono" style={{ fontSize: 10, padding: '1px 6px' }}>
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
                <span className="fa-mono" style={{ fontSize: 11, textTransform: 'capitalize' }}>
                  {theme}
                </span>
              </button>
            )}

            <button
              type="button"
              className="fa-btn"
              onClick={loadData}
              disabled={refreshing}
              title="Sync live orchestrator & hierarchy state"
              style={{ padding: '8px 10px' }}
            >
              <RefreshCw size={14} style={{ animation: refreshing ? 'spin 1s linear infinite' : undefined }} />
            </button>

            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus size={15} />
              <span>Deploy Agent</span>
            </button>
          </div>
        </header>

        {/* Live Toast Banner */}
        {toast && (
          <div
            style={{
              position: 'fixed',
              bottom: 22,
              right: 24,
              zIndex: 80,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '11px 16px',
              borderRadius: 12,
              background: 'var(--fa-bg-surface)',
              border: '1px solid rgba(52, 211, 153, 0.45)',
              boxShadow: 'var(--fa-shadow-elevated)',
              color: 'var(--fa-text-primary)',
              fontSize: 13,
              fontWeight: 500,
              maxWidth: 460,
            }}
          >
            <CheckCircle2 size={16} style={{ color: 'var(--fa-success)', flexShrink: 0 }} />
            <span>{toast}</span>
          </div>
        )}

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

          {activeSection === 'templates' && (
            <TemplatesAndImagesGrid
              onDeployFromBlueprint={() => setShowCreateModal(true)}
              onConfigureEnvFromImage={() => setActiveSection('env-setup')}
            />
          )}

          {activeSection === 'env-setup' && (
            <AgentEnvSetupStudio
              agents={studioAgents}
              humans={humans}
              selectedAgentId={envAgentId}
              onSelectAgent={setEnvAgentId}
              onSaveAgentEnv={handleSaveAgentEnv}
              onChatWithAgent={handleChatWithAgent}
              onManageBrains={handleManageBrains}
            />
          )}

          {activeSection === 'brains' && <BrainsMemoryHierarchy />}
          {activeSection === 'personas' && <AgentPersonaAvatarStudio />}
          {activeSection === 'tasks' && <TasksView tasks={tasks} agents={legacyAgentsForTasks} />}
          {activeSection === 'sandboxes' && <SandboxesView />}
          {activeSection === 'escalations' && <EscalationsView />}
        </main>
      </div>

      {/* Global Command Palette */}
      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        agents={studioAgents}
        onNavigate={setActiveSection}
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
            setActiveSection('templates');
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
