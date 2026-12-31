"""Provider assignment and chat routing contracts for Studio agents."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

import studio_router
import studio_store

PROVIDER_FIXTURE_VALUE = "sk-or-provider-fixture"


def _httpx_context(answer: str = "provider reply"):
    response = MagicMock()
    response.status_code = 200
    response.json.return_value = {
        "choices": [{"message": {"content": answer}}],
    }
    client = MagicMock()
    client.post = AsyncMock(return_value=response)
    context = MagicMock()
    context.__aenter__ = AsyncMock(return_value=client)
    context.__aexit__ = AsyncMock(return_value=False)
    return context, client


def test_builtin_agents_use_working_provider_and_default_is_unconfigured(monkeypatch):
    monkeypatch.setattr(studio_store, "_should_try_db", lambda: False)
    providers = asyncio.run(studio_store.list_providers("org-test"))
    by_id = {provider["id"]: provider for provider in providers}

    assert by_id[studio_store.DEFAULT_PROVIDER_ID]["enabled"] is False
    assert by_id[studio_store.WORKING_PROVIDER_ID]["model"] == "openrouter/free"
    assert all(
        agent["providerId"] == studio_store.WORKING_PROVIDER_ID
        for agent in studio_store.DEFAULT_STUDIO_AGENTS
    )


def test_agent_chat_uses_its_assigned_provider_model(monkeypatch):
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(
        studio_router.studio_store,
        "get_provider",
        AsyncMock(
            return_value={
                "id": "openrouter-free",
                "provider_type": "openrouter",
                "credential_provider": "openrouter",
                "model": "openrouter/free",
                "enabled": True,
            }
        ),
    )
    monkeypatch.setattr(
        studio_router.integrations_store,
        "get_integration_secret",
        AsyncMock(
            return_value={"secret": PROVIDER_FIXTURE_VALUE, "auth_mode": "api_key"}
        ),
    )
    completion = AsyncMock(return_value="assigned route works")
    monkeypatch.setattr(studio_router, "_openrouter_free_chat_completion", completion)
    answer = asyncio.run(
        studio_router._plain_agent_model_completion(
            "org-test",
            {"id": "agent-test", "providerId": "openrouter-free"},
            [{"role": "user", "content": "Reply briefly."}],
        )
    )

    assert answer == "assigned route works"
    completion.assert_awaited_once_with(
        PROVIDER_FIXTURE_VALUE,
        [{"role": "user", "content": "Reply briefly."}],
        model="openrouter/free",
    )


def test_unconfigured_default_provider_fails_closed_without_calling_chat_api(
    monkeypatch,
):
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(
        studio_router.studio_store,
        "get_provider",
        AsyncMock(
            return_value={
                "id": "default",
                "provider_type": "default",
                "enabled": False,
            }
        ),
    )
    secret_lookup = AsyncMock()
    monkeypatch.setattr(
        studio_router.integrations_store, "get_integration_secret", secret_lookup
    )

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            studio_router._plain_agent_model_completion(
                "org-test", {"id": "agent-test", "providerId": "default"}, []
            )
        )

    assert exc_info.value.status_code == 503
    secret_lookup.assert_not_awaited()


def test_agent_env_update_persists_provider_assignment(monkeypatch):
    agent = {
        "id": "agent-test",
        "humanName": "Agent",
        "roleTitle": "Test",
        "providerId": "default",
        "envConfig": {"imageUri": "test", "model": "model", "memory": {}},
    }
    monkeypatch.setattr(studio_store, "get_agent", AsyncMock(return_value=agent))
    monkeypatch.setattr(
        studio_store,
        "get_provider",
        AsyncMock(return_value={"id": "openrouter-free", "enabled": True}),
    )
    monkeypatch.setattr(
        studio_store,
        "_upsert_entity",
        AsyncMock(side_effect=lambda _entity, payload, _prefix, _org: payload),
    )

    updated = asyncio.run(
        studio_store.update_agent_env(
            "agent-test", {"providerId": "openrouter-free"}, "org-test"
        )
    )

    assert updated["providerId"] == "openrouter-free"
    studio_store._upsert_entity.assert_awaited_once()


def test_provider_connection_test_returns_only_safe_metadata(monkeypatch):
    monkeypatch.setattr(
        studio_router.studio_store,
        "get_provider",
        AsyncMock(
            return_value={
                "id": "openrouter-free",
                "name": "OpenRouter Free",
                "model": "openrouter/free",
                "enabled": True,
            }
        ),
    )
    completion = AsyncMock(return_value=PROVIDER_FIXTURE_VALUE)
    monkeypatch.setattr(studio_router, "_plain_agent_model_completion", completion)

    result = asyncio.run(
        studio_router.test_provider_connection("openrouter-free", "org-test")
    )

    assert result["ok"] is True
    assert result["provider_id"] == "openrouter-free"
    assert result["model"] == "openrouter/free"
    assert result["latency_ms"] >= 0
    assert "secret" not in result
    assert PROVIDER_FIXTURE_VALUE not in str(result)
    completion.assert_awaited_once_with(
        "org-test",
        {"id": "provider-connection-test", "providerId": "openrouter-free"},
        [
            {
                "role": "user",
                "content": "Reply with exactly: FuzeAgent provider connection OK.",
            }
        ],
    )


def test_provider_connection_test_returns_404_for_missing_provider(monkeypatch):
    monkeypatch.setattr(
        studio_router.studio_store,
        "get_provider",
        AsyncMock(return_value=None),
    )

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(studio_router.test_provider_connection("missing", "org-test"))

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "Provider not found."


@pytest.mark.parametrize(
    ("provider", "secret", "expected_detail"),
    [
        (
            {"id": "default", "provider_type": "default", "enabled": False},
            None,
            "The assigned chat provider is not configured.",
        ),
        (
            {
                "id": "openrouter-free",
                "provider_type": "openrouter",
                "credential_provider": "openrouter",
                "model": "openrouter/free",
                "enabled": True,
            },
            None,
            "A supported OpenRouter API key is not connected for this organization.",
        ),
    ],
)
def test_provider_connection_test_reports_unavailable_configuration(
    monkeypatch, provider, secret, expected_detail
):
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(
        studio_router.studio_store,
        "get_provider",
        AsyncMock(return_value=provider),
    )
    secret_lookup = AsyncMock(return_value=secret)
    monkeypatch.setattr(
        studio_router.integrations_store, "get_integration_secret", secret_lookup
    )
    context, client = _httpx_context()
    with patch("studio_router.httpx.AsyncClient", return_value=context):
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(
                studio_router.test_provider_connection(provider["id"], "org-test")
            )

    assert exc_info.value.status_code == 503
    assert exc_info.value.detail == expected_detail
    client.post.assert_not_awaited()
