import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Clock3,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  X,
} from 'lucide-react'
import { studioApi, type StudioTaskRecord } from '../services/studioApi'

type TaskAgent = { id: string; name: string }
type TaskDraft = { title: string; description: string; agentId: string }

export interface TasksViewProps {
  organizationId: string
  agents?: TaskAgent[]
}

const statusLabel: Record<string, string> = {
  pending: 'Queued',
  queued: 'Queued',
  running: 'Running',
  in_progress: 'Running',
  completed: 'Completed',
  failed: 'Failed',
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const response = (error as { response?: { data?: { detail?: unknown } } }).response
    if (typeof response?.data?.detail === 'string') return response.data.detail
  }
  return error instanceof Error ? error.message : 'The task could not be completed.'
}

function taskAgentId(task: StudioTaskRecord): string | undefined {
  const legacy = task as StudioTaskRecord & { agentId?: string; agent_id?: string }
  return task.assignedAgentId || legacy.agentId || legacy.agent_id || undefined
}

const TasksView: React.FC<TasksViewProps> = ({ organizationId, agents = [] }) => {
  const [tasks, setTasks] = useState<StudioTaskRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<TaskDraft>({ title: '', description: '', agentId: '' })
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [agentId, setAgentId] = useState('')

  const loadTasks = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    setLoadError(null)
    try {
      const records = await studioApi.listTasks(organizationId, showArchived)
      setTasks(records)
    } catch (error) {
      setLoadError(errorMessage(error))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [organizationId, showArchived])

  useEffect(() => {
    void loadTasks()
  }, [loadTasks])

  const sortedTasks = useMemo(
    () => [...tasks].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)),
    [tasks]
  )

  const counts = useMemo(() => ({
    queued: tasks.filter((task) => ['pending', 'queued'].includes(task.status)).length,
    running: tasks.filter((task) => ['running', 'in_progress'].includes(task.status)).length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    failed: tasks.filter((task) => task.status === 'failed').length,
  }), [tasks])

  const createTask = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!title.trim() || !prompt.trim()) return

    setSaving(true)
    setActionError(null)
    try {
      const agent = agents.find((item) => item.id === agentId)
      const task = await studioApi.createTask({
        title: title.trim(),
        description: prompt.trim(),
        organization_id: organizationId,
        ...(agentId ? {
          agentId,
          assignedAgentId: agentId,
          assignedAgentName: agent?.name || agentId,
          assignedPods: [agentId],
        } : { assignedPods: [] }),
        status: 'pending',
        progress: 0,
        logs: [],
      })
      setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)])
      setTitle('')
      setPrompt('')
      setAgentId('')
    } catch (error) {
      setActionError(`Task was not saved: ${errorMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const beginEdit = (task: StudioTaskRecord) => {
    setEditingTaskId(task.id)
    setEditDraft({
      title: task.title,
      description: task.description || '',
      agentId: taskAgentId(task) || '',
    })
    setActionError(null)
  }

  const saveEdit = async (task: StudioTaskRecord) => {
    if (!editDraft.title.trim() || saving) return
    const selectedAgent = agents.find((agent) => agent.id === editDraft.agentId)
    setSaving(true)
    setActionError(null)
    try {
      const updated = await studioApi.updateTask(task.id, {
        title: editDraft.title.trim(),
        description: editDraft.description.trim(),
        agentId: editDraft.agentId || null,
        agent_id: editDraft.agentId || null,
        assignedAgentId: editDraft.agentId || null,
        assignedAgentName: selectedAgent?.name || (editDraft.agentId || null),
        assignedPods: editDraft.agentId ? [editDraft.agentId] : [],
      }, organizationId)
      setTasks((current) => current.map((item) => item.id === task.id ? updated : item))
      setEditingTaskId(null)
    } catch (error) {
      setActionError(`Task was not updated: ${errorMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const archiveTask = async (task: StudioTaskRecord) => {
    if (task.status === 'in_progress' || task.status === 'running' || runningTaskId === task.id) return
    if (!window.confirm(`Archive “${task.title}”? Its result and history will be kept and can be restored.`)) return
    setActionError(null)
    try {
      await studioApi.deleteTask(task.id, organizationId)
      setTasks((current) => current.filter((item) => item.id !== task.id))
    } catch (error) {
      setActionError(`Task was not archived: ${errorMessage(error)}`)
    }
  }

  const restoreTask = async (task: StudioTaskRecord) => {
    setActionError(null)
    try {
      await studioApi.restoreTask(task.id, organizationId)
      setTasks((current) => current.filter((item) => item.id !== task.id))
    } catch (error) {
      setActionError(`Task was not restored: ${errorMessage(error)}`)
    }
  }

  const runTask = async (task: StudioTaskRecord) => {
    const assignedAgent = taskAgentId(task)
    if (!assignedAgent || runningTaskId) return

    setRunningTaskId(task.id)
    setActionError(null)
    const now = new Date().toISOString()
    const startedLog = `[${now}] Sent to ${task.assignedAgentName || assignedAgent} as a plain model chat request.`

    try {
      const running = await studioApi.updateTask(task.id, {
        status: 'in_progress',
        progress: 10,
        errorMessage: '',
        logs: [...(task.logs || []), startedLog],
      }, organizationId)
      setTasks((current) => current.map((item) => item.id === task.id ? running : item))

      const response = await studioApi.sendPlainAgentChatMessage(
        assignedAgent,
        `Task: ${task.title}\n\n${task.description}\n\nProvide your result in this reply. Do not claim to use tools, skills, or external systems.`,
        organizationId
      )
      const result = response.reply_message?.content || 'The agent returned an empty response.'
      const completed = await studioApi.updateTask(task.id, {
        status: 'completed',
        progress: 100,
        result,
        errorMessage: '',
        logs: [...(running.logs || []), `[${new Date().toISOString()}] Agent response saved.`],
      }, organizationId)
      setTasks((current) => current.map((item) => item.id === task.id ? completed : item))
    } catch (error) {
      const message = errorMessage(error)
      setActionError(`Task failed: ${message}`)
      try {
        const failed = await studioApi.updateTask(task.id, {
          status: 'failed',
          errorMessage: message,
          logs: [...(task.logs || []), `[${new Date().toISOString()}] Failed: ${message}`],
        }, organizationId)
        setTasks((current) => current.map((item) => item.id === task.id ? failed : item))
      } catch {
        setActionError(`Task failed and its status could not be saved: ${message}`)
      }
    } finally {
      setRunningTaskId(null)
    }
  }

  const badgeStyle = (status: string): React.CSSProperties => {
    const tone = status === 'completed'
      ? ['#34d399', 'rgba(52, 211, 153, .12)']
      : status === 'failed'
        ? ['#f26b7a', 'rgba(242, 107, 122, .12)']
        : ['#e7b65c', 'rgba(231, 182, 92, .12)']
    return {
      color: tone[0],
      background: tone[1],
      border: `1px solid ${tone[0]}55`,
      borderRadius: 999,
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '4px 9px',
      fontSize: 12,
      fontWeight: 650,
    }
  }

  return (
    <section className="fa-tasks-view" style={{ display: 'grid', gap: 20, maxWidth: 1180, margin: '0 auto' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <p style={{ margin: '0 0 5px', color: 'var(--fa-text-secondary)', fontSize: 12 }}>TASK ORCHESTRATION</p>
          <h1 style={{ margin: 0, color: 'var(--fa-text-primary)', fontSize: 24 }}>Tasks</h1>
          <p style={{ margin: '7px 0 0', color: 'var(--fa-text-secondary)', fontSize: 14 }}>
            Assign a request to an agent and track its saved response.
          </p>
        </div>
        <button className="fa-btn" type="button" onClick={() => void loadTasks(true)} disabled={refreshing || loading}>
          <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /> Refresh
        </button>
      </header>

      {!showArchived && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10 }}>
        {([['Queued', counts.queued], ['Running', counts.running], ['Completed', counts.completed], ['Failed', counts.failed]] as const).map(([label, count]) => (
          <div className="fa-card" key={label} style={{ padding: '13px 15px' }}>
            <div style={{ color: 'var(--fa-text-secondary)', fontSize: 12 }}>{label}</div>
            <div style={{ color: 'var(--fa-text-primary)', fontSize: 22, fontWeight: 700, marginTop: 4 }}>{count}</div>
          </div>
        ))}
      </div>}

      {!showArchived && <form className="fa-card" onSubmit={(event) => void createTask(event)} style={{ padding: 18, display: 'grid', gap: 13 }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--fa-text-primary)', fontSize: 16 }}>New task</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--fa-text-secondary)', fontSize: 12 }}>
            Unassigned tasks can be saved, but cannot run until an agent is assigned.
          </p>
        </div>
        <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>
          Task title
          <input className="fa-input" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} required placeholder="Summarize the latest deployment status" />
        </label>
        <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>
          Instructions
          <textarea className="fa-input" value={prompt} onChange={(event) => setPrompt(event.target.value)} required rows={4} maxLength={10000} placeholder="Describe the result you want from the agent…" style={{ resize: 'vertical' }} />
        </label>
        <div style={{ display: 'flex', alignItems: 'end', gap: 12, flexWrap: 'wrap' }}>
          <label style={{ display: 'grid', gap: 6, flex: '1 1 240px', color: 'var(--fa-text-secondary)', fontSize: 13 }}>
            Assign to agent (optional)
            <select className="fa-input" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
              <option value="">Unassigned</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
          </label>
          <button className="fa-btn fa-btn-primary" type="submit" disabled={saving || !title.trim() || !prompt.trim()}>
            {saving ? <LoaderCircle size={15} className="animate-spin" /> : <Plus size={15} />}
            {saving ? 'Saving…' : 'Queue task'}
          </button>
        </div>
      </form>}

      <section aria-label={showArchived ? 'Archived tasks' : 'Task queue'} style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, color: 'var(--fa-text-primary)', fontSize: 16 }}>{showArchived ? 'Archived tasks' : 'Task queue'}</h2>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ color: 'var(--fa-text-secondary)', fontSize: 12 }}>{tasks.length} {showArchived ? 'archived' : 'saved'}</span>
            <button className="fa-btn" type="button" onClick={() => { setShowArchived((value) => !value); setActionError(null) }}>
              {showArchived ? 'Back to task queue' : 'View archived'}
            </button>
          </span>
        </div>
        {actionError && <p role="alert" style={{ color: '#f26b7a', margin: 0, fontSize: 13 }}>{actionError}</p>}
        {loading ? (
          <div className="fa-card" style={{ padding: 18, color: 'var(--fa-text-secondary)' }}>Loading saved tasks…</div>
        ) : loadError ? (
          <div className="fa-card" role="alert" style={{ padding: 18, color: '#f26b7a' }}>Tasks could not be loaded: {loadError}</div>
        ) : sortedTasks.length === 0 ? (
          <div className="fa-card" style={{ padding: 22, color: 'var(--fa-text-secondary)' }}>{showArchived ? 'No archived tasks.' : 'No tasks yet. Queue one above to get started.'}</div>
        ) : sortedTasks.map((task) => {
          const status = task.status === 'running' ? 'in_progress' : task.status
          const assignedId = taskAgentId(task)
          const agentName = task.assignedAgentName || agents.find((agent) => agent.id === assignedId)?.name || assignedId || 'Unassigned'
          const isBusy = runningTaskId === task.id
          const executionTimedOut = status === 'in_progress' && Number.isFinite(Date.parse(task.updatedAt)) && Date.now() - Date.parse(task.updatedAt) > 120_000
          if (editingTaskId === task.id) {
            return <article className="fa-card" key={task.id} style={{ padding: 16, display: 'grid', gap: 12 }}>
              <h3 style={{ margin: 0, color: 'var(--fa-text-primary)', fontSize: 15 }}>Edit task</h3>
              <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Task title
                <input className="fa-input" value={editDraft.title} maxLength={160} onChange={(event) => setEditDraft((draft) => ({ ...draft, title: event.target.value }))} />
              </label>
              <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Instructions
                <textarea className="fa-input" value={editDraft.description} rows={4} maxLength={10000} onChange={(event) => setEditDraft((draft) => ({ ...draft, description: event.target.value }))} style={{ resize: 'vertical' }} />
              </label>
              <label style={{ display: 'grid', gap: 6, color: 'var(--fa-text-secondary)', fontSize: 13 }}>Assign to agent
                <select className="fa-input" value={editDraft.agentId} onChange={(event) => setEditDraft((draft) => ({ ...draft, agentId: event.target.value }))}>
                  <option value="">Unassigned</option>
                  {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="fa-btn fa-btn-primary" type="button" onClick={() => void saveEdit(task)} disabled={saving || !editDraft.title.trim()}>
                  {saving ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}{saving ? 'Saving…' : 'Save changes'}
                </button>
                <button className="fa-btn" type="button" onClick={() => setEditingTaskId(null)} disabled={saving}><X size={14} />Cancel</button>
              </div>
            </article>
          }
          return (
            <article className="fa-card" key={task.id} style={{ padding: 16, display: 'grid', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                  <h3 style={{ color: 'var(--fa-text-primary)', fontSize: 15, margin: 0, overflowWrap: 'anywhere' }}>{task.title}</h3>
                  <p style={{ color: 'var(--fa-text-secondary)', fontSize: 13, margin: '6px 0 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.description}</p>
                </div>
                <span style={badgeStyle(status)}>
                  {status === 'completed' ? <CheckCircle2 size={13} /> : status === 'failed' ? <AlertCircle size={13} /> : status === 'in_progress' ? <LoaderCircle size={13} className="animate-spin" /> : <Clock3 size={13} />}
                  {statusLabel[status] || status}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid var(--fa-border)', paddingTop: 10 }}>
                <span style={{ color: 'var(--fa-text-secondary)', fontSize: 12 }}>Assigned to <strong style={{ color: 'var(--fa-text-primary)' }}>{agentName}</strong></span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <time style={{ color: 'var(--fa-text-secondary)', fontSize: 11 }} dateTime={task.createdAt}>{new Date(task.createdAt).toLocaleString()}</time>
                  {!showArchived && <>
                    <button className="fa-btn" type="button" onClick={() => beginEdit(task)} disabled={status === 'in_progress' || Boolean(runningTaskId)} aria-label={`Edit ${task.title}`}><Pencil size={14} />Edit</button>
                    {(status === 'pending' || status === 'queued' || status === 'failed' || executionTimedOut) && <button type="button" className="fa-btn fa-btn-primary" onClick={() => void runTask(task)} disabled={Boolean(runningTaskId) || !assignedId} title={!assignedId ? 'Assign an agent before running this task' : undefined}>
                      {isBusy ? <LoaderCircle size={14} className="animate-spin" /> : status === 'failed' || executionTimedOut ? <RefreshCw size={14} /> : <Play size={14} />}
                      {status === 'failed' || executionTimedOut ? 'Retry' : 'Run'}
                    </button>}
                    {status === 'in_progress' && <span style={{ color: 'var(--fa-text-secondary)', fontSize: 12 }}>Waiting for response…</span>}
                    <button className="fa-btn" type="button" onClick={() => void archiveTask(task)} disabled={status === 'in_progress' || Boolean(runningTaskId)} aria-label={`Archive ${task.title}`}><Archive size={14} />Archive</button>
                  </>}
                  {showArchived && <button className="fa-btn fa-btn-primary" type="button" onClick={() => void restoreTask(task)}><RotateCcw size={14} />Restore</button>}
                </span>
              </div>
              {!showArchived && !assignedId && <p style={{ color: 'var(--fa-text-secondary)', fontSize: 12, margin: 0 }}>Assign an agent before running this task.</p>}
              {task.result && <details><summary style={{ cursor: 'pointer', color: 'var(--fa-text-primary)', fontSize: 13, fontWeight: 600 }}>Agent result</summary><div style={{ marginTop: 8, padding: 12, borderRadius: 8, background: 'var(--fa-bg-subtle, rgba(255,255,255,.04))', color: 'var(--fa-text-primary)', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.result}</div></details>}
              {task.errorMessage && <div role="alert" style={{ color: '#f26b7a', fontSize: 12 }}>Last error: {task.errorMessage}</div>}
            </article>
          )
        })}
      </section>
    </section>
  )
}

export default TasksView
