import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import AgentChatPanel from './AgentChatPanel';
import { studioApi } from '../services/studioApi';

describe('AgentChatPanel terminal connection', () => {
  beforeEach(() => {
    vi.spyOn(studioApi, 'listPlainAgentChatMessages').mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the isolated terminal as connected when assigned to the agent', async () => {
    render(
      <AgentChatPanel
        agent={{
          id: 'agent-1',
          humanName: 'Alex',
          roleTitle: 'DevOps',
          tools: ['agent_environment_terminal'],
        }}
        organizationId="org-1"
        onClose={() => undefined}
      />
    );

    expect(await screen.findByText('DevOps · Isolated terminal connected')).toBeTruthy();
    expect(screen.getByText(/isolated Ubuntu terminal/)).toBeTruthy();
    expect(screen.queryByText(/No skills or tools are connected/)).toBeNull();
  });

  it('shows terminal actions returned with the assistant message', async () => {
    vi.mocked(studioApi.listPlainAgentChatMessages).mockResolvedValue([
      {
        id: 'message-1',
        threadId: 'plain-agent:user-1:agent-1',
        role: 'assistant',
        senderName: 'Alex',
        content: 'I ran the command.',
        timestamp: '12:24 UTC',
        toolCalls: [
          {
            id: 'terminal-1',
            toolName: 'agent_environment_terminal',
            command: 'run: ls',
            status: 'success',
            output: '{"output":"file.py"}',
          },
        ],
      },
    ]);

    render(
      <AgentChatPanel
        agent={{
          id: 'agent-1',
          humanName: 'Alex',
          roleTitle: 'DevOps',
          tools: ['agent_environment_terminal'],
        }}
        organizationId="org-1"
        onClose={() => undefined}
      />
    );

    expect(await screen.findByText('1 terminal action')).toBeTruthy();
    expect(screen.getByText('run: ls')).toBeTruthy();
    expect(screen.getByText('{"output":"file.py"}')).toBeTruthy();
  });
});
