import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import type { Edge, Node, NodeProps, NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Activity,
  Bot,
  Brain,
  CheckCircle2,
  ClipboardList,
  Cpu,
  Database,
  GitBranch,
  Layers,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Network,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import './studio.css';
import { buildAgentAvatarSvg } from './studioTypes';
import type { HumanCounterpart, StudioAgent, StudioSquad } from './studioTypes';

/* ============================================================
   Public Props & Domain Helpers
   ============================================================ */

export interface OrgChartFlowCanvasProps {
  agents: StudioAgent[];
  humans: HumanCounterpart[];
  squads: StudioSquad[];
  organizationName?: string;
  onChatWithAgent?: (agentId: string) => void;
  onChatWithOrchestrator?: () => void;
  onConfigureAgentEnv?: (agentId: string) => void;
  onManageBrains?: (brainId?: string) => void;
  onAssignTask?: (agentId: string) => void;
  onCreateAgent?: () => void;
  onAddHumanCounterpart?: (human: HumanCounterpart) => void;
}

type LayoutMode = 'hierarchy' | 'pairs' | 'matrix';

interface SharedBrainInfo {
  id: string;
  name: string;
  tier: 'org' | 'domain' | 'team';
  tierLabel: string;
  description: string;
  accentColor: string;
  mountedByAgentIds: string[];
  linkedSquadIds: string[];
  embeddingModel: string;
  vectorChunks: number;
}

type OrchestratorNodeData = {
  organizationName: string;
  activeAgentsCount: number;
  totalAgentsCount: number;
  humansCount: number;
  squadsCount: number;
  brainsCount: number;
  highlighted: boolean;
  dimmed: boolean;
  isSelected: boolean;
  onChatOrchestrator?: () => void;
};

type HumanNodeData = {
  human: HumanCounterpart;
  pairedAgentsCount: number;
  overseenSquadNames: string[];
  highlighted: boolean;
  dimmed: boolean;
  isSelected: boolean;
};

type SquadNodeData = {
  squad: StudioSquad;
  agentCount: number;
  humanCount: number;
  leadName?: string;
  highlighted: boolean;
  dimmed: boolean;
  isSelected: boolean;
};

type AgentNodeData = {
  agent: StudioAgent;
  pairedHumanName?: string;
  pairedHumanInitials?: string;
  highlighted: boolean;
  dimmed: boolean;
  isSelected: boolean;
  onChatAgent?: (agentId: string) => void;
  onConfigureEnv?: (agentId: string) => void;
};

type BrainNodeData = {
  brain: SharedBrainInfo;
  highlighted: boolean;
  dimmed: boolean;
  isSelected: boolean;
  onOpenBrain?: (brainId: string) => void;
};

type OrchestratorFlowNode = Node<OrchestratorNodeData, 'orchestratorNode'>;
type HumanFlowNode = Node<HumanNodeData, 'humanNode'>;
type SquadFlowNode = Node<SquadNodeData, 'squadNode'>;
type AgentFlowNode = Node<AgentNodeData, 'agentNode'>;
type BrainFlowNode = Node<BrainNodeData, 'brainNode'>;

type OrgFlowNode =
  | OrchestratorFlowNode
  | HumanFlowNode
  | SquadFlowNode
  | AgentFlowNode
  | BrainFlowNode;

type InspectorSelection =
  | { kind: 'orchestrator' }
  | { kind: 'human'; id: string }
  | { kind: 'squad'; id: string }
  | { kind: 'agent'; id: string }
  | { kind: 'brain'; id: string }
  | null;

const KNOWN_SHARED_BRAINS: Record<
  string,
  Omit<SharedBrainInfo, 'id' | 'mountedByAgentIds' | 'linkedSquadIds'>
> = {
  brain_org_global: {
    name: 'Organization Global Brain',
    tier: 'org',
    tierLabel: 'TIER 1 · ORG GLOBAL',
    description:
      'Company-wide engineering ADRs, FuzeFront security baselines, and architectural charters.',
    accentColor: '#29d3e6',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 18420,
  },
  brain_cross_backend: {
    name: 'Backend Domain Brain',
    tier: 'domain',
    tierLabel: 'TIER 2 · CROSS-FUNCTIONAL',
    description:
      'FastAPI microservice specs, asyncpg pools, pgvector HNSW tuning, and Kafka event schemas.',
    accentColor: '#38bdf8',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 9240,
  },
  brain_cross_frontend: {
    name: 'Frontend Domain Brain',
    tier: 'domain',
    tierLabel: 'TIER 2 · CROSS-FUNCTIONAL',
    description:
      'React 19 MFE federation rules, FuzeFront CSS token system, and interactive canvas standards.',
    accentColor: '#34d399',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 7890,
  },
  brain_cross_devops: {
    name: 'DevOps & SRE Domain Brain',
    tier: 'domain',
    tierLabel: 'TIER 2 · CROSS-FUNCTIONAL',
    description:
      'Rootless Kubernetes sandboxes, Kaniko build recipes, ArgoCD sync policies, and FuzeKeys.',
    accentColor: '#fbbf24',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 6510,
  },
  brain_cross_qa: {
    name: 'QA & Verification Brain',
    tier: 'domain',
    tierLabel: 'TIER 2 · CROSS-FUNCTIONAL',
    description:
      'Playwright visual regression harnesses, API contract suites, and accessibility SLA checks.',
    accentColor: '#a78bfa',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 5340,
  },
  brain_team_platform: {
    name: 'Team Platform Brain',
    tier: 'team',
    tierLabel: 'TIER 3 · TEAM MEMORY',
    description:
      'Platform Squad runbooks, promoted chat decisions, and cross-service operational playbooks.',
    accentColor: '#60a5fa',
    embeddingModel: 'text-embedding-3-large (3072d)',
    vectorChunks: 4180,
  },
};

const HUMAN_COLOR_SWATCHES = [
  '#F59E0B',
  '#3B82F6',
  '#10B981',
  '#F97316',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
];

function buildScaledAvatarSvg(
  humanName: string,
  paletteIndex: number,
  idSeed: string,
  size: number
): string {
  const raw = buildAgentAvatarSvg(humanName, paletteIndex, idSeed);
  return raw.replace(
    'width="128" height="128"',
    `width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px;"`
  );
}

function shortImageTag(imageTag: string): string {
  const lastSegment = imageTag.split('/').pop() || imageTag;
  return lastSegment;
}

function formatBrainLabel(brainId: string): string {
  const known = KNOWN_SHARED_BRAINS[brainId];
  if (known) return known.name;
  return brainId
    .replace(/^brain_/, '')
    .split(/[_-]/)
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
}

function deriveSharedBrains(
  agents: StudioAgent[],
  squads: StudioSquad[]
): SharedBrainInfo[] {
  const map = new Map<string, SharedBrainInfo>();

  const ensureBrain = (brainId: string): SharedBrainInfo => {
    const existing = map.get(brainId);
    if (existing) return existing;
    const known = KNOWN_SHARED_BRAINS[brainId];
    const inferredTier: 'org' | 'domain' | 'team' = brainId.includes('_org_')
      ? 'org'
      : brainId.includes('_team_')
        ? 'team'
        : 'domain';
    const created: SharedBrainInfo = {
      id: brainId,
      name: known?.name ?? formatBrainLabel(brainId),
      tier: known?.tier ?? inferredTier,
      tierLabel:
        known?.tierLabel ??
        (inferredTier === 'org'
          ? 'TIER 1 · ORG GLOBAL'
          : inferredTier === 'team'
            ? 'TIER 3 · TEAM MEMORY'
            : 'TIER 2 · CROSS-FUNCTIONAL'),
      description:
        known?.description ??
        'Shared vector + GraphRAG memory layer mounted across authorized agents.',
      accentColor: known?.accentColor ?? '#29d3e6',
      mountedByAgentIds: [],
      linkedSquadIds: [],
      embeddingModel: known?.embeddingModel ?? 'text-embedding-3-large (3072d)',
      vectorChunks: known?.vectorChunks ?? 3200,
    };
    map.set(brainId, created);
    return created;
  };

  for (const agent of agents) {
    for (const brainId of agent.mountedBrainIds) {
      if (brainId.startsWith('brain_agent_')) continue;
      const entry = ensureBrain(brainId);
      if (!entry.mountedByAgentIds.includes(agent.id)) {
        entry.mountedByAgentIds.push(agent.id);
      }
    }
  }

  for (const squad of squads) {
    if (!squad.teamBrainId || squad.teamBrainId.startsWith('brain_agent_')) continue;
    const entry = ensureBrain(squad.teamBrainId);
    if (!entry.linkedSquadIds.includes(squad.id)) {
      entry.linkedSquadIds.push(squad.id);
    }
  }

  const tierOrder: Record<'org' | 'domain' | 'team', number> = {
    org: 0,
    domain: 1,
    team: 2,
  };

  return Array.from(map.values()).sort((a, b) => {
    const diff = tierOrder[a.tier] - tierOrder[b.tier];
    if (diff !== 0) return diff;
    return b.mountedByAgentIds.length - a.mountedByAgentIds.length;
  });
}

function getAgentPulseClass(status: StudioAgent['status']): string {
  switch (status) {
    case 'executing':
      return 'fa-pulse-dot executing';
    case 'active':
      return 'fa-pulse-dot online';
    case 'standby':
      return 'fa-pulse-dot standby';
    case 'offline':
      return 'fa-pulse-dot offline';
  }
}

function getHumanPulseClass(status: HumanCounterpart['status']): string {
  switch (status) {
    case 'online':
      return 'fa-pulse-dot online';
    case 'in-review':
      return 'fa-pulse-dot standby';
    case 'away':
      return 'fa-pulse-dot offline';
  }
}

function getInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'HC'
  );
}

/* ============================================================
   Shared Handle Style
   ============================================================ */

const HANDLE_BASE_STYLE: React.CSSProperties = {
  width: 9,
  height: 9,
  background: 'var(--fa-bg-surface)',
  border: '2px solid var(--fa-accent)',
};

const HUMAN_HANDLE_STYLE: React.CSSProperties = {
  width: 9,
  height: 9,
  background: 'var(--fa-bg-surface)',
  border: '2px solid var(--fa-human)',
};

const BRAIN_HANDLE_STYLE: React.CSSProperties = {
  width: 9,
  height: 9,
  background: 'var(--fa-bg-surface)',
  border: '2px solid var(--fa-cyan)',
};

/* ============================================================
   Custom ReactFlow Node 1: Orchestrator Hub
   ============================================================ */

const OrchestratorNode = React.memo(function OrchestratorNode({
  data,
}: NodeProps<OrchestratorFlowNode>) {
  const cardStyle: React.CSSProperties = {
    width: 344,
    background: 'var(--fa-bg-glass)',
    backdropFilter: 'blur(12px)',
    border: data.isSelected
      ? '1.5px solid var(--fa-accent)'
      : data.highlighted
        ? '1.5px solid var(--fa-cyan)'
        : '1px solid var(--fa-border-strong)',
    borderRadius: 16,
    boxShadow: data.isSelected
      ? 'var(--fa-shadow-glow)'
      : data.highlighted
        ? '0 0 0 2px var(--fa-cyan-soft), var(--fa-shadow-elevated)'
        : 'var(--fa-shadow-elevated)',
    overflow: 'hidden',
    opacity: data.dimmed ? 0.24 : 1,
    filter: data.dimmed ? 'saturate(0.35)' : 'none',
    transition: 'opacity 0.2s ease, filter 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease',
    cursor: 'pointer',
  };

  return (
    <div style={cardStyle}>
      <Handle id="top" type="target" position={Position.Top} style={HANDLE_BASE_STYLE} />
      <Handle id="left" type="target" position={Position.Left} style={HUMAN_HANDLE_STYLE} />
      <Handle id="right" type="source" position={Position.Right} style={HANDLE_BASE_STYLE} />
      <Handle id="bottom" type="source" position={Position.Bottom} style={HANDLE_BASE_STYLE} />

      {/* Indigo-cyan seam top bar */}
      <div style={{ height: 4, width: '100%', background: 'var(--fa-seam)' }} />

      <div style={{ padding: '14px 16px 14px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 11,
                background: 'var(--fa-seam)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                flexShrink: 0,
                boxShadow: '0 4px 16px rgba(110, 92, 255, 0.38)',
              }}
            >
              <Sparkles size={19} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: 'var(--fa-cyan)',
                  marginBottom: 2,
                }}
              >
                {data.organizationName}
              </div>
              <div
                style={{
                  fontSize: 14.5,
                  fontWeight: 800,
                  color: 'var(--fa-text-primary)',
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                FuzeAgent Orchestrator
              </div>
            </div>
          </div>

          <span className="fa-chip cyan" style={{ padding: '3px 8px', fontSize: 10 }}>
            <span className="fa-pulse-dot executing" />
            WS Bus Live
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 8,
            marginTop: 12,
            padding: '8px 10px',
            borderRadius: 10,
            background: 'var(--fa-bg-elevated)',
            border: '1px solid var(--fa-border)',
          }}
        >
          <div>
            <div style={{ fontSize: 10, color: 'var(--fa-text-muted)', fontWeight: 600 }}>
              AI Agents
            </div>
            <div
              className="fa-mono"
              style={{ fontSize: 13, fontWeight: 800, color: 'var(--fa-text-primary)' }}
            >
              {data.activeAgentsCount}/{data.totalAgentsCount}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 10, color: 'var(--fa-text-muted)', fontWeight: 600 }}>
              Human Leads
            </div>
            <div
              className="fa-mono"
              style={{ fontSize: 13, fontWeight: 800, color: 'var(--fa-human)' }}
            >
              {data.humansCount}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 10, color: 'var(--fa-text-muted)', fontWeight: 600 }}>
              Squads · Brains
            </div>
            <div
              className="fa-mono"
              style={{ fontSize: 13, fontWeight: 800, color: 'var(--fa-cyan)' }}
            >
              {data.squadsCount} · {data.brainsCount}
            </div>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 11,
            gap: 8,
          }}
        >
          <span
            className="fa-mono"
            style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}
          >
            wss://orchestrator/v3/bus
          </span>
          <button
            type="button"
            className="fa-btn fa-btn-primary fa-btn-sm nodrag nopan"
            onClick={(e) => {
              e.stopPropagation();
              data.onChatOrchestrator?.();
            }}
          >
            <MessageSquare size={12} />
            Chat Orchestrator
          </button>
        </div>
      </div>
    </div>
  );
});

/* ============================================================
   Custom ReactFlow Node 2: Human Counterpart
   ============================================================ */

const HumanNode = React.memo(function HumanNode({ data }: NodeProps<HumanFlowNode>) {
  const { human } = data;
  const isExecutive = human.role === 'executive';

  const cardStyle: React.CSSProperties = {
    width: 280,
    background: 'var(--fa-bg-glass)',
    backdropFilter: 'blur(10px)',
    border: data.isSelected
      ? '1.5px solid var(--fa-human)'
      : data.highlighted
        ? '1.5px solid var(--fa-cyan)'
        : '1.5px solid rgba(245, 158, 11, 0.52)',
    borderRadius: 14,
    boxShadow: data.isSelected
      ? '0 0 0 2px var(--fa-human-soft), var(--fa-shadow-elevated)'
      : data.highlighted
        ? '0 0 0 2px var(--fa-cyan-soft), var(--fa-shadow-elevated)'
        : 'var(--fa-shadow-card)',
    overflow: 'hidden',
    opacity: data.dimmed ? 0.24 : 1,
    filter: data.dimmed ? 'saturate(0.35)' : 'none',
    transition: 'opacity 0.2s ease, filter 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease',
    cursor: 'pointer',
  };

  return (
    <div style={cardStyle}>
      <Handle id="top" type="target" position={Position.Top} style={HUMAN_HANDLE_STYLE} />
      <Handle id="left" type="target" position={Position.Left} style={HUMAN_HANDLE_STYLE} />
      <Handle id="right" type="source" position={Position.Right} style={HUMAN_HANDLE_STYLE} />
      <Handle id="bottom" type="source" position={Position.Bottom} style={HUMAN_HANDLE_STYLE} />

      <div
        style={{
          height: 3,
          width: '100%',
          background: isExecutive
            ? 'linear-gradient(90deg, #f59e0b 0%, #fbbf24 60%, #f97316 100%)'
            : human.color,
        }}
      />

      <div style={{ padding: '11px 13px 12px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            marginBottom: 9,
          }}
        >
          <span
            className="fa-chip human"
            style={{ fontSize: 9.5, letterSpacing: '0.06em', padding: '2px 7px' }}
          >
            <UserCheck size={10} />
            HUMAN COUNTERPART
          </span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10.5,
              fontWeight: 600,
              color: 'var(--fa-text-secondary)',
              textTransform: 'capitalize',
            }}
          >
            <span className={getHumanPulseClass(human.status)} />
            {human.status}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: '50%',
              background: `linear-gradient(135deg, ${human.color}, #f59e0b)`,
              border: '2px solid rgba(245, 158, 11, 0.55)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#ffffff',
              fontWeight: 800,
              fontSize: 14,
              flexShrink: 0,
              boxShadow: '0 4px 12px rgba(245, 158, 11, 0.25)',
            }}
          >
            {human.initials}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontSize: 14,
                fontWeight: 700,
                color: 'var(--fa-text-primary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {human.name}
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: 'var(--fa-text-secondary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                marginTop: 1,
              }}
            >
              {human.title}
            </div>
          </div>
        </div>

        <div
          style={{
            marginTop: 10,
            padding: '7px 9px',
            borderRadius: 8,
            background: 'var(--fa-bg-elevated)',
            border: '1px solid var(--fa-border)',
            fontSize: 10.5,
            color: 'var(--fa-text-secondary)',
            lineHeight: 1.38,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
          }}
        >
          <ShieldCheck
            size={13}
            style={{ color: 'var(--fa-human)', flexShrink: 0, marginTop: 1 }}
          />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {human.approvalAuthority}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 9,
            gap: 6,
          }}
        >
          <span
            className="fa-chip"
            style={{ fontSize: 10, padding: '2px 8px', textTransform: 'uppercase' }}
          >
            {human.role}
          </span>
          <span className="fa-chip accent" style={{ fontSize: 10, padding: '2px 8px' }}>
            <Bot size={10} />
            {data.pairedAgentsCount} paired {data.pairedAgentsCount === 1 ? 'agent' : 'agents'}
          </span>
        </div>
      </div>
    </div>
  );
});

/* ============================================================
   Custom ReactFlow Node 3: Squad / Team Cluster
   ============================================================ */

const SquadNode = React.memo(function SquadNode({ data }: NodeProps<SquadFlowNode>) {
  const { squad } = data;

  const cardStyle: React.CSSProperties = {
    width: 274,
    background: 'var(--fa-bg-surface)',
    border: data.isSelected
      ? `1.5px solid ${squad.color}`
      : data.highlighted
        ? '1.5px solid var(--fa-cyan)'
        : '1px solid var(--fa-border-strong)',
    borderRadius: 13,
    boxShadow: data.isSelected
      ? `0 0 0 2px ${squad.color}33, var(--fa-shadow-elevated)`
      : data.highlighted
        ? '0 0 0 2px var(--fa-cyan-soft), var(--fa-shadow-elevated)'
        : 'var(--fa-shadow-card)',
    overflow: 'hidden',
    display: 'flex',
    opacity: data.dimmed ? 0.24 : 1,
    filter: data.dimmed ? 'saturate(0.35)' : 'none',
    transition: 'opacity 0.2s ease, filter 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease',
    cursor: 'pointer',
  };

  return (
    <div style={cardStyle}>
      <Handle id="top" type="target" position={Position.Top} style={HANDLE_BASE_STYLE} />
      <Handle id="left" type="target" position={Position.Left} style={HANDLE_BASE_STYLE} />
      <Handle id="right" type="source" position={Position.Right} style={HANDLE_BASE_STYLE} />
      <Handle id="bottom" type="source" position={Position.Bottom} style={HANDLE_BASE_STYLE} />

      {/* Colored left accent strip */}
      <div style={{ width: 5, flexShrink: 0, background: squad.color }} />

      <div style={{ padding: '11px 13px', flex: 1, minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            marginBottom: 6,
          }}
        >
          <span
            className="fa-chip"
            style={{
              fontSize: 9.5,
              padding: '2px 7px',
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: squad.color,
              borderColor: `${squad.color}55`,
              background: `${squad.color}18`,
            }}
          >
            {squad.domain}
          </span>
          <span
            className="fa-mono"
            style={{ fontSize: 10.5, color: 'var(--fa-text-muted)', fontWeight: 700 }}
          >
            {data.agentCount} AI · {data.humanCount} Human
          </span>
        </div>

        <div
          style={{
            fontSize: 13.5,
            fontWeight: 700,
            color: 'var(--fa-text-primary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {squad.name}
        </div>

        <div
          style={{
            marginTop: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span className="fa-chip cyan fa-mono" style={{ fontSize: 10, padding: '2px 7px' }}>
            <Brain size={10} />
            {squad.teamBrainId}
          </span>
        </div>
      </div>
    </div>
  );
});

/* ============================================================
   Custom ReactFlow Node 4: Autonomous AI Agent
   ============================================================ */

const AgentNode = React.memo(function AgentNode({ data }: NodeProps<AgentFlowNode>) {
  const { agent } = data;
  const avatarMarkup = useMemo(
    () => buildScaledAvatarSvg(agent.humanName, agent.paletteIndex, `${agent.id}_node`, 48),
    [agent.humanName, agent.paletteIndex, agent.id]
  );

  const cardStyle: React.CSSProperties = {
    width: 298,
    background: 'var(--fa-bg-glass)',
    backdropFilter: 'blur(10px)',
    border: data.isSelected
      ? `1.5px solid ${agent.colorTheme}`
      : data.highlighted
        ? '1.5px solid var(--fa-cyan)'
        : '1px solid var(--fa-border-strong)',
    borderRadius: 15,
    boxShadow: data.isSelected
      ? `0 0 0 2px ${agent.colorTheme}40, var(--fa-shadow-elevated)`
      : data.highlighted
        ? '0 0 0 2px var(--fa-cyan-soft), var(--fa-shadow-elevated)'
        : 'var(--fa-shadow-card)',
    overflow: 'hidden',
    opacity: data.dimmed ? 0.24 : 1,
    filter: data.dimmed ? 'saturate(0.35)' : 'none',
    transition: 'opacity 0.2s ease, filter 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease',
    cursor: 'pointer',
  };

  return (
    <div style={cardStyle}>
      <Handle id="top" type="target" position={Position.Top} style={HANDLE_BASE_STYLE} />
      <Handle id="left" type="target" position={Position.Left} style={HUMAN_HANDLE_STYLE} />
      <Handle id="right" type="source" position={Position.Right} style={BRAIN_HANDLE_STYLE} />
      <Handle id="bottom" type="source" position={Position.Bottom} style={BRAIN_HANDLE_STYLE} />

      <div
        style={{
          height: 3,
          width: '100%',
          background: `linear-gradient(90deg, ${agent.colorTheme} 0%, var(--fa-cyan) 100%)`,
        }}
      />

      <div style={{ padding: '12px 14px 12px' }}>
        {/* Header with SVG Avatar & Name */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: '50%',
              overflow: 'hidden',
              flexShrink: 0,
              border: `2px solid ${agent.colorTheme}88`,
              background: 'var(--fa-bg-elevated)',
              boxShadow: `0 4px 12px ${agent.colorTheme}28`,
            }}
            dangerouslySetInnerHTML={{ __html: avatarMarkup }}
          />

          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <div
                style={{
                  fontSize: 14.5,
                  fontWeight: 800,
                  color: 'var(--fa-text-primary)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {agent.humanName}
              </div>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 10,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  color:
                    agent.status === 'executing'
                      ? 'var(--fa-cyan)'
                      : agent.status === 'active'
                        ? 'var(--fa-success)'
                        : 'var(--fa-text-muted)',
                  flexShrink: 0,
                }}
              >
                <span className={getAgentPulseClass(agent.status)} />
                {agent.status}
              </span>
            </div>

            <div
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                marginTop: 2,
              }}
            >
              {agent.roleTitle}
            </div>
          </div>
        </div>

        {/* Technical container image pill */}
        <div
          style={{
            marginTop: 10,
            padding: '5px 8px',
            borderRadius: 7,
            background: 'var(--fa-bg-elevated)',
            border: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
          }}
        >
          <Cpu size={11} style={{ color: 'var(--fa-accent)', flexShrink: 0 }} />
          <span
            className="fa-mono"
            style={{
              fontSize: 10,
              color: 'var(--fa-text-secondary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={agent.imageTag}
          >
            {shortImageTag(agent.imageTag)}
          </span>
        </div>

        {/* Metadata chips: Mounted Brains + Paired Human */}
        <div
          style={{
            marginTop: 9,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span className="fa-chip cyan" style={{ fontSize: 10, padding: '2px 7px' }}>
            <Brain size={10} />
            {agent.mountedBrainIds.length} Brains
          </span>
          {data.pairedHumanName ? (
            <span className="fa-chip human" style={{ fontSize: 10, padding: '2px 7px' }}>
              <UserCheck size={10} />
              {data.pairedHumanName}
            </span>
          ) : null}
        </div>

        {/* Footer mini action buttons */}
        <div
          style={{
            marginTop: 11,
            paddingTop: 9,
            borderTop: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span
            className="fa-mono"
            style={{
              fontSize: 10,
              color: 'var(--fa-text-muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 120,
            }}
          >
            {agent.id}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="fa-btn fa-btn-accent fa-btn-sm nodrag nopan"
              style={{ padding: '4px 9px', fontSize: 11 }}
              onClick={(e) => {
                e.stopPropagation();
                data.onChatAgent?.(agent.id);
              }}
            >
              <MessageSquare size={11} />
              Chat
            </button>
            <button
              type="button"
              className="fa-btn fa-btn-sm nodrag nopan"
              style={{ padding: '4px 9px', fontSize: 11 }}
              onClick={(e) => {
                e.stopPropagation();
                data.onConfigureEnv?.(agent.id);
              }}
            >
              <Settings size={11} />
              Env
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

/* ============================================================
   Custom ReactFlow Node 5: 4-Tier Shared Brain
   ============================================================ */

const BrainNode = React.memo(function BrainNode({ data }: NodeProps<BrainFlowNode>) {
  const { brain } = data;

  const cardStyle: React.CSSProperties = {
    width: 244,
    background: 'var(--fa-bg-glass)',
    backdropFilter: 'blur(10px)',
    border: data.isSelected
      ? '1.5px solid var(--fa-cyan)'
      : data.highlighted
        ? '1.5px solid var(--fa-accent)'
        : '1px dashed rgba(41, 211, 230, 0.5)',
    borderRadius: 13,
    boxShadow: data.isSelected
      ? '0 0 0 2px var(--fa-cyan-soft), var(--fa-shadow-elevated)'
      : 'var(--fa-shadow-card)',
    padding: '11px 13px',
    opacity: data.dimmed ? 0.24 : 1,
    filter: data.dimmed ? 'saturate(0.35)' : 'none',
    transition: 'opacity 0.2s ease, filter 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease',
    cursor: 'pointer',
  };

  return (
    <div style={cardStyle}>
      <Handle id="top" type="target" position={Position.Top} style={BRAIN_HANDLE_STYLE} />
      <Handle id="left" type="target" position={Position.Left} style={BRAIN_HANDLE_STYLE} />
      <Handle id="right" type="source" position={Position.Right} style={BRAIN_HANDLE_STYLE} />
      <Handle id="bottom" type="source" position={Position.Bottom} style={BRAIN_HANDLE_STYLE} />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginBottom: 7,
        }}
      >
        <span
          className="fa-chip cyan"
          style={{ fontSize: 9, letterSpacing: '0.06em', padding: '2px 7px' }}
        >
          <Database size={9} />
          {brain.tierLabel}
        </span>
        <span
          className="fa-mono"
          style={{ fontSize: 10, color: 'var(--fa-text-muted)', fontWeight: 700 }}
        >
          {brain.mountedByAgentIds.length} mounts
        </span>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: 8,
            background: 'var(--fa-cyan-soft)',
            border: '1px solid rgba(41, 211, 230, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: brain.accentColor,
            flexShrink: 0,
          }}
        >
          <Brain size={15} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: 12.5,
              fontWeight: 700,
              color: 'var(--fa-text-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {brain.name}
          </div>
          <div
            className="fa-mono"
            style={{
              fontSize: 10,
              color: 'var(--fa-text-muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {brain.id}
          </div>
        </div>
      </div>
    </div>
  );
});

const NODE_TYPES: NodeTypes = {
  orchestratorNode: OrchestratorNode,
  humanNode: HumanNode,
  squadNode: SquadNode,
  agentNode: AgentNode,
  brainNode: BrainNode,
};

/* ============================================================
   Graph Layout Computation Engine (Zero-Overlap)
   ============================================================ */

interface BuildGraphParams {
  agents: StudioAgent[];
  humans: HumanCounterpart[];
  squads: StudioSquad[];
  sharedBrains: SharedBrainInfo[];
  organizationName: string;
  layoutMode: LayoutMode;
  showHumans: boolean;
  showBrains: boolean;
  liveStreams: boolean;
  searchQuery: string;
  selectedNodeId: string | null;
  onChatWithAgent?: (agentId: string) => void;
  onChatWithOrchestrator?: () => void;
  onConfigureAgentEnv?: (agentId: string) => void;
  onManageBrains?: (brainId?: string) => void;
}

function buildOrgGraph({
  agents,
  humans,
  squads,
  sharedBrains,
  organizationName,
  layoutMode,
  showHumans,
  showBrains,
  liveStreams,
  searchQuery,
  selectedNodeId,
  onChatWithAgent,
  onChatWithOrchestrator,
  onConfigureAgentEnv,
  onManageBrains,
}: BuildGraphParams): { nodes: OrgFlowNode[]; edges: Edge[]; matchCount: number } {
  const q = searchQuery.trim().toLowerCase();
  const hasQuery = q.length > 0;

  const humanById = new Map(humans.map((h) => [h.id, h]));
  const squadById = new Map(squads.map((s) => [s.id, s]));

  const matchesText = (fields: Array<string | undefined>): boolean => {
    if (!hasQuery) return false;
    return fields.some((val) => val && val.toLowerCase().includes(q));
  };

  const nodes: OrgFlowNode[] = [];
  const edges: Edge[] = [];
  const matchedNodeIds = new Set<string>();

  const activeAgentsCount = agents.filter(
    (a) => a.status === 'active' || a.status === 'executing'
  ).length;

  const orchMatches = matchesText([
    'FuzeAgent Orchestrator',
    organizationName,
    'orchestrator',
    'websocket',
    'ws bus',
  ]);
  if (orchMatches) matchedNodeIds.add('orchestrator');

  const getPairedHumanForAgent = (agent: StudioAgent): HumanCounterpart | undefined => {
    if (agent.humanCounterpartId && humanById.has(agent.humanCounterpartId)) {
      return humanById.get(agent.humanCounterpartId);
    }
    const pairedDirectly = humans.find(
      (h) => h.role !== 'executive' && h.pairedAgentIds.includes(agent.id)
    );
    if (pairedDirectly) return pairedDirectly;
    const squad = squadById.get(agent.squadId);
    if (squad && humanById.has(squad.leadHumanId)) {
      return humanById.get(squad.leadHumanId);
    }
    return undefined;
  };

  const countPairedAgents = (human: HumanCounterpart): number => {
    const ids = new Set<string>(human.pairedAgentIds);
    for (const a of agents) {
      if (a.humanCounterpartId === human.id) ids.add(a.id);
    }
    return ids.size;
  };

  const makeOrchestratorNode = (x: number, y: number): OrchestratorFlowNode => ({
    id: 'orchestrator',
    type: 'orchestratorNode',
    position: { x, y },
    data: {
      organizationName,
      activeAgentsCount,
      totalAgentsCount: agents.length,
      humansCount: humans.length,
      squadsCount: squads.length,
      brainsCount: sharedBrains.length,
      highlighted: orchMatches,
      dimmed: hasQuery && !orchMatches,
      isSelected: selectedNodeId === 'orchestrator',
      onChatOrchestrator: onChatWithOrchestrator,
    },
  });

  const makeHumanNode = (human: HumanCounterpart, x: number, y: number): HumanFlowNode => {
    const nodeId = `human:${human.id}`;
    const isMatch = matchesText([
      human.name,
      human.title,
      human.department,
      human.email,
      human.role,
      human.approvalAuthority,
      'human counterpart',
    ]);
    if (isMatch) matchedNodeIds.add(nodeId);
    const overseenSquadNames = human.overseesSquadIds
      .map((sid) => squadById.get(sid)?.name)
      .filter((n): n is string => Boolean(n));

    return {
      id: nodeId,
      type: 'humanNode',
      position: { x, y },
      data: {
        human,
        pairedAgentsCount: countPairedAgents(human),
        overseenSquadNames,
        highlighted: isMatch,
        dimmed: hasQuery && !isMatch,
        isSelected: selectedNodeId === nodeId,
      },
    };
  };

  const makeSquadNode = (squad: StudioSquad, x: number, y: number): SquadFlowNode => {
    const nodeId = `squad:${squad.id}`;
    const isMatch = matchesText([
      squad.name,
      squad.domain,
      squad.description,
      squad.teamBrainId,
      'squad',
    ]);
    if (isMatch) matchedNodeIds.add(nodeId);
    const squadAgents = agents.filter((a) => a.squadId === squad.id);
    const squadHumans = humans.filter(
      (h) => h.id === squad.leadHumanId || h.overseesSquadIds.includes(squad.id)
    );
    return {
      id: nodeId,
      type: 'squadNode',
      position: { x, y },
      data: {
        squad,
        agentCount: squadAgents.length,
        humanCount: squadHumans.length,
        leadName: humanById.get(squad.leadHumanId)?.name,
        highlighted: isMatch,
        dimmed: hasQuery && !isMatch,
        isSelected: selectedNodeId === nodeId,
      },
    };
  };

  const makeAgentNode = (agent: StudioAgent, x: number, y: number): AgentFlowNode => {
    const nodeId = `agent:${agent.id}`;
    const pairedHuman = getPairedHumanForAgent(agent);
    const isMatch = matchesText([
      agent.humanName,
      agent.roleTitle,
      agent.technicalRole,
      agent.id,
      agent.squadName,
      agent.functionalDomain,
      agent.currentTask,
      agent.imageTag,
      agent.model,
      pairedHuman?.name,
      ...agent.tools,
      ...agent.skills,
    ]);
    if (isMatch) matchedNodeIds.add(nodeId);
    return {
      id: nodeId,
      type: 'agentNode',
      position: { x, y },
      data: {
        agent,
        pairedHumanName: pairedHuman?.name,
        pairedHumanInitials: pairedHuman?.initials,
        highlighted: isMatch,
        dimmed: hasQuery && !isMatch,
        isSelected: selectedNodeId === nodeId,
        onChatAgent: onChatWithAgent,
        onConfigureEnv: onConfigureAgentEnv,
      },
    };
  };

  const makeBrainNode = (brain: SharedBrainInfo, x: number, y: number): BrainFlowNode => {
    const nodeId = `brain:${brain.id}`;
    const isMatch = matchesText([
      brain.name,
      brain.id,
      brain.tierLabel,
      brain.description,
      'brain',
      'memory',
    ]);
    if (isMatch) matchedNodeIds.add(nodeId);
    return {
      id: nodeId,
      type: 'brainNode',
      position: { x, y },
      data: {
        brain,
        highlighted: isMatch,
        dimmed: hasQuery && !isMatch,
        isSelected: selectedNodeId === nodeId,
        onOpenBrain: onManageBrains,
      },
    };
  };

  const executives = humans.filter((h) => h.role === 'executive');
  const nonExecHumans = humans.filter((h) => h.role !== 'executive');

  /* ------------------------------------------------------------
     MODE 1: ORG HIERARCHY (Top-Down Architectural Tree)
     ------------------------------------------------------------ */
  if (layoutMode === 'hierarchy') {
    const squadColumns = squads.map((squad) => {
      const colAgents = agents.filter((a) => a.squadId === squad.id);
      const colHumans = nonExecHumans.filter(
        (h) =>
          h.id === squad.leadHumanId ||
          h.overseesSquadIds.includes(squad.id) ||
          colAgents.some((a) => a.humanCounterpartId === h.id || h.pairedAgentIds.includes(a.id))
      );
      const uniqueHumans = Array.from(new Map(colHumans.map((h) => [h.id, h])).values());
      const humanSpan = showHumans ? uniqueHumans.length * 310 : 0;
      const agentSpan = Math.max(1, colAgents.length) * 332;
      const colWidth = Math.max(350, humanSpan, agentSpan);
      return { squad, colAgents, colHumans: uniqueHumans, colWidth };
    });

    // Any agents not in a known squad
    const orphanAgents = agents.filter((a) => !squadById.has(a.squadId));
    // Any non-exec humans not placed in any squad column
    const placedHumanIds = new Set<string>();
    for (const col of squadColumns) {
      for (const h of col.colHumans) placedHumanIds.add(h.id);
    }
    const orphanHumans = nonExecHumans.filter((h) => !placedHumanIds.has(h.id));

    const COL_GAP = 42;
    let totalWidth = squadColumns.reduce((sum, c) => sum + c.colWidth, 0);
    if (squadColumns.length > 1) {
      totalWidth += (squadColumns.length - 1) * COL_GAP;
    }
    if (orphanAgents.length > 0 || (showHumans && orphanHumans.length > 0)) {
      const extraWidth = Math.max(
        orphanAgents.length * 332,
        showHumans ? orphanHumans.length * 310 : 0,
        340
      );
      totalWidth += (squadColumns.length > 0 ? COL_GAP : 0) + extraWidth;
    }
    totalWidth = Math.max(totalWidth, 900);

    const centerX = totalWidth / 2;

    // Row 0: Orchestrator + Executive Humans
    const orchX = centerX - 172;
    const orchY = 24;
    nodes.push(makeOrchestratorNode(orchX, orchY));

    if (showHumans) {
      executives.forEach((exec, idx) => {
        const execX = orchX - 360 - idx * 315;
        const execY = 14;
        nodes.push(makeHumanNode(exec, execX, execY));
        edges.push({
          id: `e-exec-${exec.id}-orch`,
          source: `human:${exec.id}`,
          sourceHandle: 'right',
          target: 'orchestrator',
          targetHandle: 'left',
          type: 'smoothstep',
          animated: liveStreams,
          label: 'Executive Governance',
          style: {
            stroke: '#f59e0b',
            strokeWidth: 2,
            strokeDasharray: '6 4',
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 16, height: 16 },
        });
      });
    }

    // Row 1: Squads | Row 2: Squad Human Leads | Row 3: Agents
    const SQUAD_Y = 248;
    const HUMAN_Y = 438;
    const AGENT_Y = showHumans ? 682 : 446;

    let cursorX = 0;
    for (const col of squadColumns) {
      const colCenterX = cursorX + col.colWidth / 2;
      const squadX = colCenterX - 137;
      nodes.push(makeSquadNode(col.squad, squadX, SQUAD_Y));

      // Orchestrator -> Squad
      edges.push({
        id: `e-orch-squad-${col.squad.id}`,
        source: 'orchestrator',
        sourceHandle: 'bottom',
        target: `squad:${col.squad.id}`,
        targetHandle: 'top',
        type: 'smoothstep',
        animated: liveStreams,
        style: { stroke: col.squad.color, strokeWidth: 2 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: col.squad.color,
          width: 15,
          height: 15,
        },
      });

      // Squad Human Leads
      if (showHumans && col.colHumans.length > 0) {
        const humansTotalW = col.colHumans.length * 280 + (col.colHumans.length - 1) * 28;
        const hStartX = colCenterX - humansTotalW / 2;
        col.colHumans.forEach((h, hIdx) => {
          const hx = hStartX + hIdx * 308;
          nodes.push(makeHumanNode(h, hx, HUMAN_Y));
          edges.push({
            id: `e-squad-${col.squad.id}-human-${h.id}`,
            source: `squad:${col.squad.id}`,
            sourceHandle: 'bottom',
            target: `human:${h.id}`,
            targetHandle: 'top',
            type: 'smoothstep',
            animated: false,
            style: { stroke: '#f59e0b', strokeWidth: 1.6, strokeDasharray: '5 4' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 14, height: 14 },
          });
        });
      }

      // Squad Agents
      if (col.colAgents.length > 0) {
        const agentsTotalW = col.colAgents.length * 298 + (col.colAgents.length - 1) * 30;
        const aStartX = colCenterX - agentsTotalW / 2;
        col.colAgents.forEach((agent, aIdx) => {
          const ax = aStartX + aIdx * 328;
          nodes.push(makeAgentNode(agent, ax, AGENT_Y));

          const pairedHuman = showHumans ? getPairedHumanForAgent(agent) : undefined;
          const humanInColumn = pairedHuman && col.colHumans.some((h) => h.id === pairedHuman.id);

          if (showHumans && humanInColumn && pairedHuman) {
            edges.push({
              id: `e-pair-${pairedHuman.id}-${agent.id}`,
              source: `human:${pairedHuman.id}`,
              sourceHandle: 'bottom',
              target: `agent:${agent.id}`,
              targetHandle: 'top',
              type: 'smoothstep',
              animated: liveStreams,
              label: 'Human-AI Pair',
              style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: '#f59e0b',
                width: 15,
                height: 15,
              },
            });
          } else {
            edges.push({
              id: `e-squad-${col.squad.id}-agent-${agent.id}`,
              source: `squad:${col.squad.id}`,
              sourceHandle: 'bottom',
              target: `agent:${agent.id}`,
              targetHandle: 'top',
              type: 'smoothstep',
              animated: liveStreams,
              style: { stroke: agent.colorTheme, strokeWidth: 2 },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: agent.colorTheme,
                width: 15,
                height: 15,
              },
            });
          }
        });
      }

      cursorX += col.colWidth + COL_GAP;
    }

    // Orphan humans / agents if any
    if (showHumans && orphanHumans.length > 0) {
      orphanHumans.forEach((h, idx) => {
        nodes.push(makeHumanNode(h, cursorX + idx * 308, HUMAN_Y));
        edges.push({
          id: `e-orch-human-${h.id}`,
          source: 'orchestrator',
          sourceHandle: 'bottom',
          target: `human:${h.id}`,
          targetHandle: 'top',
          type: 'smoothstep',
          style: { stroke: '#f59e0b', strokeWidth: 1.6, strokeDasharray: '5 4' },
        });
      });
    }
    if (orphanAgents.length > 0) {
      orphanAgents.forEach((a, idx) => {
        nodes.push(makeAgentNode(a, cursorX + idx * 328, AGENT_Y));
        edges.push({
          id: `e-orch-agent-${a.id}`,
          source: 'orchestrator',
          sourceHandle: 'bottom',
          target: `agent:${a.id}`,
          targetHandle: 'top',
          type: 'smoothstep',
          animated: liveStreams,
          style: { stroke: a.colorTheme, strokeWidth: 2 },
        });
      });
    }

    // Row 4: Shared Brains Tier
    if (showBrains && sharedBrains.length > 0) {
      const BRAIN_Y = AGENT_Y + 300;
      const BRAIN_PITCH = 282;
      const brainsTotalW =
        sharedBrains.length * 244 + Math.max(0, sharedBrains.length - 1) * (BRAIN_PITCH - 244);
      const bStartX = centerX - brainsTotalW / 2;

      sharedBrains.forEach((brain, bIdx) => {
        const bx = bStartX + bIdx * BRAIN_PITCH;
        nodes.push(makeBrainNode(brain, bx, BRAIN_Y));

        for (const agentId of brain.mountedByAgentIds) {
          edges.push({
            id: `e-brain-${agentId}-${brain.id}`,
            source: `agent:${agentId}`,
            sourceHandle: 'bottom',
            target: `brain:${brain.id}`,
            targetHandle: 'top',
            type: 'bezier',
            animated: liveStreams && brain.tier === 'org',
            style: {
              stroke: '#29d3e6',
              strokeWidth: brain.tier === 'org' ? 1.8 : 1.5,
              strokeDasharray: '5 4',
              opacity: 0.78,
            },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#29d3e6', width: 13, height: 13 },
          });
        }
      });
    }
  } else if (layoutMode === 'pairs') {
    /* ------------------------------------------------------------
       MODE 2: HUMAN-AI PAIRS (2-Column Paired Pods)
       ------------------------------------------------------------ */
    // Build pairing pods: each non-executive human paired with their agents, plus any unpaired agents
    const assignedAgentIds = new Set<string>();
    const pods: Array<{ human?: HumanCounterpart; agents: StudioAgent[] }> = [];

    for (const h of nonExecHumans) {
      const podAgents = agents.filter(
        (a) =>
          !assignedAgentIds.has(a.id) &&
          (a.humanCounterpartId === h.id || h.pairedAgentIds.includes(a.id))
      );
      podAgents.forEach((a) => assignedAgentIds.add(a.id));
      pods.push({ human: h, agents: podAgents });
    }

    const remainingAgents = agents.filter((a) => !assignedAgentIds.has(a.id));
    for (const a of remainingAgents) {
      pods.push({ human: undefined, agents: [a] });
    }

    const COLS = Math.min(2, Math.max(1, pods.length));
    const POD_W = showHumans ? 672 : 340;
    const POD_GAP_X = 96;
    const totalW = COLS * POD_W + (COLS - 1) * POD_GAP_X;
    const centerX = totalW / 2;

    // Orchestrator & Executives at top
    const orchX = centerX - 172;
    nodes.push(makeOrchestratorNode(orchX, 20));

    if (showHumans) {
      executives.forEach((exec, idx) => {
        const execX = orchX - 360 - idx * 315;
        nodes.push(makeHumanNode(exec, execX, 10));
        edges.push({
          id: `e-exec-${exec.id}-orch`,
          source: `human:${exec.id}`,
          sourceHandle: 'right',
          target: 'orchestrator',
          targetHandle: 'left',
          type: 'smoothstep',
          animated: liveStreams,
          label: 'Executive Oversight',
          style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 15, height: 15 },
        });
      });
    }

    // Track row Y heights dynamically so multi-agent pods never overlap next row
    const rowCount = Math.ceil(pods.length / COLS);
    let currentY = 254;
    let bottomMostY = currentY;

    for (let r = 0; r < rowCount; r++) {
      let rowMaxHeight = 230;

      for (let c = 0; c < COLS; c++) {
        const podIdx = r * COLS + c;
        if (podIdx >= pods.length) continue;
        const pod = pods[podIdx];
        const podX = c * (POD_W + POD_GAP_X);
        const agentCount = Math.max(1, pod.agents.length);
        const podHeight = Math.max(225, agentCount * 240);
        rowMaxHeight = Math.max(rowMaxHeight, podHeight);

        if (showHumans && pod.human) {
          const humanY = currentY + Math.max(0, (podHeight - 180) / 2 - 12);
          nodes.push(makeHumanNode(pod.human, podX, humanY));
          edges.push({
            id: `e-orch-pair-h-${pod.human.id}`,
            source: 'orchestrator',
            sourceHandle: 'bottom',
            target: `human:${pod.human.id}`,
            targetHandle: 'top',
            type: 'smoothstep',
            style: { stroke: 'var(--fa-border-strong)', strokeWidth: 1.5 },
          });
        }

        const agentX = showHumans ? podX + 372 : podX + 20;
        pod.agents.forEach((agent, aIdx) => {
          const ay = currentY + aIdx * 238;
          nodes.push(makeAgentNode(agent, agentX, ay));

          if (showHumans && pod.human) {
            edges.push({
              id: `e-pair-h-${pod.human.id}-a-${agent.id}`,
              source: `human:${pod.human.id}`,
              sourceHandle: 'right',
              target: `agent:${agent.id}`,
              targetHandle: 'left',
              type: 'smoothstep',
              animated: liveStreams,
              label: 'Paired',
              style: { stroke: '#f59e0b', strokeWidth: 2.2, strokeDasharray: '6 4' },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: '#f59e0b',
                width: 15,
                height: 15,
              },
            });
          } else {
            edges.push({
              id: `e-orch-a-${agent.id}`,
              source: 'orchestrator',
              sourceHandle: 'bottom',
              target: `agent:${agent.id}`,
              targetHandle: 'top',
              type: 'smoothstep',
              animated: liveStreams,
              style: { stroke: agent.colorTheme, strokeWidth: 2 },
              markerEnd: {
                type: MarkerType.ArrowClosed,
                color: agent.colorTheme,
                width: 15,
                height: 15,
              },
            });
          }
        });
      }

      currentY += rowMaxHeight + 56;
      bottomMostY = currentY;
    }

    if (showBrains && sharedBrains.length > 0) {
      const BRAIN_Y = bottomMostY + 40;
      const BRAIN_PITCH = 280;
      const brainsTotalW =
        sharedBrains.length * 244 + Math.max(0, sharedBrains.length - 1) * (BRAIN_PITCH - 244);
      const bStartX = centerX - brainsTotalW / 2;

      sharedBrains.forEach((brain, bIdx) => {
        nodes.push(makeBrainNode(brain, bStartX + bIdx * BRAIN_PITCH, BRAIN_Y));
        for (const agentId of brain.mountedByAgentIds) {
          edges.push({
            id: `e-pair-brain-${agentId}-${brain.id}`,
            source: `agent:${agentId}`,
            sourceHandle: 'bottom',
            target: `brain:${brain.id}`,
            targetHandle: 'top',
            type: 'bezier',
            animated: liveStreams && brain.tier === 'org',
            style: {
              stroke: '#29d3e6',
              strokeWidth: 1.5,
              strokeDasharray: '5 4',
              opacity: 0.72,
            },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#29d3e6', width: 13, height: 13 },
          });
        }
      });
    }
  } else {
    /* ------------------------------------------------------------
       MODE 3: SQUAD MATRIX (Left-to-Right Horizontal Swimlanes)
       ------------------------------------------------------------ */
    const LANE_HEIGHT = 258;
    const SQUAD_X = 464;
    const HUMAN_X = 816;
    const AGENT_START_X = showHumans ? 1172 : 816;
    const AGENT_STEP_X = 342;

    const laneCount = Math.max(1, squads.length);
    const totalMatrixH = laneCount * LANE_HEIGHT;

    // Left Anchor: Orchestrator + Executives
    const orchY = Math.max(24, totalMatrixH / 2 - 140);
    nodes.push(makeOrchestratorNode(32, orchY));

    if (showHumans) {
      executives.forEach((exec, idx) => {
        const execY = orchY + 216 + idx * 204;
        nodes.push(makeHumanNode(exec, 64, execY));
        edges.push({
          id: `e-mat-exec-${exec.id}`,
          source: `human:${exec.id}`,
          sourceHandle: 'top',
          target: 'orchestrator',
          targetHandle: 'bottom',
          type: 'smoothstep',
          animated: liveStreams,
          label: 'Governance',
          style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 15, height: 15 },
        });
      });
    }

    let maxAgentRightX = AGENT_START_X + 298;
    const placedHumanIds = new Set<string>();

    squads.forEach((squad, laneIdx) => {
      const laneY = 24 + laneIdx * LANE_HEIGHT;
      const squadAgents = agents.filter((a) => a.squadId === squad.id);
      const laneHumans = nonExecHumans.filter(
        (h) =>
          !placedHumanIds.has(h.id) &&
          (h.id === squad.leadHumanId || h.overseesSquadIds.includes(squad.id))
      );
      laneHumans.forEach((h) => placedHumanIds.add(h.id));

      nodes.push(makeSquadNode(squad, SQUAD_X, laneY + 46));
      edges.push({
        id: `e-mat-orch-sq-${squad.id}`,
        source: 'orchestrator',
        sourceHandle: 'right',
        target: `squad:${squad.id}`,
        targetHandle: 'left',
        type: 'smoothstep',
        animated: liveStreams,
        style: { stroke: squad.color, strokeWidth: 2 },
        markerEnd: { type: MarkerType.ArrowClosed, color: squad.color, width: 15, height: 15 },
      });

      const primaryHuman = laneHumans[0];
      if (showHumans && laneHumans.length > 0) {
        laneHumans.forEach((h, hIdx) => {
          nodes.push(makeHumanNode(h, HUMAN_X, laneY + 18 + hIdx * 190));
          edges.push({
            id: `e-mat-sq-h-${squad.id}-${h.id}`,
            source: `squad:${squad.id}`,
            sourceHandle: 'right',
            target: `human:${h.id}`,
            targetHandle: 'left',
            type: 'smoothstep',
            style: { stroke: '#f59e0b', strokeWidth: 1.8, strokeDasharray: '5 4' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 14, height: 14 },
          });
        });
      }

      squadAgents.forEach((agent, aIdx) => {
        const ax = AGENT_START_X + aIdx * AGENT_STEP_X;
        maxAgentRightX = Math.max(maxAgentRightX, ax + 298);
        nodes.push(makeAgentNode(agent, ax, laneY));

        if (showHumans && primaryHuman) {
          edges.push({
            id: `e-mat-h-a-${primaryHuman.id}-${agent.id}`,
            source: `human:${primaryHuman.id}`,
            sourceHandle: 'right',
            target: `agent:${agent.id}`,
            targetHandle: 'left',
            type: 'smoothstep',
            animated: liveStreams,
            style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '6 4' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b', width: 15, height: 15 },
          });
        } else {
          edges.push({
            id: `e-mat-sq-a-${squad.id}-${agent.id}`,
            source: `squad:${squad.id}`,
            sourceHandle: 'right',
            target: `agent:${agent.id}`,
            targetHandle: 'left',
            type: 'smoothstep',
            animated: liveStreams,
            style: { stroke: agent.colorTheme, strokeWidth: 2 },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              color: agent.colorTheme,
              width: 15,
              height: 15,
            },
          });
        }
      });
    });

    // Right Column: Shared Brains stacked vertically
    if (showBrains && sharedBrains.length > 0) {
      const BRAIN_X = maxAgentRightX + 140;
      const BRAIN_STEP_Y = 148;
      sharedBrains.forEach((brain, bIdx) => {
        nodes.push(makeBrainNode(brain, BRAIN_X, 24 + bIdx * BRAIN_STEP_Y));
        for (const agentId of brain.mountedByAgentIds) {
          edges.push({
            id: `e-mat-brain-${agentId}-${brain.id}`,
            source: `agent:${agentId}`,
            sourceHandle: 'right',
            target: `brain:${brain.id}`,
            targetHandle: 'left',
            type: 'bezier',
            animated: liveStreams && brain.tier === 'org',
            style: {
              stroke: '#29d3e6',
              strokeWidth: 1.5,
              strokeDasharray: '5 4',
              opacity: 0.72,
            },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#29d3e6', width: 13, height: 13 },
          });
        }
      });
    }
  }

  // Apply unified search dimming & label theme styling to all edges
  const styledEdges: Edge[] = edges.map((edge) => {
    const isEdgeRelevant =
      !hasQuery || matchedNodeIds.has(edge.source) || matchedNodeIds.has(edge.target);
    return {
      ...edge,
      style: {
        ...edge.style,
        opacity: isEdgeRelevant ? (edge.style?.opacity ?? 0.92) : 0.14,
      },
      labelStyle: {
        fill: 'var(--fa-text-secondary)',
        fontSize: 10,
        fontWeight: 700,
        fontFamily: 'var(--font-mono, monospace)',
        opacity: isEdgeRelevant ? 1 : 0.18,
      },
      labelBgStyle: {
        fill: 'var(--fa-bg-surface)',
        fillOpacity: 0.92,
        stroke: 'var(--fa-border)',
        strokeWidth: 1,
        opacity: isEdgeRelevant ? 1 : 0.18,
      },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 6,
    };
  });

  return { nodes, edges: styledEdges, matchCount: matchedNodeIds.size };
}

/* ============================================================
   Add Human Counterpart Modal
   ============================================================ */

interface AddHumanModalProps {
  squads: StudioSquad[];
  agents: StudioAgent[];
  onClose: () => void;
  onCreate: (human: HumanCounterpart) => void;
}

function AddHumanModal({ squads, agents, onClose, onCreate }: AddHumanModalProps) {
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<HumanCounterpart['role']>('lead');
  const [approvalAuthority, setApprovalAuthority] = useState(
    'PR Reviews, Architecture Sign-off, Escalations'
  );
  const [selectedSquadId, setSelectedSquadId] = useState<string>(squads[0]?.id ?? '');
  const [pairedAgentIds, setPairedAgentIds] = useState<string[]>(
    agents[0] ? [agents[0].id] : []
  );
  const [color, setColor] = useState<string>(HUMAN_COLOR_SWATCHES[0]);

  const toggleAgent = (agentId: string) => {
    setPairedAgentIds((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;

    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const resolvedEmail =
      email.trim() || `${slug.replace(/-/g, '.')}@fuzeone.io`;
    const squadObj = squads.find((s) => s.id === selectedSquadId);

    const newHuman: HumanCounterpart = {
      id: `human-${slug || 'member'}-${Date.now().toString(36).slice(-4)}`,
      name: cleanName,
      title: title.trim() || 'Engineering Counterpart',
      department: department.trim() || squadObj?.name || 'Engineering',
      email: resolvedEmail,
      initials: getInitials(cleanName),
      color,
      role,
      overseesSquadIds:
        role === 'executive'
          ? squads.map((s) => s.id)
          : selectedSquadId
            ? [selectedSquadId]
            : [],
      pairedAgentIds,
      approvalAuthority: approvalAuthority.trim() || 'Task Approvals & PR Reviews',
      status: 'online',
    };

    onCreate(newHuman);
  };

  return (
    <div
      className="fa-cmd-backdrop"
      style={{ alignItems: 'center', paddingTop: 0, padding: 20 }}
      onClick={onClose}
    >
      <div
        className="fa-cmd-dialog"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ height: 3, width: '100%', background: 'var(--fa-seam)' }} />

        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--fa-human-soft)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: 'var(--fa-human)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <UserPlus size={17} />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                Add Human Counterpart
              </div>
              <div style={{ fontSize: 12, color: 'var(--fa-text-muted)' }}>
                Pair a human reviewer, squad lead, or executive directly onto the live org graph
              </div>
            </div>
          </div>

          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Full Name *
              </label>
              <input
                className="fa-input"
                placeholder="e.g. Rachel Kim"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Role Title
              </label>
              <input
                className="fa-input"
                placeholder="e.g. Staff Security Engineer"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Governance Role
              </label>
              <select
                className="fa-select"
                value={role}
                onChange={(e) => setRole(e.target.value as HumanCounterpart['role'])}
              >
                <option value="lead">Squad Lead</option>
                <option value="reviewer">Reviewer / Approver</option>
                <option value="owner">Domain Owner</option>
                <option value="executive">Executive</option>
              </select>
            </div>

            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Assigned Squad
              </label>
              <select
                className="fa-select"
                value={selectedSquadId}
                onChange={(e) => setSelectedSquadId(e.target.value)}
                disabled={role === 'executive'}
              >
                <option value="">Independent / Unassigned</option>
                {squads.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Department
              </label>
              <input
                className="fa-input"
                placeholder="e.g. Security & Trust"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              />
            </div>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--fa-text-secondary)',
                  marginBottom: 5,
                }}
              >
                Email
              </label>
              <input
                className="fa-input"
                placeholder="auto-generated if blank"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label
              style={{
                display: 'block',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                marginBottom: 5,
              }}
            >
              Approval Authority
            </label>
            <input
              className="fa-input"
              value={approvalAuthority}
              onChange={(e) => setApprovalAuthority(e.target.value)}
            />
          </div>

          <div>
            <label
              style={{
                display: 'block',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--fa-text-secondary)',
                marginBottom: 6,
              }}
            >
              Pair with AI Agents ({pairedAgentIds.length} selected)
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
              {agents.map((agent) => {
                const isPicked = pairedAgentIds.includes(agent.id);
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => toggleAgent(agent.id)}
                    className={isPicked ? 'fa-chip human' : 'fa-chip'}
                    style={{ cursor: 'pointer', padding: '4px 10px' }}
                  >
                    <Bot size={11} />
                    {agent.humanName} ({agent.id})
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                Badge Color:
              </span>
              {HUMAN_COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => setColor(swatch)}
                  aria-label={`Select color ${swatch}`}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: swatch,
                    border:
                      color === swatch
                        ? '2px solid var(--fa-text-primary)'
                        : '2px solid transparent',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button type="button" className="fa-btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="fa-btn fa-btn-primary"
                disabled={!name.trim()}
              >
                <UserPlus size={14} />
                Add to Org Chart
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ============================================================
   Slide-Over Inspector Drawer
   ============================================================ */

interface InspectorDrawerProps {
  selection: InspectorSelection;
  agents: StudioAgent[];
  humans: HumanCounterpart[];
  squads: StudioSquad[];
  sharedBrains: SharedBrainInfo[];
  organizationName: string;
  onSelect: (sel: InspectorSelection) => void;
  onClose: () => void;
  onChatWithAgent?: (agentId: string) => void;
  onChatWithOrchestrator?: () => void;
  onConfigureAgentEnv?: (agentId: string) => void;
  onManageBrains?: (brainId?: string) => void;
  onAssignTask?: (agentId: string) => void;
  onCreateAgent?: () => void;
}

function InspectorDrawer({
  selection,
  agents,
  humans,
  squads,
  sharedBrains,
  organizationName,
  onSelect,
  onClose,
  onChatWithAgent,
  onChatWithOrchestrator,
  onConfigureAgentEnv,
  onManageBrains,
  onAssignTask,
  onCreateAgent,
}: InspectorDrawerProps) {
  useEffect(() => {
    if (!selection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, onClose]);

  if (!selection) return null;

  const sectionLabelStyle: React.CSSProperties = {
    fontSize: 10.5,
    fontWeight: 700,
    letterSpacing: '0.07em',
    textTransform: 'uppercase',
    color: 'var(--fa-text-muted)',
    marginBottom: 8,
  };

  const infoBoxStyle: React.CSSProperties = {
    padding: 12,
    borderRadius: 11,
    background: 'var(--fa-bg-surface)',
    border: '1px solid var(--fa-border)',
  };

  let headerTitle = '';
  let headerSubtitle = '';
  let headerBadge = '';
  let headerAccent = 'var(--fa-seam)';
  let bodyContent: React.ReactNode = null;
  let footerActions: React.ReactNode = null;

  if (selection.kind === 'orchestrator') {
    const activeCount = agents.filter(
      (a) => a.status === 'active' || a.status === 'executing'
    ).length;
    const executives = humans.filter((h) => h.role === 'executive');

    headerTitle = 'FuzeAgent Orchestrator';
    headerSubtitle = `${organizationName} · Central Event & Task Router`;
    headerBadge = 'ORCHESTRATOR HUB';

    bodyContent = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gap: 10,
          }}
        >
          <div style={infoBoxStyle}>
            <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>Active Agents</div>
            <div
              className="fa-mono"
              style={{ fontSize: 20, fontWeight: 800, color: 'var(--fa-text-primary)', marginTop: 2 }}
            >
              {activeCount} / {agents.length}
            </div>
          </div>
          <div style={infoBoxStyle}>
            <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>Human Counterparts</div>
            <div
              className="fa-mono"
              style={{ fontSize: 20, fontWeight: 800, color: 'var(--fa-human)', marginTop: 2 }}
            >
              {humans.length}
            </div>
          </div>
          <div style={infoBoxStyle}>
            <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>Active Squads</div>
            <div
              className="fa-mono"
              style={{ fontSize: 20, fontWeight: 800, color: 'var(--fa-accent)', marginTop: 2 }}
            >
              {squads.length}
            </div>
          </div>
          <div style={infoBoxStyle}>
            <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>Shared Brains</div>
            <div
              className="fa-mono"
              style={{ fontSize: 20, fontWeight: 800, color: 'var(--fa-cyan)', marginTop: 2 }}
            >
              {sharedBrains.length}
            </div>
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Live Runtime Bus</div>
          <div style={{ ...infoBoxStyle, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fa-text-primary)' }}>
                WebSocket Telemetry Stream
              </span>
              <span className="fa-chip success">
                <span className="fa-pulse-dot online" />
                Connected
              </span>
            </div>
            <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-secondary)' }}>
              Endpoint: wss://orchestrator.fuzeagent.svc/v3/stream
            </div>
            <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', lineHeight: 1.5 }}>
              Routes multi-agent DAG subtasks, enforces human approval gates, distills 4-tier
              pgvector + Neo4j GraphRAG context, and supervises rootless Kubernetes sandboxes.
            </div>
          </div>
        </div>

        {executives.length > 0 ? (
          <div>
            <div style={sectionLabelStyle}>Executive Governance</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {executives.map((exec) => (
                <button
                  key={exec.id}
                  type="button"
                  onClick={() => onSelect({ kind: 'human', id: exec.id })}
                  style={{
                    ...infoBoxStyle,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 11,
                    width: '100%',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: '50%',
                      background: exec.color,
                      color: '#fff',
                      fontWeight: 800,
                      fontSize: 12.5,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {exec.initials}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      {exec.name}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--fa-text-secondary)' }}>
                      {exec.title} · {exec.approvalAuthority}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div>
          <div style={sectionLabelStyle}>Managed Squads ({squads.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {squads.map((sq) => (
              <button
                key={sq.id}
                type="button"
                onClick={() => onSelect({ kind: 'squad', id: sq.id })}
                style={{
                  ...infoBoxStyle,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  textAlign: 'left',
                  cursor: 'pointer',
                  borderLeft: `3px solid ${sq.color}`,
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    {sq.name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                    {sq.description}
                  </div>
                </div>
                <span className="fa-chip" style={{ textTransform: 'uppercase', fontSize: 10 }}>
                  {sq.domain}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );

    footerActions = (
      <>
        <button
          type="button"
          className="fa-btn fa-btn-primary"
          style={{ flex: 1 }}
          onClick={() => onChatWithOrchestrator?.()}
        >
          <MessageSquare size={14} />
          Open Orchestrator Chat
        </button>
        <button
          type="button"
          className="fa-btn"
          onClick={() => onManageBrains?.()}
        >
          <Brain size={14} />
          Open Brains Manager
        </button>
        {onCreateAgent ? (
          <button type="button" className="fa-btn" onClick={() => onCreateAgent()}>
            <Plus size={14} />
            New Agent
          </button>
        ) : null}
      </>
    );
  } else if (selection.kind === 'human') {
    const human = humans.find((h) => h.id === selection.id);
    if (!human) return null;

    const overseenSquads = squads.filter(
      (s) => human.overseesSquadIds.includes(s.id) || s.leadHumanId === human.id
    );
    const pairedAgents = agents.filter(
      (a) => human.pairedAgentIds.includes(a.id) || a.humanCounterpartId === human.id
    );

    headerTitle = human.name;
    headerSubtitle = `${human.title} · ${human.department}`;
    headerBadge = `HUMAN COUNTERPART · ${human.role.toUpperCase()}`;
    headerAccent = `linear-gradient(90deg, ${human.color}, #f59e0b)`;

    bodyContent = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ ...infoBoxStyle, display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 54,
              height: 54,
              borderRadius: '50%',
              background: `linear-gradient(135deg, ${human.color}, #f59e0b)`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#ffffff',
              fontWeight: 800,
              fontSize: 18,
              flexShrink: 0,
            }}
          >
            {human.initials}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <span className={getHumanPulseClass(human.status)} />
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  textTransform: 'capitalize',
                  color: 'var(--fa-text-primary)',
                }}
              >
                {human.status}
              </span>
              <span className="fa-chip human" style={{ fontSize: 10 }}>
                {human.role.toUpperCase()}
              </span>
            </div>
            <div className="fa-mono" style={{ fontSize: 11.5, color: 'var(--fa-text-secondary)' }}>
              {human.email}
            </div>
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Approval Authority & Escalation Scope</div>
          <div
            style={{
              ...infoBoxStyle,
              borderColor: 'rgba(245, 158, 11, 0.35)',
              background: 'var(--fa-human-soft)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
            }}
          >
            <ShieldCheck size={18} style={{ color: 'var(--fa-human)', flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: 12.5, color: 'var(--fa-text-primary)', lineHeight: 1.5 }}>
              {human.approvalAuthority}
            </div>
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Paired AI Agents ({pairedAgents.length})</div>
          {pairedAgents.length === 0 ? (
            <div style={{ ...infoBoxStyle, fontSize: 12, color: 'var(--fa-text-muted)' }}>
              No AI agents directly paired yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {pairedAgents.map((agent) => (
                <div
                  key={agent.id}
                  style={{
                    ...infoBoxStyle,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'agent', id: agent.id })}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      cursor: 'pointer',
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      {agent.humanName}{' '}
                      <span style={{ fontWeight: 500, color: 'var(--fa-text-secondary)' }}>
                        — {agent.roleTitle}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--fa-text-muted)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {agent.currentTask}
                    </div>
                  </button>
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent fa-btn-sm"
                    onClick={() => onChatWithAgent?.(agent.id)}
                  >
                    <MessageSquare size={11} />
                    Chat
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div style={sectionLabelStyle}>Overseen Squads ({overseenSquads.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {overseenSquads.map((sq) => (
              <button
                key={sq.id}
                type="button"
                onClick={() => onSelect({ kind: 'squad', id: sq.id })}
                style={{
                  ...infoBoxStyle,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  textAlign: 'left',
                  cursor: 'pointer',
                  borderLeft: `3px solid ${sq.color}`,
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    {sq.name}
                  </div>
                  <div className="fa-mono" style={{ fontSize: 10.5, color: 'var(--fa-cyan)' }}>
                    {sq.teamBrainId}
                  </div>
                </div>
                <span className="fa-chip" style={{ textTransform: 'uppercase', fontSize: 10 }}>
                  {sq.domain}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );

    footerActions = (
      <>
        {pairedAgents[0] ? (
          <button
            type="button"
            className="fa-btn fa-btn-primary"
            style={{ flex: 1 }}
            onClick={() => onChatWithAgent?.(pairedAgents[0].id)}
          >
            <MessageSquare size={14} />
            Chat with {pairedAgents[0].humanName}
          </button>
        ) : null}
        <button
          type="button"
          className="fa-btn"
          style={{ flex: pairedAgents[0] ? undefined : 1 }}
          onClick={() => onChatWithOrchestrator?.()}
        >
          <Sparkles size={14} />
          Orchestrator Chat
        </button>
      </>
    );
  } else if (selection.kind === 'squad') {
    const squad = squads.find((s) => s.id === selection.id);
    if (!squad) return null;

    const leadHuman = humans.find((h) => h.id === squad.leadHumanId);
    const squadAgents = agents.filter((a) => a.squadId === squad.id);
    const teamBrain = sharedBrains.find((b) => b.id === squad.teamBrainId);

    headerTitle = squad.name;
    headerSubtitle = squad.description;
    headerBadge = `SQUAD · ${squad.domain.toUpperCase()}`;
    headerAccent = squad.color;

    bodyContent = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {leadHuman ? (
          <div>
            <div style={sectionLabelStyle}>Squad Human Lead</div>
            <button
              type="button"
              onClick={() => onSelect({ kind: 'human', id: leadHuman.id })}
              style={{
                ...infoBoxStyle,
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                width: '100%',
                textAlign: 'left',
                cursor: 'pointer',
                borderColor: 'rgba(245, 158, 11, 0.35)',
              }}
            >
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  background: leadHuman.color,
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: 13,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {leadHuman.initials}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                  {leadHuman.name}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fa-text-secondary)' }}>
                  {leadHuman.title} · {leadHuman.approvalAuthority}
                </div>
              </div>
            </button>
          </div>
        ) : null}

        <div>
          <div style={sectionLabelStyle}>Linked Team Brain</div>
          <div
            style={{
              ...infoBoxStyle,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              borderColor: 'rgba(41, 211, 230, 0.35)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                {teamBrain?.name ?? formatBrainLabel(squad.teamBrainId)}
              </div>
              <div className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-cyan)' }}>
                {squad.teamBrainId}
              </div>
            </div>
            <button
              type="button"
              className="fa-btn fa-btn-sm"
              onClick={() => onManageBrains?.(squad.teamBrainId)}
            >
              <Brain size={12} />
              Inspect Brain
            </button>
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Assigned AI Agents ({squadAgents.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {squadAgents.map((agent) => (
              <div key={agent.id} style={infoBoxStyle}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'agent', id: agent.id })}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                      {agent.humanName}{' '}
                      <span style={{ fontWeight: 500, color: 'var(--fa-text-secondary)' }}>
                        · {agent.roleTitle}
                      </span>
                    </div>
                  </button>
                  <span className="fa-chip" style={{ fontSize: 10, textTransform: 'uppercase' }}>
                    <span className={getAgentPulseClass(agent.status)} />
                    {agent.status}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fa-text-secondary)', marginTop: 5 }}>
                  {agent.currentTask}
                </div>
                <div style={{ display: 'flex', gap: 7, marginTop: 10 }}>
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent fa-btn-sm"
                    onClick={() => onChatWithAgent?.(agent.id)}
                  >
                    <MessageSquare size={11} />
                    Open Chat
                  </button>
                  <button
                    type="button"
                    className="fa-btn fa-btn-sm"
                    onClick={() => onConfigureAgentEnv?.(agent.id)}
                  >
                    <Settings size={11} />
                    Configure Env
                  </button>
                  <button
                    type="button"
                    className="fa-btn fa-btn-sm"
                    onClick={() => onAssignTask?.(agent.id)}
                  >
                    <ClipboardList size={11} />
                    Assign Task
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );

    footerActions = (
      <>
        <button
          type="button"
          className="fa-btn fa-btn-primary"
          style={{ flex: 1 }}
          onClick={() => onManageBrains?.(squad.teamBrainId)}
        >
          <Brain size={14} />
          Open Brains Manager
        </button>
        {onCreateAgent ? (
          <button type="button" className="fa-btn" onClick={() => onCreateAgent()}>
            <Plus size={14} />
            New Agent
          </button>
        ) : null}
      </>
    );
  } else if (selection.kind === 'agent') {
    const agent = agents.find((a) => a.id === selection.id);
    if (!agent) return null;

    const pairedHuman = humans.find((h) => h.id === agent.humanCounterpartId);
    const squad = squads.find((s) => s.id === agent.squadId);
    const drawerAvatar = buildScaledAvatarSvg(
      agent.humanName,
      agent.paletteIndex,
      `${agent.id}_drawer`,
      58
    );

    headerTitle = `${agent.humanName} — ${agent.roleTitle}`;
    headerSubtitle = agent.technicalRole;
    headerBadge = `AI AGENT · ${agent.status.toUpperCase()}`;
    headerAccent = `linear-gradient(90deg, ${agent.colorTheme}, var(--fa-cyan))`;

    bodyContent = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {/* Identity & Current Task */}
        <div style={{ ...infoBoxStyle, display: 'flex', alignItems: 'flex-start', gap: 13 }}>
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: '50%',
              overflow: 'hidden',
              flexShrink: 0,
              border: `2px solid ${agent.colorTheme}`,
            }}
            dangerouslySetInnerHTML={{ __html: drawerAvatar }}
          />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 12.5, color: 'var(--fa-text-secondary)', lineHeight: 1.48 }}>
              {agent.bio}
            </div>
            <div
              style={{
                marginTop: 9,
                padding: '7px 10px',
                borderRadius: 8,
                background: 'var(--fa-bg-elevated)',
                border: '1px solid var(--fa-border)',
                fontSize: 11.5,
                color: 'var(--fa-text-primary)',
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <Activity size={13} style={{ color: 'var(--fa-cyan)', flexShrink: 0 }} />
              <span>{agent.currentTask}</span>
            </div>
          </div>
        </div>

        {/* Reporting & Counterpart Relationships */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {pairedHuman ? (
            <button
              type="button"
              onClick={() => onSelect({ kind: 'human', id: pairedHuman.id })}
              style={{
                ...infoBoxStyle,
                textAlign: 'left',
                cursor: 'pointer',
                borderColor: 'rgba(245, 158, 11, 0.35)',
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--fa-human)' }}>
                HUMAN COUNTERPART
              </div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color: 'var(--fa-text-primary)',
                  marginTop: 4,
                }}
              >
                {pairedHuman.name}
              </div>
              <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>{pairedHuman.title}</div>
            </button>
          ) : null}

          {squad ? (
            <button
              type="button"
              onClick={() => onSelect({ kind: 'squad', id: squad.id })}
              style={{
                ...infoBoxStyle,
                textAlign: 'left',
                cursor: 'pointer',
                borderLeft: `3px solid ${squad.color}`,
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 700, color: squad.color }}>SQUAD</div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color: 'var(--fa-text-primary)',
                  marginTop: 4,
                }}
              >
                {squad.name}
              </div>
              <div style={{ fontSize: 11, color: 'var(--fa-text-muted)', textTransform: 'uppercase' }}>
                {squad.domain}
              </div>
            </button>
          ) : null}
        </div>

        {/* Runtime & Container Spec */}
        <div>
          <div style={sectionLabelStyle}>Sandbox Runtime & Container Image</div>
          <div style={{ ...infoBoxStyle, display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)', marginBottom: 3 }}>
                Container Image URI
              </div>
              <div
                className="fa-mono"
                style={{
                  fontSize: 11,
                  color: 'var(--fa-cyan)',
                  wordBreak: 'break-all',
                  padding: '6px 8px',
                  borderRadius: 7,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                }}
              >
                {agent.imageTag}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
              <div>
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Model</div>
                <div className="fa-mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {agent.model}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Sandbox Resources</div>
                <div className="fa-mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {agent.metrics.sandboxCpu} · {agent.metrics.sandboxMem}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Completed Tasks</div>
                <div className="fa-mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {agent.metrics.completedTasks} ({agent.metrics.activeTasks} active)
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Tokens Today</div>
                <div className="fa-mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                  {agent.metrics.tokensToday} · TTL {agent.metrics.ttlRemainingMin}m
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Mounted Brains */}
        <div>
          <div style={sectionLabelStyle}>Mounted 4-Tier Brains ({agent.mountedBrainIds.length})</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
            {agent.mountedBrainIds.map((brainId) => (
              <button
                key={brainId}
                type="button"
                className="fa-chip cyan fa-mono"
                style={{ cursor: 'pointer', padding: '4px 10px' }}
                onClick={() => onManageBrains?.(brainId)}
              >
                <Brain size={11} />
                {brainId}
              </button>
            ))}
          </div>
        </div>

        {/* Tools & Skills */}
        <div>
          <div style={sectionLabelStyle}>Enabled Tools ({agent.tools.length})</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {agent.tools.map((toolId) => (
              <span key={toolId} className="fa-chip fa-mono" style={{ fontSize: 10.5 }}>
                {toolId}
              </span>
            ))}
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Loaded Skills ({agent.skills.length})</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {agent.skills.map((skillId) => (
              <span key={skillId} className="fa-chip accent" style={{ fontSize: 10.5 }}>
                <CheckCircle2 size={10} />
                {skillId}
              </span>
            ))}
          </div>
        </div>
      </div>
    );

    footerActions = (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, width: '100%' }}>
        <button
          type="button"
          className="fa-btn fa-btn-primary"
          onClick={() => onChatWithAgent?.(agent.id)}
        >
          <MessageSquare size={14} />
          Open Chat
        </button>
        <button
          type="button"
          className="fa-btn"
          onClick={() => onConfigureAgentEnv?.(agent.id)}
        >
          <Settings size={14} />
          Configure Environment
        </button>
        <button
          type="button"
          className="fa-btn"
          onClick={() => onAssignTask?.(agent.id)}
        >
          <ClipboardList size={14} />
          Assign Task
        </button>
        <button
          type="button"
          className="fa-btn"
          onClick={() => onManageBrains?.(agent.mountedBrainIds[0])}
        >
          <Brain size={14} />
          Open Brains Manager
        </button>
      </div>
    );
  } else if (selection.kind === 'brain') {
    const brain = sharedBrains.find((b) => b.id === selection.id);
    if (!brain) return null;

    const mountedAgents = agents.filter((a) => brain.mountedByAgentIds.includes(a.id));
    const linkedSquads = squads.filter((s) => brain.linkedSquadIds.includes(s.id));

    headerTitle = brain.name;
    headerSubtitle = brain.id;
    headerBadge = brain.tierLabel;
    headerAccent = `linear-gradient(90deg, ${brain.accentColor}, var(--fa-accent))`;

    bodyContent = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={infoBoxStyle}>
          <div style={{ fontSize: 12.5, color: 'var(--fa-text-secondary)', lineHeight: 1.55 }}>
            {brain.description}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
              marginTop: 12,
              paddingTop: 10,
              borderTop: '1px solid var(--fa-border)',
            }}
          >
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Indexed Chunks</div>
              <div className="fa-mono" style={{ fontSize: 14, fontWeight: 800, color: 'var(--fa-cyan)' }}>
                {brain.vectorChunks.toLocaleString()}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>Retrieval Engine</div>
              <div className="fa-mono" style={{ fontSize: 11.5, fontWeight: 700 }}>
                pgvector + Neo4j RRF
              </div>
            </div>
          </div>
        </div>

        <div>
          <div style={sectionLabelStyle}>Mounted By Agents ({mountedAgents.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {mountedAgents.map((agent) => (
              <div
                key={agent.id}
                style={{
                  ...infoBoxStyle,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'agent', id: agent.id })}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    textAlign: 'left',
                    cursor: 'pointer',
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    {agent.humanName}{' '}
                    <span style={{ fontWeight: 500, color: 'var(--fa-text-secondary)' }}>
                      — {agent.roleTitle}
                    </span>
                  </div>
                  <div className="fa-mono" style={{ fontSize: 10.5, color: 'var(--fa-text-muted)' }}>
                    RRF Budget: {agent.envConfig.memory.rrfTokenBudget} tokens
                  </div>
                </button>
                <button
                  type="button"
                  className="fa-btn fa-btn-accent fa-btn-sm"
                  onClick={() => onChatWithAgent?.(agent.id)}
                >
                  <MessageSquare size={11} />
                  Chat
                </button>
              </div>
            ))}
          </div>
        </div>

        {linkedSquads.length > 0 ? (
          <div>
            <div style={sectionLabelStyle}>Linked Squads ({linkedSquads.length})</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {linkedSquads.map((sq) => (
                <button
                  key={sq.id}
                  type="button"
                  onClick={() => onSelect({ kind: 'squad', id: sq.id })}
                  style={{
                    ...infoBoxStyle,
                    textAlign: 'left',
                    cursor: 'pointer',
                    borderLeft: `3px solid ${sq.color}`,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                    {sq.name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>{sq.description}</div>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );

    footerActions = (
      <button
        type="button"
        className="fa-btn fa-btn-primary"
        style={{ flex: 1 }}
        onClick={() => onManageBrains?.(brain.id)}
      >
        <Brain size={14} />
        Open Brains Manager
      </button>
    );
  }

  return (
    <div className="fa-drawer-backdrop" onClick={onClose}>
      <div className="fa-drawer" onClick={(e) => e.stopPropagation()}>
        <div style={{ height: 3, width: '100%', background: headerAccent, flexShrink: 0 }} />

        {/* Drawer Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <span
              className="fa-chip accent"
              style={{ fontSize: 9.5, letterSpacing: '0.07em', marginBottom: 6 }}
            >
              {headerBadge}
            </span>
            <div
              style={{
                fontSize: 17,
                fontWeight: 800,
                color: 'var(--fa-text-primary)',
                lineHeight: 1.25,
              }}
            >
              {headerTitle}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fa-text-secondary)', marginTop: 3 }}>
              {headerSubtitle}
            </div>
          </div>

          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={onClose}
            aria-label="Close inspector"
          >
            <X size={17} />
          </button>
        </div>

        {/* Drawer Scroll Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 20 }}>{bodyContent}</div>

        {/* Drawer Sticky Action Footer */}
        <div
          style={{
            padding: '14px 20px',
            borderTop: '1px solid var(--fa-border)',
            background: 'var(--fa-bg-surface)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {footerActions}
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   Inner Flow Canvas (Accesses useReactFlow Inside Provider)
   ============================================================ */

function OrgChartFlowInner({
  agents,
  humans,
  squads,
  organizationName = 'FuzeOne Engineering',
  onChatWithAgent,
  onChatWithOrchestrator,
  onConfigureAgentEnv,
  onManageBrains,
  onAssignTask,
  onCreateAgent,
  onAddHumanCounterpart,
}: OrgChartFlowCanvasProps) {
  const { fitView } = useReactFlow();

  const [layoutMode, setLayoutMode] = useState<LayoutMode>('hierarchy');
  const [showHumans, setShowHumans] = useState<boolean>(true);
  const [showBrains, setShowBrains] = useState<boolean>(true);
  const [liveStreams, setLiveStreams] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selection, setSelection] = useState<InspectorSelection>(null);
  const [showAddHumanModal, setShowAddHumanModal] = useState<boolean>(false);

  // Local fallback store for newly added humans when parent does not manage humans state
  const [localAddedHumans, setLocalAddedHumans] = useState<HumanCounterpart[]>([]);

  const effectiveHumans = useMemo(() => {
    if (localAddedHumans.length === 0) return humans;
    const existingIds = new Set(humans.map((h) => h.id));
    const extras = localAddedHumans.filter((h) => !existingIds.has(h.id));
    return extras.length > 0 ? [...humans, ...extras] : humans;
  }, [humans, localAddedHumans]);

  const sharedBrains = useMemo(
    () => deriveSharedBrains(agents, squads),
    [agents, squads]
  );

  const selectedNodeId = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === 'orchestrator') return 'orchestrator';
    return `${selection.kind}:${selection.id}`;
  }, [selection]);

  const computedGraph = useMemo(
    () =>
      buildOrgGraph({
        agents,
        humans: effectiveHumans,
        squads,
        sharedBrains,
        organizationName,
        layoutMode,
        showHumans,
        showBrains,
        liveStreams,
        searchQuery,
        selectedNodeId,
        onChatWithAgent,
        onChatWithOrchestrator,
        onConfigureAgentEnv,
        onManageBrains,
      }),
    [
      agents,
      effectiveHumans,
      squads,
      sharedBrains,
      organizationName,
      layoutMode,
      showHumans,
      showBrains,
      liveStreams,
      searchQuery,
      selectedNodeId,
      onChatWithAgent,
      onChatWithOrchestrator,
      onConfigureAgentEnv,
      onManageBrains,
    ]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<OrgFlowNode>(computedGraph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(computedGraph.edges);

  // Sync nodes & edges whenever layout mode, filters, search, or data props change
  useEffect(() => {
    setNodes(computedGraph.nodes);
    setEdges(computedGraph.edges);
  }, [computedGraph, setNodes, setEdges]);

  // Smoothly refit viewport when structural layout or layers change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.14, duration: 360 });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [layoutMode, showHumans, showBrains, agents.length, effectiveHumans.length, squads.length, fitView]);

  const handleNodeClick = useCallback((_: React.MouseEvent, node: OrgFlowNode) => {
    if (node.id === 'orchestrator') {
      setSelection({ kind: 'orchestrator' });
      return;
    }
    const colonIdx = node.id.indexOf(':');
    if (colonIdx === -1) return;
    const prefix = node.id.slice(0, colonIdx);
    const id = node.id.slice(colonIdx + 1);
    if (prefix === 'human' || prefix === 'squad' || prefix === 'agent' || prefix === 'brain') {
      setSelection({ kind: prefix, id });
    }
  }, []);

  const handleAddHuman = useCallback(
    (newHuman: HumanCounterpart) => {
      if (onAddHumanCounterpart) {
        onAddHumanCounterpart(newHuman);
      } else {
        setLocalAddedHumans((prev) => [...prev, newHuman]);
      }
      setShowHumans(true);
      setShowAddHumanModal(false);
      setSelection({ kind: 'human', id: newHuman.id });
    },
    [onAddHumanCounterpart]
  );

  const miniMapNodeColor = useCallback((node: Node) => {
    switch (node.type) {
      case 'orchestratorNode':
        return '#6e5cff';
      case 'humanNode':
        return '#f59e0b';
      case 'squadNode': {
        const d = node.data as SquadNodeData | undefined;
        return d?.squad?.color ?? '#3b82f6';
      }
      case 'agentNode': {
        const d = node.data as AgentNodeData | undefined;
        return d?.agent?.colorTheme ?? '#10b981';
      }
      case 'brainNode':
        return '#29d3e6';
      default:
        return '#66738c';
    }
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Docked Control Toolbar (unobstructed ReactFlow canvas below) */}
      <div
        className="fa-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          padding: '10px 14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="fa-tabs" role="tablist" aria-label="Org chart layout mode">
            <button
              type="button"
              role="tab"
              aria-selected={layoutMode === 'hierarchy'}
              className={`fa-tab${layoutMode === 'hierarchy' ? ' active' : ''}`}
              onClick={() => setLayoutMode('hierarchy')}
            >
              <Network size={13} />
              Org Hierarchy
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={layoutMode === 'pairs'}
              className={`fa-tab${layoutMode === 'pairs' ? ' active' : ''}`}
              onClick={() => setLayoutMode('pairs')}
            >
              <GitBranch size={13} />
              Human-AI Pairs
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={layoutMode === 'matrix'}
              className={`fa-tab${layoutMode === 'matrix' ? ' active' : ''}`}
              onClick={() => setLayoutMode('matrix')}
            >
              <LayoutGrid size={13} />
              Squad Matrix
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowHumans((v) => !v)}
            className={showHumans ? 'fa-chip human' : 'fa-chip'}
            style={{ cursor: 'pointer', padding: '5px 10px', fontSize: 11.5 }}
          >
            <Users size={12} />
            Humans ({effectiveHumans.length})
          </button>

          <button
            type="button"
            onClick={() => setShowBrains((v) => !v)}
            className={showBrains ? 'fa-chip cyan' : 'fa-chip'}
            style={{ cursor: 'pointer', padding: '5px 10px', fontSize: 11.5 }}
          >
            <Brain size={12} />
            Brains ({sharedBrains.length})
          </button>

          <button
            type="button"
            onClick={() => setLiveStreams((v) => !v)}
            className={liveStreams ? 'fa-chip success' : 'fa-chip'}
            style={{ cursor: 'pointer', padding: '5px 10px', fontSize: 11.5 }}
          >
            <Activity size={12} />
            Live Streams
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              minWidth: 200,
            }}
          >
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: 10,
                color: 'var(--fa-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="fa-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search agents, humans, squads..."
              style={{
                padding: '5px 28px 5px 30px',
                fontSize: 12,
                borderRadius: 8,
                height: 30,
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                style={{
                  position: 'absolute',
                  right: 6,
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--fa-text-muted)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <X size={13} />
              </button>
            ) : null}
          </div>

          {searchQuery.trim() ? (
            <span className="fa-chip accent fa-mono" style={{ fontSize: 10.5 }}>
              {computedGraph.matchCount} match{computedGraph.matchCount === 1 ? '' : 'es'}
            </span>
          ) : null}

          <button
            type="button"
            className="fa-btn fa-btn-sm"
            style={{
              borderColor: 'rgba(245, 158, 11, 0.42)',
              color: 'var(--fa-human)',
              background: 'var(--fa-human-soft)',
            }}
            onClick={() => setShowAddHumanModal(true)}
          >
            <UserPlus size={12} />
            + Add Human
          </button>

          <button
            type="button"
            className="fa-btn fa-btn-primary fa-btn-sm"
            onClick={() => onCreateAgent?.()}
          >
            <Plus size={12} />
            New Agent
          </button>

          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            title="Fit entire org chart to screen"
            onClick={() => void fitView({ padding: 0.12, duration: 350 })}
          >
            <Maximize2 size={13} />
          </button>
        </div>
      </div>

      <div className="fa-flow-wrapper">
        <ReactFlow<OrgFlowNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={handleNodeClick}
          fitView
          fitViewOptions={{ padding: 0.12 }}
          minZoom={0.28}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: 'smoothstep' }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={22}
            size={1.25}
            color="var(--fa-border-strong)"
          />

          <Controls position="top-right" showInteractive={false} />

          <MiniMap
            position="bottom-right"
            nodeColor={miniMapNodeColor}
            maskColor="rgba(9, 12, 18, 0.55)"
            style={{ width: 176, height: 112 }}
            pannable
            zoomable
          />

          {/* Bottom-Left Visual Legend Panel */}
        <Panel position="bottom-left" style={{ margin: 14 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              flexWrap: 'wrap',
              padding: '8px 13px',
              borderRadius: 12,
              background: 'var(--fa-bg-glass)',
              backdropFilter: 'blur(12px)',
              border: '1px solid var(--fa-border-strong)',
              boxShadow: 'var(--fa-shadow-card)',
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--fa-text-secondary)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 12,
                  height: 6,
                  borderRadius: 3,
                  background: 'var(--fa-seam)',
                  display: 'inline-block',
                }}
              />
              Orchestrator
            </span>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: 'var(--fa-human-soft)',
                  border: '2px solid var(--fa-human)',
                  display: 'inline-block',
                }}
              />
              Human Counterpart
            </span>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 4,
                  height: 12,
                  borderRadius: 2,
                  background: '#3b82f6',
                  display: 'inline-block',
                }}
              />
              Squad
            </span>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 3,
                  background: 'var(--fa-accent-soft)',
                  border: '1.5px solid var(--fa-accent)',
                  display: 'inline-block',
                }}
              />
              AI Agent
            </span>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 18,
                  height: 0,
                  borderTop: '2px dashed #29d3e6',
                  display: 'inline-block',
                }}
              />
              Brain Memory
            </span>

            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 18,
                  height: 0,
                  borderTop: '2px dashed #f59e0b',
                  display: 'inline-block',
                }}
              />
              Human-AI Pair
            </span>

            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                color: 'var(--fa-text-muted)',
                fontWeight: 500,
              }}
            >
              <Layers size={11} />
              Click any node to inspect
            </span>
          </div>
        </Panel>
      </ReactFlow>

      {/* Slide-Over Node Inspector Drawer */}
      <InspectorDrawer
        selection={selection}
        agents={agents}
        humans={effectiveHumans}
        squads={squads}
        sharedBrains={sharedBrains}
        organizationName={organizationName}
        onSelect={setSelection}
        onClose={() => setSelection(null)}
        onChatWithAgent={onChatWithAgent}
        onChatWithOrchestrator={onChatWithOrchestrator}
        onConfigureAgentEnv={onConfigureAgentEnv}
        onManageBrains={onManageBrains}
        onAssignTask={onAssignTask}
        onCreateAgent={onCreateAgent}
      />

      {/* Quick Add Human Counterpart Modal */}
      {showAddHumanModal ? (
        <AddHumanModal
          squads={squads}
          agents={agents}
          onClose={() => setShowAddHumanModal(false)}
          onCreate={handleAddHuman}
        />
      ) : null}
      </div>
    </div>
  );
}

/* ============================================================
   Exported Component Wrapped in ReactFlowProvider
   ============================================================ */

export function OrgChartFlowCanvas(props: OrgChartFlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <OrgChartFlowInner {...props} />
    </ReactFlowProvider>
  );
}

export default OrgChartFlowCanvas;
