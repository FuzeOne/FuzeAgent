from __future__ import annotations

from contextlib import asynccontextmanager

import pytest
from services.orchestrator import database


@pytest.mark.asyncio
async def test_update_agent_writes_configuration_and_returns_row(monkeypatch):
    calls = {}

    class FakeConnection:
        async def fetchrow(self, sql, *args):
            calls["sql"] = sql
            calls["args"] = args
            return {
                "id": args[-1],
                "name": args[0],
                "role": args[1],
                "type": args[2],
                "config": args[3],
            }

    @asynccontextmanager
    async def fake_connection():
        yield FakeConnection()

    monkeypatch.setattr(database, "get_db_connection", fake_connection)
    result = await database.DatabaseManager.update_agent(
        "agent-test",
        "Persisted name",
        "Engineer",
        "developer",
        {"model": "model-b"},
    )

    assert "UPDATE agents" in calls["sql"]
    assert calls["args"] == (
        "Persisted name",
        "Engineer",
        "developer",
        {"model": "model-b"},
        "agent-test",
    )
    assert result["name"] == "Persisted name"
