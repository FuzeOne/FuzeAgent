import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AgentDetailsPage } from './AgentDetailsPage'

describe('AgentDetailsPage settings persistence', () => {
  it('saves an edit through the API and reloads it from GET', async () => {
    let storedAgent = {
      id: 'agent-test',
      name: 'Before edit',
      role: 'Engineer',
      type: 'developer',
      status: 'active',
      config: { model: 'model-a', temperature: 0.4, tools: ['pytest'] },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/agents/agent-test') && init?.method === 'PUT') {
        storedAgent = { ...storedAgent, ...JSON.parse(String(init.body)) }
        return new Response(JSON.stringify(storedAgent), { status: 200 })
      }
      if (url.endsWith('/agents/agent-test')) return new Response(JSON.stringify(storedAgent), { status: 200 })
      if (url.endsWith('/agents/agent-test/tasks') || url.endsWith('/agents/agent-test/conversations') || url.includes('/knowledge/agents/agent-test/documents')) {
        return new Response('[]', { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    const mount = () => render(
      <MemoryRouter initialEntries={['/agents/agent-test']}>
        <Routes><Route path="/agents/:agentId" element={<AgentDetailsPage />} /></Routes>
      </MemoryRouter>
    )

    const first = mount()
    await screen.findAllByText('Before edit')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByDisplayValue('Before edit'), { target: { value: 'After edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(storedAgent.name).toBe('After edit'))
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/agents/agent-test'),
      expect.objectContaining({ method: 'PUT' }),
    )
    first.unmount()

    mount()
    await screen.findAllByText('After edit')
  })
})
