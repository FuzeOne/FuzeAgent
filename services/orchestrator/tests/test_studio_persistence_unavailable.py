from __future__ import annotations

import os
import sys
from contextlib import asynccontextmanager
from unittest.mock import patch

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import studio_router  # noqa: E402
import studio_store  # noqa: E402


@pytest.fixture(autouse=True)
def reset_storage_probe_between_tests():
    studio_store.reset_in_memory_store(reset_db_probe=True)
    yield
    studio_store.reset_in_memory_store(reset_db_probe=True)


@asynccontextmanager
async def unavailable_db_connection():
    raise OSError("database unavailable")
    yield  # pragma: no cover


def test_agent_write_returns_503_when_database_is_unavailable(monkeypatch):
    studio_store.reset_in_memory_store(reset_db_probe=True)
    monkeypatch.setattr(studio_store, "get_db_connection", unavailable_db_connection)
    app = FastAPI()
    app.include_router(studio_router.router)

    response = TestClient(app).post(
        "/api/studio/agents",
        json={
            "id": "agent-durable-test",
            "humanName": "Test Agent",
            "roleTitle": "Test Engineer",
        },
    )

    assert response.status_code == 503
    assert response.json()["detail"] == (
        "Persistent storage is unavailable; the write was not saved."
    )
    assert (
        "agent-durable-test"
        not in studio_store._ensure_mem_org(studio_store.DEFAULT_ORG_ID)["agents"]
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["upsert", "delete", "chat_append", "chat_clear"])
async def test_writes_fail_during_database_cooldown_without_memory_mutation(operation):
    studio_store.reset_in_memory_store(reset_db_probe=True)
    studio_store._ensure_mem_org(studio_store.DEFAULT_ORG_ID)
    studio_store._db_unavailable_until = float("inf")

    with patch.object(studio_store, "get_db_connection") as db_connection:
        with pytest.raises(HTTPException) as exc_info:
            if operation == "upsert":
                await studio_store.upsert_agent(
                    {"id": "agent-durable-test", "name": "Test Agent"}
                )
            elif operation == "delete":
                await studio_store.delete_agent("python-dev")
            elif operation == "chat_append":
                await studio_store.append_chat_message(
                    "durability-test", {"role": "user", "content": "hello"}
                )
            else:
                await studio_store.clear_chat_messages("orchestrator")

    assert exc_info.value.status_code == 503
    db_connection.assert_not_called()
    memory = studio_store._ensure_mem_org(studio_store.DEFAULT_ORG_ID)
    assert "agent-durable-test" not in memory["agents"]
    assert "python-dev" in memory["agents"]
    assert "durability-test" not in memory["chat"]
    assert memory["chat"]["orchestrator"]
