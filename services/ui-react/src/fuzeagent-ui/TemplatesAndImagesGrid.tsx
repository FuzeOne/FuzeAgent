import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Code,
  Container,
  Copy,
  Cpu,
  Database,
  Eye,
  GitBranch,
  Hammer,
  HardDrive,
  Key,
  Layers,
  LayoutGrid,
  Lock,
  Megaphone,
  Play,
  Plus,
  Radio,
  Rocket,
  Search,
  Shield,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { DEFAULT_AGENT_TEMPLATES, templateRegistry } from '../services/templateRegistry';
import type {
  AgentBlueprintTemplate,
  BrainBinding,
  ConnectorBinding,
  ImageTemplate,
} from '../services/templateRegistry';
import { studioApi } from '../services/studioApi';
import {
  EmptyState,
  SlideOverDrawer,
  StatusBadge,
  StudioModal,
  ToastBanner,
} from './components';
import type { ToastTone } from './components';
import './studio.css';

const BUILTIN_BLUEPRINT_IDS = new Set(DEFAULT_AGENT_TEMPLATES.map((b) => b.id));

export interface TemplatesAndImagesGridProps {
  onDeployFromBlueprint?: (blueprint: AgentBlueprintTemplate) => void;
  onConfigureEnvFromImage?: (imageTemplateId: string) => void;
}

type ViewMode = 'templates' | 'images' | 'split';
type CategoryFilter = 'all' | 'development' | 'devops' | 'qa' | 'security' | 'marketing';
type ImageDrawerTab = 'dockerfile' | 'setup' | 'env-secrets' | 'limits';

const QA_SUPPLEMENTAL_IMAGE: ImageTemplate = {
  id: 'qa-runner',
  name: 'QA & Playwright Verification Runtime',
  category: 'qa',
  role: 'Quality & E2E Automation Specialist',
  image: 'ghcr.io/izzywdev/fuzeagent/claude-runner-qa:latest',
  description:
    'Deterministic browser and API verification container with Playwright Chromium, Vitest, Pytest, and visual regression tooling.',
  dockerfile: `# syntax=docker/dockerfile:1
FROM ghcr.io/izzywdev/fuzeagent/claude-runner-base:latest
USER root
RUN apt-get update && apt-get install -y nodejs npm python3-pip \\
    && npm install -g playwright vitest \\
    && npx playwright install --with-deps chromium \\
    && rm -rf /var/lib/apt/lists/*
USER agent
COPY setup.sh /usr/local/bin/init-container.sh
CMD ["/usr/local/bin/session-relay"]`,
  envVars: {
    PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
    CI: 'true',
    LOG_LEVEL: 'INFO',
  },
  fuzeKeysSecrets: [
    {
      keyName: 'ANTHROPIC_API_KEY',
      secretRef: 'fk_sec_anthropic_prod',
      description: 'Anthropic LLM execution key via FuzeKeys Vault',
    },
    {
      keyName: 'GITHUB_TOKEN',
      secretRef: 'fk_sec_github_agent_pat',
      description: 'Scoped token for PR check annotations',
    },
  ],
  setupScript: `#!/bin/bash
set -e
echo "[init] Preparing Playwright Chromium harness..."
npx playwright --version || true
exec /usr/local/bin/session-relay "$@"`,
  sandboxing: {
    defaultTimeoutSeconds: 1800,
    cpuLimit: '2.0',
    memoryLimit: '4Gi',
    networkIsolation: 'outbound-only',
    autoShutdownOnIdle: true,
  },
  eventBus: {
    enabled: true,
    channel: 'agent.stream.qa',
    streamLlmChunks: true,
    wsRelayUrl: 'wss://fuzeagent.prod.fuzefront.com/ws/stream',
  },
  escalation: {
    requiresApprovalForDestructive: true,
    costThresholdUsd: 4.0,
    escalateTo: 'human',
  },
  status: 'ready',
};

const CATEGORY_OPTIONS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'development', label: 'Development' },
  { id: 'devops', label: 'DevOps' },
  { id: 'qa', label: 'QA' },
  { id: 'security', label: 'Security' },
  { id: 'marketing', label: 'Marketing' },
];

const DEFAULT_DOCKERFILE_SNIPPET = `# syntax=docker/dockerfile:1
FROM ghcr.io/izzywdev/fuzeagent/claude-runner-base:latest
USER root
RUN apt-get update && apt-get install -y python3 nodejs git jq \\
    && rm -rf /var/lib/apt/lists/*
USER agent
COPY setup.sh /usr/local/bin/init-container.sh
CMD ["/usr/local/bin/session-relay"]`;

const DEFAULT_SETUP_SCRIPT = `#!/bin/bash
set -e
echo "[init] Bootstrapping custom agent sandbox..."
if [ -n "$WS_RELAY_URL" ]; then
  echo "[init] Event bus relay: $WS_RELAY_URL"
fi
exec /usr/local/bin/session-relay "$@"`;

function getCategoryMeta(category: string): {
  label: string;
  color: string;
  gradient: string;
  chipClass: string;
} {
  switch (category) {
    case 'development':
      return {
        label: 'Development',
        color: '#3B82F6',
        gradient: 'linear-gradient(90deg, #6366F1 0%, #3B82F6 100%)',
        chipClass: 'fa-chip accent',
      };
    case 'devops':
      return {
        label: 'DevOps',
        color: '#F59E0B',
        gradient: 'linear-gradient(90deg, #F59E0B 0%, #EF4444 100%)',
        chipClass: 'fa-chip warning',
      };
    case 'qa':
      return {
        label: 'QA',
        color: '#8B5CF6',
        gradient: 'linear-gradient(90deg, #8B5CF6 0%, #29D3E6 100%)',
        chipClass: 'fa-chip cyan',
      };
    case 'security':
      return {
        label: 'Security',
        color: '#F26B7A',
        gradient: 'linear-gradient(90deg, #F26B7A 0%, #F59E0B 100%)',
        chipClass: 'fa-chip danger',
      };
    case 'marketing':
      return {
        label: 'Marketing',
        color: '#10B981',
        gradient: 'linear-gradient(90deg, #10B981 0%, #29D3E6 100%)',
        chipClass: 'fa-chip success',
      };
    default:
      return {
        label: 'Platform',
        color: '#6E5CFF',
        gradient: 'var(--fa-seam)',
        chipClass: 'fa-chip',
      };
  }
}

function getCategoryIcon(category: string): React.ReactNode {
  switch (category) {
    case 'development':
      return <Code size={16} />;
    case 'devops':
      return <Container size={16} />;
    case 'qa':
      return <CheckCircle2 size={16} />;
    case 'security':
      return <Shield size={16} />;
    case 'marketing':
      return <Megaphone size={16} />;
    default:
      return <Box size={16} />;
  }
}

function getNetworkPolicyMeta(
  policy: AgentBlueprintTemplate['networkPolicy']
): { label: string; chipClass: string } {
  switch (policy) {
    case 'strict-isolated':
      return { label: 'Strict Isolated', chipClass: 'fa-chip danger' };
    case 'fuzefront-internal':
      return { label: 'FuzeFront Internal', chipClass: 'fa-chip cyan' };
    case 'egress-allowlisted':
      return { label: 'Egress Allowlisted', chipClass: 'fa-chip accent' };
    case 'full-access':
      return { label: 'Full Access', chipClass: 'fa-chip warning' };
  }
}

function shortenModelName(model: string): string {
  return model.replace(/-\d{8}$/, '');
}

function formatCapabilityLabel(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function hydrateInitialImages(): ImageTemplate[] {
  const stored = templateRegistry.getImageTemplates();
  const hasQa = stored.some(
    (img) =>
      img.id === 'qa-runner' ||
      img.image.includes('claude-runner-qa') ||
      img.category === 'qa'
  );
  return hasQa ? stored : [...stored, QA_SUPPLEMENTAL_IMAGE];
}

function isImageTemplateLike(item: unknown): item is ImageTemplate {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.image === 'string' &&
    typeof candidate.sandboxing === 'object' &&
    candidate.sandboxing !== null
  );
}

function isBlueprintLike(item: unknown): item is AgentBlueprintTemplate {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.imageTemplateId === 'string' &&
    Array.isArray(candidate.tools)
  );
}

export const TemplatesAndImagesGrid: React.FC<TemplatesAndImagesGridProps> = ({
  onDeployFromBlueprint,
  onConfigureEnvFromImage,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');

  const [blueprints, setBlueprints] = useState<AgentBlueprintTemplate[]>(() =>
    templateRegistry.getAgentTemplates()
  );
  const [imageTemplates, setImageTemplates] = useState<ImageTemplate[]>(() =>
    hydrateInitialImages()
  );

  // Slide-over drawers
  const [inspectedBlueprint, setInspectedBlueprint] =
    useState<AgentBlueprintTemplate | null>(null);
  const [inspectedImage, setInspectedImage] = useState<ImageTemplate | null>(null);
  const [imageDrawerTab, setImageDrawerTab] = useState<ImageDrawerTab>('dockerfile');

  // Modals
  const [showNewTemplateModal, setShowNewTemplateModal] = useState(false);
  const [showRegisterImageModal, setShowRegisterImageModal] = useState(false);

  // Interactive states
  const [launchingImageId, setLaunchingImageId] = useState<string | null>(null);
  const [deletingBlueprintId, setDeletingBlueprintId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    tone: ToastTone;
    title?: string;
  } | null>(null);

  const timersRef = useRef<number[]>([]);

  // New Template Modal form
  const [newBlueprintForm, setNewBlueprintForm] = useState({
    name: '',
    role: '',
    category: 'development' as AgentBlueprintTemplate['category'],
    description: '',
    imageTemplateId: 'python-dev',
    networkPolicy: 'fuzefront-internal' as AgentBlueprintTemplate['networkPolicy'],
    defaultModel: 'claude-sonnet-4-20250514',
    defaultTemperature: 0.2,
    toolsCsv: 'code_generation, unit_testing, git_workflow',
    skillsCsv: 'Python 3.12, FastAPI, PostgreSQL',
    defaultGoal:
      'Deliver verified production-grade engineering output aligned to FuzeAgent standards.',
    defaultBackstory:
      'Autonomous specialist with deep domain expertise and automated verification habits.',
    systemPrompt:
      'You are a FuzeAgent specialist. Follow architecture standards, enforce FuzeKeys zero-exposure secrets, and validate all changes with automated tests.',
    attachWikiBrain: true,
    attachDesignBrain: false,
    attachGithubConn: true,
    attachPostgresConn: false,
    attachSlackConn: false,
  });

  // Register Image Modal form
  const [newImageForm, setNewImageForm] = useState({
    name: '',
    role: '',
    category: 'development' as ImageTemplate['category'],
    image: 'ghcr.io/izzywdev/fuzeagent/claude-runner-custom:latest',
    description: '',
    cpuLimit: '2.0',
    memoryLimit: '4Gi',
    timeoutMinutes: 30,
    networkIsolation: 'outbound-only' as ImageTemplate['sandboxing']['networkIsolation'],
    eventBusChannel: 'agent.stream.custom',
    costThresholdUsd: 5.0,
    secretKeyName: 'ANTHROPIC_API_KEY',
    secretRef: 'fk_sec_anthropic_prod',
    envLines: 'LOG_LEVEL=INFO\nPYTHONUNBUFFERED=1',
    dockerfile: DEFAULT_DOCKERFILE_SNIPPET,
    setupScript: DEFAULT_SETUP_SCRIPT,
  });

  const scheduleTimeout = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  };

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  // Hydrate blueprints and container images from Studio 3.0 backend API on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [bpResult, imgResult] = await Promise.allSettled([
        studioApi.listBlueprints(),
        studioApi.listImageTemplates(),
      ]);
      if (cancelled) return;

      if (bpResult.status === 'fulfilled' && Array.isArray(bpResult.value)) {
        const incomingBlueprints = bpResult.value
          .filter(isBlueprintLike)
          .map((bp) => ({
            ...bp,
            tools: Array.isArray(bp.tools) ? bp.tools : [],
            skills: Array.isArray(bp.skills) ? bp.skills : [],
            brains: Array.isArray(bp.brains) ? bp.brains : [],
            connectors: Array.isArray(bp.connectors) ? bp.connectors : [],
          }));
        if (incomingBlueprints.length > 0) {
          setBlueprints((prev) => {
            const merged = new Map<string, AgentBlueprintTemplate>();
            for (const item of incomingBlueprints) {
              merged.set(item.id, item);
            }
            for (const item of prev) {
              if (!merged.has(item.id)) {
                merged.set(item.id, item);
              }
            }
            return Array.from(merged.values());
          });
        }
      }

      if (imgResult.status === 'fulfilled' && Array.isArray(imgResult.value)) {
        const incomingImages = imgResult.value.filter(isImageTemplateLike);
        if (incomingImages.length > 0) {
          setImageTemplates((prev) => {
            const merged = new Map<string, ImageTemplate>();
            for (const item of incomingImages) {
              merged.set(item.id, item);
            }
            for (const item of prev) {
              if (!merged.has(item.id)) {
                merged.set(item.id, item);
              }
            }
            return Array.from(merged.values());
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const showToast = (message: string, tone: ToastTone = 'success', title?: string) => {
    setToast({ message, tone, title });
    scheduleTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 5000);
  };

  const copyText = (text: string, key: string, label?: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {
        // ignore clipboard permission issues in restricted contexts
      });
    }
    setCopiedKey(key);
    if (label) {
      showToast(`Copied ${label} to clipboard`, 'info');
    }
    scheduleTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  const imageMap = useMemo(() => {
    const map = new Map<string, ImageTemplate>();
    for (const img of imageTemplates) {
      map.set(img.id, img);
    }
    return map;
  }, [imageTemplates]);

  const blueprintCountByImageId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const bp of blueprints) {
      counts.set(bp.imageTemplateId, (counts.get(bp.imageTemplateId) ?? 0) + 1);
    }
    return counts;
  }, [blueprints]);

  const filteredBlueprints = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return blueprints.filter((bp) => {
      if (categoryFilter !== 'all' && bp.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const linkedImg = imageMap.get(bp.imageTemplateId);
      const haystack = [
        bp.id,
        bp.name,
        bp.role,
        bp.category,
        bp.description,
        bp.defaultModel,
        bp.networkPolicy,
        bp.imageTemplateName ?? '',
        linkedImg?.image ?? '',
        ...bp.tools,
        ...bp.skills,
        ...bp.brains.map((b) => b.name),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [blueprints, searchQuery, categoryFilter, imageMap]);

  const filteredImages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return imageTemplates.filter((img) => {
      if (categoryFilter !== 'all' && img.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        img.id,
        img.name,
        img.role,
        img.category,
        img.image,
        img.description,
        img.eventBus.channel,
        ...Object.keys(img.envVars),
        ...img.fuzeKeysSecrets.map((s) => `${s.keyName} ${s.secretRef}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [imageTemplates, searchQuery, categoryFilter]);

  const handleLaunchSandbox = async (img: ImageTemplate) => {
    setLaunchingImageId(img.id);
    try {
      const res = await studioApi.launchSandbox(img.id);
      const sandboxRec = res?.sandbox;
      const sandboxId =
        (typeof res?.sandboxId === 'string' && res.sandboxId) ||
        (typeof sandboxRec?.id === 'string' && sandboxRec.id) ||
        (typeof sandboxRec?.sandbox_id === 'string' && sandboxRec.sandbox_id) ||
        (typeof sandboxRec?.pod_name === 'string' && sandboxRec.pod_name) ||
        `sbx_${Date.now().toString(36)}`;
      const ttlMin = Math.round(img.sandboxing.defaultTimeoutSeconds / 60);
      showToast(
        `Pod ${sandboxId} launched from ${img.name} (${img.sandboxing.cpuLimit} vCPU · ${img.sandboxing.memoryLimit} · ${ttlMin}m TTL).`,
        'success',
        'Sandbox Launched'
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to reach orchestrator';
      showToast(
        `Failed to launch sandbox for ${img.name}: ${errMsg}`,
        'error',
        'Sandbox Launch Error'
      );
    } finally {
      setLaunchingImageId(null);
    }
  };

  const handleTriggerKanikoBuild = async (img: ImageTemplate) => {
    if (img.status === 'building') {
      showToast(`Kaniko build already running for ${img.image}`, 'warning', 'Kaniko Build');
      return;
    }

    setImageTemplates((prev) =>
      prev.map((item) => (item.id === img.id ? { ...item, status: 'building' } : item))
    );
    setInspectedImage((curr) =>
      curr && curr.id === img.id ? { ...curr, status: 'building' } : curr
    );

    try {
      const res = await studioApi.triggerKanikoBuild(img.id);
      const buildId =
        typeof res?.build_id === 'string' && res.build_id.trim().length > 0
          ? res.build_id
          : `kaniko-${img.id}`;
      const buildStatus = res?.status || 'queued';
      const destImage = res?.destination_image || img.image;

      const normalizedStatus = buildStatus.toLowerCase();
      const isFinished = ['succeeded', 'completed', 'ready', 'pushed'].includes(
        normalizedStatus
      );
      const isFailed = ['failed', 'error'].includes(normalizedStatus);

      showToast(
        `Build ${buildId} (${buildStatus}) · ${destImage}`,
        isFailed ? 'error' : isFinished ? 'success' : 'info',
        'Kaniko Build Pipeline'
      );

      if (isFinished || isFailed) {
        setImageTemplates((prev) =>
          prev.map((item) => (item.id === img.id ? { ...item, status: 'ready' } : item))
        );
        setInspectedImage((curr) =>
          curr && curr.id === img.id ? { ...curr, status: 'ready' } : curr
        );
      } else {
        scheduleTimeout(() => {
          setImageTemplates((prev) =>
            prev.map((item) => (item.id === img.id ? { ...item, status: 'ready' } : item))
          );
          setInspectedImage((curr) =>
            curr && curr.id === img.id ? { ...curr, status: 'ready' } : curr
          );
        }, 3500);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to trigger Kaniko job';
      setImageTemplates((prev) =>
        prev.map((item) => (item.id === img.id ? { ...item, status: 'ready' } : item))
      );
      setInspectedImage((curr) =>
        curr && curr.id === img.id ? { ...curr, status: 'ready' } : curr
      );
      showToast(
        `Kaniko build failed for ${img.image}: ${errMsg}`,
        'error',
        'Kaniko Build Failed'
      );
    }
  };

  const handleDeleteBlueprint = async (bp: AgentBlueprintTemplate) => {
    setDeletingBlueprintId(bp.id);
    let deletedRemotely = false;
    try {
      await studioApi.deleteBlueprint(bp.id);
      deletedRemotely = true;
    } catch {
      // Fall back to local removal if backend is unavailable
    } finally {
      setDeletingBlueprintId(null);
    }

    templateRegistry.deleteAgentTemplate(bp.id);
    setBlueprints((prev) => prev.filter((item) => item.id !== bp.id));
    setInspectedBlueprint((curr) => (curr?.id === bp.id ? null : curr));
    showToast(
      deletedRemotely
        ? `Deleted custom blueprint "${bp.name}" (${bp.id}).`
        : `Removed blueprint "${bp.name}" from local catalog.`,
      'info',
      'Blueprint Deleted'
    );
  };

  const handleDeployBlueprint = (blueprint: AgentBlueprintTemplate) => {
    if (onDeployFromBlueprint) {
      onDeployFromBlueprint(blueprint);
    }
    showToast(`Deploying agent from blueprint "${blueprint.name}"...`, 'success');
  };

  const handleCreateBlueprintSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBlueprintForm.name.trim()) return;

    const linkedImage = imageMap.get(newBlueprintForm.imageTemplateId);
    const brains: BrainBinding[] = [];
    if (newBlueprintForm.attachWikiBrain) {
      brains.push({
        id: 'brain-wiki',
        name: 'Engineering Wiki & Architecture Docs',
        category: 'engineering',
        documentCount: 42,
      });
    }
    if (newBlueprintForm.attachDesignBrain) {
      brains.push({
        id: 'brain-rfcs',
        name: 'FuzeFront Design System Standards',
        category: 'architecture',
        documentCount: 18,
      });
    }

    const connectors: ConnectorBinding[] = [];
    if (newBlueprintForm.attachGithubConn) {
      connectors.push({
        id: 'conn-github',
        name: 'GitHub Enterprise',
        type: 'github',
        description: 'Branch & PR workflow automation',
      });
    }
    if (newBlueprintForm.attachPostgresConn) {
      connectors.push({
        id: 'conn-postgres',
        name: 'Primary PostgreSQL',
        type: 'postgres',
        description: 'Schema & vector context inspection',
      });
    }
    if (newBlueprintForm.attachSlackConn) {
      connectors.push({
        id: 'conn-slack',
        name: 'Slack Workspace',
        type: 'slack',
        description: 'Status & escalation notifications',
      });
    }

    const created: AgentBlueprintTemplate = {
      id: `tmpl-${Date.now().toString(36)}`,
      name: newBlueprintForm.name.trim(),
      role: newBlueprintForm.role.trim() || 'Autonomous Specialist',
      category: newBlueprintForm.category,
      description:
        newBlueprintForm.description.trim() ||
        'Custom FuzeAgent blueprint configured with container runtime, tools, and memory bindings.',
      imageTemplateId: newBlueprintForm.imageTemplateId,
      imageTemplateName: linkedImage?.name || newBlueprintForm.imageTemplateId,
      networkPolicy: newBlueprintForm.networkPolicy,
      connectors,
      brains,
      defaultGoal: newBlueprintForm.defaultGoal.trim(),
      defaultBackstory: newBlueprintForm.defaultBackstory.trim(),
      systemPrompt: newBlueprintForm.systemPrompt.trim(),
      tools: newBlueprintForm.toolsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      skills: newBlueprintForm.skillsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      defaultModel: newBlueprintForm.defaultModel,
      defaultTemperature: Number(newBlueprintForm.defaultTemperature) || 0.2,
      created_at: new Date().toISOString(),
    };

    let persisted = created;
    let syncedToBackend = false;
    try {
      const remote = await studioApi.createBlueprint(created);
      if (remote && typeof remote.id === 'string') {
        persisted = {
          ...created,
          ...remote,
          tools: Array.isArray(remote.tools) ? remote.tools : created.tools,
          skills: Array.isArray(remote.skills) ? remote.skills : created.skills,
          brains: Array.isArray(remote.brains) ? remote.brains : created.brains,
          connectors: Array.isArray(remote.connectors) ? remote.connectors : created.connectors,
        };
        syncedToBackend = true;
      }
    } catch {
      // Fallback to local templateRegistry persistence when backend is unavailable
    }

    templateRegistry.saveAgentTemplate(persisted);
    setBlueprints((prev) => [persisted, ...prev.filter((b) => b.id !== persisted.id)]);
    setShowNewTemplateModal(false);
    setNewBlueprintForm((prev) => ({
      ...prev,
      name: '',
      role: '',
      description: '',
    }));

    showToast(
      syncedToBackend
        ? `Saved Agent Blueprint "${persisted.name}" (${persisted.id}) to Studio backend.`
        : `Saved Agent Blueprint "${persisted.name}" locally (offline fallback).`,
      syncedToBackend ? 'success' : 'info',
      'Blueprint Created'
    );
  };

  const handleRegisterImageSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newImageForm.name.trim() || !newImageForm.image.trim()) return;

    const envVars: Record<string, string> = {};
    for (const rawLine of newImageForm.envLines.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx > 0) {
        const k = line.slice(0, eqIdx).trim();
        const v = line.slice(eqIdx + 1).trim();
        if (k) envVars[k] = v;
      }
    }

    const slugId =
      newImageForm.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `img-${Date.now().toString(36)}`;

    const created: ImageTemplate = {
      id: imageMap.has(slugId) ? `${slugId}-${Date.now().toString(36)}` : slugId,
      name: newImageForm.name.trim(),
      role: newImageForm.role.trim() || 'Container Runner',
      category: newImageForm.category,
      image: newImageForm.image.trim(),
      description:
        newImageForm.description.trim() ||
        'Custom rootless sandbox image registered for FuzeAgent execution.',
      dockerfile: newImageForm.dockerfile,
      setupScript: newImageForm.setupScript,
      envVars,
      fuzeKeysSecrets: newImageForm.secretKeyName.trim()
        ? [
            {
              keyName: newImageForm.secretKeyName.trim(),
              secretRef: newImageForm.secretRef.trim() || 'fk_sec_custom_ref',
              description: 'Zero-exposure secret resolved via FuzeKeys Vault',
            },
          ]
        : [],
      sandboxing: {
        defaultTimeoutSeconds: Math.max(5, Number(newImageForm.timeoutMinutes) || 30) * 60,
        cpuLimit: newImageForm.cpuLimit.trim() || '2.0',
        memoryLimit: newImageForm.memoryLimit.trim() || '4Gi',
        networkIsolation: newImageForm.networkIsolation,
        autoShutdownOnIdle: true,
      },
      eventBus: {
        enabled: true,
        channel: newImageForm.eventBusChannel.trim() || `agent.stream.${slugId}`,
        streamLlmChunks: true,
        wsRelayUrl: 'wss://fuzeagent.prod.fuzefront.com/ws/stream',
      },
      escalation: {
        requiresApprovalForDestructive: true,
        costThresholdUsd: Number(newImageForm.costThresholdUsd) || 5.0,
        escalateTo: 'human',
      },
      status: 'ready',
      created_at: new Date().toISOString(),
    };

    let persisted = created;
    let syncedToBackend = false;
    try {
      const res = await studioApi.saveImageTemplate(created);
      if (res?.template && typeof res.template.id === 'string') {
        persisted = res.template;
      }
      syncedToBackend = true;
    } catch {
      // Fallback to local templateRegistry persistence when backend is unavailable
    }

    templateRegistry.saveImageTemplate(persisted);
    setImageTemplates((prev) => [persisted, ...prev.filter((i) => i.id !== persisted.id)]);
    setShowRegisterImageModal(false);
    setNewImageForm((prev) => ({
      ...prev,
      name: '',
      role: '',
      description: '',
    }));

    showToast(
      syncedToBackend
        ? `Registered container image "${persisted.name}" (${persisted.id}) in Studio backend.`
        : `Registered container image "${persisted.name}" locally (offline fallback).`,
      syncedToBackend ? 'success' : 'info',
      'Image Registered'
    );
  };

  const renderBlueprintCard = (bp: AgentBlueprintTemplate) => {
    const catMeta = getCategoryMeta(bp.category);
    const netMeta = getNetworkPolicyMeta(bp.networkPolicy);
    const linkedImage = imageMap.get(bp.imageTemplateId);
    const combinedCaps = [
      ...bp.skills.map((s) => ({ key: `s-${s}`, label: s, isTool: false })),
      ...bp.tools.map((t) => ({
        key: `t-${t}`,
        label: formatCapabilityLabel(t),
        isTool: true,
      })),
    ];
    const visibleCaps = combinedCaps.slice(0, 5);
    const extraCaps = combinedCaps.slice(5);

    return (
      <article
        key={bp.id}
        className="fa-card interactive"
        style={{ display: 'flex', flexDirection: 'column' }}
      >
        {/* Top Seam */}
        <div
          style={{
            height: '3px',
            width: '100%',
            background: catMeta.gradient,
            flexShrink: 0,
          }}
        />

        <div
          style={{
            padding: '16px 18px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            flex: 1,
          }}
        >
          {/* Header: Icon + Name/Role + Category Badge */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '11px', minWidth: 0 }}>
              <span
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '10px',
                  background: `${catMeta.color}1F`,
                  border: `1px solid ${catMeta.color}55`,
                  color: catMeta.color,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {getCategoryIcon(bp.category)}
              </span>
              <div style={{ minWidth: 0 }}>
                <h3
                  style={{
                    margin: 0,
                    fontSize: '15px',
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                    lineHeight: 1.25,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={bp.name}
                >
                  {bp.name}
                </h3>
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: 500,
                    color: 'var(--fa-text-secondary)',
                    marginTop: '2px',
                  }}
                >
                  {bp.role}
                </div>
              </div>
            </div>

            <span className={catMeta.chipClass} style={{ flexShrink: 0 }}>
              {catMeta.label}
            </span>
          </div>

          {/* Description */}
          <p
            style={{
              margin: 0,
              fontSize: '12.5px',
              lineHeight: 1.5,
              color: 'var(--fa-text-secondary)',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
            title={bp.description}
          >
            {bp.description}
          </p>

          {/* Linked Container Image Badge */}
          <button
            type="button"
            onClick={() => {
              if (linkedImage) {
                setInspectedBlueprint(null);
                setInspectedImage(linkedImage);
                setImageDrawerTab('dockerfile');
              }
            }}
            title={
              linkedImage
                ? `Inspect linked container image: ${linkedImage.image}`
                : bp.imageTemplateId
            }
            style={{
              width: '100%',
              maxWidth: '100%',
              minWidth: 0,
              overflow: 'hidden',
              textAlign: 'left',
              padding: '8px 10px',
              borderRadius: '9px',
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: '3px',
              cursor: linkedImage ? 'pointer' : 'default',
              transition: 'border-color 0.15s ease',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '6px',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '10px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--fa-text-muted)',
                }}
              >
                <Container size={11} style={{ color: 'var(--fa-cyan)' }} />
                <span>Linked Container Image</span>
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  color: 'var(--fa-cyan)',
                }}
              >
                {linkedImage?.name || bp.imageTemplateName || bp.imageTemplateId}
              </span>
            </div>
            <div
              className="fa-mono"
              style={{
                fontSize: '11px',
                color: 'var(--fa-text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {linkedImage?.image ||
                `ghcr.io/izzywdev/fuzeagent/claude-runner-${bp.imageTemplateId}:latest`}
            </div>
          </button>

          {/* Model + Network Policy Row */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <span className="fa-chip accent fa-mono" title={`Default model: ${bp.defaultModel}`}>
              <Sparkles size={11} />
              <span>{shortenModelName(bp.defaultModel)}</span>
            </span>
            <span className={netMeta.chipClass}>
              <Shield size={11} />
              <span>{netMeta.label}</span>
            </span>
          </div>

          {/* Pre-bound Brains */}
          {bp.brains.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--fa-text-muted)',
                }}
              >
                Pre-Bound Brains ({bp.brains.length})
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                {bp.brains.map((brain) => (
                  <span
                    key={brain.id}
                    className="fa-chip cyan"
                    style={{ padding: '2.5px 8px', fontSize: '10.5px' }}
                  >
                    <Brain size={11} />
                    <span>{brain.name}</span>
                    {typeof brain.documentCount === 'number' && (
                      <span className="fa-mono" style={{ opacity: 0.78 }}>
                        {brain.documentCount}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Tools & Skills Chips */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '5px',
              marginTop: 'auto',
              paddingTop: '2px',
            }}
          >
            {visibleCaps.map((cap) => (
              <span
                key={cap.key}
                className="fa-chip"
                style={{ padding: '2.5px 8px', fontSize: '10.5px', fontWeight: 500 }}
              >
                {cap.isTool && <Wrench size={10} style={{ opacity: 0.65 }} />}
                <span>{cap.label}</span>
              </span>
            ))}
            {extraCaps.length > 0 && (
              <span
                className="fa-chip"
                title={extraCaps.map((c) => c.label).join(', ')}
                style={{
                  padding: '2.5px 8px',
                  fontSize: '10.5px',
                  fontWeight: 700,
                  color: 'var(--fa-text-primary)',
                }}
              >
                +{extraCaps.length} more
              </span>
            )}
          </div>
        </div>

        {/* Card Footer */}
        <div
          style={{
            padding: '11px 14px',
            borderTop: '1px solid var(--fa-border)',
            background: 'var(--fa-bg-shell)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <button
            type="button"
            className="fa-btn fa-btn-primary fa-btn-sm"
            onClick={() => handleDeployBlueprint(bp)}
            style={{ flex: 1 }}
          >
            <Rocket size={13} />
            <span>Deploy Agent</span>
          </button>

          <button
            type="button"
            className="fa-btn fa-btn-sm"
            onClick={() => {
              setInspectedImage(null);
              setInspectedBlueprint(bp);
            }}
          >
            <Eye size={13} />
            <span>Inspect Spec</span>
          </button>

          {!BUILTIN_BLUEPRINT_IDS.has(bp.id) && (
            <button
              type="button"
              className="fa-btn fa-btn-ghost fa-btn-sm"
              disabled={deletingBlueprintId === bp.id}
              onClick={() => void handleDeleteBlueprint(bp)}
              title={`Delete custom blueprint ${bp.name}`}
              aria-label={`Delete blueprint ${bp.name}`}
              style={{ color: 'var(--fa-danger)', padding: '5px 8px' }}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </article>
    );
  };

  const renderImageCard = (img: ImageTemplate) => {
    const catMeta = getCategoryMeta(img.category);
    const ttlMin = Math.round(img.sandboxing.defaultTimeoutSeconds / 60);
    const usedByCount = blueprintCountByImageId.get(img.id) ?? 0;
    const isLaunching = launchingImageId === img.id;
    const copyId = `img-uri-${img.id}`;

    return (
      <article
        key={img.id}
        className="fa-card interactive"
        style={{ display: 'flex', flexDirection: 'column' }}
      >
        {/* Top Seam */}
        <div
          style={{
            height: '3px',
            width: '100%',
            background:
              img.status === 'building'
                ? 'linear-gradient(90deg, #F59E0B 0%, #29D3E6 100%)'
                : catMeta.gradient,
            flexShrink: 0,
          }}
        />

        <div
          style={{
            padding: '16px 18px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            flex: 1,
          }}
        >
          {/* Header: Icon + Name/Role + Status Badge */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '11px', minWidth: 0 }}>
              <span
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '10px',
                  background: 'var(--fa-cyan-soft)',
                  border: '1px solid rgba(41, 211, 230, 0.35)',
                  color: 'var(--fa-cyan)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Container size={18} />
              </span>
              <div style={{ minWidth: 0 }}>
                <h3
                  style={{
                    margin: 0,
                    fontSize: '15px',
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                    lineHeight: 1.25,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={img.name}
                >
                  {img.name}
                </h3>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    marginTop: '2px',
                    fontSize: '12px',
                    color: 'var(--fa-text-secondary)',
                  }}
                >
                  <span>{img.role}</span>
                  {usedByCount > 0 && (
                    <span
                      style={{
                        fontSize: '10.5px',
                        color: 'var(--fa-text-muted)',
                      }}
                    >
                      · {usedByCount} {usedByCount === 1 ? 'template' : 'templates'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <StatusBadge
              status={img.status}
              label={img.status.toUpperCase()}
              style={{ flexShrink: 0 }}
            />
          </div>

          {/* Registry Image Tag in .fa-mono */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '7px 10px',
              borderRadius: '9px',
              background: 'var(--fa-code-bg)',
              border: '1px solid var(--fa-border)',
            }}
          >
            <span
              className="fa-mono"
              title={img.image}
              style={{
                fontSize: '11px',
                color: '#7dd3fc',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {img.image}
            </span>
            <button
              type="button"
              onClick={() => copyText(img.image, copyId, 'image tag')}
              title="Copy registry image tag"
              aria-label="Copy registry image tag"
              style={{
                background: 'transparent',
                border: 'none',
                color: copiedKey === copyId ? '#34d399' : '#94a3b8',
                cursor: 'pointer',
                padding: '2px',
                display: 'inline-flex',
                alignItems: 'center',
                flexShrink: 0,
              }}
            >
              {copiedKey === copyId ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>

          {/* Description */}
          <p
            style={{
              margin: 0,
              fontSize: '12.5px',
              lineHeight: 1.48,
              color: 'var(--fa-text-secondary)',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
            title={img.description}
          >
            {img.description}
          </p>

          {/* Resource Limits Bar */}
          <div
            className="fa-mono"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
              padding: '8px 11px',
              borderRadius: '9px',
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
              fontSize: '11.5px',
              fontWeight: 600,
              color: 'var(--fa-text-primary)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Cpu size={12} style={{ color: 'var(--fa-accent)' }} />
              {img.sandboxing.cpuLimit} vCPU
            </span>
            <span style={{ color: 'var(--fa-text-muted)' }}>·</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <HardDrive size={12} style={{ color: 'var(--fa-cyan)' }} />
              {img.sandboxing.memoryLimit} RAM
            </span>
            <span style={{ color: 'var(--fa-text-muted)' }}>·</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Clock size={12} style={{ color: 'var(--fa-warning)' }} />
              {ttlMin}m TTL
            </span>
          </div>

          {/* Vault Secrets + setup.sh + Event Bus Channel */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '6px',
              marginTop: 'auto',
            }}
          >
            <span className="fa-chip warning">
              <Key size={11} />
              <span>
                {img.fuzeKeysSecrets.length} FuzeKeys{' '}
                {img.fuzeKeysSecrets.length === 1 ? 'Secret' : 'Secrets'}
              </span>
            </span>

            {img.setupScript && img.setupScript.trim().length > 0 && (
              <span className="fa-chip success fa-mono">
                <Terminal size={11} />
                <span>setup.sh</span>
              </span>
            )}

            <span
              className="fa-chip fa-mono"
              title={`Event Bus Channel: ${img.eventBus.channel}`}
              style={{ maxWidth: '100%', overflow: 'hidden' }}
            >
              <Radio size={11} style={{ color: 'var(--fa-cyan)', flexShrink: 0 }} />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {img.eventBus.channel}
              </span>
            </span>
          </div>
        </div>

        {/* Footer Buttons */}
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
            disabled={isLaunching}
            onClick={() => handleLaunchSandbox(img)}
            style={{ flex: 1 }}
          >
            <Play size={12} />
            <span>{isLaunching ? 'Launching...' : 'Launch Sandbox'}</span>
          </button>

          <button
            type="button"
            className="fa-btn fa-btn-sm"
            disabled={img.status === 'building'}
            onClick={() => handleTriggerKanikoBuild(img)}
          >
            <Hammer size={12} />
            <span>{img.status === 'building' ? 'Building...' : 'Kaniko Build'}</span>
          </button>

          <button
            type="button"
            className="fa-btn fa-btn-sm"
            onClick={() => {
              setInspectedBlueprint(null);
              setInspectedImage(img);
              setImageDrawerTab('dockerfile');
            }}
          >
            <Eye size={12} />
            <span>Inspect Image</span>
          </button>
        </div>
      </article>
    );
  };

  const inspectedBlueprintLinkedImage = inspectedBlueprint
    ? imageMap.get(inspectedBlueprint.imageTemplateId) || null
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', position: 'relative' }}>
      {/* Top Bar: Segmented View Switcher + Action CTAs */}
      <div
        className="fa-card"
        style={{
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '13px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          {/* Segmented View Switcher */}
          <div className="fa-tabs" role="tablist" aria-label="Templates and Images view switcher">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'templates'}
              className={`fa-tab${viewMode === 'templates' ? ' active' : ''}`}
              onClick={() => setViewMode('templates')}
            >
              <Layers size={14} />
              <span>Agent Templates</span>
              <span className="fa-mono" style={{ fontSize: '11px', opacity: 0.75 }}>
                {filteredBlueprints.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'images'}
              className={`fa-tab${viewMode === 'images' ? ' active' : ''}`}
              onClick={() => setViewMode('images')}
            >
              <Container size={14} />
              <span>Container Images</span>
              <span className="fa-mono" style={{ fontSize: '11px', opacity: 0.75 }}>
                {filteredImages.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'split'}
              className={`fa-tab${viewMode === 'split' ? ' active' : ''}`}
              onClick={() => setViewMode('split')}
            >
              <LayoutGrid size={14} />
              <span>Split Overview</span>
            </button>
          </div>

          {/* Modal Creator CTAs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '9px' }}>
            <button
              type="button"
              className="fa-btn fa-btn-accent"
              onClick={() => setShowRegisterImageModal(true)}
            >
              <Plus size={14} />
              <span>Register Image</span>
            </button>

            <button
              type="button"
              className="fa-btn fa-btn-primary"
              onClick={() => setShowNewTemplateModal(true)}
            >
              <Plus size={14} />
              <span>New Template</span>
            </button>
          </div>
        </div>

        {/* Search + Category Filter Pills */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            paddingTop: '11px',
            borderTop: '1px solid var(--fa-border)',
          }}
        >
          <div
            style={{
              position: 'relative',
              flex: '1 1 260px',
              maxWidth: '420px',
              minWidth: '210px',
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
              placeholder="Search templates, container images, skills, secrets..."
              style={{ paddingLeft: '36px', paddingRight: searchQuery ? '34px' : '12px' }}
              aria-label="Search templates and images"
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
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' }}>
            {CATEGORY_OPTIONS.map((cat) => {
              const active = categoryFilter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={`fa-chip${active ? ' accent' : ''}`}
                  style={{
                    cursor: 'pointer',
                    padding: '5px 11px',
                    fontSize: '11.5px',
                    transition: 'all 0.15s ease',
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Section 1: Agent Templates (Blueprints) */}
      {(viewMode === 'templates' || viewMode === 'split') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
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
                <Layers size={15} />
              </span>
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: '15.5px',
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  Agent Templates &amp; Blueprints
                </h2>
                <div style={{ fontSize: '12px', color: 'var(--fa-text-muted)' }}>
                  Pre-wired role personas combining container runtimes, network policies,
                  connectors, and memory brains
                </div>
              </div>
            </div>
            <span className="fa-chip fa-mono">
              {filteredBlueprints.length} blueprints
            </span>
          </div>

          {filteredBlueprints.length === 0 ? (
            <EmptyState
              icon={<Layers size={22} />}
              title="No matching agent blueprints"
              description="No agent templates match the current search or category filter. Clear your filters or author a new blueprint."
              actionLabel="New Template"
              actionIcon={<Plus size={14} />}
              onAction={() => setShowNewTemplateModal(true)}
              secondaryAction={
                searchQuery || categoryFilter !== 'all' ? (
                  <button
                    type="button"
                    className="fa-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setCategoryFilter('all');
                    }}
                  >
                    Clear Filters
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="fa-grid-cards">{filteredBlueprints.map(renderBlueprintCard)}</div>
          )}
        </section>
      )}

      {/* Section 2: Container Images */}
      {(viewMode === 'images' || viewMode === 'split') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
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
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: '15.5px',
                    fontWeight: 700,
                    color: 'var(--fa-text-primary)',
                  }}
                >
                  Container Images &amp; Sandbox Runtimes
                </h2>
                <div style={{ fontSize: '12px', color: 'var(--fa-text-muted)' }}>
                  Rootless Kaniko-built OCI images with FuzeKeys Vault secrets, setup.sh
                  bootstrappers, and event-bus streaming
                </div>
              </div>
            </div>
            <span className="fa-chip cyan fa-mono">
              {filteredImages.length} OCI images
            </span>
          </div>

          {filteredImages.length === 0 ? (
            <EmptyState
              icon={<Container size={22} />}
              title="No matching container images"
              description="No container images match the current search or category filter. Clear your filters or register a new OCI image runtime."
              actionLabel="Register Image"
              actionIcon={<Plus size={14} />}
              onAction={() => setShowRegisterImageModal(true)}
              secondaryAction={
                searchQuery || categoryFilter !== 'all' ? (
                  <button
                    type="button"
                    className="fa-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setCategoryFilter('all');
                    }}
                  >
                    Clear Filters
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="fa-grid-cards">{filteredImages.map(renderImageCard)}</div>
          )}
        </section>
      )}

      {/* Slide-Over Drawer: Inspect Agent Blueprint Spec */}
      <SlideOverDrawer
        open={Boolean(inspectedBlueprint)}
        onClose={() => setInspectedBlueprint(null)}
        title={inspectedBlueprint?.name ?? ''}
        subtitle={
          inspectedBlueprint
            ? `${inspectedBlueprint.role} · ${inspectedBlueprint.defaultModel} (temp ${inspectedBlueprint.defaultTemperature})`
            : undefined
        }
        badge={
          inspectedBlueprint ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span className={getCategoryMeta(inspectedBlueprint.category).chipClass}>
                {getCategoryMeta(inspectedBlueprint.category).label}
              </span>
              <span className="fa-mono" style={{ fontSize: '11px', color: 'var(--fa-text-muted)' }}>
                {inspectedBlueprint.id}
              </span>
            </div>
          ) : undefined
        }
        ariaLabel={inspectedBlueprint ? `Inspect ${inspectedBlueprint.name}` : undefined}
        footer={
          inspectedBlueprint ? (
            <>
              {!BUILTIN_BLUEPRINT_IDS.has(inspectedBlueprint.id) && (
                <button
                  type="button"
                  className="fa-btn fa-btn-ghost"
                  disabled={deletingBlueprintId === inspectedBlueprint.id}
                  onClick={() => void handleDeleteBlueprint(inspectedBlueprint)}
                  style={{ color: 'var(--fa-danger)', marginRight: 'auto' }}
                >
                  <Trash2 size={14} />
                  <span>Delete Blueprint</span>
                </button>
              )}
              <button
                type="button"
                className="fa-btn"
                onClick={() => setInspectedBlueprint(null)}
              >
                Close
              </button>
              <button
                type="button"
                className="fa-btn fa-btn-primary"
                onClick={() => {
                  handleDeployBlueprint(inspectedBlueprint);
                  setInspectedBlueprint(null);
                }}
              >
                <Rocket size={14} />
                <span>Deploy Agent</span>
              </button>
            </>
          ) : undefined
        }
      >
        {inspectedBlueprint && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* System Prompt */}
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: '6px',
                  }}
                >
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--fa-text-muted)',
                    }}
                  >
                    System Prompt
                  </span>
                  <button
                    type="button"
                    className="fa-btn fa-btn-ghost fa-btn-sm"
                    onClick={() =>
                      copyText(
                        inspectedBlueprint.systemPrompt,
                        `prompt-${inspectedBlueprint.id}`,
                        'System Prompt'
                      )
                    }
                  >
                    {copiedKey === `prompt-${inspectedBlueprint.id}` ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                    <span>Copy</span>
                  </button>
                </div>
                <pre
                  className="fa-code-editor"
                  style={{
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'inherit',
                    fontSize: '12.5px',
                  }}
                >
                  {inspectedBlueprint.systemPrompt}
                </pre>
              </div>

              {/* Goal & Backstory */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr',
                  gap: '10px',
                }}
              >
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    background: 'var(--fa-bg-surface)',
                    border: '1px solid var(--fa-border)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--fa-accent)',
                      marginBottom: '4px',
                    }}
                  >
                    Default Goal
                  </div>
                  <div style={{ fontSize: '12.5px', lineHeight: 1.5, color: 'var(--fa-text-primary)' }}>
                    {inspectedBlueprint.defaultGoal}
                  </div>
                </div>

                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    background: 'var(--fa-bg-surface)',
                    border: '1px solid var(--fa-border)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--fa-cyan)',
                      marginBottom: '4px',
                    }}
                  >
                    Default Backstory
                  </div>
                  <div
                    style={{
                      fontSize: '12.5px',
                      lineHeight: 1.5,
                      color: 'var(--fa-text-secondary)',
                    }}
                  >
                    {inspectedBlueprint.defaultBackstory}
                  </div>
                </div>
              </div>

              {/* Linked Container Image Details */}
              <div
                style={{
                  padding: '13px 14px',
                  borderRadius: '11px',
                  background: 'var(--fa-bg-surface)',
                  border: '1px solid var(--fa-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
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
                      fontSize: '11px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--fa-text-muted)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <Container size={13} style={{ color: 'var(--fa-cyan)' }} />
                    <span>Linked Container Image</span>
                  </span>
                  <span className={getNetworkPolicyMeta(inspectedBlueprint.networkPolicy).chipClass}>
                    {getNetworkPolicyMeta(inspectedBlueprint.networkPolicy).label}
                  </span>
                </div>

                <div style={{ fontSize: '13.5px', fontWeight: 700, color: 'var(--fa-text-primary)' }}>
                  {inspectedBlueprintLinkedImage?.name ||
                    inspectedBlueprint.imageTemplateName ||
                    inspectedBlueprint.imageTemplateId}
                </div>
                <div
                  className="fa-mono"
                  style={{
                    fontSize: '11.5px',
                    color: 'var(--fa-cyan)',
                    wordBreak: 'break-all',
                  }}
                >
                  {inspectedBlueprintLinkedImage?.image ||
                    `ghcr.io/izzywdev/fuzeagent/claude-runner-${inspectedBlueprint.imageTemplateId}:latest`}
                </div>

                {inspectedBlueprintLinkedImage && (
                  <div style={{ display: 'flex', gap: '8px', marginTop: '4px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() => {
                        setInspectedImage(inspectedBlueprintLinkedImage);
                        setImageDrawerTab('dockerfile');
                        setInspectedBlueprint(null);
                      }}
                    >
                      <Eye size={12} />
                      <span>Inspect Dockerfile &amp; Limits</span>
                    </button>
                    {onConfigureEnvFromImage && (
                      <button
                        type="button"
                        className="fa-btn fa-btn-accent fa-btn-sm"
                        onClick={() => {
                          onConfigureEnvFromImage(inspectedBlueprintLinkedImage.id);
                          setInspectedBlueprint(null);
                        }}
                      >
                        <Sliders size={12} />
                        <span>Configure Env</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Connectors */}
              <div>
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--fa-text-muted)',
                    marginBottom: '8px',
                  }}
                >
                  Bound Connectors ({inspectedBlueprint.connectors.length})
                </div>
                {inspectedBlueprint.connectors.length === 0 ? (
                  <div style={{ fontSize: '12px', color: 'var(--fa-text-muted)' }}>
                    No external connectors bound.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    {inspectedBlueprint.connectors.map((conn) => (
                      <div
                        key={conn.id}
                        style={{
                          padding: '9px 12px',
                          borderRadius: '9px',
                          background: 'var(--fa-bg-surface)',
                          border: '1px solid var(--fa-border)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                          {conn.type === 'postgres' ? (
                            <Database size={14} style={{ color: 'var(--fa-cyan)' }} />
                          ) : (
                            <GitBranch size={14} style={{ color: 'var(--fa-accent)' }} />
                          )}
                          <div>
                            <div
                              style={{
                                fontSize: '12.5px',
                                fontWeight: 600,
                                color: 'var(--fa-text-primary)',
                              }}
                            >
                              {conn.name}
                            </div>
                            {conn.description && (
                              <div style={{ fontSize: '11.5px', color: 'var(--fa-text-secondary)' }}>
                                {conn.description}
                              </div>
                            )}
                          </div>
                        </div>
                        <span className="fa-chip fa-mono">{conn.type}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Pre-bound Brains */}
              <div>
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--fa-text-muted)',
                    marginBottom: '8px',
                  }}
                >
                  Pre-Bound Knowledge Brains ({inspectedBlueprint.brains.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                  {inspectedBlueprint.brains.map((brain) => (
                    <div
                      key={brain.id}
                      style={{
                        padding: '9px 12px',
                        borderRadius: '9px',
                        background: 'var(--fa-bg-surface)',
                        border: '1px solid var(--fa-border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Brain size={14} style={{ color: 'var(--fa-cyan)' }} />
                        <span
                          style={{
                            fontSize: '12.5px',
                            fontWeight: 600,
                            color: 'var(--fa-text-primary)',
                          }}
                        >
                          {brain.name}
                        </span>
                      </div>
                      <span className="fa-chip cyan fa-mono">
                        {brain.documentCount ?? 0} docs
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Tools & Skills */}
              <div>
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--fa-text-muted)',
                    marginBottom: '8px',
                  }}
                >
                  Tools &amp; Skills
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {inspectedBlueprint.skills.map((skill) => (
                    <span key={`sk-${skill}`} className="fa-chip accent">
                      {skill}
                    </span>
                  ))}
                  {inspectedBlueprint.tools.map((tool) => (
                    <span key={`tl-${tool}`} className="fa-chip">
                      <Wrench size={10} />
                      <span>{formatCapabilityLabel(tool)}</span>
                    </span>
                  ))}
                </div>
              </div>
          </div>
        )}
      </SlideOverDrawer>

      {/* Slide-Over Drawer: Inspect Container Image */}
      <SlideOverDrawer
        open={Boolean(inspectedImage)}
        onClose={() => setInspectedImage(null)}
        title={inspectedImage?.name ?? ''}
        subtitle={inspectedImage?.image}
        maxWidth={580}
        ariaLabel={inspectedImage ? `Inspect container image ${inspectedImage.name}` : undefined}
        badge={
          inspectedImage ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <StatusBadge
                status={inspectedImage.status}
                label={inspectedImage.status.toUpperCase()}
                size="sm"
              />
              <span className={getCategoryMeta(inspectedImage.category).chipClass}>
                {getCategoryMeta(inspectedImage.category).label}
              </span>
            </div>
          ) : undefined
        }
        footer={
          inspectedImage ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
                width: '100%',
              }}
            >
              <div>
                {onConfigureEnvFromImage && (
                  <button
                    type="button"
                    className="fa-btn fa-btn-accent fa-btn-sm"
                    onClick={() => {
                      onConfigureEnvFromImage(inspectedImage.id);
                      setInspectedImage(null);
                    }}
                  >
                    <Sliders size={13} />
                    <span>Open in Env Setup</span>
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  className="fa-btn fa-btn-sm"
                  disabled={inspectedImage.status === 'building'}
                  onClick={() => void handleTriggerKanikoBuild(inspectedImage)}
                >
                  <Hammer size={13} />
                  <span>Kaniko Build</span>
                </button>
                <button
                  type="button"
                  className="fa-btn fa-btn-primary fa-btn-sm"
                  disabled={launchingImageId === inspectedImage.id}
                  onClick={() => void handleLaunchSandbox(inspectedImage)}
                >
                  <Play size={13} />
                  <span>Launch Sandbox</span>
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {inspectedImage && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Interactive Drawer Tabs */}
            <div
              className="fa-tabs"
              role="tablist"
              style={{ width: '100%', overflowX: 'auto' }}
            >
              {(
                [
                  { id: 'dockerfile', label: 'Dockerfile', icon: <Code size={13} /> },
                  { id: 'setup', label: 'setup.sh', icon: <Terminal size={13} /> },
                  { id: 'env-secrets', label: 'Env & Secrets', icon: <Key size={13} /> },
                  { id: 'limits', label: 'Sandbox & Limits', icon: <Shield size={13} /> },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={imageDrawerTab === tab.id}
                  className={`fa-tab${imageDrawerTab === tab.id ? ' active' : ''}`}
                  onClick={() => setImageDrawerTab(tab.id)}
                  style={{ flex: 1, justifyContent: 'center', padding: '6px 10px', fontSize: '12px' }}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
              {imageDrawerTab === 'dockerfile' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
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
                      Container Build Recipe (Kaniko Rootless)
                    </span>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() =>
                        copyText(
                          inspectedImage.dockerfile,
                          `df-${inspectedImage.id}`,
                          'Dockerfile'
                        )
                      }
                    >
                      {copiedKey === `df-${inspectedImage.id}` ? (
                        <Check size={12} />
                      ) : (
                        <Copy size={12} />
                      )}
                      <span>
                        {copiedKey === `df-${inspectedImage.id}` ? 'Copied' : 'Copy Dockerfile'}
                      </span>
                    </button>
                  </div>
                  <pre
                    className="fa-code-editor"
                    style={{ margin: 0, overflowX: 'auto', whiteSpace: 'pre' }}
                  >
                    {inspectedImage.dockerfile}
                  </pre>
                </div>
              )}

              {imageDrawerTab === 'setup' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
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
                      Bootstrap Script (setup.sh)
                    </span>
                    <button
                      type="button"
                      className="fa-btn fa-btn-sm"
                      onClick={() =>
                        copyText(
                          inspectedImage.setupScript,
                          `setup-${inspectedImage.id}`,
                          'setup.sh'
                        )
                      }
                    >
                      {copiedKey === `setup-${inspectedImage.id}` ? (
                        <Check size={12} />
                      ) : (
                        <Copy size={12} />
                      )}
                      <span>
                        {copiedKey === `setup-${inspectedImage.id}` ? 'Copied' : 'Copy setup.sh'}
                      </span>
                    </button>
                  </div>
                  <pre
                    className="fa-code-editor"
                    style={{ margin: 0, overflowX: 'auto', whiteSpace: 'pre' }}
                  >
                    {inspectedImage.setupScript}
                  </pre>
                </div>
              )}

              {imageDrawerTab === 'env-secrets' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* Environment Variables */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: '8px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          color: 'var(--fa-text-muted)',
                        }}
                      >
                        Environment Variables ({Object.keys(inspectedImage.envVars).length})
                      </span>
                      <button
                        type="button"
                        className="fa-btn fa-btn-ghost fa-btn-sm"
                        onClick={() => {
                          const envText = Object.entries(inspectedImage.envVars)
                            .map(([k, v]) => `${k}=${v}`)
                            .join('\n');
                          copyText(envText, `env-${inspectedImage.id}`, 'env vars');
                        }}
                      >
                        {copiedKey === `env-${inspectedImage.id}` ? (
                          <Check size={12} />
                        ) : (
                          <Copy size={12} />
                        )}
                        <span>Copy .env</span>
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {Object.entries(inspectedImage.envVars).map(([key, val]) => (
                        <div
                          key={key}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '8px',
                            background: 'var(--fa-bg-surface)',
                            border: '1px solid var(--fa-border)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                          }}
                        >
                          <span
                            className="fa-mono"
                            style={{
                              fontSize: '12px',
                              fontWeight: 700,
                              color: 'var(--fa-cyan)',
                            }}
                          >
                            {key}
                          </span>
                          <span
                            className="fa-mono"
                            style={{
                              fontSize: '12px',
                              color: 'var(--fa-text-primary)',
                            }}
                          >
                            {val}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* FuzeKeys Vault Secrets */}
                  <div>
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: 'var(--fa-text-muted)',
                        marginBottom: '8px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <Lock size={12} style={{ color: 'var(--fa-warning)' }} />
                      <span>
                        FuzeKeys Vault Bindings ({inspectedImage.fuzeKeysSecrets.length})
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {inspectedImage.fuzeKeysSecrets.map((sec) => (
                        <div
                          key={sec.keyName}
                          style={{
                            padding: '10px 12px',
                            borderRadius: '9px',
                            background: 'var(--fa-bg-surface)',
                            border: '1px solid var(--fa-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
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
                              className="fa-mono"
                              style={{
                                fontSize: '12px',
                                fontWeight: 700,
                                color: 'var(--fa-text-primary)',
                              }}
                            >
                              {sec.keyName}
                            </span>
                            <span className="fa-chip warning fa-mono">{sec.secretRef}</span>
                          </div>
                          <div style={{ fontSize: '11.5px', color: 'var(--fa-text-secondary)' }}>
                            {sec.description}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {imageDrawerTab === 'limits' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {/* Sandbox Resource Limits */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: '10px',
                    }}
                  >
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        background: 'var(--fa-bg-surface)',
                        border: '1px solid var(--fa-border)',
                      }}
                    >
                      <div style={{ fontSize: '11px', color: 'var(--fa-text-muted)', fontWeight: 600 }}>
                        CPU Limit
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '17px',
                          fontWeight: 800,
                          color: 'var(--fa-text-primary)',
                          marginTop: '3px',
                        }}
                      >
                        {inspectedImage.sandboxing.cpuLimit} vCPU
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        background: 'var(--fa-bg-surface)',
                        border: '1px solid var(--fa-border)',
                      }}
                    >
                      <div style={{ fontSize: '11px', color: 'var(--fa-text-muted)', fontWeight: 600 }}>
                        Memory Limit
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '17px',
                          fontWeight: 800,
                          color: 'var(--fa-text-primary)',
                          marginTop: '3px',
                        }}
                      >
                        {inspectedImage.sandboxing.memoryLimit}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        background: 'var(--fa-bg-surface)',
                        border: '1px solid var(--fa-border)',
                      }}
                    >
                      <div style={{ fontSize: '11px', color: 'var(--fa-text-muted)', fontWeight: 600 }}>
                        Idle Auto-Shutdown TTL
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '17px',
                          fontWeight: 800,
                          color: 'var(--fa-warning)',
                          marginTop: '3px',
                        }}
                      >
                        {Math.round(inspectedImage.sandboxing.defaultTimeoutSeconds / 60)} min
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        background: 'var(--fa-bg-surface)',
                        border: '1px solid var(--fa-border)',
                      }}
                    >
                      <div style={{ fontSize: '11px', color: 'var(--fa-text-muted)', fontWeight: 600 }}>
                        Network Isolation
                      </div>
                      <div
                        className="fa-mono"
                        style={{
                          fontSize: '15px',
                          fontWeight: 700,
                          color: 'var(--fa-cyan)',
                          marginTop: '4px',
                        }}
                      >
                        {inspectedImage.sandboxing.networkIsolation}
                      </div>
                    </div>
                  </div>

                  {/* Event Bus Relay */}
                  <div
                    style={{
                      padding: '13px 14px',
                      borderRadius: '10px',
                      background: 'var(--fa-bg-surface)',
                      border: '1px solid var(--fa-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          color: 'var(--fa-text-muted)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                        }}
                      >
                        <Radio size={12} style={{ color: 'var(--fa-cyan)' }} />
                        <span>Centralized Event Bus</span>
                      </span>
                      <span className="fa-chip success">
                        {inspectedImage.eventBus.streamLlmChunks ? 'LLM Streaming On' : 'Buffered'}
                      </span>
                    </div>
                    <div className="fa-mono" style={{ fontSize: '12px', color: 'var(--fa-text-primary)' }}>
                      Channel: {inspectedImage.eventBus.channel}
                    </div>
                    <div className="fa-mono" style={{ fontSize: '11.5px', color: 'var(--fa-text-secondary)' }}>
                      Relay: {inspectedImage.eventBus.wsRelayUrl}
                    </div>
                  </div>

                  {/* Escalation Guardrails */}
                  <div
                    style={{
                      padding: '13px 14px',
                      borderRadius: '10px',
                      background: 'var(--fa-bg-surface)',
                      border: '1px solid var(--fa-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: 'var(--fa-text-muted)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <AlertTriangle size={12} style={{ color: 'var(--fa-warning)' }} />
                      <span>Human-in-the-Loop Escalation Limits</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
                      <span style={{ color: 'var(--fa-text-secondary)' }}>
                        Destructive Action Approval
                      </span>
                      <strong style={{ color: 'var(--fa-text-primary)' }}>
                        {inspectedImage.escalation.requiresApprovalForDestructive
                          ? 'Required'
                          : 'Auto-approved'}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
                      <span style={{ color: 'var(--fa-text-secondary)' }}>
                        Session Cost Escalation Threshold
                      </span>
                      <strong className="fa-mono" style={{ color: 'var(--fa-warning)' }}>
                        ${inspectedImage.escalation.costThresholdUsd.toFixed(2)} USD
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px' }}>
                      <span style={{ color: 'var(--fa-text-secondary)' }}>Escalation Target</span>
                      <strong style={{ color: 'var(--fa-text-primary)', textTransform: 'capitalize' }}>
                        {inspectedImage.escalation.escalateTo}
                      </strong>
                    </div>
                  </div>
                </div>
              )}
          </div>
        )}
      </SlideOverDrawer>

      {/* Modal: Create New Agent Template */}
      <StudioModal
        open={showNewTemplateModal}
        onClose={() => setShowNewTemplateModal(false)}
        title="Create Agent Template Blueprint"
        subtitle="Combine a verified container image runtime with network policies, connectors, and memory brains."
        maxWidth={640}
        ariaLabel="Create new agent template"
        footer={
          <>
            <button
              type="button"
              className="fa-btn"
              onClick={() => setShowNewTemplateModal(false)}
            >
              Cancel
            </button>
            <button type="submit" form="new-blueprint-form" className="fa-btn fa-btn-primary">
              <Plus size={14} />
              <span>Create Template</span>
            </button>
          </>
        }
      >
        <form
          id="new-blueprint-form"
          onSubmit={handleCreateBlueprintSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: '13px' }}
        >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Template Name *
                  </span>
                  <input
                    required
                    className="fa-input"
                    value={newBlueprintForm.name}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, name: e.target.value }))
                    }
                    placeholder="e.g., Security Compliance Auditor"
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Role Title
                  </span>
                  <input
                    className="fa-input"
                    value={newBlueprintForm.role}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, role: e.target.value }))
                    }
                    placeholder="e.g., AppSec Engineer"
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Category
                  </span>
                  <select
                    className="fa-select"
                    value={newBlueprintForm.category}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({
                        ...p,
                        category: e.target.value as AgentBlueprintTemplate['category'],
                      }))
                    }
                  >
                    <option value="development">Development</option>
                    <option value="devops">DevOps</option>
                    <option value="qa">QA</option>
                    <option value="security">Security</option>
                    <option value="marketing">Marketing</option>
                    <option value="management">Management</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Linked Container Image
                  </span>
                  <select
                    className="fa-select"
                    value={newBlueprintForm.imageTemplateId}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({
                        ...p,
                        imageTemplateId: e.target.value,
                      }))
                    }
                  >
                    {imageTemplates.map((img) => (
                      <option key={img.id} value={img.id}>
                        {img.name} ({img.id})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Default LLM Model
                  </span>
                  <select
                    className="fa-select"
                    value={newBlueprintForm.defaultModel}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, defaultModel: e.target.value }))
                    }
                  >
                    <option value="claude-sonnet-4-20250514">claude-sonnet-4-20250514</option>
                    <option value="claude-3-7-sonnet-20250219">claude-3-7-sonnet-20250219</option>
                    <option value="claude-3-5-haiku-20241022">claude-3-5-haiku-20241022</option>
                    <option value="gpt-4o">gpt-4o</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Network Policy
                  </span>
                  <select
                    className="fa-select"
                    value={newBlueprintForm.networkPolicy}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({
                        ...p,
                        networkPolicy: e.target
                          .value as AgentBlueprintTemplate['networkPolicy'],
                      }))
                    }
                  >
                    <option value="fuzefront-internal">FuzeFront Internal</option>
                    <option value="strict-isolated">Strict Isolated</option>
                    <option value="egress-allowlisted">Egress Allowlisted</option>
                    <option value="full-access">Full Access</option>
                  </select>
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                  Description
                </span>
                <input
                  className="fa-input"
                  value={newBlueprintForm.description}
                  onChange={(e) =>
                    setNewBlueprintForm((p) => ({ ...p, description: e.target.value }))
                  }
                  placeholder="Short summary of what agents deployed from this blueprint do"
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Skills (comma separated)
                  </span>
                  <input
                    className="fa-input"
                    value={newBlueprintForm.skillsCsv}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, skillsCsv: e.target.value }))
                    }
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Tools (comma separated)
                  </span>
                  <input
                    className="fa-input"
                    value={newBlueprintForm.toolsCsv}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, toolsCsv: e.target.value }))
                    }
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '12px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newBlueprintForm.attachWikiBrain}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, attachWikiBrain: e.target.checked }))
                    }
                  />
                  <span>Bind Engineering Wiki Brain</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newBlueprintForm.attachDesignBrain}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, attachDesignBrain: e.target.checked }))
                    }
                  />
                  <span>Bind Design System Brain</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newBlueprintForm.attachGithubConn}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, attachGithubConn: e.target.checked }))
                    }
                  />
                  <span>GitHub Connector</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newBlueprintForm.attachPostgresConn}
                    onChange={(e) =>
                      setNewBlueprintForm((p) => ({ ...p, attachPostgresConn: e.target.checked }))
                    }
                  />
                  <span>PostgreSQL Connector</span>
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                  System Prompt
                </span>
                <textarea
                  rows={3}
                  className="fa-textarea"
                  value={newBlueprintForm.systemPrompt}
                  onChange={(e) =>
                    setNewBlueprintForm((p) => ({ ...p, systemPrompt: e.target.value }))
                  }
                />
              </label>
        </form>
      </StudioModal>

      {/* Modal: Register Container Image */}
      <StudioModal
        open={showRegisterImageModal}
        onClose={() => setShowRegisterImageModal(false)}
        title="Register Container Image Runtime"
        subtitle="Define a rootless Kaniko-compatible OCI container runtime, resource limits, and FuzeKeys secret bindings."
        maxWidth={660}
        ariaLabel="Register container image"
        footer={
          <>
            <button
              type="button"
              className="fa-btn"
              onClick={() => setShowRegisterImageModal(false)}
            >
              Cancel
            </button>
            <button type="submit" form="register-image-form" className="fa-btn fa-btn-primary">
              <Plus size={14} />
              <span>Register Image</span>
            </button>
          </>
        }
      >
        <form
          id="register-image-form"
          onSubmit={handleRegisterImageSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: '13px' }}
        >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Runtime Name *
                  </span>
                  <input
                    required
                    className="fa-input"
                    value={newImageForm.name}
                    onChange={(e) =>
                      setNewImageForm((p) => ({ ...p, name: e.target.value }))
                    }
                    placeholder="e.g., Security Scanner Runtime"
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Category
                  </span>
                  <select
                    className="fa-select"
                    value={newImageForm.category}
                    onChange={(e) =>
                      setNewImageForm((p) => ({
                        ...p,
                        category: e.target.value as ImageTemplate['category'],
                      }))
                    }
                  >
                    <option value="development">Development</option>
                    <option value="devops">DevOps</option>
                    <option value="qa">QA</option>
                    <option value="security">Security</option>
                    <option value="marketing">Marketing</option>
                    <option value="management">Management</option>
                  </select>
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                  Registry Image Tag *
                </span>
                <input
                  required
                  className="fa-input fa-mono"
                  value={newImageForm.image}
                  onChange={(e) =>
                    setNewImageForm((p) => ({ ...p, image: e.target.value }))
                  }
                  placeholder="ghcr.io/izzywdev/fuzeagent/claude-runner-sec:latest"
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    CPU Limit
                  </span>
                  <input
                    className="fa-input fa-mono"
                    value={newImageForm.cpuLimit}
                    onChange={(e) =>
                      setNewImageForm((p) => ({ ...p, cpuLimit: e.target.value }))
                    }
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Memory Limit
                  </span>
                  <input
                    className="fa-input fa-mono"
                    value={newImageForm.memoryLimit}
                    onChange={(e) =>
                      setNewImageForm((p) => ({ ...p, memoryLimit: e.target.value }))
                    }
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    TTL (Minutes)
                  </span>
                  <input
                    type="number"
                    min={5}
                    max={240}
                    className="fa-input fa-mono"
                    value={newImageForm.timeoutMinutes}
                    onChange={(e) =>
                      setNewImageForm((p) => ({
                        ...p,
                        timeoutMinutes: Number(e.target.value) || 30,
                      }))
                    }
                  />
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    Event Bus Channel
                  </span>
                  <input
                    className="fa-input fa-mono"
                    value={newImageForm.eventBusChannel}
                    onChange={(e) =>
                      setNewImageForm((p) => ({ ...p, eventBusChannel: e.target.value }))
                    }
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                    FuzeKeys Vault Ref
                  </span>
                  <input
                    className="fa-input fa-mono"
                    value={newImageForm.secretRef}
                    onChange={(e) =>
                      setNewImageForm((p) => ({ ...p, secretRef: e.target.value }))
                    }
                  />
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                  Dockerfile
                </span>
                <textarea
                  rows={4}
                  className="fa-code-editor"
                  value={newImageForm.dockerfile}
                  onChange={(e) =>
                    setNewImageForm((p) => ({ ...p, dockerfile: e.target.value }))
                  }
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--fa-text-secondary)' }}>
                  Bootstrap Script (setup.sh)
                </span>
                <textarea
                  rows={3}
                  className="fa-code-editor"
                  value={newImageForm.setupScript}
                  onChange={(e) =>
                    setNewImageForm((p) => ({ ...p, setupScript: e.target.value }))
                  }
                />
              </label>
        </form>
      </StudioModal>

      {/* Toast Notification */}
      <ToastBanner
        message={toast?.message ?? null}
        tone={toast?.tone ?? 'info'}
        title={toast?.title}
        onDismiss={() => setToast(null)}
      />
    </div>
  );
};

export default TemplatesAndImagesGrid;
