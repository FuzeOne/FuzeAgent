-- Persist provider definitions separately from agent configuration. Credentials
-- remain in the encrypted integrations store; this table contains references
-- only.
CREATE TABLE IF NOT EXISTS studio_providers (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    model TEXT,
    credential_provider TEXT,
    base_url TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (organization_id, id)
);

CREATE TABLE IF NOT EXISTS studio_agents (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE studio_agents
    ADD COLUMN IF NOT EXISTS provider_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_studio_agents_org_id
    ON studio_agents (organization_id, id);

INSERT INTO studio_providers (
    organization_id, id, name, provider_type, model, credential_provider,
    base_url, enabled
)
SELECT org.organization_id, provider.id, provider.name, provider.provider_type,
       provider.model, provider.credential_provider, provider.base_url,
       provider.enabled
FROM (
    SELECT 'org_default'::TEXT AS organization_id
    UNION
    SELECT DISTINCT organization_id FROM studio_agents
) AS org
CROSS JOIN (
    VALUES
        ('default'::TEXT, 'Default (unconfigured)'::TEXT, 'default'::TEXT,
         NULL::TEXT, NULL::TEXT, NULL::TEXT, FALSE),
        ('openrouter-free'::TEXT, 'OpenRouter Free'::TEXT, 'openrouter'::TEXT,
         'openrouter/free'::TEXT, 'openrouter'::TEXT,
         'https://openrouter.ai/api/v1'::TEXT, TRUE)
) AS provider(id, name, provider_type, model, credential_provider, base_url, enabled)
ON CONFLICT (organization_id, id) DO NOTHING;

UPDATE studio_agents
SET provider_id = 'openrouter-free',
    payload = jsonb_set(COALESCE(payload, '{}'::JSONB), '{providerId}',
                        '"openrouter-free"'::JSONB, TRUE),
    updated_at = NOW()
WHERE provider_id IS NULL;

ALTER TABLE studio_agents
    ALTER COLUMN provider_id SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_studio_agents_provider_org'
          AND conrelid = 'studio_agents'::regclass
    ) THEN
        ALTER TABLE studio_agents
            ADD CONSTRAINT fk_studio_agents_provider_org
            FOREIGN KEY (organization_id, provider_id)
            REFERENCES studio_providers (organization_id, id);
    END IF;
END $$;
