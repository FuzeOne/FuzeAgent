import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Send, X } from 'lucide-react';
import { studioApi } from '../services/studioApi';
import type { StudioChatMessage } from '../services/studioApi';
import type { StudioAgent } from '../fuzeagent-ui/studioTypes';

function chatErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const response = (error as { response?: { data?: { detail?: unknown } } }).response;
    if (typeof response?.data?.detail === 'string') return response.data.detail;
  }
  return error instanceof Error ? error.message : fallback;
}

export interface AgentChatPanelProps {
  agent: Pick<StudioAgent, 'id' | 'humanName' | 'roleTitle'> & { tools?: string[] } | null;
  organizationId: string;
  onClose: () => void;
}

export default function AgentChatPanel({ agent, organizationId, onClose }: AgentChatPanelProps) {
  const [mode, setMode] = useState<'float' | 'dock'>('float');
  const [messages, setMessages] = useState<StudioChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);

  const loadMessages = useCallback(async () => {
    if (!agent) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextMessages = await studioApi.listPlainAgentChatMessages(agent.id, organizationId);
      if (requestId === requestRef.current) setMessages(nextMessages);
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(chatErrorMessage(err, 'Could not load this conversation.'));
      }
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [agent, organizationId]);

  useEffect(() => {
    setMessages([]);
    setDraft('');
    void loadMessages();
    return () => { requestRef.current += 1; };
  }, [loadMessages]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, loading, sending]);

  const sendMessage = async () => {
    const content = draft.trim();
    if (!agent || !content || sending) return;
    setSending(true);
    setError(null);
    setDraft('');
    try {
      await studioApi.sendPlainAgentChatMessage(agent.id, content, organizationId);
      await loadMessages();
    } catch (err) {
      setDraft(content);
      // Restore the draft and refresh in case another tab changed the thread.
      await loadMessages();
      setError(chatErrorMessage(err, 'The message could not be sent.'));
    } finally {
      setSending(false);
    }
  };

  if (!agent) return null;
  const terminalConnected = (agent.tools || []).includes('agent_environment_terminal');

  return (
    <section
      className={`fa-agent-chat fa-agent-chat--${mode}`}
      aria-label={`Chat with ${agent.humanName}`}
      aria-live="polite"
    >
      <header className="fa-agent-chat__header">
        <div className="fa-agent-chat__identity">
          <div className="fa-agent-chat__avatar" aria-hidden="true">{agent.humanName.trim().charAt(0).toUpperCase()}</div>
          <div className="fa-agent-chat__title-wrap">
            <strong>{agent.humanName}</strong>
            <span>{agent.roleTitle} · {terminalConnected ? 'Isolated terminal connected' : 'Plain model chat'}</span>
          </div>
        </div>
        <div className="fa-agent-chat__header-actions">
          <button
            type="button"
            className="fa-agent-chat__icon-button"
            onClick={() => setMode((current) => current === 'float' ? 'dock' : 'float')}
            aria-label={mode === 'float' ? 'Dock chat panel' : 'Float chat panel'}
            title={mode === 'float' ? 'Dock panel' : 'Float panel'}
          >
            {mode === 'float' ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
          </button>
          <button type="button" className="fa-agent-chat__icon-button" onClick={onClose} aria-label="Close chat">
            <X size={17} />
          </button>
        </div>
      </header>

      <div className="fa-agent-chat__scope-note">
        {terminalConnected
          ? 'This conversation is saved to your workspace. The agent can use its isolated Ubuntu terminal when you ask it to run commands.'
          : 'This conversation is saved to your workspace. No skills or tools are connected.'}
      </div>

      <div className="fa-agent-chat__messages" ref={scrollRef} aria-label="Conversation messages">
        {loading && messages.length === 0 && <div className="fa-agent-chat__state">Loading conversation…</div>}
        {!loading && messages.length === 0 && !error && (
          <div className="fa-agent-chat__empty">
            <span className="fa-agent-chat__empty-mark">✦</span>
            <strong>Start a conversation</strong>
            <span>Chat with the model configured for {agent.humanName}.</span>
          </div>
        )}
        {messages.map((message) => (
          <article key={message.id} className={`fa-agent-chat__message fa-agent-chat__message--${message.role === 'user' ? 'user' : 'assistant'}`}>
            <div className="fa-agent-chat__message-meta">
              <strong>{message.role === 'user' ? 'You' : agent.humanName}</strong>
              <time>{message.timestamp}</time>
            </div>
            <div className="fa-agent-chat__message-content">{message.content}</div>
            {!!message.toolCalls?.length && (
              <details className="fa-agent-chat__tool-calls">
                <summary>{message.toolCalls.length} terminal action{message.toolCalls.length === 1 ? '' : 's'}</summary>
                {message.toolCalls.map((call, index) => (
                  <div className="fa-agent-chat__tool-call" key={call.id || `${message.id}-${index}`}>
                    <code>{call.command || call.toolName}</code>
                    <span className={call.status === 'error' ? 'is-error' : 'is-success'}>{call.status || 'completed'}</span>
                    {call.output && <pre>{call.output}</pre>}
                  </div>
                ))}
              </details>
            )}
          </article>
        ))}
        {sending && <div className="fa-agent-chat__state">{agent.humanName} is responding…</div>}
      </div>

      {error && <div className="fa-agent-chat__error" role="alert">{error}</div>}
      <form
        className="fa-agent-chat__composer"
        onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}
      >
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void sendMessage();
            }
          }}
          placeholder={`Message ${agent.humanName}…`}
          aria-label="Message"
          rows={2}
          maxLength={12000}
          disabled={sending}
        />
        <button type="submit" disabled={!draft.trim() || sending} aria-label="Send message" title="Send message">
          <Send size={16} />
        </button>
      </form>
      <div className="fa-agent-chat__composer-hint">Enter to send · Shift+Enter for a new line</div>
    </section>
  );
}
