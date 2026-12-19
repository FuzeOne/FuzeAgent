import React, { useEffect, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import type { CodingRunRecord, RetryCodingRunPayload } from '../../services/studioApi';
import { StudioModal } from '../components';

export interface CodingRunRetryModalProps {
  run: CodingRunRecord | null;
  modelOptions: Array<{ id: string; label: string; hint: string }>;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (runId: string, overrides: RetryCodingRunPayload) => Promise<void>;
}

export const CodingRunRetryModal: React.FC<CodingRunRetryModalProps> = ({
  run,
  modelOptions,
  isSubmitting,
  onClose,
  onConfirm,
}) => {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('claude-sonnet-4-20250514');
  const [executionTarget, setExecutionTarget] = useState<'k8s-sandbox' | 'orchestrator-worker'>(
    'k8s-sandbox'
  );

  useEffect(() => {
    if (!run) return;
    setTitle(run.title || '');
    setPrompt(run.prompt || '');
    setModel(run.model || 'claude-sonnet-4-20250514');
    setExecutionTarget(
      run.execution_target === 'orchestrator-worker' ? 'orchestrator-worker' : 'k8s-sandbox'
    );
  }, [run]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!run) return;
    await onConfirm(run.id, {
      title: title.trim() || run.title,
      prompt: prompt.trim() || run.prompt,
      model,
      execution_target: executionTarget,
    });
  };

  return (
    <StudioModal
      open={Boolean(run)}
      onClose={onClose}
      title="Retry Autonomous Coding Run"
      subtitle={
        run ? `Creates a fresh branch off ${run.repo} (${run.base_branch}) from ${run.id}` : undefined
      }
      maxWidth={580}
      footer={
        <>
          <button type="button" className="fa-btn fa-btn-sm" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </button>
          <button
            type="submit"
            form="fa-retry-coding-run-form"
            className="fa-btn fa-btn-primary fa-btn-sm"
            disabled={isSubmitting || !prompt.trim()}
          >
            {isSubmitting ? <Loader2 size={13} className="fa-spin" /> : <RotateCcw size={13} />}
            <span>{isSubmitting ? 'Launching Retry...' : 'Launch Retry Run'}</span>
          </button>
        </>
      }
    >
      <form
        id="fa-retry-coding-run-form"
        onSubmit={(e) => void handleSubmit(e)}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div>
          <label
            htmlFor="fa-retry-title"
            style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}
          >
            Pull Request Title
          </label>
          <input
            id="fa-retry-title"
            type="text"
            className="fa-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label
              htmlFor="fa-retry-model"
              style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}
            >
              Claude Model
            </label>
            <select
              id="fa-retry-model"
              className="fa-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {modelOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="fa-retry-target"
              style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}
            >
              Execution Target
            </label>
            <select
              id="fa-retry-target"
              className="fa-input"
              value={executionTarget}
              onChange={(e) =>
                setExecutionTarget(
                  e.target.value === 'orchestrator-worker' ? 'orchestrator-worker' : 'k8s-sandbox'
                )
              }
            >
              <option value="k8s-sandbox">Kubernetes Sandbox Pod</option>
              <option value="orchestrator-worker">Orchestrator Claude SDK Worker</option>
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="fa-retry-prompt"
            style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}
          >
            Engineering Prompt
          </label>
          <textarea
            id="fa-retry-prompt"
            className="fa-input"
            rows={5}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            required
            style={{ resize: 'vertical', lineHeight: 1.5 }}
          />
        </div>
      </form>
    </StudioModal>
  );
};
