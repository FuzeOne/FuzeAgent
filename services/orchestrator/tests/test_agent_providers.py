"""Provider assignment and chat routing contracts for Studio agents."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

import studio_router
import studio_store

PROVIDER_FIXTURE_VALUE = "provider-fixture-value"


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


def _tool_response(content=None, tool_calls=None):
    response = MagicMock()
    response.status_code = 200
    response.json.return_value = {
        "choices": [
            {
                "message": {
                    "content": content,
                    "tool_calls": tool_calls or [],
                }
            }
        ]
    }
    return response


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
            return_value={
                "secret": "sk-or-" + PROVIDER_FIXTURE_VALUE,
                "auth_mode": "api_key",
            }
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
        "sk-or-" + PROVIDER_FIXTURE_VALUE,
        [{"role": "user", "content": "Reply briefly."}],
        model="openrouter/free",
    )


def test_agent_chat_only_enables_terminal_for_assigned_agent_tool(monkeypatch):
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
            return_value={
                "secret": "sk-or-" + PROVIDER_FIXTURE_VALUE,
                "auth_mode": "api_key",
            }
        ),
    )
    executor = AsyncMock()
    records = []
    completion = AsyncMock(return_value="terminal result")
    monkeypatch.setattr(studio_router, "_openrouter_agent_tool_completion", completion)

    answer = asyncio.run(
        studio_router._plain_agent_model_completion(
            "org-test",
            {
                "id": "agent-test",
                "humanName": "Alex",
                "providerId": "openrouter-free",
                "tools": ["agent_environment_terminal"],
            },
            [{"role": "user", "content": "Run ls"}],
            tool_executor=executor,
            tool_call_records=records,
        )
    )

    assert answer == "terminal result"
    completion.assert_awaited_once()
    assert completion.await_args.kwargs["tool_executor"] is executor
    assert completion.await_args.kwargs["tool_call_records"] is records
    assert "isolated Ubuntu terminal" in completion.await_args.kwargs["system_prompt"]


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


def test_openrouter_agent_chat_runs_terminal_tool_and_returns_output():
    call = {
        "id": "call-1",
        "type": "function",
        "function": {
            "name": "agent_environment_terminal",
            "arguments": json.dumps(
                {"operation": "run", "terminal_id": "main", "command": "ls"}
            ),
        },
    }
    provider_ctx = MagicMock()
    provider_client = MagicMock()
    provider_client.post = AsyncMock(
        side_effect=[
            _tool_response(tool_calls=[call]),
            _tool_response(content="The workspace is empty."),
        ]
    )
    provider_ctx.__aenter__ = AsyncMock(return_value=provider_client)
    provider_ctx.__aexit__ = AsyncMock(return_value=False)
    executor = AsyncMock(return_value={"terminalId": "main", "output": ""})
    records = []

    with patch("studio_router.httpx.AsyncClient", return_value=provider_ctx):
        answer = asyncio.run(
            studio_router._openrouter_agent_tool_completion(
                PROVIDER_FIXTURE_VALUE,
                [{"role": "user", "content": "Run ls"}],
                model="openrouter/free",
                system_prompt="Use the isolated terminal.",
                tool_executor=executor,
                tool_call_records=records,
            )
        )

    assert answer == "The workspace is empty."
    executor.assert_awaited_once_with(
        {"operation": "run", "terminal_id": "main", "command": "ls"}
    )
    assert len(provider_client.post.await_args_list) == 2
    first_request = provider_client.post.await_args_list[0].kwargs["json"]
    assert first_request["tools"][0]["function"]["name"] == "agent_environment_terminal"
    assert first_request["tool_choice"] == "auto"
    second_request = provider_client.post.await_args_list[1].kwargs["json"]
    assert second_request["messages"][-1]["role"] == "tool"
    assert second_request["messages"][-1]["tool_call_id"] == "call-1"
    assert records[0]["status"] == "success"
    assert records[0]["command"] == "run: ls"


def test_agent_chat_tool_identity_is_bound_by_server_not_model(monkeypatch):
    user = SimpleNamespace(
        id="user-1", tenant_id="org-1", token=None, organizations=set()
    )
    request = SimpleNamespace(headers={}, state=SimpleNamespace(current_user=user))
    agent = {
        "id": "agent-7",
        "humanName": "Alex",
        "roleTitle": "DevOps",
        "tools": ["agent_environment_terminal"],
    }
    monkeypatch.setattr(
        studio_router, "_plain_agent_chat_agent", AsyncMock(return_value=agent)
    )
    monkeypatch.setattr(
        studio_router.studio_store, "list_chat_messages", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        studio_router.studio_store,
        "append_chat_message",
        AsyncMock(side_effect=lambda **kwargs: kwargs["message"]),
    )
    terminal_call = AsyncMock(return_value={"terminalId": "main", "output": "file.py"})
    monkeypatch.setattr(studio_router, "call_agent_environment_mcp_tool", terminal_call)

    async def model_completion(
        _org, _agent, _history, *, tool_executor, tool_call_records
    ):
        result = await tool_executor(
            {
                "operation": "run",
                "terminal_id": "main",
                "command": "ls",
                "organization_id": "attacker-org",
                "agent_id": "other-agent",
            }
        )
        tool_call_records.append(
            {
                "toolName": "agent_environment_terminal",
                "command": "run: ls",
                "status": "success",
                "output": json.dumps(result),
            }
        )
        return "Found file.py."

    monkeypatch.setattr(
        studio_router, "_plain_agent_model_completion", model_completion
    )
    result = asyncio.run(
        studio_router.send_plain_agent_chat_message(
            request,
            "agent-7",
            studio_router.PlainAgentChatSendRequest(content="Run ls"),
        )
    )

    terminal_call.assert_awaited_once_with(
        {
            "operation": "run",
            "terminal_id": "main",
            "command": "ls",
            "organization_id": "org-1",
            "agent_id": "agent-7",
        },
        user,
    )
    assert result["reply_message"]["toolCalls"][0]["command"] == "run: ls"
    assert result["reply_message"]["content"] == "Found file.py."


def test_shared_default_chat_persona_does_not_get_tenant_terminal(monkeypatch):
    shared_agent = {
        "id": "agent-shared",
        "humanName": "Alex",
        "tools": ["agent_environment_terminal"],
    }

    async def get_agent(agent_id, organization_id):
        if organization_id == studio_router.studio_store.DEFAULT_ORG_ID:
            return dict(shared_agent)
        return None

    monkeypatch.setattr(studio_router.studio_store, "get_agent", get_agent)
    agent = asyncio.run(
        studio_router._plain_agent_chat_agent(
            "agent-shared",
            "org-caller",
            studio_router.studio_store.DEFAULT_ORG_ID,
        )
    )

    assert agent is not None
    assert agent["_chat_terminal_enabled"] is False
    assert studio_router._agent_environment_terminal_enabled(agent) is False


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
