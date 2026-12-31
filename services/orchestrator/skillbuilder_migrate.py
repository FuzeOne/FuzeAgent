"""Apply SkillBuilder SQL migrations with isolated tracking.

This deliberately does not use the legacy schema_migrations table because the
repository has two incompatible historical definitions for that table.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncpg

try:
    from .database import DATABASE_URL
except ImportError:  # pragma: no cover
    from database import DATABASE_URL

MIGRATIONS_DIR = Path(__file__).parent / "migrations"


@dataclass(frozen=True)
class SkillBuilderMigration:
    version: str
    filename: str
    sql: str
    checksum: str


def discover_migrations(
    directory: Path = MIGRATIONS_DIR,
) -> list[SkillBuilderMigration]:
    result = []
    # Provider definitions extend the same SkillBuilder/Studio agent schema,
    # but retain their descriptive filename rather than a SkillBuilder prefix.
    paths = set(directory.glob("01[0-9]_skillbuilder*.sql"))
    provider_migration = directory / "012_agent_providers.sql"
    if provider_migration.is_file():
        paths.add(provider_migration)
    for path in sorted(paths):
        version = path.name.split("_", 1)[0]
        sql = path.read_text(encoding="utf-8")
        result.append(
            SkillBuilderMigration(
                version=version,
                filename=path.name,
                sql=sql,
                checksum=hashlib.sha256(sql.encode("utf-8")).hexdigest(),
            )
        )
    return result


class SkillBuilderMigrationRunner:
    """A runner isolated from legacy migration bookkeeping."""

    def __init__(self, connection: Any, migrations: list[SkillBuilderMigration]):
        self.connection = connection
        self.migrations = migrations

    async def ensure_tracking_table(self) -> None:
        await self.connection.execute("""
            CREATE TABLE IF NOT EXISTS skillbuilder_schema_migrations (
                version TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                checksum CHAR(64) NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """)

    async def applied(self) -> dict[str, tuple[str, str]]:
        rows = await self.connection.fetch(
            "SELECT version, filename, checksum FROM skillbuilder_schema_migrations"
        )
        return {
            str(row["version"]): (str(row["filename"]), str(row["checksum"]))
            for row in rows
        }

    async def status(
        self,
    ) -> tuple[list[SkillBuilderMigration], list[SkillBuilderMigration]]:
        exists = await self.connection.fetchval(
            "SELECT to_regclass('public.skillbuilder_schema_migrations') IS NOT NULL"
        )
        if not exists:
            return [], list(self.migrations)
        applied = await self.applied()
        pending = []
        current = []
        for migration in self.migrations:
            prior = applied.get(migration.version)
            if prior is None:
                pending.append(migration)
            elif prior != (migration.filename, migration.checksum):
                raise RuntimeError(
                    f"SkillBuilder migration {migration.version} checksum or filename changed"
                )
            else:
                current.append(migration)
        return current, pending

    async def migrate(self) -> list[str]:
        await self.ensure_tracking_table()
        _, pending = await self.status()
        applied_versions = []
        for migration in pending:
            async with self.connection.transaction():
                await self.connection.execute(migration.sql)
                await self.connection.execute(
                    """INSERT INTO skillbuilder_schema_migrations
                       (version,filename,checksum) VALUES ($1,$2,$3)""",
                    migration.version,
                    migration.filename,
                    migration.checksum,
                )
            applied_versions.append(migration.version)
        return applied_versions


async def _run(command: str) -> int:
    connection = await asyncpg.connect(DATABASE_URL)
    runner = SkillBuilderMigrationRunner(connection, discover_migrations())
    try:
        await runner.ensure_tracking_table()
        if command == "migrate":
            versions = await runner.migrate()
            print("Applied SkillBuilder migrations: " + (", ".join(versions) or "none"))
        else:
            current, pending = await runner.status()
            print("Applied: " + (", ".join(item.version for item in current) or "none"))
            print("Pending: " + (", ".join(item.version for item in pending) or "none"))
        return 0
    finally:
        await connection.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("status", "migrate"))
    args = parser.parse_args()
    return asyncio.run(_run(args.command))


if __name__ == "__main__":
    raise SystemExit(main())
