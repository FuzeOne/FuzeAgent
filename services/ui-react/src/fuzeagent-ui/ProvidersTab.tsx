import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Cpu, LoaderCircle, RefreshCw, XCircle } from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type { StudioAgent, StudioProvider } from './studioTypes';

export interface ProvidersTabProps {
  organizationId: string;
  agents: StudioAgent[];
}

interface ProviderTestResult {
  ok: boolean;
  message: string;
}

function providerTestFailureMessage(error: unknown): string {
  const response = (error as { response?: { data?: { detail?: unknown } } } | null)?.response;
  const detail = response?.data?.detail;
  return typeof detail === 'string'
    ? detail
    : 'Connection test failed. Check provider configuration and try again.';
}

export function ProvidersTab({ organizationId, agents }: ProvidersTabProps) {
  const [providers, setProviders] = useState<StudioProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProviders(await studioApi.listProviders(organizationId));
    } catch {
      setError('Provider records could not be loaded. Try refreshing the tab.');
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

  const testProvider = async (provider: StudioProvider) => {
    if (testingProviderId) return;
    setTestingProviderId(provider.id);
    setTestResults((current) => ({ ...current, [provider.id]: { ok: false, message: 'Testing connection…' } }));
    try {
      const result = await studioApi.testProvider(organizationId, provider.id);
      setTestResults((current) => ({
        ...current,
        [provider.id]: {
          ok: true,
          message: `Connection succeeded in ${result.latency_ms} ms.`,
        },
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
              Organization provider records and their agent assignments. Credentials remain in the encrypted integrations store.
            </p>
          </div>
        </div>
        <button className="fa-btn" type="button" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={14} /> Refresh
        </button>
      </header>

      {error && <div className="fa-card" role="alert" style={{ padding: 14, color: 'var(--fa-danger)' }}>{error}</div>}
      {loading ? (
        <div className="fa-card" style={{ padding: 20, color: 'var(--fa-text-secondary)' }}>Loading providers…</div>
      ) : providers.length === 0 ? (
        <div className="fa-card" style={{ padding: 20, color: 'var(--fa-text-secondary)' }}>No providers are configured for this organization.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 14 }}>
          {providers.map((provider) => {
            const assignedAgents = agents.filter((agent) => agent.providerId === provider.id);
            return (
              <article className="fa-card" key={provider.id} style={{ padding: 18, display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15, color: 'var(--fa-text-primary)' }}>{provider.name}</h3>
                    <div className="fa-mono" style={{ marginTop: 5, fontSize: 11, color: 'var(--fa-text-secondary)' }}>{provider.id} · {provider.provider_type}</div>
                  </div>
                  <span className={`fa-chip ${provider.enabled ? 'success' : 'warning'}`}>
                    {provider.enabled ? 'Enabled' : 'Not configured'}
                  </span>
                </div>
                <div style={{ display: 'grid', gap: 7, fontSize: 12, color: 'var(--fa-text-secondary)' }}>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Model:</strong> {provider.model || 'Not set'}</div>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Credential reference:</strong> {provider.credential_provider || 'None'}</div>
                  <div><strong style={{ color: 'var(--fa-text-primary)' }}>Assigned agents:</strong> {assignedAgents.length}</div>
                </div>
                {assignedAgents.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {assignedAgents.map((agent) => <span className="fa-chip" key={agent.id}>{agent.humanName}</span>)}
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    className="fa-btn"
                    type="button"
                    onClick={() => void testProvider(provider)}
                    disabled={testingProviderId !== null}
                    aria-label={`Test ${provider.name} connection`}
                  >
                    {testingProviderId === provider.id
                      ? <LoaderCircle size={14} className="fa-spin" />
                      : <RefreshCw size={14} />}
                    {testingProviderId === provider.id ? 'Testing…' : 'Test connection'}
                  </button>
                  {testResults[provider.id] && (
                    <span
                      role="status"
                      aria-live="polite"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        color: testResults[provider.id].ok ? 'var(--fa-success)' : 'var(--fa-danger)',
                        fontSize: 12,
                      }}
                    >
                      {testResults[provider.id].ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                      {testResults[provider.id].message}
                    </span>
                  )}
                </div>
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
                  <td style={{ padding: '10px', borderBottom: '1px solid var(--fa-border)', color: 'var(--fa-text-primary)' }}>
                    {provider?.name || agent.providerId || 'Unassigned'}
                  </td>
                  <td className="fa-mono" style={{ padding: '10px', borderBottom: '1px solid var(--fa-border)', color: 'var(--fa-text-secondary)' }}>
                    {provider?.model || 'Not configured'}
                  </td>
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
