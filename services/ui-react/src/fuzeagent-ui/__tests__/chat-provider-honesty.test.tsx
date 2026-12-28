import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OrchestratorChatStudio } from '../OrchestratorChatStudio';
import { DEFAULT_HUMAN_COUNTERPARTS, DEFAULT_STUDIO_AGENTS } from '../studioTypes';

const { studioApiMock } = vi.hoisted(() => ({
  studioApiMock: {
    listChatMessages: vi.fn().mockResolvedValue([]),
    getWebSocketUrl: vi.fn().mockReturnValue('ws://localhost/ws/multi-agent'),
    sendChatMessage: vi.fn(),
    clearChatMessages: vi.fn().mockResolvedValue({ cleared: true }),
  },
}));

vi.mock('../../services/studioApi', () => ({
  studioApi: studioApiMock,
  studioHttp: { post: vi.fn() },
}));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('Studio chat provider honesty', () => {
  it('shows provider/API failure and does not synthesize a successful local response', async () => {
    studioApiMock.listChatMessages.mockResolvedValue([
      {
        id: 'orch_welcome_1',
        role: 'orchestrator',
        senderName: 'FuzeAgent Orchestrator',
        content: 'Command Bus initialized and ready to execute in parallel.',
      },
    ]);
    studioApiMock.sendChatMessage.mockRejectedValue({
      response: {
        data: { detail: 'Claude provider request failed. No response was generated.' },
      },
    });

    render(
      <OrchestratorChatStudio
        agents={DEFAULT_STUDIO_AGENTS}
        humans={DEFAULT_HUMAN_COUNTERPARTS}
        initialThreadId="orchestrator"
      />
    );

    await waitFor(() => expect(studioApiMock.listChatMessages).toHaveBeenCalled());
    expect(screen.queryByText(/Command Bus initialized/i)).toBeNull();

    const composer = screen.getByPlaceholderText(/Command the Orchestrator/i);
    fireEvent.change(composer, { target: { value: 'Please implement a real feature.' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Claude provider request failed. No response was generated.'
    );
    expect(screen.queryByText(/all checks green|verified directly against/i)).toBeNull();
    expect((composer as HTMLTextAreaElement).value).toBe('Please implement a real feature.');
  });
});
