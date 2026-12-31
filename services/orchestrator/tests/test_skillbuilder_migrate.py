from contextlib import asynccontextmanager

import pytest

from services.orchestrator.skillbuilder_migrate import (
    SkillBuilderMigration,
    SkillBuilderMigrationRunner,
    discover_migrations,
)


class FakeConnection:
    def __init__(self, legacy_schema=None):
        self.legacy_schema = legacy_schema
        self.skillbuilder_rows = {}
        self.statements = []

    async def fetchval(self, query):
        assert "skillbuilder_schema_migrations" in query
        return self.skillbuilder_rows is not None and bool(
            any(
                "CREATE TABLE IF NOT EXISTS skillbuilder_schema_migrations" in s
                for s in self.statements
            )
            or self.skillbuilder_rows
        )

    async def fetch(self, query):
        assert "FROM skillbuilder_schema_migrations" in query
        return [
            {"version": version, "filename": filename, "checksum": checksum}
            for version, (filename, checksum) in self.skillbuilder_rows.items()
        ]

    async def execute(self, query, *args):
        self.statements.append(query)
        if query.lstrip().startswith("INSERT INTO skillbuilder_schema_migrations"):
            version, filename, checksum = args
            self.skillbuilder_rows[version] = (filename, checksum)
        return "OK"

    @asynccontextmanager
    async def transaction(self):
        yield


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "legacy_schema",
    [
        None,
        {"version", "filename", "applied_at"},
        {"version", "name", "applied_at", "checksum", "execution_time_ms"},
    ],
)
async def test_migration_runner_uses_isolated_tracking_for_both_legacy_shapes(
    legacy_schema,
):
    connection = FakeConnection(legacy_schema)
    migration = SkillBuilderMigration(
        version="010",
        filename="010_skillbuilder.sql",
        sql="CREATE TABLE skillbuilder_example(id INT)",
        checksum="a" * 64,
    )
    runner = SkillBuilderMigrationRunner(connection, [migration])

    current, pending = await runner.status()
    assert current == []
    assert pending == [migration]

    assert await runner.migrate() == ["010"]
    assert await runner.status() == ([migration], [])
    assert connection.legacy_schema == legacy_schema
    assert all(
        "schema_migrations" not in statement.lower()
        or "skillbuilder_schema_migrations" in statement.lower()
        for statement in connection.statements
    )


@pytest.mark.asyncio
async def test_migration_runner_rejects_changed_applied_checksum():
    connection = FakeConnection()
    migration = SkillBuilderMigration(
        version="010",
        filename="010_skillbuilder.sql",
        sql="SELECT 1",
        checksum="a" * 64,
    )
    runner = SkillBuilderMigrationRunner(connection, [migration])
    await runner.migrate()
    changed = SkillBuilderMigration(
        version="010",
        filename="010_skillbuilder.sql",
        sql="SELECT 2",
        checksum="b" * 64,
    )
    with pytest.raises(RuntimeError, match="checksum"):
        await SkillBuilderMigrationRunner(connection, [changed]).status()


def test_discovery_orders_only_skillbuilder_sql_and_hashes_contents(tmp_path):
    (tmp_path / "011_skillbuilder_authorization.sql").write_text("SELECT 11;")
    (tmp_path / "010_skillbuilder.sql").write_text("SELECT 10;")
    (tmp_path / "012_agent_providers.sql").write_text("SELECT 12;")
    (tmp_path / "009_other.sql").write_text("SELECT 9;")
    (tmp_path / "20261228_180000_other.py").write_text("def upgrade(conn): pass")
    migrations = discover_migrations(tmp_path)
    assert [migration.version for migration in migrations] == ["010", "011", "012"]
    assert migrations[0].checksum != migrations[1].checksum
