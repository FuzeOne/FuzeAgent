import { useEffect, useMemo, useState } from 'react';
import { Play, Plus, RefreshCw, Square } from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type { AgentTerminal, AgentEnvironmentStatus } from '../services/studioApi';
import type { StudioAgent } from './studioTypes';

interface Props {
  agents: StudioAgent[];
  organizationId: string;
}

export default function AgentTerminalsPanel({ agents, organizationId }: Props) {
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [environment, setEnvironment] = useState<AgentEnvironmentStatus | null>(null);
  const [terminals, setTerminals] = useState<AgentTerminal[]>([]);
  const [terminalId, setTerminalId] = useState('');
  const [command, setCommand] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selectedAgent = useMemo(() => agents.find((agent) => agent.id === agentId), [agents, agentId]);

  async function refresh() {
    if (!agentId) return;
    setBusy(true);
    setError('');
    try {
      const [nextEnvironment, nextTerminals] = await Promise.all([
        studioApi.getAgentEnvironment(agentId, organizationId),
        studioApi.listAgentTerminals(agentId, organizationId),
      ]);
      setEnvironment(nextEnvironment);
      setTerminals(nextTerminals);
      if (!terminalId && nextTerminals[0]) setTerminalId(nextTerminals[0].id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load agent environment');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    setEnvironment(null);
    setTerminals([]);
    setTerminalId('');
    setOutput('');
    void refresh();
    // refresh uses the latest selected agent and organization.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, organizationId]);

  async function openTerminal() {
    const id = `terminal-${Date.now().toString(36)}`;
    setBusy(true);
    setError('');
    try {
      await studioApi.openAgentTerminal(agentId, id, organizationId);
      setTerminalId(id);
      await refresh();
      setOutput(await studioApi.getAgentTerminalOutput(agentId, id, organizationId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open terminal');
    } finally {
      setBusy(false);
    }
  }

  async function runCommand(event: React.FormEvent) {
    event.preventDefault();
    if (!terminalId || !command.trim()) return;
    setBusy(true);
    setError('');
    try {
      setOutput(await studioApi.runAgentTerminalCommand(agentId, terminalId, command, organizationId));
      setCommand('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Command failed');
    } finally {
      setBusy(false);
    }
  }

  async function closeTerminal() {
    if (!terminalId) return;
    setBusy(true);
    setError('');
    try {
      await studioApi.closeAgentTerminal(agentId, terminalId, organizationId);
      setTerminalId('');
      setOutput('');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not close terminal');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="fa-card" aria-label="Agent environment terminals" style={{ display: 'grid', gap: 16 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0 }}>Agent terminals</h2>
          <p style={{ margin: '6px 0 0', color: 'var(--fa-text-muted, #94a3b8)' }}>
            Persistent tmux sessions in each agent&apos;s isolated container.
          </p>
        </div>
        <button type="button" className="fa-btn fa-btn-ghost" disabled={busy || !agentId} onClick={() => void refresh()}>
          <RefreshCw size={15} /> Refresh
        </button>
      </header>

      <label style={{ display: 'grid', gap: 6 }}>
        <span>Agent</span>
        <select className="fa-select" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
          {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.humanName || agent.id}</option>)}
        </select>
      </label>

      <div className="fa-card" style={{ padding: 14 }}>
        <strong>{selectedAgent?.humanName || 'Selected agent'} environment</strong>
        <div style={{ marginTop: 8, color: 'var(--fa-text-muted, #94a3b8)' }}>
          {environment ? `${environment.phase}${environment.ready ? ' · Ready' : ' · Starting'}` : 'Checking environment…'}
          {environment?.podName ? ` · ${environment.podName}` : ''}
        </div>
        <div style={{ marginTop: 8, fontSize: 13 }}>
          Ubuntu 24.04 · separate Linux namespaces · cgroup CPU/memory limits · network blocked · non-root · no added capabilities
        </div>
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--fa-text-muted, #94a3b8)' }}>
          Workspace and terminal data last for the lifetime of this pod.
        </div>
      </div>

      {error && <div role="alert" className="fa-card" style={{ borderColor: 'var(--fa-danger, #ef4444)', color: 'var(--fa-danger, #ef4444)' }}>{error}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <label style={{ minWidth: 220, flex: '1 1 240px', display: 'grid', gap: 6 }}>
          <span>Terminal session</span>
          <select className="fa-select" value={terminalId} onChange={(event) => setTerminalId(event.target.value)}>
            <option value="">Choose a terminal</option>
            {terminals.map((terminal) => <option key={terminal.id} value={terminal.id}>{terminal.id}</option>)}
          </select>
        </label>
        <button type="button" className="fa-btn fa-btn-accent" disabled={busy || !agentId} onClick={() => void openTerminal()}>
          <Plus size={15} /> New terminal
        </button>
        <button type="button" className="fa-btn fa-btn-ghost" disabled={busy || !terminalId} onClick={() => void closeTerminal()}>
          <Square size={14} /> Close
        </button>
      </div>

      <form onSubmit={runCommand} style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <label style={{ flex: '1 1 320px', display: 'grid', gap: 6 }}>
          <span>Command</span>
          <input className="fa-input fa-mono" value={command} onChange={(event) => setCommand(event.target.value)} placeholder="pwd && ls -la" disabled={!terminalId || busy} />
        </label>
        <button type="submit" className="fa-btn fa-btn-accent" disabled={!terminalId || busy || !command.trim()}>
          <Play size={15} /> Run
        </button>
      </form>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <strong>Terminal output</strong>
          {terminalId && <button type="button" className="fa-btn fa-btn-ghost" disabled={busy} onClick={() => void studioApi.getAgentTerminalOutput(agentId, terminalId, organizationId).then(setOutput).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Could not read terminal output'))}>Refresh output</button>}
        </div>
        <pre style={{ minHeight: 180, maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, padding: 14, borderRadius: 8, background: '#090d16', color: '#dbeafe', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13 }}>{output || 'Open a terminal to begin.'}</pre>
      </div>
    </section>
  );
}
