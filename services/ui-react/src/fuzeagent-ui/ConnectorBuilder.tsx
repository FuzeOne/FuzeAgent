import { useCallback, useEffect, useState } from 'react';
import { Cable, Plus, RefreshCw, Webhook } from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type { StudioConnector } from '../services/studioApi';

interface ConnectorBuilderProps {
  organizationId: string;
}

function errorText(error: unknown): string {
  const detail = (error as { response?: { data?: { detail?: unknown } } } | null)?.response?.data?.detail;
  return typeof detail === 'string' ? detail : error instanceof Error ? error.message : 'Connector could not be saved.';
}

export default function ConnectorBuilder({ organizationId }: ConnectorBuilderProps) {
  const [connectors, setConnectors] = useState<StudioConnector[]>([]);
  const [name, setName] = useState('');
  const [type, setType] = useState<'mcp' | 'webhook'>('mcp');
  const [endpoint, setEndpoint] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setConnectors(await studioApi.listConnectors(organizationId));
    } catch (loadError) {
      setConnectors([]);
      setError(`Connectors could not be loaded: ${errorText(loadError)}`);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await studioApi.createConnector({
        name: name.trim(),
        type,
        endpoint: endpoint.trim(),
        description: description.trim(),
      }, organizationId);
      setName('');
      setEndpoint('');
      setDescription('');
      setNotice('Connector saved. It has not been contacted or enabled for runtime use.');
      await refresh();
    } catch (saveError) {
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="fa-stack" aria-label="Connector builder" style={{ display: 'grid', gap: 18 }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0 }}>Connector Builder</h1>
          <p style={{ margin: '6px 0 0', color: 'var(--fa-text-secondary)' }}>Create and manage MCP endpoint and webhook connector records.</p>
        </div>
        <button className="fa-btn" type="button" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>

      {error && <div className="fa-card" role="alert" style={{ padding: 14, color: 'var(--fa-danger)' }}>{error}</div>}
      {notice && <div className="fa-card" role="status" style={{ padding: 14, color: 'var(--fa-success)' }}>{notice}</div>}

      <form className="fa-card" onSubmit={(event) => void submit(event)} style={{ padding: 20, display: 'grid', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0 }}>Add a connector</h2>
          <p style={{ color: 'var(--fa-text-secondary)', margin: '6px 0 0' }}>Store an endpoint and its type. Authentication and live connection testing are not configured here.</p>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 12 }}>
          <label style={{ display: 'grid', gap: 6 }}>
            <span>Name</span>
            <input className="fa-input" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Build tools" />
          </label>
          <label style={{ display: 'grid', gap: 6 }}>
            <span>Connector type</span>
            <select className="fa-input" value={type} onChange={(event) => setType(event.target.value as 'mcp' | 'webhook')}>
              <option value="mcp">MCP server</option>
              <option value="webhook">Webhook</option>
            </select>
          </label>
        </div>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>{type === 'mcp' ? 'MCP server endpoint' : 'Webhook endpoint'}</span>
          <input className="fa-input" required type="url" maxLength={2048} value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="https://connector.example.com/mcp" />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span>Description <small>(optional)</small></span>
          <textarea className="fa-input" rows={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What this connector is for" />
        </label>
        <div>
          <button className="fa-btn fa-btn-primary" type="submit" disabled={saving || !name.trim() || !endpoint.trim()}>
            <Plus size={16} /> {saving ? 'Saving…' : 'Add connector'}
          </button>
        </div>
      </form>

      <section aria-labelledby="connector-list-title" style={{ display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h2 id="connector-list-title" style={{ margin: 0 }}>Connectors</h2>
          <span style={{ color: 'var(--fa-text-secondary)' }}>{connectors.length}</span>
        </div>
        {loading ? <div className="fa-card" style={{ padding: 20 }}>Loading connectors…</div> : null}
        {!loading && !error && connectors.length === 0 ? <div className="fa-card" style={{ padding: 20, color: 'var(--fa-text-secondary)' }}>No connectors have been added for this organization.</div> : null}
        {connectors.map((connector) => {
          const Icon = connector.type === 'mcp' ? Cable : Webhook;
          return (
            <article className="fa-card" key={connector.id} style={{ padding: 18, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <Icon size={18} aria-hidden="true" />
                <strong style={{ overflowWrap: 'anywhere' }}>{connector.name}</strong>
                <span style={{ border: '1px solid var(--fa-border)', borderRadius: 999, padding: '3px 9px', color: 'var(--fa-text-secondary)', fontSize: 12 }}>
                  {connector.type === 'mcp' ? 'MCP server' : 'Webhook'}
                </span>
              </div>
              <code style={{ color: 'var(--fa-text-secondary)', overflowWrap: 'anywhere' }}>{connector.endpoint}</code>
              {connector.description && <p style={{ margin: 0, color: 'var(--fa-text-secondary)' }}>{connector.description}</p>}
            </article>
          );
        })}
      </section>
    </section>
  );
}
