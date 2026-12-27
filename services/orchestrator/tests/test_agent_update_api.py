from __future__ import annotations

import importlib
import sys
from unittest.mock import AsyncMock

import pytest


def _load_main_without_hierarchy_module_collision():
    """Import main without shadowing the root hierarchy app used by other tests."""
    service_hierarchy = importlib.import_module(
        "services.orchestrator.hierarchy_endpoints"
    )
    previous_hierarchy = sys.modules.get("hierarchy_endpoints")
    sys.modules["hierarchy_endpoints"] = service_hierarchy
    try:
        return importlib.import_module("services.orchestrator.main")
    finally:
        if previous_hierarchy is None:
            sys.modules.pop("hierarchy_endpoints", None)
        else:
            sys.modules["hierarchy_endpoints"] = previous_hierarchy


@pytest.mark.asyncio
async def test_agent_update_is_returned_by_following_get(monkeypatch):
    main = _load_main_without_hierarchy_module_collision()
    stored = {
        "id": "agent-persistence-test",
        "name": "Before",
        "role": "Engineer",
        "type": "developer",
        "config": {"model": "model-a"},
    }

    async def update_agent(**kwargs):
        stored.update(kwargs)
        stored["type"] = stored.pop("agent_type")
        return dict(stored)

    monkeypatch.setattr(
        main.DatabaseManager, "update_agent", AsyncMock(side_effect=update_agent)
    )
    monkeypatch.setattr(
        main.DatabaseManager,
        "get_agent",
        AsyncMock(side_effect=lambda agent_id: dict(stored)),
    )

    request = main.AgentUpdateRequest(
        name="After",
        role="Engineer",
        type="developer",
        config={"model": "model-b", "temperature": 0.2},
    )
    updated = await main.update_agent("agent-persistence-test", request, _auth=None)
    refreshed = await main.get_agent("agent-persistence-test")

    assert updated["name"] == refreshed["name"] == "After"
    assert refreshed["config"] == {"model": "model-b", "temperature": 0.2}
