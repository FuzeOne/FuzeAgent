# FuzeAgent Marketplace v1 contract

## Scope

This slice implements a generic marketplace adapter boundary and registers only
the SkillBuilder skill adapter. Rulesets, blueprints, templates, MCP packages,
anonymous access, and agent attachment/execution are deferred. Adding a future
adapter must define its source authorization, immutable export, effective share
capabilities, and tenant-owned copy operation before it is registered.

All Marketplace routes require a verified signed-in FuzeAgent user. `public`
means visible to all signed-in users; it never means anonymous access. A skill
listing can be published only when the exact immutable source version is
publishable by the caller and has an active SkillBuilder `TargetType.public`
share. Marketplace publication does not create or modify source shares.

## Routes

- `GET /api/marketplace/status`
  - Authenticated and readable while off; returns
    `{enabled:boolean,flag:"fuzeagent.marketplace.enabled"}`. `enabled` is
    true only when both Marketplace and SkillBuilder flags are enabled.
- `POST /api/marketplace/listings`
  - Request: `{source:{type:"skill",id:<UUID>,version:<positive integer>},visibility:"public",metadata?:{title?,summary?,tags?}}`
  - Requires the caller's existing exact-version `publish` capability and an
    active public source share. Creates a frozen listing snapshot and digest.
- `GET /api/marketplace/listings?type=skill&q=&cursor=&limit=`
  - Returns `{items,next_cursor}`. Only active listings whose source still has
    an active public share and is not archived/deleted are discoverable.
- `GET /api/marketplace/listings/{listing_id}`
  - Returns one active listing. Snapshot content is present only if the caller's
    current source capability includes `view`; public-use-only sees metadata and
    capabilities, not document content.
- `POST /api/marketplace/listings/{listing_id}/installs`
  - Empty `{}` body and required `Idempotency-Key: <UUID>` header. Rechecks the
    exact source's active public share and current `copy` capability, verifies
    the exact source version/digest, and creates a personal draft copy plus
    provenance in one PostgreSQL transaction. It does not attach, use, execute,
    or restart anything. Reusing the same key for caller/tenant/listing returns
    the existing installation. A new key requests another explicit copy.
- `GET /api/marketplace/installs?cursor=&limit=`
  - Returns only install records created by the caller in the caller's verified tenant.
- `DELETE /api/marketplace/listings/{listing_id}`
  - Publisher-only withdrawal, `204` on success. Blocks new browse/install;
    existing installed copies remain unchanged.

Common errors use FastAPI `{detail:...}`. A stale/different immutable digest is
`409`; inaccessible/withdrawn source or listing is hidden as `404`; storage or
authorization-service failure is `503`. Marketplace is gated by
`FEATURE_FLAG_FUZEAGENT_MARKETPLACE_ENABLED` and
`FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED`; all product routes return 503
unless both are explicitly true.

## Listing DTO

```json
{
  "id": "<listing UUID>",
  "type": "skill",
  "source": {"id":"<skill UUID>","version":1,"digest":"<sha256>"},
  "visibility": "public",
  "status": "published",
  "publisher": {"id":"<user id>","display_name":"<safe display name>"},
  "title": "...",
  "summary": "...",
  "tags": [],
  "source_capabilities": {"view":true,"read_published":true,"copy":true,"use":false,"edit":true,"publish":true,"public":true},
  "effective_capabilities": {"view":true,"read_published":true,"copy":true,"use":false,"edit":false,"publish":false,"public":true},
  "can_withdraw": false,
  "required_configuration": [],
  "compatibility": {},
  "scan": {"status":"not_scanned","scanner":null,"scanned_at":null},
  "published_at": "...",
  "snapshot": {"document":"..."}
}
```

`source_capabilities` records the publisher's exact authorization at
publication. `effective_capabilities` is resolved for the current caller on
each read from existing SkillBuilder authorization, with exact fields `view`,
`read_published`, `copy`, `use`, `edit`, `publish`, and `public`. `view` is the
explicit view/edit share level; `read_published` separately reports the
existing SkillBuilder published-read capability that use shares also carry. It
is not a grant. The UI shows
install only when `effective_capabilities.copy` is true; the server repeats the
check inside the install transaction. Public-use without view does not return
the document and cannot install a copy. `can_withdraw` is independent from
source permissions and is true only for the listing publisher.

## Storage and migration boundary

`asset_marketplace_listings` stores an immutable source version, digest, safe
listing metadata, publish-time source capabilities, scan status, and snapshot.
`asset_marketplace_installs` stores tenant/user/listing/source provenance and
the copied skill ID; its idempotency key is unique per tenant, caller, and
listing. Both tables are separate from SkillBuilder and ruleset tables.

The dedicated `marketplace_migrate.py` runner uses
`marketplace_migrations/001_marketplace.sql` and the isolated
`asset_marketplace_schema_migrations` tracking table. `status` is read-only;
`migrate` creates the tracking table and applies pending checksummed migrations.
This runner is not wired into generic startup migration. Parent owns Helm job,
router mounting in `main.py`, and feature rollout integration.
