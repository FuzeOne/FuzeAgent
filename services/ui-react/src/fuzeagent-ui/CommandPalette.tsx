import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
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
  CornerDownLeft,
  Sparkles,
  GitPullRequest,
  Cpu,
} from 'lucide-react';
import type { StudioAgent, StudioNavSection } from './studioTypes';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  agents: StudioAgent[];
  isSectionEnabled?: (section: StudioNavSection) => boolean;
  onNavigate: (section: StudioNavSection) => void;
  onChatWithAgent: (agentId: string) => void;
  onChatWithOrchestrator: () => void;
  onConfigureAgentEnv: (agentId: string) => void;
  onCreateAgent: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  subtitle: string;
  group: 'Navigation' | 'Agents & Chat' | 'Environment & Actions';
  icon: React.ReactNode;
  section?: StudioNavSection;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  agents,
  isSectionEnabled,
  onNavigate,
  onChatWithAgent,
  onChatWithOrchestrator,
  onConfigureAgentEnv,
  onCreateAgent,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const navItems: PaletteAction[] = [
      {
        id: 'nav-org-chart',
        label: 'Organization Chart (ReactFlow)',
        subtitle: 'Interactive Human Counterparts, Squads, Orchestrator & AI Agents graph',
        group: 'Navigation',
        icon: <Network size={15} />,
        section: 'org-chart',
        run: () => onNavigate('org-chart'),
      },
      {
        id: 'nav-orchestrator-chat',
        label: 'Chat with Orchestrator Command',
        subtitle: 'Supervise multi-agent delegations, @mentions, and live reasoning streams',
        group: 'Navigation',
        icon: <Sparkles size={15} />,
        section: 'chat',
        run: onChatWithOrchestrator,
      },
      {
        id: 'nav-agents',
        label: 'Agents Fleet Grid',
        subtitle: 'Browse AI agents, paired human counterparts, sandboxes & tasks',
        group: 'Navigation',
        icon: <Bot size={15} />,
        section: 'agents',
        run: () => onNavigate('agents'),
      },
      {
        id: 'nav-coding',
        label: 'GitHub & Claude PR Studio',
        subtitle: 'Connect GitHub OAuth & Claude SDK tokens, develop features & open PRs',
        group: 'Navigation',
        icon: <GitPullRequest size={15} />,
        section: 'coding',
        run: () => onNavigate('coding'),
      },
      {
        id: 'nav-templates',
        label: 'Agent Templates & Container Images',
        subtitle: 'Grid gallery of agent blueprints, Dockerfiles & Kaniko sandbox images',
        group: 'Navigation',
        icon: <Layers size={15} />,
        section: 'templates',
        run: () => onNavigate('templates'),
      },
      {
        id: 'nav-env',
        label: 'Agent Environment Setup Studio',
        subtitle: 'Configure memory tiers, container image, setup.sh, tools & skills',
        group: 'Navigation',
        icon: <Sliders size={15} />,
        section: 'env-setup',
        run: () => onNavigate('env-setup'),
      },
      {
        id: 'nav-brains',
        label: 'Brains & Multi-Tier Context Pipeline',
        subtitle: 'Manage 4-tier brains, RRF distillation, S3 uploader & wiki docs',
        group: 'Navigation',
        icon: <Brain size={15} />,
        section: 'brains',
        run: () => onNavigate('brains'),
      },
      {
        id: 'nav-tasks',
        label: 'Multi-Agent Task Orchestration',
        subtitle: 'Dispatch parallel pod tasks with live execution terminal',
        group: 'Navigation',
        icon: <ListTodo size={15} />,
        section: 'tasks',
        run: () => onNavigate('tasks'),
      },
      {
        id: 'nav-sandboxes',
        label: 'Active Sandboxes & Pods',
        subtitle: 'Inspect running Kubernetes pods, TTL countdowns & logs',
        group: 'Navigation',
        icon: <Shield size={15} />,
        section: 'sandboxes',
        run: () => onNavigate('sandboxes'),
      },
      {
        id: 'nav-personas',
        label: 'Persona & Avatar Studio',
        subtitle: 'Customize human names, bios & deterministic SVG avatars',
        group: 'Navigation',
        icon: <Palette size={15} />,
        section: 'personas',
        run: () => onNavigate('personas'),
      },
      {
        id: 'nav-providers',
        label: 'Chat Providers',
        subtitle: 'Review organization providers and agent assignments',
        group: 'Navigation',
        icon: <Cpu size={15} />,
        section: 'providers',
        run: () => onNavigate('providers'),
      },
      {
        id: 'nav-escalations',
        label: 'Human Escalations & Approvals',
        subtitle: 'Review pending destructive actions & cost threshold requests',
        group: 'Navigation',
        icon: <AlertTriangle size={15} />,
        section: 'escalations',
        run: () => onNavigate('escalations'),
      },
    ];

    const agentItems: PaletteAction[] = agents.flatMap((agent) => [
      {
        id: `chat-${agent.id}`,
        label: `Chat with ${agent.humanName} (${agent.roleTitle})`,
        subtitle: `Direct stream · ${agent.squadName} · ${agent.imageTag.split('/').pop()}`,
        group: 'Agents & Chat' as const,
        icon: <MessageSquare size={15} />,
        section: 'chat',
        run: () => onChatWithAgent(agent.id),
      },
      {
        id: `env-${agent.id}`,
        label: `Setup Environment: ${agent.humanName}`,
        subtitle: `Memory, image, setup.sh, tools (${agent.tools.length}) & skills (${agent.skills.length})`,
        group: 'Environment & Actions' as const,
        icon: <Sliders size={15} />,
        section: 'env-setup',
        run: () => onConfigureAgentEnv(agent.id),
      },
    ]);

    const extra: PaletteAction[] = [
      {
        id: 'action-create-agent',
        label: 'Deploy New Autonomous Agent',
        subtitle: 'Launch a new agent from template or custom container image',
        group: 'Environment & Actions',
        icon: <Bot size={15} />,
        section: 'agents',
        run: onCreateAgent,
      },
    ];

    return [...navItems, ...agentItems, ...extra].filter(
      (action) => !action.section || !isSectionEnabled || isSectionEnabled(action.section)
    );
  }, [agents, isSectionEnabled, onNavigate, onChatWithAgent, onChatWithOrchestrator, onConfigureAgentEnv, onCreateAgent]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions.slice(0, 12);
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.subtitle.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[selectedIndex]) {
        e.preventDefault();
        filtered[selectedIndex].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, filtered, selectedIndex, onClose]);

  if (!open) return null;

  return (
    <div className="fa-cmd-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command Palette">
      <div className="fa-cmd-dialog" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '14px 16px',
            borderBottom: '1px solid var(--fa-border)',
          }}
        >
          <Search size={16} style={{ color: 'var(--fa-text-muted)', flexShrink: 0 }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to Org Chart, chat with Orchestrator or an agent, configure env..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--fa-text-primary)',
              fontSize: 14,
              fontFamily: 'inherit',
            }}
          />
          <span className="fa-chip fa-mono" style={{ fontSize: 10 }}>
            ESC
          </span>
        </div>

        <div style={{ maxHeight: 380, overflowY: 'auto', padding: 8 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--fa-text-muted)', fontSize: 13 }}>
              No matching commands for &ldquo;{query}&rdquo;
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: active ? '1px solid rgba(110, 92, 255, 0.45)' : '1px solid transparent',
                    background: active ? 'var(--fa-accent-soft)' : 'transparent',
                    color: 'var(--fa-text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'background 0.12s ease',
                  }}
                >
                  <span
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: active ? 'var(--fa-accent)' : 'var(--fa-bg-elevated)',
                      color: active ? '#ffffff' : 'var(--fa-text-secondary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {item.icon}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--fa-text-primary)' }}>
                      {item.label}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--fa-text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.subtitle}
                    </div>
                  </div>
                  <span className="fa-chip" style={{ fontSize: 10 }}>
                    {item.group}
                  </span>
                  {active && <CornerDownLeft size={13} style={{ color: 'var(--fa-accent)' }} />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export default CommandPalette;

