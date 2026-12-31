import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import TasksView from './TasksView'
import { studioApi, type StudioTaskRecord } from '../services/studioApi'

const agent = { id: 'agent-1', name: 'Research Agent' }

function task(overrides: Partial<StudioTaskRecord> = {}): StudioTaskRecord {
  return {
    id: 'task-1',
    title: 'Summarize release notes',
    description: 'Summarize the latest release notes.',
    priority: 'MEDIUM',
    executionMode: 'Parallel Fan-Out',
    memoryScope: 'Ephemeral Sandbox Only',
    assignedPods: ['agent-1'],
    assignedAgentId: 'agent-1',
    assignedAgentName: 'Research Agent',
    status: 'pending',
    progress: 0,
    logs: [],
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
    ...overrides,
  }
}

describe('TasksView', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads saved tasks and shows their real queued state', async () => {
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([task()])

    render(<TasksView organizationId="org-1" agents={[agent]} />)

    expect(await screen.findByText('Summarize release notes')).toBeTruthy()
    expect(screen.getAllByText('Queued').length).toBeGreaterThan(0)
    expect(studioApi.listTasks).toHaveBeenCalledWith('org-1', false)
  })

  it('saves a task before showing it in the queue', async () => {
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([])
    const create = vi.spyOn(studioApi, 'createTask').mockResolvedValue(task())

    render(<TasksView organizationId="org-1" agents={[agent]} />)
    fireEvent.change(await screen.findByLabelText('Task title'), { target: { value: 'Check API' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Review the API contract.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue task' }))

    expect(await screen.findByText('Summarize release notes')).toBeTruthy()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Check API',
      description: 'Review the API contract.',
      organization_id: 'org-1',
      assignedPods: [],
      status: 'pending',
    }))
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('agentId')
  })

  it('runs one plain chat request and persists the completed result', async () => {
    const running = task({ status: 'in_progress', progress: 10, logs: ['started'] })
    const completed = task({ status: 'completed', progress: 100, result: 'API contract looks consistent.' })
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([task()])
    const update = vi.spyOn(studioApi, 'updateTask')
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(completed)
    const send = vi.spyOn(studioApi, 'sendPlainAgentChatMessage').mockResolvedValue({
      user_message: { id: 'user-1', role: 'user', content: 'request' },
      reply_message: { id: 'assistant-1', role: 'assistant', content: 'API contract looks consistent.' },
    } as never)

    render(<TasksView organizationId="org-1" agents={[agent]} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))

    expect(await screen.findByText('API contract looks consistent.')).toBeTruthy()
    expect(send).toHaveBeenCalledWith('agent-1', expect.stringContaining('Summarize release notes'), 'org-1')
    expect(send.mock.calls[0]?.[1]).toContain('Do not claim to use tools, skills, or external systems.')
    expect(update).toHaveBeenNthCalledWith(2, 'task-1', expect.objectContaining({
      status: 'completed',
      progress: 100,
      result: 'API contract looks consistent.',
    }), 'org-1')
  })

  it('persists a failed state and exposes retry after the provider rejects the request', async () => {
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([task()])
    const update = vi.spyOn(studioApi, 'updateTask')
      .mockResolvedValueOnce(task({ status: 'in_progress' }))
      .mockResolvedValueOnce(task({ status: 'failed', errorMessage: 'Provider unavailable.' }))
    vi.spyOn(studioApi, 'sendPlainAgentChatMessage').mockRejectedValue(new Error('Provider unavailable.'))

    render(<TasksView organizationId="org-1" agents={[agent]} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))

    expect(await screen.findByText('Last error: Provider unavailable.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(update).toHaveBeenNthCalledWith(2, 'task-1', expect.objectContaining({
      status: 'failed',
      errorMessage: 'Provider unavailable.',
    }), 'org-1')
  })

  it('offers recovery for a task whose running request was interrupted', async () => {
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([task({
      status: 'in_progress',
      updatedAt: new Date(Date.now() - 180_000).toISOString(),
    })])

    render(<TasksView organizationId="org-1" agents={[agent]} />)

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('does not show a locally invented task when persistence fails', async () => {
    vi.spyOn(studioApi, 'listTasks').mockResolvedValue([])
    vi.spyOn(studioApi, 'createTask').mockRejectedValue(new Error('Database unavailable.'))

    render(<TasksView organizationId="org-1" agents={[agent]} />)
    fireEvent.change(await screen.findByLabelText('Task title'), { target: { value: 'Check API' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Review the API contract.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue task' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Task was not saved: Database unavailable.')
    expect(screen.getByText('No tasks yet. Queue one above to get started.')).toBeTruthy()
  })
})
