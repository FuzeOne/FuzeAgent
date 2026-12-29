# FuzeAgent Marketplace Plan

## Scope

V1 adds a marketplace for **SkillBuilder skills only**. All marketplace routes require an authenticated FuzeAgent user; there are no anonymous listing or detail routes. The existing share permission enum is `view`/`use`/`edit`; `public` is a share target type, not a permission. `copy` is a derived capability (`can_copy`) from eligible view/edit access, not a share level. Preserve current public-target resolution: public-view resolves view and `can_copy=true`; public-use resolves use and `can_copy=false`. A listing never grants more access than the source share. The UI shows effective caller capabilities returned by the backend; it renders **Install** only when effective `copy` is true. The install API independently rechecks capability and fails closed.

Installation is a deliberate user action that creates a tenant-owned copy pinned to an exact immutable SkillBuilder version. Installing never runs the skill, attaches it to an agent, changes an agent, restarts a workload, or grants capability. The source listing and installed private copy are separate records. Later source updates do not silently update copies; withdrawing a listing blocks new installs and preserves history.

MCP Builder is deferred. Ruleset Builder is not part of this marketplace implementation. Agent blueprints and templates are not listed or installable in V1. Keep an extensible source-adapter contract so later types can be added without making existing type adapters mutable or weakening their permissions.

## Existing source anchors

- SkillBuilder API/client and capability names: `services/orchestrator/skillbuilder_router.py`, `services/orchestrator/skillbuilder_permissions.py`, and `services/ui-react/src/services/skillBuilderApi.ts`. The UI already consumes `permission`, `canCopy`, `canEdit`, `canPublish`, `isOwner`, and `canManage`; Marketplace must use backend-resolved effective caller capabilities, not infer from publisher-level listing metadata.
- SkillBuilder provides immutable versions, revisions, tenant resolution, and a migration path. Marketplace listings must reference exact source ID/version/digest through the adapter and must not copy draft data.
- Existing MCP endpoint configuration lives in `AgentEnvSetupStudio.tsx`; MCP authoring is not in V1.
- `agent_lifecycle_router.py` exposes agent templates, `image_registry_router.py` has a mutable in-memory template registry, and `studio_store.py` stores blueprints in JSONB. These sources are explicitly excluded from V1 listing/install until they gain immutable version and authorization adapters.
- FuzeMarket is an unrelated Shopify marketing/SEO dashboard; this marketplace belongs in FuzeAgent.

## Security and data contract

- Marketplace discovery is global across signed-in users, but source asset records remain tenant-scoped. Only an explicitly published, sanitized immutable snapshot and required listing metadata are exposed cross-tenant.
- Publishing requires the caller's source-side `can_publish` capability and an exact published source version. `visibility: public` is backed by an active existing SkillBuilder share with target type `public`; it is still only visible through authenticated marketplace routes. The listing does not invent a permission or bypass public-view/public-use behavior. Preserve the distinction among permission (`view`/`use`/`edit`), target (`public` or named principal), and derived capabilities (`can_copy`, `can_publish`).
- Listing detail returns recorded source access and **effective caller capabilities** (`view`, `copy`, `use`, `edit`, `publish`, `public`). These are not all share levels: `public` is the target, `view`/`use`/`edit` are permissions, and `copy`/`publish` are derived capabilities. The UI must label these distinctions and not conflate them. It may show an install control only when effective `copy` is true; API rechecks `copy` at install time to cover revocation races.
- Public listing does not expose tenant internals, drafts, private documents, secrets, or unrelated source metadata. Show publisher identity, source type/ID/version/digest, capability/share levels, required configuration, compatibility, and honest security scan status. Use `not_scanned`, `unavailable`, `pending`, `passed`, or `failed`; never imply “trusted,” “safe,” or “verified” without evidence.
- Install creates a tenant-owned independent copy from the exact version. Preserve source listing, source asset ID, version, digest, publisher, and install timestamp. Do not automatically attach/use it. Use one stable `Idempotency-Key` per user-confirmed installation; retries of the same uncertain request reuse the key, while a separate installation requires a new user confirmation/key.
- Withdraw is publisher-authorized, blocks new installs immediately, and does not mutate existing installed copies. Recheck source capability on publish, detail, and install. Cross-tenant source access remains denied.
- Resolve caller tenant from verified Security identity and existing source authorization; do not trust tenant IDs supplied by UI as authority. UI may send the established tenant selector only as an untrusted selector when the existing client requires it.
- No secret values in listing, snapshot, response, logs, or browser storage. Remove or redact secret-bearing fields before snapshot creation.

## Generic adapter contract for later asset types

Keep Marketplace storage independent of asset type. A source adapter must provide: `type`, exact source ID/version/digest, immutable sanitized snapshot, source owner, source capabilities, effective caller capabilities, required configuration, compatibility, scan metadata, publish authorization, install-copy operation, and withdrawal behavior. If an adapter cannot prove an immutable exact version, recheck capabilities, or create an authorized tenant-owned copy, it fails closed and is not exposed. Future ruleset, blueprint, template, or MCP adapters require separate reviewed work; they are not part of V1 API/UI scope.

## UI/API behavior

- Tabs/views: Browse marketplace and My installs. Search/filter by name and asset metadata, open a listing detail, and show version/digest, publisher, capabilities, config requirements, compatibility, and scan state.
- Capability behavior: show view/use/edit as descriptive access flags only; do not imply they equal installation rights. Show Install only for effective `copy=true`; hide or disable with a clear explanation for `copy=false`. Never render edit/publish actions for another tenant's source.
- Install confirmation names the exact source version and that a tenant-owned copy will be created. On success, show the installed asset and provenance. Reuse the same idempotency key for retrying an uncertain request. Never launch/execute/attach it.
- Loading, empty, unauthenticated, forbidden, unavailable, stale/conflict, withdrawn, and rate-limit errors must have clear UI states. On 409 preserve local input; do not claim a write succeeded. Handle capability revocation between detail and install as a normal denial and refresh the listing state.
- Mount Marketplace in the FuzeAgent shell and expose it only after the authenticated Marketplace status endpoint reports the exact feature flag enabled. Keep its API/migration boundary separate from SkillBuilder and generic startup migrations.
- Keep the FuzeAgent navigation sections `chat`, `agents`, `projects`, `coding`, `templates`, `env-setup`, `brains`, `personas`, `tasks`, `sandboxes`, and `escalations` behind their matching host flags `fuzeagent.tab.<section>`. Missing flags evaluate to false. Org Chart stays available; SkillBuilder and Marketplace continue to use their authenticated backend availability checks.
- Ship Marketplace code with production Marketplace values disabled first. After the exact image containing the migration runner is deployed, enable the dedicated Marketplace PreSync migration and feature flag in a separate normal GitOps change.

## Milestones and acceptance

1. **Contract lock:** agree exact endpoints, normalized DTOs, permission/target/derived-capability distinction, visibility semantics, and errors with backend adapter. V1 only supports skill source adapter.
2. **API client:** typed listing, detail, publish, install, withdrawal, and installed-copy methods; auth and verified tenant selector behavior matches existing SkillBuilder client; request errors retain HTTP status and safe detail.
3. **Marketplace UI:** browse, search/filter, detail, install confirmation, My installs, publish/withdraw owner flows, responsive and keyboard accessible. Render install only when effective caller `copy=true`.
4. **Focused validation:** client contract tests for routes/methods/body/response normalization and 401/403/404/409/503; component tests for capability gates, no install without copy, explicit confirmation, withdrawn listing, loading/empty/error states, and no auto-attach/execute. Run UI type-check and production build when dependencies are available.

## Out of scope

- MCP Builder, MCP packages, Ruleset Builder, agent blueprints, and templates.
- Anonymous marketplace browse/detail, anonymous public links, and anonymous installs.
- Automatic execution, use, or agent attachment on install; remote live references that silently follow source updates.
- Admin preapproval. Users can publish only assets they are authorized to publish; the UI must show security scan status honestly and preserve provenance.
