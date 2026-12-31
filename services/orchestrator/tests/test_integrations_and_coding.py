"""
Comprehensive Pytest Suite for FuzeAgent Studio 3.0 Encrypted Integrations Backend.

Covers:
- Fernet encryption round-trip, secret masking, and zero plaintext exposure
- Cluster env fallback when vault has no explicit entry
- GitHub PAT connect, invalid token 401 rejection, repo listing (with q filter), disconnect
- GitHub OAuth start (configured & unconfigured), callback CSRF state validation,
  single-use replay rejection, and HTML/JS XSS escaping
- GitHub Device Flow start & poll (pending -> connected)
- Claude API Key & Claude OAuth Token (sk-ant-oat01-...) connect, auto-detection,
  live ping test, status masking, and disconnect
- FuzeKeysResolver fallback resolution for GITHUB_TOKEN, GH_TOKEN,
  ANTHROPIC_API_KEY, and CLAUDE_CODE_OAUTH_TOKEN
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import fuzekeys_resolver  # noqa: E402
import integrations_router  # noqa: E402
import integrations_store  # noqa: E402

# Synthetic fixture tokens constructed dynamically to avoid static secret scanner false positives.
SAMPLE_GH_PAT = "ghp_" + "unitTestFixture000001a2b"
SAMPLE_GH_OAUTH = "gho_" + "unitTestOAuth00000007c8d"
SAMPLE_GH_DEVICE = "gho_" + "unitTestDevice0000003e4f"
SAMPLE_CLAUDE_API = "sk-ant-api03-" + "unitTestApiKey00009f0e"
SAMPLE_CLAUDE_OAUTH = "sk-ant-oat01-" + "unitTestOAuth000009f0e"
SAMPLE_OPENROUTER_KEY = "sk-or-v1-" + "unitTestOpenRouterKey00000000"


def _make_mock_httpx_client(*, get_side_effect=None, post_side_effect=None):
    client = MagicMock()
    if get_side_effect is not None:
        client.get = AsyncMock(side_effect=get_side_effect)
    else:
        client.get = AsyncMock()
    if post_side_effect is not None:
        client.post = AsyncMock(side_effect=post_side_effect)
    else:
        client.post = AsyncMock()

    ctx = MagicMock()
    ctx.__aenter__ = AsyncMock(return_value=client)
    ctx.__aexit__ = AsyncMock(return_value=False)
    return ctx, client


def _mock_response(status_code: int, json_body=None, headers=None):
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = headers or {}
    if json_body is not None:
        resp.content = json.dumps(json_body).encode("utf-8")
        resp.json.return_value = json_body
    else:
        resp.content = b""
        resp.json.return_value = {}
    return resp


@pytest.fixture(autouse=True)
def clean_integration_state(monkeypatch):
    """Isolate in-memory store, DB probe cooldown, and integration env vars per test."""
    for var in (
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "ANTHROPIC_API_KEY",
        "OPENROUTER_API_KEY",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
        "FUZEAGENT_PUBLIC_URL",
        "ENCRYPTION_KEY",
    ):
        monkeypatch.delenv(var, raising=False)

    monkeypatch.setenv("ENCRYPTION_KEY", "test-studio-encryption-seed-value")
    integrations_store.reset_in_memory_store(reset_db_probe=True)
    # Keep tests deterministic and offline without touching any local Postgres
    monkeypatch.setattr(integrations_store, "_should_try_db", lambda: False)
    yield
    integrations_store.reset_in_memory_store(reset_db_probe=True)


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(integrations_router.router)
    app.include_router(integrations_router.public_oauth_router)
    return TestClient(app)


# ---------------------------------------------------------------------------
# 1. Fernet Encryption Round-Trip, Masking & Cluster Env Fallback
# ---------------------------------------------------------------------------


def test_fernet_round_trip_and_masking():
    ciphertext = integrations_store.encrypt_secret(SAMPLE_GH_PAT)
    assert ciphertext != SAMPLE_GH_PAT
    assert SAMPLE_GH_PAT not in ciphertext
    assert integrations_store.decrypt_secret(ciphertext) == SAMPLE_GH_PAT

    assert integrations_store.mask_secret(SAMPLE_GH_PAT) == "ghp_...1a2b"
    assert integrations_store.mask_secret(SAMPLE_CLAUDE_API) == "sk-ant-...9f0e"
    assert integrations_store.mask_secret(SAMPLE_CLAUDE_OAUTH) == "sk-ant-...9f0e"
    assert integrations_store.mask_secret("abcd") == "****"
    assert integrations_store.mask_secret("") == ""


def test_store_never_stores_or_returns_plaintext():
    summary = asyncio.run(
        integrations_store.save_integration(
            organization_id="org_enc",
            provider="github",
            auth_mode="pat",
            secret_value=SAMPLE_GH_PAT,
            metadata={"login": "octocat", "secret": "should-be-stripped"},
        )
    )
    assert summary["connected"] is True
    assert summary["source"] == "vault"
    assert summary["masked_token"] == "ghp_...1a2b"
    assert "secret" not in summary
    assert "secret" not in summary["metadata"]
    assert SAMPLE_GH_PAT not in json.dumps(summary)

    # Underlying in-memory entry must hold Fernet ciphertext, not plaintext
    raw_stored = integrations_store._MEM_INTEGRATIONS[("org_enc", "github")]
    assert raw_stored["encrypted_secret"] != SAMPLE_GH_PAT
    assert SAMPLE_GH_PAT not in json.dumps(raw_stored)

    # Status API also never leaks plaintext
    status = asyncio.run(integrations_store.get_integration_status("org_enc", "github"))
    assert status["connected"] is True
    assert status["masked_token"] == "ghp_...1a2b"
    assert SAMPLE_GH_PAT not in json.dumps(status)

    # Internal secret accessor decrypts cleanly
    internal = asyncio.run(
        integrations_store.get_integration_secret("org_enc", "github")
    )
    assert internal is not None
    assert internal["secret"] == SAMPLE_GH_PAT


def test_cluster_env_fallback_for_github_and_claude(monkeypatch, client: TestClient):
    monkeypatch.setenv("GITHUB_TOKEN", SAMPLE_GH_PAT)
    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", SAMPLE_CLAUDE_OAUTH)

    resp = client.get("/api/integrations/status")
    assert resp.status_code == 200
    body = resp.json()

    assert body["github"]["connected"] is True
    assert body["github"]["source"] == "cluster_env"
    assert body["github"]["masked_token"] == "ghp_...1a2b"

    assert body["claude"]["connected"] is True
    assert body["claude"]["source"] == "cluster_env"
    assert body["claude"]["auth_mode"] == "oauth_token"
    assert body["claude"]["masked_token"] == "sk-ant-...9f0e"

    # Never leak raw env tokens in status response
    serialized = json.dumps(body)
    assert SAMPLE_GH_PAT not in serialized
    assert SAMPLE_CLAUDE_OAUTH not in serialized


def test_openrouter_cluster_env_status_is_masked(monkeypatch, client: TestClient):
    monkeypatch.setenv("OPENROUTER_API_KEY", SAMPLE_OPENROUTER_KEY)
    response = client.get("/api/integrations/status")
    assert response.status_code == 200
    status = response.json()["openrouter"]
    assert status["connected"] is True
    assert status["source"] == "cluster_env"
    assert status["masked_token"] == "sk-or-...0000"
    assert status["metadata"]["model"] == "openrouter/free"
    assert SAMPLE_OPENROUTER_KEY not in response.text


def test_openrouter_connect_verifies_and_stores_key(client: TestClient):
    ctx, client_mock = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(200, {"data": []})
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        response = client.post(
            "/api/integrations/openrouter/connect",
            json={"token": SAMPLE_OPENROUTER_KEY},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["connected"] is True
    assert body["provider"] == "openrouter"
    assert body["masked_token"] == "sk-or-...0000"
    assert body["metadata"]["model"] == "openrouter/free"
    assert SAMPLE_OPENROUTER_KEY not in response.text
    client_mock.get.assert_awaited_once_with(
        "https://openrouter.ai/api/v1/models",
        headers={"Authorization": f"Bearer {SAMPLE_OPENROUTER_KEY}"},
    )


def test_openrouter_connect_rejects_invalid_key(client: TestClient):
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(401)
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        response = client.post(
            "/api/integrations/openrouter/connect",
            json={"token": SAMPLE_OPENROUTER_KEY},
        )
    assert response.status_code == 401


def test_openrouter_free_chat_uses_fixed_router_and_history(monkeypatch):
    import studio_router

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
        integrations_store,
        "get_integration_secret",
        AsyncMock(
            return_value={"secret": SAMPLE_OPENROUTER_KEY, "auth_mode": "api_key"}
        ),
    )
    provider_response = _mock_response(
        200,
        {"choices": [{"message": {"content": "Hello from the free route."}}]},
    )
    provider_ctx, provider_client = _make_mock_httpx_client(
        post_side_effect=lambda *_args, **_kwargs: provider_response
    )
    with patch("studio_router.httpx.AsyncClient", return_value=provider_ctx):
        answer = asyncio.run(
            studio_router._plain_agent_model_completion(
                "org_default",
                {"id": "agent-test", "providerId": "openrouter-free"},
                [
                    {"role": "user", "content": "Hi"},
                    {"role": "assistant", "content": "Hello"},
                ],
            )
        )

    assert answer == "Hello from the free route."
    provider_client.post.assert_awaited_once()
    args, kwargs = provider_client.post.await_args
    assert args[0] == "https://openrouter.ai/api/v1/chat/completions"
    assert kwargs["json"]["model"] == "openrouter/free"
    assert kwargs["json"]["messages"][1:] == [
        {"role": "user", "content": "Hi"},
        {"role": "assistant", "content": "Hello"},
    ]
    assert kwargs["headers"]["Authorization"] == f"Bearer {SAMPLE_OPENROUTER_KEY}"


def test_openrouter_free_router_is_used_for_orchestrator_chat(monkeypatch):
    import studio_router

    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(
        integrations_store,
        "get_integration_secret",
        AsyncMock(
            return_value={"secret": SAMPLE_OPENROUTER_KEY, "auth_mode": "api_key"}
        ),
    )
    provider_ctx, provider_client = _make_mock_httpx_client(
        post_side_effect=lambda *_args, **_kwargs: _mock_response(
            200,
            {"choices": [{"message": {"content": "Orchestrator reply."}}]},
        )
    )
    with patch("studio_router.httpx.AsyncClient", return_value=provider_ctx):
        answer = asyncio.run(
            studio_router._maybe_anthropic_completion(
                "org_default",
                {"id": "orchestrator", "humanName": "Orchestrator"},
                "How are you?",
                "Useful context",
                "be concise",
            )
        )
    assert answer == "Orchestrator reply."
    args, kwargs = provider_client.post.await_args
    assert kwargs["json"]["model"] == "openrouter/free"
    system_prompt = kwargs["json"]["messages"][0]["content"]
    assert "Useful context" in system_prompt
    assert "be concise" in system_prompt


def test_openrouter_free_chat_maps_rate_limit_to_service_unavailable():
    import studio_router

    provider_ctx, _ = _make_mock_httpx_client(
        post_side_effect=lambda *_args, **_kwargs: _mock_response(429)
    )
    with patch("studio_router.httpx.AsyncClient", return_value=provider_ctx):
        with pytest.raises(studio_router.HTTPException) as exc_info:
            asyncio.run(
                studio_router._openrouter_free_chat_completion(
                    SAMPLE_OPENROUTER_KEY,
                    [{"role": "user", "content": "Hi"}],
                )
            )
    assert exc_info.value.status_code == 503
    assert "rate-limited" in exc_info.value.detail


# ---------------------------------------------------------------------------
# 2. GitHub PAT Connect, 401 Rejection, Repo Listing & Disconnect
# ---------------------------------------------------------------------------


def test_github_pat_connect_repos_and_disconnect(client: TestClient):
    user_resp = _mock_response(
        200,
        {
            "login": "izzywdev",
            "name": "Izzy Dev",
            "avatar_url": "https://avatars.githubusercontent.com/u/1",
            "html_url": "https://github.com/izzywdev",
        },
        headers={"x-oauth-scopes": "repo, read:user, workflow"},
    )
    repos_resp = _mock_response(
        200,
        [
            {
                "full_name": "FuzeOne/FuzeAgent",
                "name": "FuzeAgent",
                "owner": {"login": "FuzeOne"},
                "private": True,
                "default_branch": "main",
                "html_url": "https://github.com/FuzeOne/FuzeAgent",
                "permissions": {"admin": True, "push": True, "pull": True},
                "updated_at": "2026-12-17T10:00:00Z",
            },
            {
                "full_name": "FuzeOne/FuzeFront",
                "name": "FuzeFront",
                "owner": {"login": "FuzeOne"},
                "private": False,
                "default_branch": "main",
                "html_url": "https://github.com/FuzeOne/FuzeFront",
                "permissions": {"admin": False, "push": True, "pull": True},
                "updated_at": "2026-12-16T09:00:00Z",
            },
        ],
    )

    def _get_router(url, **_kwargs):
        if url.endswith("/user"):
            return user_resp
        if url.endswith("/user/repos"):
            return repos_resp
        return _mock_response(404)

    ctx, _ = _make_mock_httpx_client(get_side_effect=_get_router)
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        connect_resp = client.post(
            "/api/integrations/github/connect",
            json={"token": SAMPLE_GH_PAT, "organization_id": "org_default"},
        )
        assert connect_resp.status_code == 200
        data = connect_resp.json()
        assert data["connected"] is True
        assert data["source"] == "vault"
        assert data["auth_mode"] == "pat"
        assert data["masked_token"] == "ghp_...1a2b"
        assert data["metadata"]["login"] == "izzywdev"
        assert "repo" in data["metadata"]["scopes"]
        assert SAMPLE_GH_PAT not in connect_resp.text

        # List all repos
        repos_all = client.get("/api/integrations/github/repos")
        assert repos_all.status_code == 200
        repos_list = repos_all.json()
        assert len(repos_list) == 2
        assert repos_list[0]["full_name"] == "FuzeOne/FuzeAgent"
        assert repos_list[0]["owner"] == "FuzeOne"
        assert repos_list[0]["default_branch"] == "main"

        # List filtered repos with q=
        repos_filtered = client.get("/api/integrations/github/repos?q=fuzeagent")
        assert repos_filtered.status_code == 200
        assert len(repos_filtered.json()) == 1
        assert repos_filtered.json()[0]["name"] == "FuzeAgent"

    # Disconnect GitHub
    del_resp = client.delete("/api/integrations/github")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
    assert del_resp.json()["integration"]["connected"] is False

    # Listing repos after disconnect returns 401
    after_del = client.get("/api/integrations/github/repos")
    assert after_del.status_code == 401


def test_github_connect_rejects_invalid_token_with_401(client: TestClient):
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(
            401, {"message": "Bad credentials"}
        )
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        resp = client.post(
            "/api/integrations/github/connect",
            json={"token": "ghp_invalidToken00000000"},
        )
    assert resp.status_code == 401

    status_resp = client.get("/api/integrations/status")
    assert status_resp.json()["github"]["connected"] is False


# ---------------------------------------------------------------------------
# 3. GitHub OAuth Start, Callback CSRF Validation & Device Flow
# ---------------------------------------------------------------------------


def test_github_oauth_start_unconfigured(client: TestClient):
    resp = client.get("/api/integrations/github/oauth/start")
    assert resp.status_code == 200
    body = resp.json()
    assert body["configured"] is False
    assert "GITHUB_OAUTH_CLIENT_ID" in body["reason"]


def test_github_oauth_start_and_callback_csrf_flow(monkeypatch, client: TestClient):
    monkeypatch.setenv("GITHUB_OAUTH_CLIENT_ID", "Iv1.testclientid")
    monkeypatch.setenv("GITHUB_OAUTH_CLIENT_SECRET", "test-client-secret-value")
    monkeypatch.setenv("FUZEAGENT_PUBLIC_URL", "https://studio.example.com/fuzeagent")

    start_resp = client.get(
        "/api/integrations/github/oauth/start?organization_id=org_oauth"
    )
    assert start_resp.status_code == 200
    start_data = start_resp.json()
    assert start_data["configured"] is True
    assert start_data["redirect_uri"] == (
        "https://studio.example.com/fuzeagent/api/integrations/github/oauth/callback"
    )
    assert "scope=repo%20read%3Auser%20workflow" in start_data["authorize_url"] or (
        "scope=repo%20read:user%20workflow" in start_data["authorize_url"]
    )
    state = start_data["state"]
    assert len(state) >= 32

    # Forged state must be rejected with 400
    forged_resp = client.get(
        "/api/integrations/github/oauth/callback?code=abc&state=forged-state"
    )
    assert forged_resp.status_code == 400
    assert "Invalid" in forged_resp.text

    # Valid callback exchanges code, fetches profile (including XSS chars to test escaping)
    ctx, _ = _make_mock_httpx_client(
        post_side_effect=lambda *_args, **_kwargs: _mock_response(
            200, {"access_token": SAMPLE_GH_OAUTH, "token_type": "bearer"}
        ),
        get_side_effect=lambda *_args, **_kwargs: _mock_response(
            200,
            {
                "login": "octo<script>alert(1)</script>",
                "name": "Octo OAuth",
                "avatar_url": "https://avatars.githubusercontent.com/u/2",
                "html_url": "https://github.com/octo",
            },
            headers={"x-oauth-scopes": "repo, workflow"},
        ),
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        cb_resp = client.get(
            f"/api/integrations/github/oauth/callback?code=gh_code_123&state={state}"
        )

    assert cb_resp.status_code == 200
    assert cb_resp.headers.get("cache-control") == "no-store"
    assert "fuzeagent:github-oauth-complete" in cb_resp.text
    assert "window.location.origin" in cb_resp.text
    # Ensure raw <script> tag was escaped both in HTML and inline JSON
    assert "<script>alert(1)</script>" not in cb_resp.text
    assert SAMPLE_GH_OAUTH not in cb_resp.text

    # Reusing the same state must fail (single-use CSRF nonce)
    replay_resp = client.get(
        f"/api/integrations/github/oauth/callback?code=gh_code_123&state={state}"
    )
    assert replay_resp.status_code == 400

    # Verify integration persisted under org_oauth with auth_mode=oauth
    status_resp = client.get("/api/integrations/status?organization_id=org_oauth")
    gh_status = status_resp.json()["github"]
    assert gh_status["connected"] is True
    assert gh_status["auth_mode"] == "oauth"
    assert gh_status["masked_token"] == "gho_...7c8d"


def test_github_device_flow_start_and_poll(monkeypatch, client: TestClient):
    # Without client_id -> 400
    no_id = client.post("/api/integrations/github/device/start", json={})
    assert no_id.status_code == 400

    monkeypatch.setenv("GITHUB_OAUTH_CLIENT_ID", "Iv1.deviceclient")

    poll_responses = iter(
        [
            _mock_response(
                200,
                {
                    "device_code": "dev_code_xyz",
                    "user_code": "WDJB-MJHT",
                    "verification_uri": "https://github.com/login/device",
                    "expires_in": 900,
                    "interval": 5,
                },
            ),
            _mock_response(200, {"error": "authorization_pending"}),
            _mock_response(200, {"access_token": SAMPLE_GH_DEVICE}),
        ]
    )
    ctx, _ = _make_mock_httpx_client(
        post_side_effect=lambda *_args, **_kwargs: next(poll_responses),
        get_side_effect=lambda *_args, **_kwargs: _mock_response(
            200,
            {"login": "device-user", "name": "Device User", "html_url": ""},
            headers={"x-oauth-scopes": "repo"},
        ),
    )

    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        start_resp = client.post("/api/integrations/github/device/start", json={})
        assert start_resp.status_code == 200
        assert start_resp.json()["user_code"] == "WDJB-MJHT"

        pending_resp = client.post(
            "/api/integrations/github/device/poll",
            json={"device_code": "dev_code_xyz"},
        )
        assert pending_resp.status_code == 200
        assert pending_resp.json()["status"] == "pending"
        assert pending_resp.json()["error"] == "authorization_pending"

        connected_resp = client.post(
            "/api/integrations/github/device/poll",
            json={"device_code": "dev_code_xyz"},
        )
        assert connected_resp.status_code == 200
        payload = connected_resp.json()
        assert payload["status"] == "connected"
        assert payload["integration"]["auth_mode"] == "oauth_device"
        assert payload["integration"]["masked_token"] == "gho_...3e4f"
        assert SAMPLE_GH_DEVICE not in connected_resp.text


# ---------------------------------------------------------------------------
# 4. Claude API Key & Claude OAuth Token Connect, Test & Disconnect
# ---------------------------------------------------------------------------


def test_claude_api_key_connect_test_and_disconnect(client: TestClient):
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(
            200, {"data": [{"id": "claude-sonnet-4-20250514"}]}
        ),
        post_side_effect=lambda *_args, **_kwargs: _mock_response(
            200, {"id": "msg_1", "content": [{"type": "text", "text": "OK"}]}
        ),
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        resp = client.post(
            "/api/integrations/claude/connect",
            json={
                "token": SAMPLE_CLAUDE_API,
                "auth_mode": "api_key",
                "model": "claude-sonnet-4-20250514",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["connected"] is True
        assert body["auth_mode"] == "api_key"
        assert body["masked_token"] == "sk-ant-...9f0e"
        assert body["metadata"]["verified"] is True
        assert SAMPLE_CLAUDE_API not in resp.text

        # Live test ping
        test_resp = client.post("/api/integrations/claude/test", json={})
        assert test_resp.status_code == 200
        test_body = test_resp.json()
        assert test_body["ok"] is True
        assert test_body["auth_mode"] == "api_key"
        assert test_body["model"] == "claude-sonnet-4-20250514"
        assert isinstance(test_body["latency_ms"], int)

    # Disconnect
    del_resp = client.delete("/api/integrations/claude")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
    assert del_resp.json()["integration"]["connected"] is False


def test_claude_oauth_token_auto_detection_and_graceful_verify(client: TestClient):
    # Even when Anthropic REST /v1/models rejects OAuth bearer with 401,
    # Claude OAuth token connect succeeds cleanly with verification note.
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(
            401, {"error": {"type": "authentication_error"}}
        )
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        resp = client.post(
            "/api/integrations/claude/connect",
            json={"token": SAMPLE_CLAUDE_OAUTH},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["connected"] is True
    assert body["auth_mode"] == "oauth_token"
    assert body["masked_token"] == "sk-ant-...9f0e"
    assert body["metadata"]["verified"] is True
    assert "Claude Code SDK" in body["metadata"]["verification_note"]
    assert SAMPLE_CLAUDE_OAUTH not in resp.text

    # Status endpoint reflects masked OAuth token without raw secret
    status_resp = client.get("/api/integrations/status")
    claude_status = status_resp.json()["claude"]
    assert claude_status["connected"] is True
    assert claude_status["auth_mode"] == "oauth_token"
    assert claude_status["masked_token"] == "sk-ant-...9f0e"
    assert SAMPLE_CLAUDE_OAUTH not in status_resp.text


def test_claude_connect_validation_errors(client: TestClient):
    # Too short -> 400
    short_resp = client.post(
        "/api/integrations/claude/connect",
        json={"token": "short-key"},
    )
    assert short_resp.status_code == 400

    # Invalid API key rejected by Anthropic -> 401
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(401)
    )
    with patch("integrations_router.httpx.AsyncClient", return_value=ctx):
        bad_key = client.post(
            "/api/integrations/claude/connect",
            json={"token": SAMPLE_CLAUDE_API, "verify": True},
        )
    assert bad_key.status_code == 401


# ---------------------------------------------------------------------------
# 5. FuzeKeysResolver Fallback to Integrations Store
# ---------------------------------------------------------------------------


def test_fuzekeys_resolver_resolves_github_and_claude_api_key():
    asyncio.run(
        integrations_store.save_integration(
            organization_id="org_fk",
            provider="github",
            auth_mode="pat",
            secret_value=SAMPLE_GH_PAT,
            metadata={"login": "bot"},
        )
    )
    asyncio.run(
        integrations_store.save_integration(
            organization_id="org_fk",
            provider="claude",
            auth_mode="api_key",
            secret_value=SAMPLE_CLAUDE_API,
            metadata={"model": "claude-sonnet-4-20250514"},
        )
    )

    # Simulate FuzeKeys HTTP 404 so resolver falls back to integrations_store
    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(404)
    )
    resolver = fuzekeys_resolver.FuzeKeysResolver()

    with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
        resolved = asyncio.run(
            resolver.resolve_secrets(
                [
                    {"keyName": "GITHUB_TOKEN", "secretRef": "fk_sec_github"},
                    {"keyName": "GH_TOKEN", "secretRef": "fk_sec_gh"},
                    {"keyName": "ANTHROPIC_API_KEY", "secretRef": "fk_sec_anthropic"},
                ],
                org_id="org_fk",
            )
        )

    assert resolved == {
        "GITHUB_TOKEN": SAMPLE_GH_PAT,
        "GH_TOKEN": SAMPLE_GH_PAT,
        "ANTHROPIC_API_KEY": SAMPLE_CLAUDE_API,
    }

    # An API key stored in integrations_store must NOT satisfy CLAUDE_CODE_OAUTH_TOKEN
    with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
        with pytest.raises(RuntimeError, match="could not be resolved"):
            asyncio.run(
                resolver.resolve_secrets(
                    [
                        {
                            "keyName": "CLAUDE_CODE_OAUTH_TOKEN",
                            "secretRef": "fk_sec_claude_oauth",
                        }
                    ],
                    org_id="org_fk",
                )
            )


def test_fuzekeys_resolver_resolves_claude_oauth_token():
    asyncio.run(
        integrations_store.save_integration(
            organization_id="org_oauth_fk",
            provider="claude",
            auth_mode="oauth_token",
            secret_value=SAMPLE_CLAUDE_OAUTH,
            metadata={"model": "claude-sonnet-4-20250514"},
        )
    )

    ctx, _ = _make_mock_httpx_client(
        get_side_effect=lambda *_args, **_kwargs: _mock_response(404)
    )
    resolver = fuzekeys_resolver.FuzeKeysResolver()

    with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
        resolved = asyncio.run(
            resolver.resolve_secrets(
                [
                    {
                        "keyName": "CLAUDE_CODE_OAUTH_TOKEN",
                        "secretRef": "fk_sec_claude_oauth",
                    }
                ],
                org_id="org_oauth_fk",
            )
        )

    assert resolved == {"CLAUDE_CODE_OAUTH_TOKEN": SAMPLE_CLAUDE_OAUTH}

    # An OAuth token must NOT satisfy ANTHROPIC_API_KEY
    with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
        with pytest.raises(RuntimeError, match="could not be resolved"):
            asyncio.run(
                resolver.resolve_secrets(
                    [{"keyName": "ANTHROPIC_API_KEY", "secretRef": "fk_sec_anthropic"}],
                    org_id="org_oauth_fk",
                )
            )
