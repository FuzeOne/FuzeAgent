-- SkillBuilder canonical drafts and immutable publication snapshots.
CREATE TABLE IF NOT EXISTS skillbuilder_skills (
    id UUID PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('person', 'agent', 'organization')),
    owner_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('draft', 'published', 'archived', 'deleted')),
    draft_document TEXT NOT NULL,
    draft_revision BIGINT NOT NULL CHECK (draft_revision > 0),
    created_by TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    source_skill_id UUID NULL REFERENCES skillbuilder_skills(id),
    source_version BIGINT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ NULL,
    CONSTRAINT skillbuilder_copy_attribution_pair
        CHECK ((source_skill_id IS NULL AND source_version IS NULL)
            OR (source_skill_id IS NOT NULL AND source_version IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_skillbuilder_skills_owner
    ON skillbuilder_skills (tenant_id, owner_type, owner_id, id DESC)
    WHERE state <> 'deleted';

CREATE TABLE IF NOT EXISTS skillbuilder_skill_versions (
    skill_id UUID NOT NULL REFERENCES skillbuilder_skills(id),
    version BIGINT NOT NULL CHECK (version > 0),
    document TEXT NOT NULL,
    note TEXT NULL,
    published_by TEXT NOT NULL,
    restored_from BIGINT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (skill_id, version),
    FOREIGN KEY (skill_id, restored_from)
        REFERENCES skillbuilder_skill_versions(skill_id, version)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS idx_skillbuilder_skill_versions_latest
    ON skillbuilder_skill_versions (skill_id, version DESC);

CREATE TABLE IF NOT EXISTS skillbuilder_events (
    id BIGSERIAL PRIMARY KEY,
    skill_id UUID NOT NULL REFERENCES skillbuilder_skills(id),
    event_type TEXT NOT NULL CHECK (
        event_type IN ('created', 'copied', 'draft_saved', 'published', 'restored_to_draft',
                       'restored_and_published', 'archived', 'unarchived', 'soft_deleted')
    ),
    actor_id TEXT NOT NULL,
    note TEXT NULL,
    source_version BIGINT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_skillbuilder_events_skill
    ON skillbuilder_events (skill_id, id DESC);
