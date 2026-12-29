import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, PackageOpen, Plus, RefreshCw, Search, Store, X } from 'lucide-react';
import { marketplaceApi, type MarketplaceInstall, type MarketplaceListing } from '../services/marketplaceApi';
import { skillBuilderApi, type SkillSummary, type SkillVersion } from '../services/skillBuilderApi';
import './marketplace.css';

type View = 'browse' | 'installs';

function errorText(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 401) return 'Sign in to browse the marketplace.';
  if (status === 403) return error instanceof Error ? error.message : 'You do not have permission for this action.';
  if (status === 404) return 'This listing is no longer available or your access changed. Refresh the list to continue.';
  if (status === 409) return 'The source changed while this action was in progress. Refresh the listing and try again.';
  if (status === 503) return 'Marketplace storage is unavailable. Nothing was changed.';
  return error instanceof Error ? error.message : 'Marketplace could not complete the request.';
}

function prettyDate(value?: string): string {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function shortDigest(digest: string): string {
  return digest ? `${digest.slice(0, 18)}…` : 'Digest unavailable';
}

function CapabilityChips({ capabilities, label }: { capabilities: MarketplaceListing['effectiveCapabilities']; label: string }) {
  const active = (['view', 'copy', 'use', 'edit', 'publish', 'public'] as const).filter(key => capabilities[key]);
  return <div className="mkp-capability-group"><span className="mkp-capability-label">{label}</span><div className="mkp-capabilities" aria-label={label}>
    {active.length ? active.map(key => <span key={key} className={`mkp-capability mkp-capability-${key}`}>{key}</span>) : <span className="mkp-capability mkp-capability-none">No active source capabilities</span>}
  </div></div>;
}

function ScanStatus({ listing }: { listing: MarketplaceListing }) {
  const scan = listing.scan;
  return <div className="mkp-scan">
    <span className={`mkp-scan-dot mkp-scan-${scan.status}`} aria-hidden="true" />
    <span>Security scan: {scan.status.replace('_', ' ')}</span>
    {scan.scanner && <span className="mkp-muted">· {scan.scanner}</span>}
    {scan.scannedAt && <span className="mkp-muted">· {prettyDate(scan.scannedAt)}</span>}
  </div>;
}

function ListingCard({ listing, onOpen }: { listing: MarketplaceListing; onOpen: () => void }) {
  return <button className="mkp-card" type="button" onClick={onOpen}>
    <span className="mkp-card-icon"><PackageOpen size={19} aria-hidden="true" /></span>
    <span className="mkp-card-main">
      <span className="mkp-card-heading"><strong>{listing.title || 'Untitled skill'}</strong><span className="mkp-type">Skill</span></span>
      <span className="mkp-card-summary">{listing.summary || 'No summary provided.'}</span>
      <span className="mkp-card-meta">Published by {listing.publisher.displayName} · v{listing.source.version} · {shortDigest(listing.source.digest)}</span>
      <CapabilityChips capabilities={listing.effectiveCapabilities} label="Your access" />
    </span>
    <ArrowUpRight className="mkp-card-open" size={18} aria-hidden="true" />
  </button>;
}

function InstallConfirm({ listing, busy, error, onCancel, onConfirm }: { listing: MarketplaceListing; busy: boolean; error: string; onCancel: () => void; onConfirm: () => void }) {
  return <div className="mkp-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <section className="mkp-modal" role="dialog" aria-modal="true" aria-labelledby="mkp-install-title">
      <button className="mkp-icon-button mkp-modal-close" type="button" aria-label="Close install confirmation" disabled={busy} onClick={onCancel}><X size={17} /></button>
      <p className="mkp-eyebrow">Install skill</p>
      <h2 id="mkp-install-title">Create a private copy?</h2>
      <p>This creates a tenant-owned copy of <strong>{listing.title}</strong>, version {listing.source.version}. It will not run or attach to an agent.</p>
      <dl className="mkp-detail-list"><dt>Source digest</dt><dd>{listing.source.digest || 'Unavailable'}</dd><dt>Publisher</dt><dd>{listing.publisher.displayName}</dd></dl>
      {error && <div className="mkp-alert mkp-alert-error" role="alert">{error}</div>}
      <div className="mkp-modal-actions"><button className="mkp-button mkp-button-secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button><button className="mkp-button mkp-button-primary" type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Installing…' : 'Create private copy'}</button></div>
    </section>
  </div>;
}

function PublishModal({ busy, error, onCancel, onPublished }: { busy: boolean; error: string; onCancel: () => void; onPublished: (listing: MarketplaceListing) => void }) {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [versions, setVersions] = useState<SkillVersion[]>([]);
  const [skillId, setSkillId] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [localError, setLocalError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    void skillBuilderApi.list('owned').then(result => {
      if (active) setSkills(result.items.filter(item => item.state === 'published' && item.canPublish && item.latestVersion));
    }).catch(loadError => { if (active) setLocalError(errorText(loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const selected = useMemo(() => skills.find(skill => skill.id === skillId), [skillId, skills]);
  const loadSkillVersions = async (id: string) => {
    setSkillId(id); setVersion(null); setVersions([]); setLocalError('');
    if (!id) return;
    try {
      const record = await skillBuilderApi.get(id);
      setVersions(record.versions);
      setVersion(record.latestVersion ?? record.versions.at(-1)?.version ?? null);
    } catch (loadError) { setLocalError(errorText(loadError)); }
  };

  const publish = async () => {
    if (!selected || version === null || submitting || busy) return;
    setSubmitting(true); setLocalError('');
    try {
      const listing = await marketplaceApi.publish({ source: { type: 'skill', id: selected.id, version }, visibility: 'public' });
      onPublished(listing);
    } catch (publishError) { setLocalError(errorText(publishError)); }
    finally { setSubmitting(false); }
  };

  return <div className="mkp-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !submitting) onCancel(); }}>
    <section className="mkp-modal" role="dialog" aria-modal="true" aria-labelledby="mkp-publish-title">
      <button className="mkp-icon-button mkp-modal-close" type="button" aria-label="Close publish dialog" disabled={submitting} onClick={onCancel}><X size={17} /></button>
      <p className="mkp-eyebrow">Publish a skill</p>
      <h2 id="mkp-publish-title">Share an immutable version</h2>
      <p>Only published skills you can publish are listed. An active public SkillBuilder share target is required; this dialog does not create or change source permissions.</p>
      {loading ? <p className="mkp-loading-inline">Loading published skills…</p> : skills.length === 0 ? <div className="mkp-inline-empty">No published skills with publish access were found.</div> : <div className="mkp-publish-form">
        <label className="mkp-field">Skill<select value={skillId} onChange={event => void loadSkillVersions(event.target.value)}><option value="">Choose a skill</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}</select></label>
        <label className="mkp-field">Published version<select value={version ?? ''} onChange={event => setVersion(event.target.value ? Number(event.target.value) : null)} disabled={!versions.length}><option value="">Choose a version</option>{versions.map(item => <option key={item.version} value={item.version}>Version {item.version}</option>)}</select></label>
        {selected && version !== null && <p className="mkp-publish-selection">This will publish <strong>{selected.name}</strong>, version {version}, to all signed-in FuzeAgent users. The server rechecks source publish and public-share capabilities.</p>}
      </div>}
      {(error || localError) && <div className="mkp-alert mkp-alert-error" role="alert">{localError || error}</div>}
      <div className="mkp-modal-actions"><button className="mkp-button mkp-button-secondary" type="button" disabled={submitting} onClick={onCancel}>Cancel</button><button className="mkp-button mkp-button-primary" type="button" disabled={submitting || !selected || version === null || loading} onClick={() => void publish()}>{submitting ? 'Publishing…' : 'Publish listing'}</button></div>
    </section>
  </div>;
}

export default function Marketplace() {
  const [view, setView] = useState<View>('browse');
  const [query, setQuery] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [listings, setListings] = useState<MarketplaceListing[]>([]);
  const [installs, setInstalls] = useState<MarketplaceInstall[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<MarketplaceListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [installTarget, setInstallTarget] = useState<MarketplaceListing | null>(null);
  const [installKey, setInstallKey] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [showPublish, setShowPublish] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refreshListings = useCallback(async (search = query) => {
    setLoading(true); setError(''); setNextCursor(null);
    try {
      const result = await marketplaceApi.list(search);
      setListings(result.items); setNextCursor(result.nextCursor);
    } catch (requestError) { setError(errorText(requestError)); setListings([]); }
    finally { setLoading(false); }
  }, [query]);

  const refreshInstalls = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await marketplaceApi.installs();
      setInstalls(result.items); setNextCursor(result.nextCursor);
    } catch (requestError) { setError(errorText(requestError)); setInstalls([]); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (view === 'browse') void refreshListings(); else void refreshInstalls(); }, [view, refreshListings, refreshInstalls]);

  const openListing = async (listing: MarketplaceListing) => {
    setSelected(listing); setError('');
    try { setSelected(await marketplaceApi.get(listing.id)); }
    catch (requestError) { setSelected(null); setError(errorText(requestError)); }
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true); setError('');
    try {
      if (view === 'browse') {
        const result = await marketplaceApi.list(query, nextCursor);
        setListings(items => [...items, ...result.items]); setNextCursor(result.nextCursor);
      } else {
        const result = await marketplaceApi.installs(nextCursor);
        setInstalls(items => [...items, ...result.items]); setNextCursor(result.nextCursor);
      }
    } catch (requestError) { setError(errorText(requestError)); }
    finally { setLoadingMore(false); }
  };

  const doInstall = async () => {
    const target = installTarget;
    const idempotencyKey = installKey;
    if (!target || !idempotencyKey || target.effectiveCapabilities.copy !== true || installing) return;
    setInstalling(true); setError('');
    try {
      const result = await marketplaceApi.install(target.id, idempotencyKey);
      setInstallTarget(null); setInstallKey(null); setSelected(null);
      setNotice(result.idempotentReplay ? `The private copy of ${target.title} already exists.` : `Created a private copy of ${target.title}. It was not attached or executed.`);
      setView('installs');
    } catch (requestError) {
      const message = errorText(requestError);
      await refreshListings();
      setError(message);
    }
    finally { setInstalling(false); }
  };

  const withdraw = async (listing: MarketplaceListing) => {
    if (!listing.canWithdraw || withdrawing || !window.confirm(`Withdraw “${listing.title}” from the signed-in marketplace? Existing installed copies will remain unchanged.`)) return;
    setWithdrawing(true); setError('');
    try {
      await marketplaceApi.withdraw(listing.id);
      setSelected(null); setNotice('Listing withdrawn. Existing installed copies are unchanged.');
      await refreshListings();
    } catch (requestError) { setError(errorText(requestError)); }
    finally { setWithdrawing(false); }
  };

  const onPublished = async (listing: MarketplaceListing) => {
    setShowPublish(false); setNotice(`${listing.title || 'Skill'} is now listed for signed-in users.`);
    setQuery(''); setSearchDraft(''); setView('browse'); await refreshListings('');
    setSelected(listing);
  };

  return <section className="mkp-root" aria-label="Marketplace">
    <header className="mkp-heading">
      <div><p className="mkp-eyebrow">FuzeAgent assets</p><h1>Marketplace</h1><p>Discover published skills and create a private copy when your access allows it.</p></div>
      <button className="mkp-button mkp-button-primary" type="button" onClick={() => { setError(''); setShowPublish(true); }}><Plus size={16} /> Publish a skill</button>
    </header>

    {notice && <div className="mkp-alert mkp-alert-success" role="status">{notice}<button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}><X size={15} /></button></div>}
    {error && !selected && <div className="mkp-alert mkp-alert-error" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}

    <div className="mkp-toolbar">
      <div className="mkp-tabs" role="tablist" aria-label="Marketplace views">
        <button type="button" role="tab" aria-selected={view === 'browse'} className={view === 'browse' ? 'active' : ''} onClick={() => setView('browse')}><Store size={15} /> Browse</button>
        <button type="button" role="tab" aria-selected={view === 'installs'} className={view === 'installs' ? 'active' : ''} onClick={() => setView('installs')}><ArrowDownToLine size={15} /> My installs</button>
      </div>
      <button className="mkp-button mkp-button-secondary mkp-refresh" type="button" disabled={loading} onClick={() => view === 'browse' ? void refreshListings() : void refreshInstalls()}><RefreshCw size={15} /> Refresh</button>
    </div>

    {view === 'browse' && <form className="mkp-search" onSubmit={event => { event.preventDefault(); setQuery(searchDraft); void refreshListings(searchDraft); }}>
      <label className="mkp-search-label" htmlFor="marketplace-search"><Search size={16} /><span className="mkp-sr-only">Search skills</span></label>
      <input id="marketplace-search" value={searchDraft} onChange={event => setSearchDraft(event.target.value)} placeholder="Search published skills" />
      <button className="mkp-button mkp-button-secondary" type="submit">Search</button>
    </form>}

    {error && selected && <div className="mkp-alert mkp-alert-error" role="alert">{error}</div>}
    {loading ? <div className="mkp-loading"><span className="mkp-spinner" />Loading {view === 'browse' ? 'marketplace listings' : 'your installs'}…</div> : view === 'browse' ? listings.length ? <div className="mkp-list">{listings.map(listing => <ListingCard key={listing.id} listing={listing} onOpen={() => void openListing(listing)} />)}</div> : <div className="mkp-empty"><PackageOpen size={25} /><h2>No published skills found</h2><p>Try another search, or publish a skill version you are allowed to share.</p></div> : installs.length ? <div className="mkp-install-list">{installs.map(item => <article className="mkp-install-row" key={item.installId}><span className="mkp-card-icon"><ArrowDownToLine size={18} /></span><div><strong>Private skill copy</strong><p>Source version {item.source.version} · {shortDigest(item.source.digest)}</p><small>Installed {prettyDate(item.installedAt)} · asset {item.installedAsset.id}</small></div></article>)}</div> : <div className="mkp-empty"><ArrowDownToLine size={25} /><h2>No installs yet</h2><p>When you install a skill with copy access, it will appear here as a private copy.</p></div>}
    {!loading && nextCursor && <div className="mkp-more"><button className="mkp-button mkp-button-secondary" type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}

    {selected && <div className="mkp-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section className="mkp-modal mkp-listing-modal" role="dialog" aria-modal="true" aria-labelledby="mkp-listing-title">
        <button className="mkp-icon-button mkp-modal-close" type="button" aria-label="Close listing details" onClick={() => setSelected(null)}><X size={17} /></button>
        <p className="mkp-eyebrow">Published skill · version {selected.source.version}</p>
        <h2 id="mkp-listing-title">{selected.title || 'Untitled skill'}</h2>
        <p>{selected.summary || 'No summary provided.'}</p>
        <div className="mkp-detail-block"><span>Publisher</span><strong>{selected.publisher.displayName}</strong><span>Source digest</span><code title={selected.source.digest}>{selected.source.digest || 'Unavailable'}</code><span>Published</span><strong>{prettyDate(selected.publishedAt)}</strong></div>
        <div className="mkp-capability-sections"><div><h3>Source permissions, target, and capabilities</h3><CapabilityChips capabilities={selected.sourceCapabilities} label="Recorded source access" /><p className="mkp-capability-help">Public is a target type; view, use, and edit are permissions. Copy and publish are derived capabilities.</p></div><div><h3>Your current access</h3><CapabilityChips capabilities={selected.effectiveCapabilities} label="Resolved for your account" /></div></div>
        <div className="mkp-detail-block"><span>Required configuration</span><pre>{JSON.stringify(selected.requiredConfiguration ?? {}, null, 2)}</pre><span>Compatibility</span><pre>{JSON.stringify(selected.compatibility ?? {}, null, 2)}</pre></div>
        <ScanStatus listing={selected} />
        {selected.tags.length > 0 && <div className="mkp-tags">{selected.tags.map(tag => <span key={tag}>{tag}</span>)}</div>}
        {selected.effectiveCapabilities.view && selected.snapshot?.document && <details className="mkp-preview"><summary>View published skill</summary><pre>{selected.snapshot.document}</pre></details>}
        {!selected.effectiveCapabilities.view && selected.effectiveCapabilities.use && <div className="mkp-inline-note">This source grants use access but not view or copy. Marketplace does not execute skills.</div>}
        {!selected.effectiveCapabilities.copy && <div className="mkp-inline-note">Install is unavailable because your effective copy capability is off.</div>}
        <div className="mkp-modal-actions mkp-detail-actions">
          {selected.canWithdraw && <button className="mkp-button mkp-button-danger" type="button" disabled={withdrawing} onClick={() => void withdraw(selected)}>{withdrawing ? 'Withdrawing…' : 'Withdraw listing'}</button>}
          {selected.effectiveCapabilities.copy === true && <button className="mkp-button mkp-button-primary" type="button" onClick={() => { setInstallKey(window.crypto.randomUUID()); setError(''); setInstallTarget(selected); }}><ArrowDownToLine size={16} /> Install private copy</button>}
        </div>
      </section>
    </div>}
    {installTarget && <InstallConfirm listing={installTarget} busy={installing} error={error} onCancel={() => { setInstallTarget(null); setInstallKey(null); setError(''); }} onConfirm={() => void doInstall()} />}
    {showPublish && <PublishModal busy={false} error={error} onCancel={() => setShowPublish(false)} onPublished={listing => void onPublished(listing)} />}
  </section>;
}
