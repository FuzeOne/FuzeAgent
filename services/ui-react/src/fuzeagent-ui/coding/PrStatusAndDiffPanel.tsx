import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { studioApi } from '../../services/studioApi';
import type { CodingRunPrStatusResponse } from '../../services/studioApi';
import { StatusBadge } from '../components';
import type { StudioStatusValue } from '../components';

export interface PrStatusAndDiffPanelProps {
  runId: string;
  prNumber?: number | null;
  prUrl?: string | null;
}

function getPrBadgeProps(state: string): {
  status: StudioStatusValue;
  label: string;
} {
  const normalized = (state || '').toLowerCase();
  if (normalized === 'merged') return { status: 'online', label: 'Merged' };
  if (normalized === 'open') return { status: 'executing', label: 'Open PR' };
  if (normalized === 'closed') return { status: 'failed', label: 'Closed' };
  return { status: 'offline', label: state || 'Unknown' };
}

function renderCheckIcon(conclusion: string | null, status: string) {
  if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') {
    return <CheckCircle2 size={14} style={{ color: 'var(--fa-success)', flexShrink: 0 }} />;
  }
  if (
    conclusion === 'failure' ||
    conclusion === 'timed_out' ||
    conclusion === 'cancelled' ||
    conclusion === 'action_required'
  ) {
    return <XCircle size={14} style={{ color: 'var(--fa-danger)', flexShrink: 0 }} />;
  }
  if (status === 'in_progress' || status === 'queued') {
    return <Clock size={14} style={{ color: 'var(--fa-warning)', flexShrink: 0 }} />;
  }
  return <Clock size={14} style={{ color: 'var(--fa-text-muted)', flexShrink: 0 }} />;
}

export const PrStatusAndDiffPanel: React.FC<PrStatusAndDiffPanelProps> = ({
  runId,
  prNumber,
  prUrl,
}) => {
  const [data, setData] = useState<CodingRunPrStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});

  const fetchPrStatus = useCallback(async () => {
    if (!prNumber) return;
    setLoading(true);
    setError(null);
    try {
      const res = await studioApi.getCodingRunPrStatus(runId);
      setData(res);
      if (res.files.length > 0) {
        setExpandedFiles((prev) =>
          Object.keys(prev).length > 0 ? prev : { [res.files[0].filename]: true }
        );
      }
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
          ?.detail ||
        (err as { message?: string })?.message ||
        'Unable to load live Pull Request status from GitHub.';
      setError(detail);
    } finally {
      setLoading(false);
    }
  }, [prNumber, runId]);

  useEffect(() => {
    void fetchPrStatus();
  }, [fetchPrStatus]);

  if (!prNumber) {
    return (
      <div
        style={{
          padding: 18,
          borderRadius: 10,
          background: 'var(--fa-bg-elevated)',
          border: '1px solid var(--fa-border)',
          fontSize: 12.5,
          color: 'var(--fa-text-secondary)',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <GitPullRequest size={16} style={{ color: 'var(--fa-text-muted)', flexShrink: 0 }} />
        <span>
          No Pull Request has been opened for this run yet. Live CI checks and file diffs will
          appear here once the sandbox pushes its branch and opens a PR.
        </span>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <GitPullRequest size={15} style={{ color: 'var(--fa-accent)' }} />
          <strong style={{ fontSize: 13, color: 'var(--fa-text-primary)' }}>
            PR #{prNumber}
          </strong>
          {data && (
            <StatusBadge
              status={getPrBadgeProps(data.state).status}
              label={getPrBadgeProps(data.state).label}
              size="sm"
            />
          )}
          {data?.mergeable === true && (
            <span className="fa-chip success">
              <GitMerge size={11} />
              <span>Mergeable ({data.mergeable_state})</span>
            </span>
          )}
          {data?.mergeable === false && (
            <span className="fa-chip danger">
              <AlertTriangle size={11} />
              <span>Merge Conflict ({data.mergeable_state})</span>
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="fa-btn fa-btn-ghost fa-btn-sm"
            onClick={() => void fetchPrStatus()}
            disabled={loading}
          >
            {loading ? <Loader2 size={12} className="fa-spin" /> : <RefreshCw size={12} />}
            <span>{loading ? 'Syncing...' : 'Refresh PR'}</span>
          </button>
          {(data?.html_url || prUrl) && (
            <a
              href={data?.html_url || prUrl || '#'}
              target="_blank"
              rel="noopener noreferrer"
              className="fa-btn fa-btn-primary fa-btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <span>View on GitHub</span>
              <ExternalLink size={12} />
            </a>
          )}
        </div>
      </div>

      {error && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 9,
            background: 'var(--fa-danger-soft)',
            border: '1px solid rgba(242, 107, 122, 0.35)',
            color: 'var(--fa-danger)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <AlertTriangle size={14} style={{ flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}

      {loading && !data && (
        <div
          style={{
            padding: 20,
            borderRadius: 10,
            background: 'var(--fa-bg-elevated)',
            border: '1px solid var(--fa-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            fontSize: 12.5,
            color: 'var(--fa-text-secondary)',
          }}
        >
          <Loader2 size={15} className="fa-spin" />
          <span>Loading live Pull Request checks & diff from GitHub...</span>
        </div>
      )}

      {data && (
        <>
          {/* Branch & Diff Summary Strip */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--fa-bg-elevated)',
              border: '1px solid var(--fa-border)',
            }}
          >
            <span className="fa-chip fa-mono">
              <GitBranch size={11} />
              <span>
                {data.base_ref} ← {data.head_ref}
              </span>
            </span>
            <span className="fa-chip success fa-mono">+{data.additions}</span>
            <span className="fa-chip danger fa-mono">-{data.deletions}</span>
            <span className="fa-chip fa-mono">
              {data.changed_files} {data.changed_files === 1 ? 'file' : 'files'}
            </span>
            {data.head_sha && (
              <span className="fa-chip fa-mono" style={{ marginLeft: 'auto' }}>
                SHA {data.head_sha.slice(0, 8)}
              </span>
            )}
          </div>

          {/* CI Check Runs */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: 'var(--fa-text-secondary)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                }}
              >
                CI & Security Checks ({data.checks_summary.passed}/{data.checks_summary.total}{' '}
                passed)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {data.checks_summary.failed > 0 && (
                  <span className="fa-chip danger">{data.checks_summary.failed} failed</span>
                )}
                {data.checks_summary.pending > 0 && (
                  <span className="fa-chip cyan">{data.checks_summary.pending} pending</span>
                )}
              </div>
            </div>

            {data.checks.length === 0 ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: 'var(--fa-bg-elevated)',
                  border: '1px solid var(--fa-border)',
                  fontSize: 12,
                  color: 'var(--fa-text-muted)',
                }}
              >
                No CI check-runs reported yet for commit {data.head_sha.slice(0, 8)}.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {data.checks.map((chk) => (
                  <div
                    key={`${chk.name}-${chk.status}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--fa-bg-elevated)',
                      border: '1px solid var(--fa-border)',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      {renderCheckIcon(chk.conclusion, chk.status)}
                      <span
                        style={{
                          color: 'var(--fa-text-primary)',
                          fontWeight: 500,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {chk.name}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-text-muted)' }}>
                        {chk.conclusion || chk.status}
                      </span>
                      {chk.html_url && (
                        <a
                          href={chk.html_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: 'var(--fa-accent)', display: 'inline-flex' }}
                          aria-label={`Open ${chk.name} check details`}
                        >
                          <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Changed Files & Collapsible Diff Previews */}
          <div>
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                color: 'var(--fa-text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                marginBottom: 8,
              }}
            >
              Changed Files ({data.files.length})
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.files.map((file) => {
                const isExpanded = Boolean(expandedFiles[file.filename]);
                return (
                  <div
                    key={file.filename}
                    style={{
                      borderRadius: 9,
                      border: '1px solid var(--fa-border)',
                      background: 'var(--fa-bg-elevated)',
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedFiles((prev) => ({
                          ...prev,
                          [file.filename]: !prev[file.filename],
                        }))
                      }
                      style={{
                        width: '100%',
                        padding: '9px 12px',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--fa-text-primary)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <FileCode2 size={13} style={{ color: 'var(--fa-accent)', flexShrink: 0 }} />
                        <span
                          className="fa-mono"
                          style={{
                            fontSize: 12,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {file.filename}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-success)' }}>
                          +{file.additions}
                        </span>
                        <span className="fa-mono" style={{ fontSize: 11, color: 'var(--fa-danger)' }}>
                          -{file.deletions}
                        </span>
                      </div>
                    </button>

                    {isExpanded && (
                      <div style={{ borderTop: '1px solid var(--fa-border)' }}>
                        {file.patch ? (
                          <pre
                            className="fa-mono"
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              background: 'var(--fa-code-bg)',
                              fontSize: 11,
                              lineHeight: 1.5,
                              maxHeight: 280,
                              overflow: 'auto',
                              whiteSpace: 'pre',
                            }}
                          >
                            {file.patch.split('\n').map((line, idx) => {
                              const color = line.startsWith('+')
                                ? '#86efac'
                                : line.startsWith('-')
                                  ? '#fca5a5'
                                  : line.startsWith('@@')
                                    ? '#93c5fd'
                                    : '#cbd5e1';
                              return (
                                <div key={`${file.filename}-l-${idx}`} style={{ color }}>
                                  {line}
                                </div>
                              );
                            })}
                          </pre>
                        ) : (
                          <div
                            style={{
                              padding: '10px 12px',
                              fontSize: 11.5,
                              color: 'var(--fa-text-muted)',
                            }}
                          >
                            Binary or oversized file diff — view full patch on GitHub.
                          </div>
                        )}
                        {file.patch_truncated && (
                          <div
                            style={{
                              padding: '6px 12px',
                              fontSize: 11,
                              color: 'var(--fa-warning)',
                              background: 'var(--fa-bg-elevated)',
                              borderTop: '1px solid var(--fa-border)',
                            }}
                          >
                            Patch preview truncated for readability. Open on GitHub for full diff.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
