import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Cpu, LoaderCircle, Pencil, Plus, RefreshCw, Save, Trash2, X, XCircle } from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type { StudioAgent, StudioProvider } from './studioTypes';

export interface ProvidersTabProps {
  organizationId: string;
  agents: StudioAgent[];
}

interface ProviderDraft {
  id?: string;
  name: string;
  model: string;
  credentialProvider: string;
  enabled: boolean;
}

interface ProviderTestResult {
  ok: boolean;
  message: string;
}

function providerErrorMessage(error: unknown): string {
  const response = (error as { response?: { data?: { detail?: unknown } } } | null)?.response;
  return typeof response?.data?.detail === 'string'
    ? response.data.detail
    : error instanceof Error ? error.message : 'Provider changes could not be saved.';
}

function providerTestFailureMessage(error: unknown): string {
  const response = (error as { response?: { data?: { detail?: unknown } } } | null)?.response;
  return typeof response?.data?.detail === 'string'
    ? response.data.detail
    : 'Connection test failed. Check provider configuration and try again.';
}

export function ProvidersTab({ organizationId, agents }: ProvidersTabProps) {
  const [providers, setProviders] = useState<StudioProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProviders(await studioApi.listProviders(organizationId));
    } catch (loadError) {
      setError(`Provider records could not be loaded: ${providerErrorMessage(loadError)}`);
      setProviders([]);
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers]
  );

  const beginCreate = () => {
    setError(null);
    setDraft({ name: '', model: 'openrouter/free', credentialProvider: 'openrouter', enabled: false });
  };

  const beginEdit = (provider: StudioProvider) => {
    setError(null);
    setDraft({
      id: provider.id,
      name: provider.name,
      model: provider.model || '',
      credentialProvider: provider.credential_provider || '',
      enabled: provider.enabled,
    });
  };

  const saveProvider = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: draft.name.trim(),
        model: draft.model.trim(),
        credential_provider: draft.credentialProvider.trim() || null,
        enabled: draft.enabled,
      };
      if (draft.id) await studioApi.updateProvider(draft.id, payload, organizationId);
      else await studioApi.createProvider(payload, organizationId);
      setDraft(null);
      await refresh();
    } catch (saveError) {
      setError(`Provider was not saved: ${providerErrorMessage(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteProvider = async (provider: StudioProvider, assignedCount: number) => {
    if (provider.id === 'default' || provider.id === 'openrouter-free' || assignedCount > 0 || deletingId) return;
    if (!window.confirm(`Delete provider “${provider.name}”? This only removes the provider record; credential integrations are kept.`)) return;
    setDeletingId(provider.id);
    setError(null);
    try {
      await studioApi.deleteProvider(provider.id, organizationId);
      setProviders((current) => current.filter((item) => item.id !== provider.id));
    } catch (deleteError) {
      setError(`Provider was not deleted: ${providerErrorMessage(deleteError)}`);
    } finally {
      setDeletingId(null);
    }
  };

  const testProvider = async (provider: StudioProvider) => {
    if (testingProviderId) return;
    setTestingProviderId(provider.id);
    setTestResults((current) => ({ ...current, [provider.id]: { ok: false, message: 'Testing connection…' } }));
    try {
      const result = await studioApi.testProvider(organizationId, provider.id);
      setTestResults((current) => ({
        ...current,
        [provider.id]: { ok: true, message: `Connection succeeded in ${result.latency_ms} ms.` },
      }));
    } catch (testError) {
      setTestResults((current) => ({
        ...current,
        [provider.id]: { ok: false, message: providerTestFailureMessage(testError) },
      }));
    } finally {
      setTestingProviderId(null);
    }
  };

  return (
    <section style={{ display: 'grid', gap: 18 }} aria-label="Chat providers">
      <header
        className="fa-card fa-card-seam"
        style={{ padding: '18px 20px', display: 'flex', gap: 14, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="fa-icon-box accent"><Cpu size={18} /></span>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, color: 'var(--fa-text-primary)' }}>Chat Providers</h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--fa-text-secondary)' }}>
              OpenRouter-compatible provider settings. Credentials remain in the encrypted integrations store.
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="fa-btn fa-btn-primary" type="button" onClick={beginCreate} disabled={Boolean(draft)}><Plus size={14} />Add provider</button>
          <button className="fa-btn" type="button" onClick={() => void refresh()} disabled={loading}><RefreshCw size={14} />Refresh</button>
        </div>
      </header>

      {error && <div className="fa-card" role="alert" style={{ padding: 14, color: 'var(--fa-danger)' }}>{error}</div>}

      {draft && <form className="fa-card" onSubmit={(event) => void saveProvider(event)} style={{ padding: 18, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h3 style={{ margin: 0, color: 'var(--fa-text-primary)', fontSize: 15 }}>{draft.id ? 'Edit provider' : 'Add provider'}</h3>
          {draft.id && <span className="fa-chip">{draft.id}</span>}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 12 }}>
          <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Provider name
            <input className="fa-input" required maxLength={120} value={draft.name} onChange={(event) => setDraft((value) => value && ({ ...value, name: event.target.value }))} />
          </label>
          <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Model
            <input className="fa-input" required maxLength={200} value={draft.model} onChange={(event) => setDraft((value) => value && ({ ...value, model: event.target.value }))} placeholder="openrouter/free" />
          </label>
          <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Credential integration reference
            <input className="fa-input" maxLength={128} value={draft.credentialProvider} onChange={(event) => setDraft((value) => value && ({ ...value, credentialProvider: event.target.value }))} placeholder="openrouter" />
          </label>
          <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Provider type
            <input className="fa-input" value="OpenRouter-compatible" readOnly aria-readonly="true" />
          </label>
        </div>
        <p style={{ margin: 0, color: 'var(--fa-text-secondary)', fontSize: 12 }}>
          API keys are not entered or displayed here. Manage them in encrypted Integrations. Requests use the approved OpenRouter endpoint.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--fa-text-primary)', fontSize: 13 }}>
          <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft((value) => value && ({ ...value, enabled: event.target.checked }))} />
          Enable this provider for assigned agents
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="fa-btn fa-btn-primary" type="submit" disabled={saving || !draft.name.trim() || !draft.model.trim()}>
            {saving ? <LoaderCircle size={14} className="fa-spin" /> : <Save size={14} />}{saving ? 'Saving…' : 'Save provider'}
          </button>
          <button className="fa-btn" type="button" onClick={() => setDraft(null)} disabled={saving}><X size={14} />Cancel</button>
        </div>
      </form>}

      {loading ? (
        <div className="fa-card" style={{ padding: 20, color: 'var(--fa-text-secondary)' }}>Loading providers…</div>
      ) : providers.length === 0 ? (
        <div className="fa-card" style={{ padding: 20, color: 'var(--fa-text-secondary)' }}>No providers are configured for this organization.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 14 }}>
          {providers.map((provider) => {
            const assignedAgents = agents.filter((agent) => agent.providerId === provider.id);
            const builtIn = provider.id === 'default' || provider.id === 'openrouter-free';
            const deleting = deletingId === provider.id;
            return (
              <article className="fa-card" key={provider.id} style={{ padding: 18, display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15, color: 'var(--fa-text-primary)' }}>{provider.name}</h3>
                    <div className="fa-mono" style={{ marginTop: 5, fontSize: 11, color: 'var(--fa-text-secondary)' }}>{provider.id} · {provider.provider_type}</div>
                  </div>
                  <span className={`fa-chip ${provider.enabled ? 'success' : 'warning'}`}>{provider.enabled ? 'Enabled' : 'Disabled'}</span>
                </div>
                <div style={{ display: 'grid', gap: 7, fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Model:</strong> {provider.model || 'Not set'}</div>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Credential reference:</strong> {provider.credential_provider || 'None'}</div>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Assigned agents:</strong> {assignedAgents.length}</div>
                </div>
                {assignedAgents.length > 0 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{assignedAgents.map((agent) => <span className="fa-chip" key={agent.id}>{agent.humanName}</span>)}</div>}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button className="fa-btn" type="button" onClick={() => void testProvider(provider)} disabled={testingProviderId !== null} aria-label={`Test ${provider.name} connection`}>
                    {testingProviderId === provider.id ? <LoaderCircle size={14} className="fa-spin" /> : <RefreshCw size={14} />}
                    {testingProviderId === provider.id ? 'Testing…' : 'Test connection'}
                  </button>
                  {testResults[provider.id] && <span role="status" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: testResults[provider.id].ok ? 'var(--fa-success)' : 'var(--fa-danger)', fontSize: 12 }}>
                    {testResults[provider.id].ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}{testResults[provider.id].message}
                  </span>}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="fa-btn" type="button" onClick={() => beginEdit(provider)} disabled={Boolean(draft)}><Pencil size={14} />Edit</button>
                  <button className="fa-btn" type="button" onClick={() => void deleteProvider(provider, assignedAgents.length)} disabled={builtIn || assignedAgents.length > 0 || deleting || Boolean(draft)} title={builtIn ? 'Built-in providers are protected' : assignedAgents.length ? 'Reassign agents before deleting' : undefined}>
                    {deleting ? <LoaderCircle size={14} className="fa-spin" /> : <Trash2 size={14} />}{deleting ? 'Deleting…' : 'Delete'}
                  </button>
                </div>
                {builtIn && <p style={{ margin: 0, color: 'var(--fa-text-secondary)', fontSize: 11 }}>Built-in provider; it can be edited or disabled but not deleted.</p>}
                {!builtIn && assignedAgents.length > 0 && <p style={{ margin: 0, color: 'var(--fa-text-secondary)', fontSize: 11 }}>Reassign these agents before deleting this provider.</p>}
              </article>
            );
          })}
        </div>
      )}

      <section className="fa-card" style={{ padding: 18 }} aria-label="Agent provider assignments">
        <h3 style={{ margin: '0 0 12px', color: 'var(--fa-text-primary)', fontSize: 14 }}>Agent assignments</h3>
        {agents.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--fa-text-secondary)', fontSize: 12 }}>No agents are available in this organization.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 420, fontSize: 12 }}>
              <thead><tr>
                <th style={{ textAlign: 'left', padding: '8px 10px', color: 'var(--fa-text-secondary)', borderBottom: '1px solid var(--fa-border)' }}>Agent</th>
                <th style={{ textAlign: 'left', padding: '8px 10px', color: 'var(--fa-text-secondary)', borderBottom: '1px solid var(--fa-border)' }}>Provider</th>
                <th style={{ textAlign: 'left', padding: '8px 10px', color: 'var(--fa-text-secondary)', borderBottom: '1px solid var(--fa-border)' }}>Model</th>
              </tr></thead>
              <tbody>{agents.map((agent) => {
                const provider = providerById.get(agent.providerId || '');
                return <tr key={agent.id}>
                  <td style={{ padding: '10px', borderBottom: '1px solid var(--fa-border)' }}>
                    <strong style={{ color: 'var(--fa-text-primary)' }}>{agent.humanName}</strong>
                    <span style={{ display: 'block', marginTop: 2, color: 'var(--fa-text-secondary)' }}>{agent.roleTitle}</span>
                  </td>
                  <td style={{ padding: '10px', borderBottom: '1px solid var(--fa-border)', color: 'var(--fa-text-primary)' }}>{provider?.name || agent.providerId || 'Unassigned'}</td>
                  <td className="fa-mono" style={{ padding: '10px', borderBottom: '1px solid var(--fa-border)', color: 'var(--fa-text-secondary)' }}>{provider?.model || 'Not configured'}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}

export default ProvidersTab;
