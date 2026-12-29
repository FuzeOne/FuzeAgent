"""Apply the isolated Marketplace schema migrations.

`status` is read-only and does not create its tracking table. This runner is
separate from both the legacy schema runner and SkillBuilder's runner.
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
except ImportError:  # pragma: no cover - flat orchestrator imports
    from database import DATABASE_URL

MIGRATIONS_DIR = Path(__file__).parent / "marketplace_migrations"
CREATE_TRACKING_TABLE_SQL = """
    CREATE TABLE IF NOT EXISTS asset_marketplace_schema_migrations (
        version TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """
INSERT_TRACKING_ROW_SQL = """
    INSERT INTO asset_marketplace_schema_migrations(version, filename, checksum)
    VALUES($1, $2, $3)
    """


@dataclass(frozen=True)
class Migration:
    version: str
    filename: str
    sql: str
    checksum: str


def discover_migrations(directory: Path = MIGRATIONS_DIR) -> list[Migration]:
    result = []
    for path in sorted(directory.glob("[0-9][0-9][0-9]_*.sql")):
        sql = path.read_text(encoding="utf-8")
        result.append(
            Migration(
                version=path.name.split("_", 1)[0],
                filename=path.name,
                sql=sql,
                checksum=hashlib.sha256(sql.encode("utf-8")).hexdigest(),
            )
        )
    return result


class MarketplaceMigrationRunner:
    def __init__(self, connection: Any, migrations: list[Migration]):
        self.connection = connection
        self.migrations = migrations

    async def _table_exists(self) -> bool:
        return bool(
            await self.connection.fetchval(
                "SELECT to_regclass('public.asset_marketplace_schema_migrations') IS NOT NULL"
            )
        )

    async def status(self) -> tuple[list[Migration], list[Migration]]:
        if not await self._table_exists():
            return [], list(self.migrations)
        rows = await self.connection.fetch(
            "SELECT version, filename, checksum FROM asset_marketplace_schema_migrations"
        )
        applied = {
            str(row["version"]): (str(row["filename"]), str(row["checksum"]))
            for row in rows
        }
        discovered_versions = {migration.version for migration in self.migrations}
        unknown_versions = set(applied) - discovered_versions
        if unknown_versions:
            raise RuntimeError(
                "Marketplace tracking contains unknown migration versions: "
                + ", ".join(sorted(unknown_versions))
            )
        current: list[Migration] = []
        pending: list[Migration] = []
        for migration in self.migrations:
            old = applied.get(migration.version)
            if old is None:
                pending.append(migration)
            elif old != (migration.filename, migration.checksum):
                raise RuntimeError(
                    f"Marketplace migration {migration.version} checksum/filename drift"
                )
            else:
                current.append(migration)
        return current, pending

    async def migrate(self) -> list[str]:
        await self.connection.execute(CREATE_TRACKING_TABLE_SQL)
        _, pending = await self.status()
        applied: list[str] = []
        for migration in pending:
            async with self.connection.transaction():
                await self.connection.execute(migration.sql)
                await self.connection.execute(
                    INSERT_TRACKING_ROW_SQL,
                    migration.version,
                    migration.filename,
                    migration.checksum,
                )
            applied.append(migration.version)
        return applied


async def run(command: str) -> int:
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL is not configured")
    conn = await asyncpg.connect(DATABASE_URL)
    try:
        runner = MarketplaceMigrationRunner(conn, discover_migrations())
        current, pending = await runner.status()
        print(f"Applied: {', '.join(item.version for item in current) or 'none'}")
        print(f"Pending: {', '.join(item.version for item in pending) or 'none'}")
        if command == "migrate":
            applied = await runner.migrate()
            print(f"Applied Marketplace migrations: {', '.join(applied) or 'none'}")
            current, pending = await runner.status()
            print(f"Applied: {', '.join(item.version for item in current) or 'none'}")
            print(f"Pending: {', '.join(item.version for item in pending) or 'none'}")
        return 0
    finally:
        await conn.close()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("status", "migrate"))
    args = parser.parse_args()
    return asyncio.run(run(args.command))


if __name__ == "__main__":
    raise SystemExit(main())
