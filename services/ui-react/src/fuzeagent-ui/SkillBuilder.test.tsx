import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SkillBuilder, { parseSkillDocument, serializeSkillDocument } from './SkillBuilder';
import { skillBuilderApi, type SkillRecord } from '../services/skillBuilderApi';

vi.mock('../services/skillBuilderApi', () => ({
  skillBuilderApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), saveDraft: vi.fn(), publish: vi.fn(),
    restore: vi.fn(), lifecycle: vi.fn(), copy: vi.fn(), customFieldCatalog: vi.fn(), availability: vi.fn(),
  },
}));

const baseRecord: SkillRecord = {
  id: 'skill-1', name: 'Untitled skill', description: '', ownerType: 'person', state: 'draft', revision: 1,
  permission: 'owner', isOwner: true, canManage: false, canEdit: true, canPublish: true, canCopy: false,
  document: '', versions: [],
};

describe('SkillBuilder Markdown and guided editor', () => {
  beforeEach(() => {
    vi.mocked(skillBuilderApi.list).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(skillBuilderApi.customFieldCatalog).mockResolvedValue({ items: [
      { id: 'priority', name: 'Priority', type: 'single_choice', required: false,
        options: [{ id: 'normal', label: 'Normal' }, { id: 'urgent', label: 'Urgent' }] },
    ] });
    vi.mocked(skillBuilderApi.create).mockImplementation(async document => ({ ...baseRecord, document }));
  });

  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('round trips typed fields, custom values, nested unknown frontmatter, and Markdown body', () => {
    const original = `---\nname: Review checklist\ndescription: Keep a review trail\ntags:\n  - review\ncategory: quality\nicon: check\ncustom_fields:\n  - id: priority\n    name: Priority\n    type: single_choice\n    options:\n      - id: normal\n        label: Normal\n    value: normal\nfuture_metadata:\n  owner: platform\n  labels:\n    - one\n    - two\n---\n## Steps\n\nCheck the changes.\n`;
    const parsed = parseSkillDocument(original);
    const result = serializeSkillDocument(parsed.fields, parsed.unknownFields);
    const reparsed = parseSkillDocument(result);
    expect(reparsed.fields).toMatchObject({
      name: 'Review checklist', tags: ['review'], instructions: '## Steps\n\nCheck the changes.\n',
      customValues: { priority: 'normal' },
    });
    expect(reparsed.fields.customFields[0]).toMatchObject({ type: 'single_choice', options: [{ id: 'normal', label: 'Normal' }] });
    expect(reparsed.unknownFields.future_metadata).toEqual({ owner: 'platform', labels: ['one', 'two'] });
  });

  it('supports keyboard tag entry and guided to Markdown round trip on a narrow viewport', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const styles = readFileSync(resolve(process.cwd(), 'src/fuzeagent-ui/skillBuilder.css'), 'utf8');
    expect(styles).toContain('@media (max-width: 700px)');
    expect(styles).toContain('.sb-field-grid { grid-template-columns: minmax(0, 1fr); }');
    const user = userEvent.setup();
    render(<SkillBuilder />);
    await screen.findByText('No skills yet');
    await user.click(screen.getByRole('button', { name: 'Create your first skill' }));
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Mobile-ready skill');
    const tagInput = screen.getByPlaceholderText('Type a tag and press Enter');
    await user.type(tagInput, 'quickstart{Enter}');
    expect(screen.getByText('quickstart')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Markdown' }));
    expect((screen.getByLabelText('Canonical Markdown with frontmatter') as HTMLTextAreaElement).value).toContain('Mobile-ready skill');
    await user.click(screen.getByRole('tab', { name: 'Guided editor' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Mobile-ready skill');
    await waitFor(() => expect(skillBuilderApi.create).toHaveBeenCalled(), { timeout: 2500 });
    expect(window.innerWidth).toBe(390);
  });

  it('shows shared-list failures without leaking the owned list', async () => {
    vi.mocked(skillBuilderApi.list).mockImplementation(async scope => {
      if (scope === 'owned') return { items: [{ ...baseRecord, canEdit: true }], nextCursor: null };
      const error = Object.assign(new Error('SkillBuilder storage is unavailable.'), { status: 503 });
      throw error;
    });
    render(<SkillBuilder />);
    await screen.findByText('Untitled skill');
    await userEvent.click(screen.getByRole('tab', { name: 'Shared With Me' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SkillBuilder storage is unavailable');
    expect(screen.queryByText('Untitled skill')).not.toBeInTheDocument();
  });

  it('shows a stale revision conflict and preserves the unsaved editor content', async () => {
    const published = { ...baseRecord, state: 'published' as const, latestVersion: 1,
      versions: [{ version: 1, document: '---\nname: Untitled skill\n---\nInstructions\n' }] };
    vi.mocked(skillBuilderApi.list).mockResolvedValue({ items: [published], nextCursor: null });
    vi.mocked(skillBuilderApi.get).mockResolvedValue(published);
    vi.mocked(skillBuilderApi.saveDraft).mockRejectedValue(Object.assign(new Error('revision conflict'), { status: 409 }));
    render(<SkillBuilder />);
    await userEvent.click(await screen.findByText('Untitled skill'));
    const name = screen.getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Pending local edit');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere');
    expect(screen.getByLabelText('Name')).toHaveValue('Pending local edit');
  });

  it('does not infer edit or lifecycle access from the permission label', async () => {
    const noCapabilities = { ...baseRecord, permission: 'owner' as const, isOwner: false, canManage: false,
      canEdit: false, canPublish: false, canCopy: false };
    vi.mocked(skillBuilderApi.list).mockResolvedValue({ items: [noCapabilities], nextCursor: null });
    vi.mocked(skillBuilderApi.get).mockResolvedValue(noCapabilities);
    render(<SkillBuilder />);
    await userEvent.click(await screen.findByText('Untitled skill'));
    expect(await screen.findByText(/You have owner access\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });
});
