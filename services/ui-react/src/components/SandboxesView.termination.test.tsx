import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SandboxesView } from './SandboxesView';

const { axiosMock } = vi.hoisted(() => ({
  axiosMock: {
    get: vi.fn(),
    post: vi.fn(),
    interceptors: { request: { use: vi.fn() } },
  },
}));

vi.mock('axios', () => ({ default: axiosMock }));

afterEach(() => vi.clearAllMocks());

describe('sandbox termination failure', () => {
  it('keeps the row and reports the backend failure when termination is rejected', async () => {
    axiosMock.get.mockResolvedValue({ data: [] });
    axiosMock.post.mockRejectedValueOnce(new Error('orchestrator unavailable'));

    render(<SandboxesView />);
    const terminateButtons = await screen.findAllByRole('button', { name: 'Terminate' });
    fireEvent.click(terminateButtons[0]);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not terminate sandbox sbx-py-7721. The backend did not confirm termination.'
    );
    const sandboxName = screen.getAllByText('agent-sbx-python-dev-prod')[0];
    const sandboxRow = sandboxName.closest('.pod-row');
    expect(sandboxRow).toHaveTextContent('Running');
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(
      screen.getAllByText('agent-sbx-python-dev-prod').some((element) => element.closest('.pod-row'))
    ).toBe(true);
    expect(screen.queryByText(/Terminating sandbox sbx-py-7721/)).toBeNull();
  });
});
