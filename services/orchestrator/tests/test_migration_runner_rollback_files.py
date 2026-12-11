"""migration_runner must never treat *_rollback.sql files as forward migrations."""

import asyncio

import migration_runner as mr


def _runner(tmp_path, applied):
    r = mr.MigrationRunner("postgresql://unused")
    r.migrations_dir = tmp_path

    async def _applied(_conn):
        return applied

    r.get_applied_migrations = _applied
    return r


def test_rollback_files_are_not_pending(tmp_path):
    for name in (
        "008_pricing.sql",
        "009_a2a_tenants.sql",
        "009_a2a_tenants_rollback.sql",
        "010_rollback.sql",
    ):
        (tmp_path / name).write_text("-- sql\n")
    pending = asyncio.run(_runner(tmp_path, {"008"}).get_pending_migrations(None))
    assert [p.name for p in pending] == ["009_a2a_tenants.sql"]
