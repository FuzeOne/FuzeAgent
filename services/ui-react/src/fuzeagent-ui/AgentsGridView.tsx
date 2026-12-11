import React, { useMemo, useState } from 'react';
import {
  Activity,
  Brain,
  ClipboardList,
  Clock,
  Container,
  Cpu,
  HardDrive,
  MessageSquare,
  Network,
  Plus,
  Search,
  Sliders,
  Sparkles,
  Users,
  X,
  Zap,
  CheckCircle2,
  Wrench,
} from 'lucide-react';
import { AVATAR_PALETTES, buildAgentAvatarSvg } from './studioTypes';
import type { HumanCounterpart, StudioAgent, StudioSquad } from './studioTypes';
import './studio.css';

export interface AgentsGridViewProps {
  agents: StudioAgent[];
  humans: HumanCounterpart[];
  squads: StudioSquad[];
  onChatWithAgent: (agentId: string) => void;
  onConfigureEnv: (agentId: string) => void;
  onAssignTask: (agentId: string) => void;
  onViewInOrgChart: (agentId: string) => void;
  onManageBrains: (brainId?: string) => void;
  onCreateAgent: () => void;
}

type StatusFilter = 'all' | 'active' | 'executing' | 'standby';

function parseTokenString(tokens: string): number {
  const cleaned = tokens.trim().toLowerCase();
  if (!cleaned) return 0;
  if (cleaned.endsWith('m')) {
    const val = parseFloat(cleaned.slice(0, -1));
    return Number.isFinite(val) ? val * 1_000_000 : 0;
  }
  if (cleaned.endsWith('k')) {
    const val = parseFloat(cleaned.slice(0, -1));
    return Number.isFinite(val) ? val * 1_000 : 0;
  }
  const val = parseFloat(cleaned.replace(/,/g, ''));
  return Number.isFinite(val) ? val : 0;
}

function formatTokensTotal(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(2)}M`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k`;
  return String(Math.round(total));
}

function formatCapabilityLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function shortenModelName(model: string): string {
  return model.replace(/-\d{8}$/, '');
}

function shortenImageTag(imageTag: string): string {
  const parts = imageTag.split('/');
  return parts.length > 1 ? parts[parts.length - 1] : imageTag;
}

function getStatusMeta(status: StudioAgent['status']): {
  label: string;
  chipClass: string;
  dotClass: string;
  accentColor: string;
} {
  switch (status) {
    case 'executing':
      return {
        label: 'EXECUTING',
        chipClass: 'fa-chip cyan',
        dotClass: 'fa-pulse-dot executing',
        accentColor: 'var(--fa-cyan)',
      };
    case 'active':
      return {
        label: 'ACTIVE',
        chipClass: 'fa-chip success',
        dotClass: 'fa-pulse-dot online',
        accentColor: 'var(--fa-success)',
      };
    case 'standby':
      return {
        label: 'STANDBY',
        chipClass: 'fa-chip warning',
        dotClass: 'fa-pulse-dot standby',
        accentColor: 'var(--fa-warning)',
      };
    default:
      return {
        label: 'OFFLINE',
        chipClass: 'fa-chip',
        dotClass: 'fa-pulse-dot offline',
        accentColor: 'var(--fa-text-muted)',
      };
  }
}

function getHumanStatusColor(status: HumanCounterpart['status']): string {
  if (status === 'online') return 'var(--fa-success)';
  if (status === 'in-review') return 'var(--fa-warning)';
  return 'var(--fa-text-muted)';
}

export const AgentsGridView: React.FC<AgentsGridViewProps> = ({
  agents,
  humans,
  squads,
  onChatWithAgent,
  onConfigureEnv,
  onAssignTask,
  onViewInOrgChart,
  onManageBrains,
  onCreateAgent,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSquadId, setSelectedSquadId] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const humanMap = useMemo(() => {
    const map = new Map<string, HumanCounterpart>();
    for (const h of humans) {
      map.set(h.id, h);
    }
    return map;
  }, [humans]);

  const squadMap = useMemo(() => {
    const map = new Map<string, StudioSquad>();
    for (const s of squads) {
      map.set(s.id, s);
    }
    return map;
  }, [squads]);

  const fleetKpis = useMemo(() => {
    const activeCount = agents.filter(
      (a) => a.status === 'active' || a.status === 'executing'
    ).length;
    const executingCount = agents.filter((a) => a.status === 'executing').length;
    const runningSandboxes = agents.filter((a) => a.status !== 'offline').length;
    const pairedHumanIds = new Set(
      agents.map((a) => a.humanCounterpartId).filter((id) => humanMap.has(id))
    );
    const totalCompleted = agents.reduce(
      (sum, a) => sum + (a.metrics?.completedTasks ?? 0),
      0
    );
    const totalActiveTasks = agents.reduce(
      (sum, a) => sum + (a.metrics?.activeTasks ?? 0),
      0
    );
    const totalTokens = agents.reduce(
      (sum, a) => sum + parseTokenString(a.metrics?.tokensToday ?? '0'),
      0
    );
    const avgTtl =
      runningSandboxes > 0
        ? Math.round(
            agents
              .filter((a) => a.status !== 'offline')
              .reduce((sum, a) => sum + (a.metrics?.ttlRemainingMin ?? 0), 0) /
              runningSandboxes
          )
        : 0;

    return {
      activeCount,
      executingCount,
      runningSandboxes,
      pairedHumansCount: pairedHumanIds.size,
      totalCompleted,
      totalActiveTasks,
      formattedTokens: formatTokensTotal(totalTokens),
      avgTtl,
    };
  }, [agents, humanMap]);

  const statusCounts = useMemo(() => {
    return {
      all: agents.length,
      active: agents.filter((a) => a.status === 'active').length,
      executing: agents.filter((a) => a.status === 'executing').length,
      standby: agents.filter((a) => a.status === 'standby').length,
    };
  }, [agents]);

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return agents.filter((agent) => {
      if (selectedSquadId !== 'all' && agent.squadId !== selectedSquadId) {
        return false;
      }
      if (statusFilter !== 'all' && agent.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const pairedHuman = humanMap.get(agent.humanCounterpartId);
      const haystack = [
        agent.id,
        agent.humanName,
        agent.roleTitle,
        agent.technicalRole,
        agent.squadName,
        agent.currentTask,
        agent.imageTag,
        agent.model,
        ...agent.tools,
        ...agent.skills,
        pairedHuman?.name ?? '',
        pairedHuman?.title ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [agents, searchQuery, selectedSquadId, statusFilter, humanMap]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    selectedSquadId !== 'all' ||
    statusFilter !== 'all';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Top Fleet KPI Strip */}
      <div className="fa-kpi-grid">
        {/* Active Agents */}
        <div
          className="fa-card"
          style={{
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--fa-text-muted)',
              }}
            >
              Active Agents
            </span>
            <span
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9px',
                background: 'var(--fa-success-soft)',
                color: 'var(--fa-success)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Zap size={15} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span
              style={{
                fontSize: '26px',
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--fa-text-primary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {fleetKpis.activeCount}
            </span>
            <span
              style={{
                fontSize: '12.5px',
                color: 'var(--fa-text-muted)',
                fontWeight: 500,
              }}
            >
              / {agents.length} deployed
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span className="fa-pulse-dot executing" />
            <span style={{ fontSize: '12px', color: 'var(--fa-text-secondary)' }}>
              {fleetKpis.executingCount} actively executing tasks
            </span>
          </div>
        </div>

        {/* Running Sandboxes */}
        <div
          className="fa-card"
          style={{
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--fa-text-muted)',
              }}
            >
              Running Sandboxes
            </span>
            <span
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9px',
                background: 'var(--fa-cyan-soft)',
                color: 'var(--fa-cyan)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Container size={15} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span
              style={{
                fontSize: '26px',
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--fa-text-primary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {fleetKpis.runningSandboxes}
            </span>
            <span className="fa-chip cyan" style={{ padding: '2px 7px', fontSize: '10.5px' }}>
              Rootless K8s
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Clock size={12} style={{ color: 'var(--fa-text-muted)' }} />
            <span style={{ fontSize: '12px', color: 'var(--fa-text-secondary)' }}>
              Avg TTL remaining: <strong style={{ color: 'var(--fa-text-primary)' }}>{fleetKpis.avgTtl}m</strong>
            </span>
          </div>
        </div>

        {/* Paired Human Counterparts */}
        <div
          className="fa-card"
          style={{
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--fa-text-muted)',
              }}
            >
              Paired Humans
            </span>
            <span
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9px',
                background: 'var(--fa-human-soft)',
                color: 'var(--fa-human)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Users size={15} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span
              style={{
                fontSize: '26px',
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--fa-text-primary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {fleetKpis.pairedHumansCount}
            </span>
            <span
              style={{
                fontSize: '12.5px',
                color: 'var(--fa-text-muted)',
                fontWeight: 500,
              }}
            >
              of {humans.length} reviewers
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span
              style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                background: 'var(--fa-human)',
                display: 'inline-block',
              }}
            />
            <span style={{ fontSize: '12px', color: 'var(--fa-text-secondary)' }}>
              Human-in-the-loop escalation active
            </span>
          </div>
        </div>

        {/* Tasks Completed & Tokens Today */}
        <div
          className="fa-card"
          style={{
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--fa-text-muted)',
              }}
            >
              Tasks &amp; Tokens Today
            </span>
            <span
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '9px',
                background: 'var(--fa-accent-soft)',
                color: 'var(--fa-accent)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <CheckCircle2 size={15} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
            <span
              style={{
                fontSize: '26px',
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--fa-text-primary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {fleetKpis.totalCompleted}
            </span>
            <span className="fa-chip accent fa-mono" style={{ padding: '2px 8px' }}>
              {fleetKpis.formattedTokens} tok
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Sparkles size={12} style={{ color: 'var(--fa-accent)' }} />
            <span style={{ fontSize: '12px', color: 'var(--fa-text-secondary)' }}>
              {fleetKpis.totalActiveTasks} in-flight across {squads.length} squads
            </span>
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div
        className="fa-card"
        style={{
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '12px',
            justifyContent: 'space-between',
          }}
        >
          {/* Search Input */}
          <div
            style={{
              position: 'relative',
              flex: '1 1 280px',
              maxWidth: '460px',
              minWidth: '220px',
            }}
          >
            <Search
              size={15}
              style={{
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--fa-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="fa-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search agents by name, role, skill, tool, or container image..."
              style={{ paddingLeft: '36px', paddingRight: searchQuery ? '34px' : '12px' }}
              aria-label="Search agents"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                style={{
                  position: 'absolute',
                  right: '8px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--fa-text-muted)',
                  cursor: 'pointer',
                  padding: '4px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Right controls: Status Filter + Deploy CTA */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <div className="fa-tabs" role="tablist" aria-label="Filter agents by status">
              {(
                [
                  { id: 'all', label: 'All', count: statusCounts.all },
                  { id: 'active', label: 'Active', count: statusCounts.active },
                  { id: 'executing', label: 'Executing', count: statusCounts.executing },
                  { id: 'standby', label: 'Standby', count: statusCounts.standby },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  className={`fa-tab${statusFilter === tab.id ? ' active' : ''}`}
                  onClick={() => setStatusFilter(tab.id)}
                  style={{ padding: '5px 11px', fontSize: '12px' }}
                >
                  <span>{tab.label}</span>
                  <span
                    className="fa-mono"
                    style={{
                      fontSize: '10.5px',
                      opacity: statusFilter === tab.id ? 0.9 : 0.65,
                    }}
                  >
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={onCreateAgent}
            >
              <Plus size={15} />
              <span>Deploy New Agent</span>
            </button>
          </div>
        </div>

        {/* Squad Filter Pills */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            paddingTop: '10px',
            borderTop: '1px solid var(--fa-border)',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' }}>
            <button
              type="button"
              onClick={() => setSelectedSquadId('all')}
              className={`fa-chip${selectedSquadId === 'all' ? ' accent' : ''}`}
              style={{
                cursor: 'pointer',
                padding: '5px 11px',
                fontSize: '11.5px',
                transition: 'all 0.15s ease',
              }}
            >
              <span>All Squads</span>
              <span className="fa-mono" style={{ opacity: 0.75 }}>
                {agents.length}
              </span>
            </button>

            {squads.map((squad) => {
              const isSelected = selectedSquadId === squad.id;
              const squadAgentCount = agents.filter((a) => a.squadId === squad.id).length;
              return (
                <button
                  key={squad.id}
                  type="button"
                  onClick={() => setSelectedSquadId(squad.id)}
                  className="fa-chip"
                  style={{
                    cursor: 'pointer',
                    padding: '5px 11px',
                    fontSize: '11.5px',
                    transition: 'all 0.15s ease',
                    background: isSelected ? `${squad.color}22` : 'var(--fa-bg-elevated)',
                    borderColor: isSelected ? `${squad.color}77` : 'var(--fa-border)',
                    color: isSelected ? 'var(--fa-text-primary)' : 'var(--fa-text-secondary)',
                  }}
                >
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      background: squad.color,
                      flexShrink: 0,
                    }}
                  />
                  <span>{squad.name}</span>
                  <span className="fa-mono" style={{ opacity: 0.72 }}>
                    {squadAgentCount}
                  </span>
                </button>
              );
            })}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="fa-btn fa-btn-ghost fa-btn-sm"
              onClick={() => {
                setSearchQuery('');
                setSelectedSquadId('all');
                setStatusFilter('all');
              }}
            >
              <X size={13} />
              <span>
                Reset ({filteredAgents.length}/{agents.length})
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {filteredAgents.length === 0 ? (
        <div
          className="fa-card"
          style={{
            padding: '48px 24px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '14px',
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--fa-text-muted)',
            }}
          >
            <Search size={22} />
          </div>
          <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--fa-text-primary)' }}>
            No matching agents in fleet
          </div>
          <div
            style={{
              fontSize: '13px',
              color: 'var(--fa-text-secondary)',
              maxWidth: '420px',
            }}
          >
            Try adjusting your search query, squad filter, or status filter — or deploy a new agent
            from a verified blueprint.
          </div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
            {hasActiveFilters && (
              <button
                type="button"
                className="fa-btn"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedSquadId('all');
                  setStatusFilter('all');
                }}
              >
                Clear Filters
              </button>
            )}
            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={onCreateAgent}
            >
              <Plus size={14} />
              <span>Deploy New Agent</span>
            </button>
          </div>
        </div>
      ) : (
        /* Flagship Agent Grid Cards */
        <div className="fa-grid-cards-lg">
          {filteredAgents.map((agent) => {
            const pairedHuman = humanMap.get(agent.humanCounterpartId);
            const squad = squadMap.get(agent.squadId);
            const statusMeta = getStatusMeta(agent.status);
            const palette = AVATAR_PALETTES[agent.paletteIndex % AVATAR_PALETTES.length];
            const avatarSvg = buildAgentAvatarSvg(
              agent.humanName,
              agent.paletteIndex,
              agent.id
            );
            const avatarDataUri = `data:image/svg+xml;utf8,${encodeURIComponent(avatarSvg)}`;

            const combinedCapabilities = [
              ...agent.skills.map((s) => ({
                key: `skill-${s}`,
                label: formatCapabilityLabel(s),
                kind: 'skill' as const,
              })),
              ...agent.tools.map((t) => ({
                key: `tool-${t}`,
                label: formatCapabilityLabel(t),
                kind: 'tool' as const,
              })),
            ];
            const visibleCapabilities = combinedCapabilities.slice(0, 4);
            const remainingCapabilities = combinedCapabilities.slice(4);

            return (
              <article
                key={agent.id}
                className="fa-card interactive"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {/* Top Colored Seam Accent */}
                <div
                  style={{
                    height: '3px',
                    width: '100%',
                    background: `linear-gradient(90deg, ${agent.colorTheme || palette[0]} 0%, ${palette[1]} 100%)`,
                    flexShrink: 0,
                  }}
                />

                {/* Card Body */}
                <div
                  style={{
                    padding: '16px 18px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '13px',
                    flex: 1,
                  }}
                >
                  {/* Header: Avatar + Name/Role + Live Status */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        minWidth: 0,
                      }}
                    >
                      <img
                        src={avatarDataUri}
                        alt={`${agent.humanName} persona avatar`}
                        width={52}
                        height={52}
                        style={{
                          width: '52px',
                          height: '52px',
                          borderRadius: '50%',
                          flexShrink: 0,
                          boxShadow: `0 4px 14px ${agent.colorTheme}33`,
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '7px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <h3
                            style={{
                              margin: 0,
                              fontSize: '16px',
                              fontWeight: 700,
                              color: 'var(--fa-text-primary)',
                              lineHeight: 1.2,
                            }}
                          >
                            {agent.humanName}
                          </h3>
                          <span
                            className="fa-mono"
                            style={{
                              fontSize: '11px',
                              color: 'var(--fa-text-muted)',
                            }}
                          >
                            @{agent.id}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: '12.5px',
                            fontWeight: 600,
                            color: 'var(--fa-text-secondary)',
                            marginTop: '2px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={`${agent.roleTitle} — ${agent.technicalRole}`}
                        >
                          {agent.roleTitle}
                        </div>
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            marginTop: '4px',
                            fontSize: '11px',
                            color: 'var(--fa-text-muted)',
                          }}
                        >
                          <span
                            style={{
                              width: '6px',
                              height: '6px',
                              borderRadius: '50%',
                              background: squad?.color || agent.colorTheme,
                              flexShrink: 0,
                            }}
                          />
                          <span>{agent.squadName}</span>
                        </div>
                      </div>
                    </div>

                    <span className={statusMeta.chipClass} style={{ flexShrink: 0 }}>
                      <span className={statusMeta.dotClass} />
                      <span>{statusMeta.label}</span>
                    </span>
                  </div>

                  {/* Current Activity / Task Banner */}
                  <div
                    style={{
                      background: 'var(--fa-bg-elevated)',
                      border: '1px solid var(--fa-border)',
                      borderLeft: `3px solid ${statusMeta.accentColor}`,
                      borderRadius: '9px',
                      padding: '9px 11px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '9px',
                    }}
                  >
                    <Activity
                      size={14}
                      style={{
                        color: statusMeta.accentColor,
                        flexShrink: 0,
                        marginTop: '2px',
                      }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          letterSpacing: '0.07em',
                          textTransform: 'uppercase',
                          color: 'var(--fa-text-muted)',
                          marginBottom: '2px',
                        }}
                      >
                        {agent.status === 'standby' ? 'Standby Queue' : 'Current Activity'}
                      </div>
                      <div
                        style={{
                          fontSize: '12.5px',
                          color: 'var(--fa-text-primary)',
                          lineHeight: 1.4,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                        title={agent.currentTask}
                      >
                        {agent.currentTask}
                      </div>
                    </div>
                  </div>

                  {/* Human Counterpart Pairing Strip */}
                  <div
                    style={{
                      background: 'var(--fa-human-soft)',
                      border: '1px solid rgba(245, 158, 11, 0.3)',
                      borderRadius: '10px',
                      padding: '8px 11px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '9px',
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          background: pairedHuman?.color || 'var(--fa-human)',
                          color: '#ffffff',
                          fontSize: '11px',
                          fontWeight: 800,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          boxShadow: '0 2px 6px rgba(0, 0, 0, 0.25)',
                        }}
                      >
                        {pairedHuman?.initials || 'HU'}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: '12px',
                            fontWeight: 700,
                            color: 'var(--fa-text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {pairedHuman ? pairedHuman.name : 'Unassigned Human Reviewer'}
                        </div>
                        <div
                          style={{
                            fontSize: '11px',
                            color: 'var(--fa-text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {pairedHuman ? pairedHuman.title : 'Assign counterpart in Org Chart'}
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.05em',
                        textTransform: 'uppercase',
                        color: 'var(--fa-human)',
                        flexShrink: 0,
                      }}
                    >
                      {pairedHuman && (
                        <span
                          style={{
                            width: '6px',
                            height: '6px',
                            borderRadius: '50%',
                            background: getHumanStatusColor(pairedHuman.status),
                          }}
                        />
                      )}
                      <span>Human Pair</span>
                    </span>
                  </div>

                  {/* Runtime & Memory Specs */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                    {/* Container Image Pill */}
                    <div
                      className="fa-mono"
                      title={agent.imageTag}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '7px',
                        padding: '6px 10px',
                        borderRadius: '8px',
                        background: 'var(--fa-bg-elevated)',
                        border: '1px solid var(--fa-border)',
                        fontSize: '11px',
                        color: 'var(--fa-text-secondary)',
                        overflow: 'hidden',
                      }}
                    >
                      <Container
                        size={13}
                        style={{ color: 'var(--fa-cyan)', flexShrink: 0 }}
                      />
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {shortenImageTag(agent.imageTag)}
                      </span>
                    </div>

                    {/* LLM Model + Clickable Mounted Brains */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: '7px',
                      }}
                    >
                      <span
                        className="fa-chip accent fa-mono"
                        title={`LLM Model: ${agent.model}`}
                      >
                        <Sparkles size={11} />
                        <span>{shortenModelName(agent.model)}</span>
                      </span>

                      <button
                        type="button"
                        className="fa-chip cyan"
                        onClick={() => onManageBrains(agent.mountedBrainIds[0])}
                        title={`Inspect ${agent.mountedBrainIds.length} mounted brains: ${agent.mountedBrainIds.join(', ')}`}
                        style={{
                          cursor: 'pointer',
                          transition: 'filter 0.15s ease',
                        }}
                      >
                        <Brain size={11} />
                        <span>
                          {agent.mountedBrainIds.length}{' '}
                          {agent.mountedBrainIds.length === 1 ? 'Brain' : 'Brains'}
                        </span>
                      </button>
                    </div>

                    {/* Tool & Skill Chips (first 4 + N more) */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      {visibleCapabilities.map((cap) => (
                        <span
                          key={cap.key}
                          className="fa-chip"
                          style={{
                            padding: '2.5px 8px',
                            fontSize: '10.5px',
                            fontWeight: 500,
                          }}
                        >
                          {cap.kind === 'tool' && (
                            <Wrench size={10} style={{ opacity: 0.7 }} />
                          )}
                          <span>{cap.label}</span>
                        </span>
                      ))}
                      {remainingCapabilities.length > 0 && (
                        <span
                          className="fa-chip"
                          title={remainingCapabilities.map((c) => c.label).join(', ')}
                          style={{
                            padding: '2.5px 8px',
                            fontSize: '10.5px',
                            fontWeight: 700,
                            color: 'var(--fa-text-primary)',
                          }}
                        >
                          +{remainingCapabilities.length} more
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Live Sandbox Telemetry Mini-Row */}
                  <div
                    style={{
                      marginTop: 'auto',
                      display: 'grid',
                      gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                      gap: '6px',
                      padding: '9px 10px',
                      borderRadius: '10px',
                      background: 'var(--fa-bg-elevated)',
                      border: '1px solid var(--fa-border)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '9.5px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          color: 'var(--fa-text-muted)',
                        }}
                      >
                        <Cpu size={10} />
                        <span>CPU</span>
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          color: 'var(--fa-text-primary)',
                          marginTop: '2px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={agent.metrics.sandboxCpu}
                      >
                        {agent.metrics.sandboxCpu.replace(' vCPU', '')}
                      </div>
                    </div>

                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '9.5px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          color: 'var(--fa-text-muted)',
                        }}
                      >
                        <HardDrive size={10} />
                        <span>RAM</span>
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          color: 'var(--fa-text-primary)',
                          marginTop: '2px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={agent.metrics.sandboxMem}
                      >
                        {agent.metrics.sandboxMem}
                      </div>
                    </div>

                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '9.5px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          color: 'var(--fa-text-muted)',
                        }}
                      >
                        <Clock size={10} />
                        <span>TTL</span>
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          color:
                            agent.metrics.ttlRemainingMin <= 10
                              ? 'var(--fa-warning)'
                              : 'var(--fa-text-primary)',
                          marginTop: '2px',
                        }}
                      >
                        {agent.metrics.ttlRemainingMin}m
                      </div>
                    </div>

                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '9.5px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          color: 'var(--fa-text-muted)',
                        }}
                      >
                        <CheckCircle2 size={10} />
                        <span>Done</span>
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          color: 'var(--fa-success)',
                          marginTop: '2px',
                        }}
                      >
                        {agent.metrics.completedTasks}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4 Crisp Card Footer Actions */}
                <div
                  style={{
                    padding: '11px 14px',
                    borderTop: '1px solid var(--fa-border)',
                    background: 'var(--fa-bg-shell)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '7px',
                  }}
                >
                  <button
                    type="button"
                    className="fa-btn fa-btn-primary fa-btn-sm"
                    onClick={() => onChatWithAgent(agent.id)}
                    style={{ flex: 1 }}
                  >
                    <MessageSquare size={13} />
                    <span>Chat</span>
                  </button>

                  <button
                    type="button"
                    className="fa-btn fa-btn-sm"
                    onClick={() => onConfigureEnv(agent.id)}
                  >
                    <Sliders size={13} />
                    <span>Env Setup</span>
                  </button>

                  <button
                    type="button"
                    className="fa-btn fa-btn-sm"
                    onClick={() => onAssignTask(agent.id)}
                  >
                    <ClipboardList size={13} />
                    <span>Assign Task</span>
                  </button>

                  <button
                    type="button"
                    className="fa-btn fa-btn-sm"
                    onClick={() => onViewInOrgChart(agent.id)}
                    title={`View ${agent.humanName} in Org Chart`}
                    aria-label={`View ${agent.humanName} in Org Chart`}
                    style={{ padding: '5px 8px' }}
                  >
                    <Network size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AgentsGridView;
