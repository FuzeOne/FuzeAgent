import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StandaloneChatPage } from './StandaloneChatPage';

const { sendChatMessage } = vi.hoisted(() => ({
  sendChatMessage: vi.fn(),
}));

vi.mock('../services/studioApi', () => ({
  studioApi: {
    listChatMessages: vi.fn().mockResolvedValue([]),
    sendChatMessage,
  },
}));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('Standalone chat backend failure honesty', () => {
  it('shows an explicit error instead of fabricating completed tool output', async () => {
    sendChatMessage.mockRejectedValue(new Error('provider unavailable'));

    render(<StandaloneChatPage />);

    const composer = screen.getByPlaceholderText(/Message .*Press Enter to send/i);
    fireEvent.change(composer, { target: { value: 'Please run pytest and tell me the result.' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Chat backend request failed. No response was generated; retry when the connection is available.'
    );
    expect(screen.queryByText(/All tests passed|9 passed, 0 failed/i)).toBeNull();
    await waitFor(() => expect((composer as HTMLTextAreaElement).value).toContain('Please run pytest'));
  });

  it('reports an empty backend reply without storing a fabricated assistant message', async () => {
    sendChatMessage.mockResolvedValue({
      user_message: { id: 'user-1', role: 'user', content: 'run tests', timestamp: 'now' },
      reply_message: { id: 'reply-1', role: 'assistant', content: '', timestamp: 'now' },
      created_tasks: [],
      promoted_insights: [],
    });

    render(<StandaloneChatPage />);
    const composer = screen.getByPlaceholderText(/Message .*Press Enter to send/i);
    fireEvent.change(composer, { target: { value: 'run tests' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No response was generated. The chat backend returned no reply; retry when it is available.'
    );
    expect(screen.getAllByText('run tests')).toHaveLength(1);
    await waitFor(() => expect((composer as HTMLTextAreaElement).value).toBe('run tests'));
  });
});
