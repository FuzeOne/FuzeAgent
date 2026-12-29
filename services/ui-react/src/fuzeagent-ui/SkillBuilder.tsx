import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowLeft, Clock3, Code2, Copy, FilePlus2, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { skillBuilderApi, type SkillFieldDefinition, type SkillRecord, type SkillScope, type SkillSummary, type SkillVersion } from '../services/skillBuilderApi';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import './skillBuilder.css';

export interface SkillFields {
  name: string;
  description: string;
  tags: string[];
  category: string;
  icon: string;
  instructions: string;
  customFields: SkillFieldDefinition[];
  customValues: Record<string, unknown>;
}
interface SkillBuilderProps {
  organization?: { id: string; name: string } | null;
  agents?: Array<{ id: string; name: string }>;
}

const DEFAULT_DOCUMENT = `---\nname: Untitled skill\ndescription: ""\ntags: []\ncategory: ""\nicon: sparkles\ncustom_fields: []\n---\n\n# Instructions\n\nDescribe what this skill should do.\n`;

export function parseSkillDocument(document: string): { fields: SkillFields; unknownFields: Record<string, unknown> } {
  const match = document.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw new Error('Document must begin with YAML frontmatter.');
  const parsed = parseYaml(match[1]);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Frontmatter must be a YAML mapping.');
  const metadata = parsed as Record<string, unknown>;
  const instructions = match?.[2] ?? document;
  const customFields = Array.isArray(metadata.custom_fields) ? metadata.custom_fields as SkillFieldDefinition[] : [];
  const customValues = Object.fromEntries(customFields.filter(field => Object.prototype.hasOwnProperty.call(field, 'value')).map(field => [field.id, field.value]));
  const { name, description, tags, category, icon, custom_fields: _customFields, ...unknownFields } = metadata;
  void _customFields;
  return {
    fields: {
      name: typeof name === 'string' ? name : '',
      description: typeof description === 'string' ? description : '',
      tags: Array.isArray(tags) ? tags.map(String) : [],
      category: typeof category === 'string' ? category : '',
      icon: typeof icon === 'string' ? icon : 'sparkles',
      instructions,
      customFields,
      customValues,
    },
    unknownFields,
  };
}

export function serializeSkillDocument(fields: SkillFields, unknownFields: Record<string, unknown>): string {
  const customFields = fields.customFields.map(field => ({
    ...field,
    ...(Object.prototype.hasOwnProperty.call(fields.customValues, field.id) ? { value: fields.customValues[field.id] } : {}),
  }));
  const frontmatter = stringifyYaml({ ...unknownFields, name: fields.name, description: fields.description,
    tags: fields.tags, category: fields.category, icon: fields.icon, custom_fields: customFields }).trimEnd();
  return `---\n${frontmatter}\n---\n${fields.instructions.replace(/^\n+/, '')}`;
}

function errorMessage(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 409) return 'This skill changed elsewhere. Reload the latest revision before saving.';
  if (status === 503 && error instanceof Error && error.message.includes('disabled')) return 'SkillBuilder is disabled by the current release flag.';
  if (status === 503) return 'SkillBuilder storage is unavailable. Your changes are not saved.';
  return error instanceof Error ? error.message : 'SkillBuilder could not complete the request.';
}

function formatDate(value?: string): string {
  if (!value) return 'Recently updated';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function SkillBuilder({ organization = null, agents = [] }: SkillBuilderProps = {}) {
  const [scope, setScope] = useState<SkillScope>('owned');
  const [items, setItems] = useState<SkillSummary[]>([]);
  const [catalog, setCatalog] = useState<SkillFieldDefinition[]>([]);
  const [selected, setSelected] = useState<SkillRecord | null>(null);
  const [newOwnerType, setNewOwnerType] = useState<'person' | 'agent' | 'organization'>('person');
  const [newOwnerAgentId, setNewOwnerAgentId] = useState('');
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<SkillFields>(() => parseSkillDocument(DEFAULT_DOCUMENT).fields);
  const [unknownFields, setUnknownFields] = useState<Record<string, unknown>>({});
  const [markdown, setMarkdown] = useState(DEFAULT_DOCUMENT);
  const [mode, setMode] = useState<'guided' | 'markdown'>('guided');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<SkillVersion | null>(null);
  const [restoreNote, setRestoreNote] = useState('');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeInFlight = useRef(false);
  const canEdit = (!selected || selected.isOwner || selected.canManage || selected.canEdit) && selected?.state !== 'archived';
  const canPublish = Boolean(selected?.canPublish);

  const refreshList = useCallback(async (nextScope = scope) => {
    setLoading(true);
    setError('');
    setItems([]);
    try {
      const result = await skillBuilderApi.list(nextScope);
      setItems(result.items);
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally { setLoading(false); }
  }, [scope]);

  useEffect(() => { void refreshList(); }, [refreshList]);
  useEffect(() => {
    let live = true;
    void skillBuilderApi.customFieldCatalog().then(result => { if (live) setCatalog(result.items); })
      .catch(catalogError => { if (live) setError(errorMessage(catalogError)); });
    return () => { live = false; };
  }, []);
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const documentFromFields = useCallback((next: SkillFields) => serializeSkillDocument(next, unknownFields), [unknownFields]);
  const canonicalFields = useCallback((next: SkillFields): SkillFields => ({
    ...next,
    customFields: next.customFields.map(field => ({
      ...field,
      ...(Object.prototype.hasOwnProperty.call(next.customValues, field.id) ? { value: next.customValues[field.id] } : {}),
    })),
  }), []);
  const setField = <K extends keyof SkillFields>(key: K, value: SkillFields[K]) => {
    setFields(previous => ({ ...previous, [key]: value }));
    setDirty(true);
    setNotice('');
  };

  const openSkill = async (id: string) => {
    setLoading(true); setError('');
    try {
      const record = await skillBuilderApi.get(id);
      setSelected(record);
      setEditing(true);
      const parsed = parseSkillDocument(record.document);
      setFields(parsed.fields); setUnknownFields(parsed.unknownFields); setMarkdown(record.document);
      setDirty(false); setMode('guided'); setNotice('');
    } catch (requestError) { setError(errorMessage(requestError)); }
    finally { setLoading(false); }
  };

  const save = useCallback(async (explicit = false) => {
    if (!dirty || !canEdit || writeInFlight.current) return;
    writeInFlight.current = true;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const document = mode === 'markdown' ? markdown : documentFromFields(canonicalFields(fields));
    setSaving(true); setError('');
    try {
      const record = selected
        ? await skillBuilderApi.saveDraft(selected.id, document, selected.revision)
        : await skillBuilderApi.create(document, newOwnerType === 'person' ? undefined : {
          type: newOwnerType,
          id: newOwnerType === 'organization' ? organization?.id : newOwnerAgentId,
        });
      setSelected(record); setMarkdown(record.document); setDirty(false);
      const parsed = parseSkillDocument(record.document);
      setFields(parsed.fields); setUnknownFields(parsed.unknownFields);
      await refreshList();
      if (explicit) setNotice('Draft saved.');
    } catch (requestError) { setError(errorMessage(requestError)); }
    finally { writeInFlight.current = false; setSaving(false); }
  }, [canEdit, canonicalFields, dirty, documentFromFields, fields, markdown, mode, newOwnerAgentId, newOwnerType, organization?.id, refreshList, selected]);

  useEffect(() => {
    if (!dirty || !canEdit) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void save(); }, 900);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [dirty, canEdit, fields, markdown, mode, save]);

  const switchMode = (next: 'guided' | 'markdown') => {
    if (mode === next) return;
    if (mode === 'guided') setMarkdown(documentFromFields(fields));
    else try {
      const parsed = parseSkillDocument(markdown);
      setFields(parsed.fields); setUnknownFields(parsed.unknownFields);
    } catch (parseError) { setError(parseError instanceof Error ? `Markdown frontmatter is invalid: ${parseError.message}` : 'Markdown frontmatter is invalid.'); return; }
    setMode(next); setDirty(true);
  };

  const createNew = () => {
    setSelected(null); setEditing(true); setFields(parseSkillDocument(DEFAULT_DOCUMENT).fields); setUnknownFields({});
    setNewOwnerType('person'); setNewOwnerAgentId(agents[0]?.id ?? '');
    setMarkdown(DEFAULT_DOCUMENT); setMode('guided'); setDirty(true); setError(''); setNotice('');
  };

  const updateCustomValue = (id: string, value: unknown) => {
    const next = { ...fields.customValues };
    if (value === undefined || value === null || value === '') delete next[id];
    else next[id] = value;
    setField('customValues', next);
  };
  const addCatalogField = (id: string) => {
    const definition = catalog.find(field => field.id === id);
    if (!definition || fields.customFields.some(field => field.id === id)) return;
    setField('customFields', [...fields.customFields, { ...definition, options: definition.options ? [...definition.options] : undefined }]);
  };

  const publish = async () => {
    if (!selected || !canPublish || writeInFlight.current) return;
    writeInFlight.current = true;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    setSaving(true); setError('');
    try {
      let current = selected;
      if (dirty) {
        current = await skillBuilderApi.saveDraft(selected.id, mode === 'markdown' ? markdown : documentFromFields(canonicalFields(fields)), selected.revision);
        setSelected(current); setDirty(false);
      }
      const updated = await skillBuilderApi.publish(current.id, current.revision);
      setSelected(updated); setNotice('Published as a new immutable version.'); await refreshList();
    } catch (requestError) { setError(errorMessage(requestError)); }
    finally { writeInFlight.current = false; setSaving(false); }
  };

  const lifecycle = async (action: 'archive' | 'unarchive' | 'delete') => {
    if (!selected) return;
    const prompt = action === 'delete' ? 'Soft delete this skill and revoke its shares? This cannot be undone.'
      : action === 'archive' ? 'Archive this skill? Recipients will lose access until you unarchive it.' : '';
    if (prompt && !window.confirm(prompt)) return;
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    setSaving(true); setError('');
    try {
      let current = selected;
      if (dirty && action !== 'delete') {
        current = await skillBuilderApi.saveDraft(selected.id, mode === 'markdown' ? markdown : documentFromFields(canonicalFields(fields)), selected.revision);
      }
      const result = await skillBuilderApi.lifecycle(selected.id, action, current.revision);
      if (action === 'delete') { setSelected(null); setEditing(false); setNotice('Skill soft deleted.'); }
      else if (result) { setSelected(result); setNotice(action === 'archive' ? 'Skill archived.' : 'Skill unarchived.'); }
      await refreshList();
    } catch (requestError) { setError(errorMessage(requestError)); }
    finally { writeInFlight.current = false; setSaving(false); }
  };

  const runRestore = async (modeToRestore: 'draft' | 'publish') => {
    if (!selected || !restoreTarget || !restoreNote.trim() || writeInFlight.current) return;
    writeInFlight.current = true;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    setSaving(true); setError('');
    try {
      const updated = await skillBuilderApi.restore(selected.id, restoreTarget.version, restoreNote.trim(), modeToRestore, selected.revision);
      setSelected(updated);
      const parsed = parseSkillDocument(updated.document);
      setFields(parsed.fields); setUnknownFields(parsed.unknownFields); setMarkdown(updated.document); setDirty(false);
      setRestoreTarget(null); setRestoreNote(''); setNotice(modeToRestore === 'publish' ? 'Restored and published as a new version.' : 'Version restored to draft.');
      await refreshList();
    } catch (requestError) { setError(errorMessage(requestError)); }
    finally { writeInFlight.current = false; setSaving(false); }
  };

  const copySkill = async () => {
    if (!selected?.canCopy || !selected.latestVersion) return;
    try {
      const copy = await skillBuilderApi.copy(selected.id, selected.latestVersion);
      setSelected(copy); setEditing(true); setScope('owned'); setNotice('Copied as a new independent draft.'); await refreshList('owned');
    } catch (requestError) { setError(errorMessage(requestError)); }
  };

  const customFieldIds = useMemo(() => new Set(fields.customFields.map(field => field.id)), [fields.customFields]);

  return <section className="sb-root" aria-label="SkillBuilder">
    <div className="sb-heading">
      <div><p className="sb-eyebrow">Skill library</p><h1>SkillBuilder</h1><p>Create, edit, and manage reusable skills.</p></div>
      {!editing && <button className="sb-primary" onClick={createNew}><FilePlus2 size={16} /> New skill</button>}
      {editing && <button className="sb-secondary" onClick={() => { setSelected(null); setEditing(false); setDirty(false); void refreshList(); }} disabled={saving}><ArrowLeft size={16} /> Back to skills</button>}
    </div>
    {error && <div className="sb-alert sb-error" role="alert">{error}</div>}
    {notice && <div className="sb-alert sb-notice" role="status">{notice}</div>}

    {!editing ? <>
      <div className="sb-list-toolbar">
        <div className="sb-tabs" role="tablist" aria-label="Skill lists">
          {(['owned', 'shared'] as const).map(value => <button key={value} role="tab" aria-selected={scope === value} className={scope === value ? 'active' : ''} onClick={() => { setScope(value); void refreshList(value); }}>{value === 'owned' ? 'My Skills' : 'Shared With Me'}</button>)}
        </div>
        <button className="sb-primary sb-mobile-create" onClick={createNew}><FilePlus2 size={16} /> New skill</button>
      </div>
      {loading ? <div className="sb-empty" role="status">Loading skills…</div> : items.length === 0 ? <div className="sb-empty"><FilePlus2 size={22} /><h2>{scope === 'owned' ? 'No skills yet' : 'Nothing shared with you'}</h2><p>{scope === 'owned' ? 'Create a skill to capture a repeatable workflow.' : 'Skills shared with your account will appear here.'}</p>{scope === 'owned' && <button className="sb-primary" onClick={createNew}>Create your first skill</button>}</div> : <div className="sb-skill-list">{items.map(item => <button key={item.id} className="sb-skill-row" onClick={() => void openSkill(item.id)}>
        <span className="sb-skill-icon" aria-hidden="true">{item.name.slice(0, 1).toUpperCase() || 'S'}</span><span className="sb-skill-row-main"><strong>{item.name || 'Untitled skill'}</strong><span>{item.description || 'No description yet'}</span><small>{scope === 'shared' ? `Shared by ${item.ownerName || item.ownerType}` : item.ownerType === 'person' ? 'Personal skill' : `${item.ownerType} owned`} · {formatDate(item.updatedAt)}</small></span><span className={`sb-state sb-state-${item.state}`}>{item.state}</span>
      </button>)}</div>}
    </> : <div className="sb-editor">
      <div className="sb-editor-top"><div><h2>{fields.name || 'Untitled skill'}</h2><span className={`sb-state sb-state-${selected?.state ?? 'draft'}`}>{selected?.state ?? 'new draft'}</span><span className="sb-save-state">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span></div><div className="sb-editor-actions">
        {selected?.canCopy && selected.latestVersion && <button className="sb-secondary" onClick={() => void copySkill()}><Copy size={15} /> Copy latest</button>}
        {(!selected || selected.state !== 'archived') && canEdit && <button className="sb-secondary" onClick={() => void save(true)} disabled={!dirty || saving}><Save size={15} /> Save draft</button>}
        {selected && canPublish && selected.state !== 'archived' && <button className="sb-primary" onClick={() => void publish()} disabled={saving}><Upload size={15} /> Publish</button>}
        {selected && (selected.isOwner || selected.canManage) && selected.state !== 'archived' && <button className="sb-secondary" onClick={() => void lifecycle('archive')} disabled={saving}><Archive size={15} /> Archive</button>}
        {selected && (selected.isOwner || selected.canManage) && selected.state === 'archived' && <button className="sb-secondary" onClick={() => void lifecycle('unarchive')} disabled={saving}>Unarchive</button>}
        {selected && (selected.isOwner || selected.canManage) && <button className="sb-danger" onClick={() => void lifecycle('delete')} aria-label="Soft delete skill" disabled={saving}><Trash2 size={15} /></button>}
      </div></div>
      {selected && !canEdit && <p className="sb-readonly">You have {selected.permission} access. Drafts are only visible to owners and editors.</p>}
      <div className="sb-mode-tabs" role="tablist" aria-label="Editor mode"><button role="tab" aria-selected={mode === 'guided'} className={mode === 'guided' ? 'active' : ''} onClick={() => switchMode('guided')} disabled={saving}>Guided editor</button><button role="tab" aria-selected={mode === 'markdown'} className={mode === 'markdown' ? 'active' : ''} onClick={() => switchMode('markdown')} disabled={saving}><Code2 size={15} /> Markdown</button></div>
      {mode === 'markdown' ? <label className="sb-markdown-label">Canonical Markdown with frontmatter<textarea className="sb-markdown" value={markdown} onChange={event => { setMarkdown(event.target.value); setDirty(true); }} spellCheck={false} readOnly={!canEdit || saving} /></label> : <div className="sb-form">
      <div className="sb-field-grid">{!selected && <><label className="sb-field">Owner<select disabled={saving} value={newOwnerType} onChange={event => setNewOwnerType(event.target.value as typeof newOwnerType)}><option value="person">Personal</option>{organization && <option value="organization">Organization · {organization.name}</option>}{agents.length > 0 && <option value="agent">Agent owned</option>}</select></label>{newOwnerType === 'agent' && <label className="sb-field">Agent owner<select disabled={saving} value={newOwnerAgentId} onChange={event => setNewOwnerAgentId(event.target.value)} required>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>}</>}<label className="sb-field">Name<input value={fields.name} onChange={event => setField('name', event.target.value)} disabled={!canEdit || saving} maxLength={120} required /></label><label className="sb-field">Category<input value={fields.category} onChange={event => setField('category', event.target.value)} disabled={!canEdit || saving} /></label><label className="sb-field sb-span">Description<textarea value={fields.description} onChange={event => setField('description', event.target.value)} disabled={!canEdit || saving} rows={2} maxLength={500} /></label><label className="sb-field">Icon<input value={fields.icon} onChange={event => setField('icon', event.target.value)} disabled={!canEdit || saving} /></label><label className="sb-field">Tags<div className="sb-tag-input"><input value={tagDraft} onChange={event => setTagDraft(event.target.value)} disabled={!canEdit || saving} onKeyDown={event => { if (event.key === 'Enter' && tagDraft.trim()) { event.preventDefault(); setField('tags', [...fields.tags, tagDraft.trim()]); setTagDraft(''); } }} placeholder="Type a tag and press Enter" /><span>{fields.tags.join(', ') || 'None'}</span></div></label><label className="sb-field sb-span">Instructions<textarea className="sb-instructions" value={fields.instructions} onChange={event => setField('instructions', event.target.value)} disabled={!canEdit || saving} rows={12} /></label></div>
        <section className="sb-custom-section"><div className="sb-section-title"><div><h3>Custom fields</h3><p>Typed metadata saved with this skill.</p></div><label className="sb-field sb-catalog">Add from catalog<select value="" onChange={event => addCatalogField(event.target.value)} disabled={!canEdit || saving}><option value="">Choose a field…</option>{catalog.filter(field => !customFieldIds.has(field.id)).map(field => <option key={field.id} value={field.id}>{field.name} · {field.type.replace('_', ' ')}</option>)}</select></label></div>
          {fields.customFields.map(field => <div className="sb-custom-field" key={field.id}><div><strong>{field.name}</strong><small>{field.type.replace('_', ' ')}</small></div><label className="sb-custom-control">{field.type === 'boolean' ? <input type="checkbox" checked={Boolean(fields.customValues[field.id])} onChange={event => updateCustomValue(field.id, event.target.checked)} disabled={!canEdit || saving} /> : field.type === 'single_choice' ? <select value={String(fields.customValues[field.id] ?? '')} onChange={event => updateCustomValue(field.id, event.target.value)} disabled={!canEdit || saving}><option value="">Choose…</option>{field.options?.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select> : field.type === 'multi_choice' ? <select multiple value={Array.isArray(fields.customValues[field.id]) ? fields.customValues[field.id] as string[] : []} onChange={event => updateCustomValue(field.id, Array.from(event.target.selectedOptions, option => option.value))} disabled={!canEdit || saving}>{field.options?.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select> : <input type={field.type === 'link' ? 'url' : field.type} value={String(fields.customValues[field.id] ?? '')} onChange={event => updateCustomValue(field.id, field.type === 'number' ? (event.target.value === '' ? '' : Number(event.target.value)) : event.target.value)} disabled={!canEdit || saving} required={Boolean(field.required)} />}</label>{canEdit && <button disabled={saving} className="sb-icon-button" aria-label={`Remove ${field.name}`} onClick={() => { setField('customFields', fields.customFields.filter(value => value.id !== field.id)); const next = { ...fields.customValues }; delete next[field.id]; setField('customValues', next); }}><Trash2 size={14} /></button>}</div>)}
        </section>
      </div>}
      {selected && <section className="sb-history"><h3><Clock3 size={16} /> Published versions</h3>{selected.versions.length === 0 ? <p>No published versions yet.</p> : selected.versions.map(version => <div className="sb-version" key={version.version}><div><strong>Version {version.version}</strong><span>{version.note || 'Published skill snapshot'}</span><small>{formatDate(version.createdAt)}</small></div>{selected.canEdit || selected.canManage ? <button className="sb-secondary" onClick={() => { setRestoreTarget(version); setRestoreNote(''); }} disabled={saving}><RotateCcw size={14} /> Restore</button> : null}</div>)}</section>}
      {restoreTarget && <div className="sb-modal-backdrop" role="presentation"><section className="sb-restore-modal" role="dialog" aria-modal="true" aria-labelledby="sb-restore-title"><h3 id="sb-restore-title">Restore version {restoreTarget.version}</h3><p>Restoring creates a new draft or published version. Existing history is preserved.</p><label className="sb-field">Restore note<textarea value={restoreNote} onChange={event => setRestoreNote(event.target.value)} rows={3} required /></label><div className="sb-editor-actions"><button className="sb-secondary" onClick={() => setRestoreTarget(null)}>Cancel</button><button className="sb-secondary" disabled={!restoreNote.trim() || saving} onClick={() => void runRestore('draft')}>Restore to draft</button><button className="sb-primary" disabled={!restoreNote.trim() || saving || !canPublish} onClick={() => void runRestore('publish')}>Restore and publish</button></div></section></div>}
    </div>}
  </section>;
}
