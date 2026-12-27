import React, { useState, useRef, useEffect, useMemo } from 'react';
import { 
  Send, 
  Plus, 
  Search, 
  ExternalLink, 
  Sparkles, 
  PanelRightClose, 
  PanelRightOpen,
  Activity,
  Cpu,
  Clock,
  Layers
} from 'lucide-react';
import { 
  Button, 
  Badge, 
  SandboxStatusBadge, 
  AgentChatBubble, 
  StreamingThoughtIndicator,
  TerminalLogWindow
} from '../design-system';
import { AGENT_PERSONAS } from '../components/MultiAgentChatWorkspace';
import type { AgentPersona } from '../components/MultiAgentChatWorkspace';
import { studioApi } from '../services/studioApi';

interface ChatMessage {
  id: string;
  role: 'user' | 'agent' | 'system';
  content: string;
  timestamp: string;
  thought?: string;
  toolCall?: { tool: string; output: string };
  customCard?: {
    type: string;
    payload: Record<string, unknown>;
  };
}

interface ChatThread {
  id: string;
  title: string;
  agentId: string;
  lastMessage: string;
  updatedAt: string;
  pinned?: boolean;
}

const THREADS_STORAGE_KEY = 'fuzeagent_chat_threads_v1';
const ACTIVE_THREAD_STORAGE_KEY = 'fuzeagent_active_chat_thread_v1';

function loadStoredThreads(): ChatThread[] {
  try {
    const value = localStorage.getItem(THREADS_STORAGE_KEY);
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStoredThreads(threads: ChatThread[]) {
  try {
    localStorage.setItem(THREADS_STORAGE_KEY, JSON.stringify(threads));
  } catch {
    // The message history remains on the server if browser storage is unavailable.
  }
}

function loadActiveThreadId(threads: ChatThread[]): string {
  try {
    const storedId = localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
    if (storedId && threads.some(thread => thread.id === storedId)) return storedId;
  } catch {
    // Fall back to the first saved thread.
  }
  return threads[0]?.id || '';
}

function toChatMessage(message: { id: string; role: string; content: string; timestamp?: string; thought?: string; toolCalls?: Array<{ command?: string; output?: string; toolName?: string }> }): ChatMessage {
  return {
    id: message.id,
    role: message.role === 'user' ? 'user' : message.role === 'system' ? 'system' : 'agent',
    content: message.content,
    timestamp: message.timestamp || '',
    thought: message.thought,
    toolCall: message.toolCalls?.[0]
      ? { tool: message.toolCalls[0].toolName || message.toolCalls[0].command || 'tool', output: message.toolCalls[0].output || '' }
      : undefined,
  };
}

const AVAILABLE_MODELS = [
  { id: 'claude-3-7-sonnet', name: 'Claude 3.7 Sonnet (Hybrid Reasoning)' },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro (Multimodal Agentic)' },
  { id: 'deepseek-r1-qwen', name: 'DeepSeek R1 Distill (Fast Reasoning)' },
  { id: 'gpt-4o', name: 'GPT-4o (Omni Realtime)' },
];

export const StandaloneChatPage: React.FC = () => {
  const [threads, setThreads] = useState<ChatThread[]>(loadStoredThreads);
  const [activeThreadId, setActiveThreadId] = useState<string>(() => loadActiveThreadId(loadStoredThreads()));
  const [messagesByThread, setMessagesByThread] = useState<Record<string, ChatMessage[]>>({});
  const [selectedAgent, setSelectedAgent] = useState<AgentPersona>(AGENT_PERSONAS[0]);
  const [selectedModel, setSelectedModel] = useState<string>('claude-3-7-sonnet');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [input, setInput] = useState<string>('');
  const [isThinking, setIsThinking] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [streamingThought, setStreamingThought] = useState<string | null>(null);
  const [showRightDrawer, setShowRightDrawer] = useState<boolean>(true);
  const sandboxLogs = [
    '[sandbox-init] Container runtime gVisor v2.1 sandbox attached',
    '[brain-store] Ingested org_global context (1,420 tokens)',
    '[brain-store] Ingested cross_functional context for domain (frontend/devops)',
    '[bus] Listening on /ws/agents/stream',
  ];

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const currentThread = threads.find(t => t.id === activeThreadId);
  const currentMessages = useMemo(
    () => messagesByThread[activeThreadId] || [],
    [activeThreadId, messagesByThread],
  );

  // Synchronize persona with thread
  useEffect(() => {
    if (currentThread) {
      const found = AGENT_PERSONAS.find(a => a.id === currentThread.agentId);
      if (found) setSelectedAgent(found);
    }
  }, [currentThread]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [currentMessages, isThinking, streamingThought]);

  useEffect(() => {
    if (!activeThreadId) return;
    let cancelled = false;
    studioApi.listChatMessages(activeThreadId)
      .then(messages => {
        if (!cancelled) {
          setMessagesByThread(prev => ({ ...prev, [activeThreadId]: messages.map(toChatMessage) }));
        }
      })
      .catch(error => console.error('Failed to load conversation messages:', error));
    return () => { cancelled = true; };
  }, [activeThreadId]);

  useEffect(() => {
    if (threads.length > 0) return;
    const newThread: ChatThread = {
      id: `thread_${crypto.randomUUID()}`,
      title: 'New Conversation',
      agentId: AGENT_PERSONAS[0].id,
      lastMessage: '',
      updatedAt: new Date().toISOString(),
    };
    const next = [newThread];
    saveStoredThreads(next);
    try { localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, newThread.id); } catch { /* ignore */ }
    setThreads(next);
    setActiveThreadId(newThread.id);
  }, [threads.length]);

  const handleCreateNewThread = () => {
    const newId = `thread_${crypto.randomUUID()}`;
    const newThread: ChatThread = {
      id: newId,
      title: 'New Conversation',
      agentId: selectedAgent.id,
      lastMessage: '',
      updatedAt: new Date().toISOString(),
    };
    setThreads(prev => {
      const next = [newThread, ...prev];
      saveStoredThreads(next);
      return next;
    });
    try { localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, newId); } catch { /* ignore */ }
    setActiveThreadId(newId);
    setMessagesByThread(prev => ({ ...prev, [newId]: [] }));
  };

  const handlePopoutWindow = () => {
    const popoutUrl = window.location.pathname.includes('/chat/window')
      ? window.location.href
      : `${window.location.origin}/chat/window`;
    window.open(popoutUrl, 'FuzeAgentChatWindow', 'width=1240,height=880,menubar=no,toolbar=no');
  };

  const handleSend = async () => {
    if (!input.trim() || isThinking || !activeThreadId) return;
    const userText = input.trim();
    setInput('');
    setChatError(null);
    setIsThinking(true);
    setStreamingThought(`Formulating reasoning trace across ${selectedAgent.name} and resolving brain hierarchy...`);

    try {
      const result = await studioApi.sendChatMessage({
        thread_id: activeThreadId,
        agent_id: selectedAgent.id,
        content: userText,
      });
      const replyText = typeof result?.reply_message?.content === 'string'
        ? result.reply_message.content.trim()
        : '';
      if (!replyText) {
        setChatError('No response was generated. The chat backend returned no reply; retry when it is available.');
        setInput(userText);
        return;
      }

      const sentMessages = [result.user_message, result.reply_message].map(toChatMessage);
      setMessagesByThread(prev => ({
        ...prev,
        [activeThreadId]: [...(prev[activeThreadId] || []), ...sentMessages],
      }));
      setThreads(prev => {
        const next = prev.map(thread => thread.id === activeThreadId
          ? { ...thread, lastMessage: replyText.slice(0, 60), updatedAt: new Date().toISOString() }
          : thread);
        saveStoredThreads(next);
        return next;
      });
    } catch (error) {
      console.error('Failed to send message:', error);
      setChatError('Chat backend request failed. No response was generated; retry when the connection is available.');
      setInput(userText);
    } finally {
      setIsThinking(false);
      setStreamingThought(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const filteredThreads = threads.filter(t =>
    t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    t.lastMessage.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const actionChips = [
    { label: '🕒 Time in LA', prompt: 'What is the current time in Los Angeles?' },
    { label: '🧪 Run pytest', prompt: 'Run the pytest test suite for brain CRUD and MCP endpoints' },
    { label: '🧠 Query Brains', prompt: 'Inspect our multi-tier brain hierarchy and cross-functional domains' },
    { label: '☸️ kubectl pods', prompt: 'Check all active agent sandbox pods in fuzeagent namespace' },
  ];

  return (
    <div className="flex h-screen w-screen bg-[#07090e] text-slate-100 overflow-hidden font-sans selection:bg-indigo-500/30 selection:text-indigo-200">
      {/* --------------------------------------------------------------------- */}
      {/* LEFT SIDEBAR: Threads & Personas                                       */}
      {/* --------------------------------------------------------------------- */}
      <aside className="w-72 flex-shrink-0 border-r border-[#1a2233] bg-[#0b0f19] flex flex-col justify-between">
        <div className="flex flex-col h-full overflow-hidden">
          {/* Header */}
          <div className="p-4 border-b border-[#1a2233] flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-cyan-400 flex items-center justify-center shadow-lg shadow-indigo-500/20 font-bold text-sm">
                ⚡
              </div>
              <div>
                <h1 className="text-sm font-bold tracking-tight text-white flex items-center gap-1.5">
                  FuzeAgent <span className="text-[10px] uppercase font-mono px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">Chat</span>
                </h1>
                <p className="text-[10px] text-slate-400">Standalone Window</p>
              </div>
            </div>

            <Button
              variant="secondary"
              size="sm"
              onClick={handleCreateNewThread}
              className="h-8 w-8 p-0 rounded-lg flex items-center justify-center text-slate-300 hover:text-white"
              title="New Chat"
            >
              <Plus className="w-4 h-4" />
            </Button>
          </div>

          {/* Search */}
          <div className="p-3 border-b border-[#1a2233]/70">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                placeholder="Search conversations..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full bg-[#131a29] border border-[#232d42] rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500/60 transition-all"
              />
            </div>
          </div>

          {/* Thread list */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-2 py-1">
              Conversations
            </div>
            {filteredThreads.map(thread => {
              const isActive = thread.id === activeThreadId;
              const persona = AGENT_PERSONAS.find(a => a.id === thread.agentId);

              return (
                <button
                  key={thread.id}
                  onClick={() => {
                    setActiveThreadId(thread.id);
                    try { localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, thread.id); } catch { /* ignore */ }
                  }}
                  className={`w-full text-left p-2.5 rounded-xl transition-all flex items-start gap-2.5 border ${
                    isActive
                      ? 'bg-gradient-to-r from-indigo-950/60 to-slate-900 border-indigo-500/40 text-white shadow-md'
                      : 'border-transparent text-slate-400 hover:bg-[#131b2b] hover:text-slate-200'
                  }`}
                >
                  <div className="text-base mt-0.5">{persona?.emoji || '💬'}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1 mb-0.5">
                      <span className="text-xs font-semibold truncate text-slate-200">
                        {thread.title}
                      </span>
                      <span className="text-[10px] text-slate-500 whitespace-nowrap">
                        {thread.updatedAt}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate">
                      {thread.lastMessage}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Persona selector in footer */}
          <div className="p-3 border-t border-[#1a2233] bg-[#0c111e]">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-2">
              Active Persona
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {AGENT_PERSONAS.map(persona => {
                const isSelected = persona.id === selectedAgent.id;
                return (
                  <button
                    key={persona.id}
                    onClick={() => {
                      setSelectedAgent(persona);
                      setThreads(prev => {
                        const next = prev.map(t =>
                          t.id === activeThreadId ? { ...t, agentId: persona.id } : t
                        );
                        saveStoredThreads(next);
                        return next;
                      });
                    }}
                    className={`p-2 rounded-lg text-center border transition-all flex flex-col items-center gap-1 ${
                      isSelected
                        ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                        : 'bg-[#141b2a] border-[#222c3f] text-slate-400 hover:text-white'
                    }`}
                  >
                    <span className="text-base">{persona.emoji}</span>
                    <span className="text-[10px] font-medium truncate w-full">{persona.name.split(' ')[0]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </aside>

      {/* --------------------------------------------------------------------- */}
      {/* MAIN CHAT WORKSPACE AREA                                              */}
      {/* --------------------------------------------------------------------- */}
      <main className="flex-1 flex flex-col min-w-0 bg-[#07090e]">
        {/* Workspace Top Bar */}
        <header className="h-14 border-b border-[#1a2233] bg-[#0b0f19]/90 backdrop-blur px-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-xl">{selectedAgent.emoji}</span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-white">{selectedAgent.name}</h2>
                <Badge variant="outline" className="text-[10px] border-indigo-500/30 text-indigo-300">
                  {selectedAgent.role}
                </Badge>
              </div>
              <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>Connected to multi-tier Brain memory & Orchestrator Event Bus</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Model Selector */}
            <select
              value={selectedModel}
              onChange={e => setSelectedModel(e.target.value)}
              className="bg-[#131a29] border border-[#232d42] text-xs text-slate-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500"
            >
              {AVAILABLE_MODELS.map(model => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>

            {/* Sandbox Status Badge */}
            <SandboxStatusBadge status="running" label="Cluster: Healthy (1/1)" />

            {/* Popout Window Button */}
            <Button
              variant="secondary"
              size="sm"
              onClick={handlePopoutWindow}
              className="h-8 px-2.5 text-xs flex items-center gap-1.5 text-slate-300 hover:text-white"
              title="Popout into standalone window"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Popout</span>
            </Button>

            {/* Right Drawer Toggle */}
            <button
              onClick={() => setShowRightDrawer(prev => !prev)}
              className="p-1.5 rounded-lg border border-[#232d42] bg-[#131a29] text-slate-400 hover:text-white transition-colors"
              title={showRightDrawer ? 'Hide Telemetry' : 'Show Telemetry'}
            >
              {showRightDrawer ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Message Feed Area */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-4">
          {currentMessages.map(msg => (
            <AgentChatBubble
              key={msg.id}
              id={msg.id}
              role={msg.role}
              content={msg.content}
              timestamp={msg.timestamp}
              agentName={selectedAgent.name}
              agentEmoji={selectedAgent.emoji}
              thought={msg.thought}
              toolCall={msg.toolCall}
            />
          ))}
          {chatError && (
            <div role="alert" className="mx-4 my-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {chatError}
            </div>
          )}

          {isThinking && (
            <div className="my-3">
              <StreamingThoughtIndicator 
                agentName={selectedAgent.name}
                agentEmoji={selectedAgent.emoji}
                thought={streamingThought || 'Thinking...'} 
              />
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Floating Action Chips & Composer */}
        <div className="p-4 border-t border-[#1a2233] bg-[#0b0f19]/80 backdrop-blur">
          {/* Action Chips */}
          <div className="flex items-center gap-2 mb-3 overflow-x-auto pb-1 scrollbar-none">
            {actionChips.map((chip, idx) => (
              <button
                key={idx}
                onClick={() => {
                  setInput(chip.prompt);
                  textareaRef.current?.focus();
                }}
                className="text-xs px-3 py-1.5 rounded-full border border-[#232d42] bg-[#121927] hover:border-indigo-500/50 hover:bg-indigo-950/30 text-slate-300 hover:text-white transition-all whitespace-nowrap flex items-center gap-1.5"
              >
                <span>{chip.label}</span>
              </button>
            ))}
          </div>

          {/* Composer Input Box */}
          <div className="relative rounded-2xl border border-[#232d42] bg-[#101624] focus-within:border-indigo-500/60 focus-within:ring-2 focus-within:ring-indigo-500/20 transition-all p-3 shadow-xl">
            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`Message ${selectedAgent.name}... (Press Enter to send, Shift+Enter for new line)`}
              className="w-full bg-transparent text-sm text-slate-100 placeholder-slate-500 resize-none focus:outline-none pr-12 leading-relaxed"
            />

            <div className="flex items-center justify-between pt-2 border-t border-[#1c2436] text-[11px] text-slate-500">
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1 text-slate-400">
                  <Sparkles className="w-3 h-3 text-indigo-400" />
                  <span>Dual MCP & Cross-Brain Active</span>
                </span>
                <span>•</span>
                <span>Model: {selectedModel}</span>
              </div>

              <Button
                variant="primary"
                size="sm"
                onClick={handleSend}
                disabled={!input.trim() || isThinking}
                className="h-8 px-3 rounded-xl flex items-center gap-1.5 bg-gradient-to-r from-indigo-600 to-cyan-500 hover:from-indigo-500 hover:to-cyan-400 text-white font-medium shadow-md shadow-indigo-500/20 disabled:opacity-50"
              >
                <span>Send</span>
                <Send className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </main>

      {/* --------------------------------------------------------------------- */}
      {/* RIGHT DRAWER: Multi-Tier Brain Hierarchy & Sandbox Telemetry          */}
      {/* --------------------------------------------------------------------- */}
      {showRightDrawer && (
        <aside className="w-80 flex-shrink-0 border-l border-[#1a2233] bg-[#0b0f19] flex flex-col justify-between overflow-hidden">
          <div className="flex flex-col h-full overflow-y-auto p-4 space-y-5">
            {/* Header */}
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-indigo-400" />
                <span>Brain Architecture</span>
              </h3>
              <Badge variant="outline" className="text-[10px] text-cyan-400 border-cyan-500/30">
                4 Tiers Resolved
              </Badge>
            </div>

            {/* Multi-Tier Brain Hierarchy Cards */}
            <div className="space-y-2">
              <div className="p-3 rounded-xl border border-indigo-500/30 bg-indigo-950/20">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-indigo-300">1. Persona Memory</span>
                  <span className="text-[10px] font-mono text-slate-400">scope: agent</span>
                </div>
                <p className="text-xs text-slate-200 font-semibold">{selectedAgent.name} Memory</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Session history, persona directives, workspace keys</p>
              </div>

              <div className="p-3 rounded-xl border border-cyan-500/30 bg-cyan-950/20">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-cyan-300">2. Cross-Functional Brain</span>
                  <span className="text-[10px] font-mono text-slate-400">scope: cross_functional</span>
                </div>
                <p className="text-xs text-slate-200 font-semibold">
                  {selectedAgent.id === 'react-dev' ? 'Frontend Cross-Brain (chat-ui, DS)' : 'DevOps/Backend Cross-Brain'}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">Shared across all UI / Infra agents globally</p>
              </div>

              <div className="p-3 rounded-xl border border-slate-700/60 bg-slate-900/40">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-slate-300">3. Team Brain</span>
                  <span className="text-[10px] font-mono text-slate-400">scope: team</span>
                </div>
                <p className="text-xs text-slate-200 font-semibold">Platform & Core Team</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Microfrontend shell & orchestration rules</p>
              </div>

              <div className="p-3 rounded-xl border border-slate-700/60 bg-slate-900/40">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-slate-300">4. Organization Global</span>
                  <span className="text-[10px] font-mono text-slate-400">scope: org</span>
                </div>
                <p className="text-xs text-slate-200 font-semibold">FuzeGlobal Architecture Wiki</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Master system topology & compliance policies</p>
              </div>
            </div>

            {/* Sandbox Telemetry */}
            <div className="pt-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 mb-2.5">
                <Activity className="w-4 h-4 text-emerald-400" />
                <span>Sandbox Telemetry</span>
              </h4>

              <div className="grid grid-cols-2 gap-2 text-xs mb-3">
                <div className="p-2.5 rounded-lg border border-[#1f283d] bg-[#121927]">
                  <span className="text-[10px] text-slate-400 flex items-center gap-1 mb-1">
                    <Cpu className="w-3 h-3 text-cyan-400" /> CPU Allocation
                  </span>
                  <span className="font-mono font-bold text-slate-200">1.8 / 4.0 Cores</span>
                </div>
                <div className="p-2.5 rounded-lg border border-[#1f283d] bg-[#121927]">
                  <span className="text-[10px] text-slate-400 flex items-center gap-1 mb-1">
                    <Clock className="w-3 h-3 text-emerald-400" /> Latency
                  </span>
                  <span className="font-mono font-bold text-slate-200">14ms relay</span>
                </div>
              </div>

              <TerminalLogWindow
                title="Container Sandbox Logs"
                logs={sandboxLogs}
                height="180px"
              />
            </div>
          </div>
        </aside>
      )}
    </div>
  );
};
