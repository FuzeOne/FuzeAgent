// FuzeAgent Studio 3.0 — Unified Application Modules & Flows
export { OrgChartFlowCanvas } from './OrgChartFlowCanvas';
export type { OrgChartFlowCanvasProps } from './OrgChartFlowCanvas';

export { AgentsGridView } from './AgentsGridView';
export type { AgentsGridViewProps } from './AgentsGridView';

export { TemplatesAndImagesGrid } from './TemplatesAndImagesGrid';
export type { TemplatesAndImagesGridProps } from './TemplatesAndImagesGrid';

export { OrchestratorChatStudio } from './OrchestratorChatStudio';
export type { OrchestratorChatStudioProps } from './OrchestratorChatStudio';

export { AgentEnvSetupStudio } from './AgentEnvSetupStudio';
export type { AgentEnvSetupStudioProps } from './AgentEnvSetupStudio';

export { IntegrationsAndCodingStudio } from './IntegrationsAndCodingStudio';
export type { IntegrationsAndCodingStudioProps } from './IntegrationsAndCodingStudio';

export { ProjectsWorkspace } from './ProjectsWorkspace';
export type { ProjectsWorkspaceProps } from './ProjectsWorkspace';

export { CommandPalette } from './CommandPalette';
export type { CommandPaletteProps } from './CommandPalette';

// Approved UX Flows 06, 08, 09, 10
export { MultiAgentTaskOrchestration } from './MultiAgentTaskOrchestration';
export { MultimodalS3Uploader } from './MultimodalS3Uploader';
export { MultiTierContextPipeline } from './MultiTierContextPipeline';
export { AgentPersonaAvatarStudio } from './AgentPersonaAvatarStudio';
export { default as SkillBuilder } from './SkillBuilder';
export { default as Marketplace } from './Marketplace';
export { default as ProvidersTab } from './ProvidersTab';
export { default as EnvironmentBuilder } from './EnvironmentBuilder';
export { default as ConnectorBuilder } from './ConnectorBuilder';

// Reusable UI Primitives & Backend-Hydrated Studio Hook
export * from './components';
export { useStudioState } from './hooks/useStudioState';
export type {
  UseStudioStateResult,
  StudioToastState,
  AgentEnvMetaPatch,
} from './hooks/useStudioState';

// Unified Studio Data Types & Helpers
export * from './studioTypes';
