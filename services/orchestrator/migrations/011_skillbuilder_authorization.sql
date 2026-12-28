-- Explicit manager grants and per-skill recipient grants for SkillBuilder.
-- The manager relation is deliberately separate from organization membership.

CREATE TABLE IF NOT EXISTS skill_owner_managers (
    owner_type TEXT NOT NULL CHECK (owner_type IN ('agent', 'organization')),
    owner_id TEXT NOT NULL CHECK (length(owner_id) > 0),
    manager_user_id TEXT NOT NULL CHECK (length(manager_user_id) > 0),
    granted_by TEXT NOT NULL CHECK (length(granted_by) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ NULL,
    PRIMARY KEY (owner_type, owner_id, manager_user_id)
);

CREATE INDEX IF NOT EXISTS idx_skill_owner_managers_active_user
    ON skill_owner_managers (manager_user_id, owner_type, owner_id)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS skill_shares (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    skill_id UUID NOT NULL REFERENCES skillbuilder_skills(id),
    target_type TEXT NOT NULL CHECK (
        target_type IN ('person', 'agent', 'organization', 'public')
    ),
    target_id TEXT NULL,
    permission TEXT NOT NULL CHECK (permission IN ('view', 'use', 'edit')),
    can_publish BOOLEAN NOT NULL DEFAULT FALSE,
    granted_by TEXT NOT NULL CHECK (length(granted_by) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ NULL,
    CONSTRAINT skill_shares_target_shape CHECK (
        (target_type = 'public' AND target_id IS NULL)
        OR (target_type <> 'public' AND target_id IS NOT NULL AND length(target_id) > 0)
    ),
    CONSTRAINT skill_shares_publish_only_for_edit CHECK (
        NOT can_publish OR permission = 'edit'
    ),
    CONSTRAINT skill_shares_public_not_edit CHECK (
        target_type <> 'public' OR permission <> 'edit'
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_shares_one_active_target
    ON skill_shares (skill_id, target_type, COALESCE(target_id, ''))
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_skill_shares_active_target_lookup
    ON skill_shares (target_type, target_id, skill_id)
    WHERE revoked_at IS NULL;
