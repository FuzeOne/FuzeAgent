CREATE TABLE IF NOT EXISTS asset_marketplace_listings (
    id UUID PRIMARY KEY,
    asset_type TEXT NOT NULL CHECK (length(asset_type) > 0),
    source_id TEXT NOT NULL,
    source_version TEXT NOT NULL,
    digest CHAR(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    visibility TEXT NOT NULL CHECK (visibility = 'public'),
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'withdrawn')),
    publisher_id TEXT NOT NULL,
    publisher_display_name TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
    required_configuration JSONB NOT NULL DEFAULT '[]'::jsonb,
    compatibility JSONB NOT NULL DEFAULT '{}'::jsonb,
    scan JSONB NOT NULL DEFAULT '{"status":"not_scanned","scanner":null,"scanned_at":null}'::jsonb,
    snapshot JSONB NOT NULL,
    published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    withdrawn_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS asset_marketplace_listings_browse_idx
    ON asset_marketplace_listings (published_at DESC, id DESC)
    WHERE status = 'published';
CREATE INDEX IF NOT EXISTS asset_marketplace_listings_type_idx
    ON asset_marketplace_listings (asset_type, published_at DESC, id DESC)
    WHERE status = 'published';

CREATE TABLE IF NOT EXISTS asset_marketplace_installs (
    id UUID PRIMARY KEY,
    listing_id UUID NOT NULL REFERENCES asset_marketplace_listings(id),
    tenant_id TEXT NOT NULL,
    installed_by TEXT NOT NULL,
    asset_type TEXT NOT NULL CHECK (length(asset_type) > 0),
    idempotency_key UUID NOT NULL,
    source_id TEXT NOT NULL,
    source_version TEXT NOT NULL,
    digest CHAR(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    status TEXT NOT NULL DEFAULT 'installed' CHECK (status = 'installed'),
    installed_asset_id TEXT NOT NULL,
    installed_snapshot JSONB NOT NULL,
    installed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS asset_marketplace_installs_tenant_idx
    ON asset_marketplace_installs (tenant_id, installed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS asset_marketplace_installs_idempotency_idx
    ON asset_marketplace_installs (tenant_id, installed_by, listing_id, idempotency_key);
