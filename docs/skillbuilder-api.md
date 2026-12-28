# SkillBuilder API

All routes require a verified FuzeFront identity. Release flag
fuzeagent.skill-builder.enabled defaults OFF and is enforced by the API.
The UI reads the runtime switch from GET /api/skillbuilder/status, which
remains available while the feature is OFF:

```json
{"enabled": false, "flag": "fuzeagent.skill-builder.enabled"}
```

When disabled, catalog and skill routes return HTTP 503 with
{"error":"feature_disabled"}. Helm controls the runtime value through
orchestrator.skillBuilder.enabled, rendered as
FEATURE_FLAG_FUZEAGENT_SKILL_BUILDER_ENABLED.

## Drafts and versions

- GET /api/skillbuilder/catalog/custom-fields
- POST /api/skillbuilder/skills with `{ "document": "<Markdown with YAML frontmatter>" }`
- GET /api/skillbuilder/skills?scope=owned|shared&cursor=...&limit=...
- GET /api/skillbuilder/skills/{id}
- PUT /api/skillbuilder/skills/{id}/draft with `{ "document": "...", "expected_revision": 1 }`
- POST /api/skillbuilder/skills/{id}/publish with `{ "expected_revision": 1, "note": "optional" }`
- GET /api/skillbuilder/skills/{id}/versions
- GET /api/skillbuilder/skills/{id}/versions/{version}
- POST /api/skillbuilder/skills/{id}/restore with `{ "version": 1, "note": "required", "mode": "draft|publish", "expected_revision": 2 }`
- GET /api/skillbuilder/skills/{id}/events for lifecycle notes and restore provenance
- POST /api/skillbuilder/skills/{id}/copy with optional `{ "version": 1 }`; absent selects latest published
- POST /api/skillbuilder/skills/{id}/archive, /unarchive, and /delete with `{ "expected_revision": N }`
- Share and manager endpoints are in the authorization router under /api/skillbuilder/.

Draft responses include ETag: "<revision>"; stale writes return HTTP 409
with the current revision and ETag. The request body also carries
expected_revision so non-browser clients can use the same conflict check.
Writes persist only the canonical Markdown document. Guided fields are derived
from validated frontmatter, and unknown frontmatter values are retained.

## Migration

SkillBuilder uses an isolated tracking table named
skillbuilder_schema_migrations; it never reads or alters the legacy
schema_migrations table. On a reviewed target database, inspect then apply
only this feature's numbered SQL migrations:

```sh
python /app/skillbuilder_migrate.py status
python /app/skillbuilder_migrate.py migrate
```

The runner verifies immutable SHA-256 checksums and applies 010 then 011
in transactions. It is separate from the generic RUN_MIGRATIONS switch, which
does not apply SkillBuilder schema. The entrypoint runs it only when the
explicit RUN_SKILLBUILDER_MIGRATIONS=true opt-in is supplied. No chart value
enables this by default. Keep the SkillBuilder release flag OFF until a
reviewed migration preflight and persistence, authorization, and lifecycle
checks pass.
