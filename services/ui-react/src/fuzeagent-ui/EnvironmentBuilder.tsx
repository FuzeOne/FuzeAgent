import { useState } from 'react';
import { Layers, Shield, Sliders, Terminal } from 'lucide-react';
import AgentEnvSetupStudio from './AgentEnvSetupStudio';
import TemplatesAndImagesGrid from './TemplatesAndImagesGrid';
import SandboxesView from '../components/SandboxesView';
import type { AgentEnvSetupStudioProps } from './AgentEnvSetupStudio';
import AgentTerminalsPanel from './AgentTerminalsPanel';

type EnvironmentArea = 'agent' | 'templates' | 'sandboxes' | 'terminals';

interface EnvironmentBuilderProps extends AgentEnvSetupStudioProps {
  onDeployFromBlueprint: () => void;
}

export default function EnvironmentBuilder({ onDeployFromBlueprint, ...props }: EnvironmentBuilderProps) {
  const [area, setArea] = useState<EnvironmentArea>('agent');
  const tabs: Array<{ id: EnvironmentArea; label: string; icon: typeof Sliders }> = [
    { id: 'agent', label: 'Agent environments', icon: Sliders },
    { id: 'templates', label: 'Templates & images', icon: Layers },
    { id: 'sandboxes', label: 'Sandboxes', icon: Shield },
    { id: 'terminals', label: 'Agent terminals', icon: Terminal },
  ];

  return (
    <section className="fa-stack" aria-label="Environment builder" style={{ display: 'grid', gap: 16 }}>
      <nav className="fa-tabs" aria-label="Environment builder sections" role="tablist">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={area === id}
            className={`fa-tab${area === id ? ' active' : ''}`}
            onClick={() => setArea(id)}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </nav>
      <div role="tabpanel" aria-label={tabs.find((tab) => tab.id === area)?.label}>
        {area === 'agent' && <AgentEnvSetupStudio {...props} />}
        {area === 'templates' && (
          <TemplatesAndImagesGrid
            onDeployFromBlueprint={onDeployFromBlueprint}
            onConfigureEnvFromImage={() => setArea('agent')}
          />
        )}
        {area === 'sandboxes' && <SandboxesView />}
        {area === 'terminals' && (
          <AgentTerminalsPanel agents={props.agents} organizationId={props.organizationId ?? 'org_default'} />
        )}
      </div>
    </section>
  );
}
