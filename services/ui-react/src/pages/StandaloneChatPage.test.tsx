import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StandaloneChatPage } from './StandaloneChatPage'

const persistedMessages = new Map<string, Array<{ id: string; role: string; content: string; timestamp: string }>>()

vi.mock('../services/studioApi', () => ({
  studioApi: {
    listChatMessages: vi.fn(async (threadId: string) => persistedMessages.get(threadId) || []),
    sendChatMessage: vi.fn(async ({ thread_id, content }: { thread_id: string; content: string }) => {
      const user = { id: `user-${Date.now()}`, role: 'user', content, timestamp: 'now' }
      const reply = { id: `reply-${Date.now()}`, role: 'assistant', content: `Stored answer: ${content}`, timestamp: 'now' }
      persistedMessages.set(thread_id, [...(persistedMessages.get(thread_id) || []), user, reply])
      return { user_message: user, reply_message: reply, created_tasks: [], promoted_insights: [] }
    }),
  },
}))

describe('StandaloneChatPage persistence', () => {
  beforeEach(() => {
    localStorage.clear()
    persistedMessages.clear()
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => cleanup())

  it('creates a thread, sends a message, and reloads the saved conversation', async () => {
    const user = userEvent.setup()
    const firstRender = render(<StandaloneChatPage />)
    await screen.findByText('New Conversation')

    await user.click(screen.getByTitle('New Chat'))
    const input = await screen.findByPlaceholderText(/Message /)
    await user.type(input, 'Keep this after refresh')
    await user.click(screen.getByRole('button', { name: /Send/ }))

    await screen.findAllByText('Stored answer: Keep this after refresh')
    const savedThreads = JSON.parse(localStorage.getItem('fuzeagent_chat_threads_v1') || '[]')
    expect(savedThreads).toHaveLength(2)
    const activeThread = savedThreads[0]
    expect(persistedMessages.get(activeThread.id)).toHaveLength(2)
    firstRender.unmount()

    render(<StandaloneChatPage />)
    await waitFor(() => expect(screen.getByText('Keep this after refresh')).toBeInTheDocument())
    expect(screen.getAllByText('Stored answer: Keep this after refresh').length).toBeGreaterThan(0)
  })
})
