"""
Unit & Integration Tests for Per-User FuzeKeys Identity Vault Integration:
- build_user_secret_ref canonical formatting & traversal rejection
- FuzeKeysResolver.store_user_secret & resolve_user_secret under izzy.weinberg@gmail.com
- Graceful fallback when FuzeKeys is unreachable or returns non-2xx
- resolve_secrets forwarding X-User-Email
- POST /api/integrations/claude/connect syncing to FuzeKeys (body & X-User-Email header)
  with zero secret leakage in metadata/responses/logs
- POST /api/coding/runs resolving CLAUDE_CODE_OAUTH_TOKEN from FuzeKeys and injecting it
  into the K8s sandbox ephemeral Secret on startup, plus preserving identity fields on retry
"""

from __future__ import annotations

import json
import logging
import os
import sys
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import coding_pipeline_router  # noqa: E402
import fuzekeys_resolver  # noqa: E402
import integrations_router  # noqa: E402
import integrations_store  # noqa: E402
from kubernetes_sandbox_driver import KubernetesSandboxDriver  # noqa: E402

TEST_USER_EMAIL = "izzy.weinberg@gmail.com"
SAMPLE_CLAUDE_OAUTH = "sk-ant-oat01-" + "fuzekeysIdentityTest0001a2b3"
SAMPLE_CLAUDE_API = "sk-ant-api03-" + "fuzekeysIdentityTest0004c5d6"
SAMPLE_GH_PAT = "ghp_" + "fuzekeysIdentityTest0007e8f9"
SAMPLE_DELEGATION_TOKEN = "fzk_del_test_token_9876543210"


def _make_mock_httpx_client(
    *, get_side_effect=None, put_side_effect=None, post_side_effect=None
):
    client = MagicMock()
    client.get = (
        AsyncMock(side_effect=get_side_effect)
        if get_side_effect is not None
        else AsyncMock()
    )
    client.put = (
        AsyncMock(side_effect=put_side_effect)
        if put_side_effect is not None
        else AsyncMock()
    )
    client.post = (
        AsyncMock(side_effect=post_side_effect)
        if post_side_effect is not None
        else AsyncMock()
    )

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
def _isolate_state(monkeypatch):
    """Isolate in-memory stores, DB probes, and env vars per test."""
    for env_key in (
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "ENCRYPTION_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    monkeypatch.setenv("ENCRYPTION_KEY", "test-fuzekeys-identity-seed")
    integrations_store.reset_in_memory_store(reset_db_probe=True)
    coding_pipeline_router.reset_in_memory_runs(reset_db_probe=False)
    monkeypatch.setattr(integrations_store, "_should_try_db", lambda: False)
    monkeypatch.setattr(coding_pipeline_router, "_should_try_db", lambda: False)
    fuzekeys_resolver.FuzeKeysResolver.reset_last_resolution_source()

    yield

    integrations_store.reset_in_memory_store(reset_db_probe=True)
    coding_pipeline_router.reset_in_memory_runs(reset_db_probe=False)
    fuzekeys_resolver.FuzeKeysResolver.reset_last_resolution_source()


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(integrations_router.router)
    app.include_router(coding_pipeline_router.router)
    return TestClient(app)


# ---------------------------------------------------------------------------
# 1. Secret Reference Sanitization & Validation
# ---------------------------------------------------------------------------


class TestBuildUserSecretRef:
    def test_default_fuzekeys_api_url_uses_port_8002(self):
        assert fuzekeys_resolver.FUZEKEYS_API_URL.endswith(":8002")
        assert (
            fuzekeys_resolver.FUZEKEYS_API_URL
            == "http://fuzekeys-backend.fuzekeys.svc.cluster.local:8002"
        )

    @pytest.mark.parametrize(
        "secret_name,expected_provider",
        [
            ("claude-oauth-token", "fuzeagent-claude-oauth"),
            ("anthropic-api-key", "fuzeagent-anthropic-key"),
            ("github-token", "fuzeagent-github"),
            ("custom_service_token", "fuzeagent-custom_service_token"),
            ("fuzeagent-already-prefixed", "fuzeagent-already-prefixed"),
        ],
    )
    def test_resolve_connector_provider_mapping(
        self, secret_name: str, expected_provider: str
    ):
        assert (
            fuzekeys_resolver._resolve_connector_provider(secret_name)
            == expected_provider
        )

    def test_builds_canonical_user_secret_ref(self):
        ref = fuzekeys_resolver.build_user_secret_ref(
            "  Izzy.Weinberg@Gmail.com  ", "Claude-OAuth-Token"
        )
        assert ref == "users/izzy.weinberg@gmail.com/claude-oauth-token"

    @pytest.mark.parametrize(
        "bad_email",
        [
            "",
            "not-an-email",
            "../admin@gmail.com",
            "izzy..weinberg@gmail.com",
            "izzy/weinberg@gmail.com",
            "izzy\\weinberg@gmail.com",
            "izzy@gmail.com/../../etc/passwd",
        ],
    )
    def test_rejects_invalid_or_traversal_emails(self, bad_email: str):
        with pytest.raises(ValueError, match="Invalid user_email"):
            fuzekeys_resolver.build_user_secret_ref(bad_email, "claude-oauth-token")

    @pytest.mark.parametrize(
        "bad_name",
        [
            "",
            "../secret",
            "a..b",
            "nested/secret",
            "nested\\secret",
            "secret with spaces",
            "-leading-dash",
        ],
    )
    def test_rejects_invalid_or_traversal_secret_names(self, bad_name: str):
        with pytest.raises(ValueError, match="Invalid secret_name"):
            fuzekeys_resolver.build_user_secret_ref(TEST_USER_EMAIL, bad_name)


# ---------------------------------------------------------------------------
# 2. FuzeKeysResolver Store & Resolve User Secret
# ---------------------------------------------------------------------------


class TestFuzeKeysIdentityVaultResolver:
    @pytest.mark.asyncio
    async def test_store_user_secret_success_and_no_secret_in_logs(self, caplog):
        ctx, mock_client = _make_mock_httpx_client(
            put_side_effect=lambda *_a, **_kw: _mock_response(201, {"ok": True})
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002",
            service_token="svc-token-xyz",
        )

        with caplog.at_level(logging.DEBUG, logger="fuzekeys_resolver"), patch(
            "fuzekeys_resolver.httpx.AsyncClient", return_value=ctx
        ):
            result = await resolver.store_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                secret_value=SAMPLE_CLAUDE_OAUTH,
                org_id="org_fuze",
                metadata={"provider": "claude", "secret": "should-be-stripped"},
                delegation_token=f"Bearer {SAMPLE_DELEGATION_TOKEN}",
            )

        assert result == {
            "stored_in_fuzekeys": True,
            "secret_ref": f"users/{TEST_USER_EMAIL}/claude-oauth-token",
            "provider": "fuzeagent-claude-oauth",
            "user_email": TEST_USER_EMAIL,
        }
        mock_client.put.assert_awaited_once()
        call_args = mock_client.put.call_args
        assert (
            call_args.args[0]
            == "http://fuzekeys.test:8002/api/v1/connectors/fuzeagent-claude-oauth/credential"
        )
        headers = call_args.kwargs["headers"]
        assert headers["X-Caller-Service"] == "fuzeagent-orchestrator"
        assert headers["X-User-Email"] == TEST_USER_EMAIL
        assert headers["X-Organization-Id"] == "org_fuze"
        assert headers["Authorization"] == "Bearer svc-token-xyz"
        assert headers["X-Fuze-Delegation"] == f"Bearer {SAMPLE_DELEGATION_TOKEN}"
        body = call_args.kwargs["json"]
        assert body["credential"] == {"value": SAMPLE_CLAUDE_OAUTH}
        assert body["identity_email"] == TEST_USER_EMAIL
        assert body["configuration"] == {"provider": "claude"}
        assert "secret" not in body["configuration"]
        assert SAMPLE_CLAUDE_OAUTH not in caplog.text
        assert SAMPLE_DELEGATION_TOKEN not in caplog.text

    @pytest.mark.asyncio
    async def test_store_user_secret_202_authorization_pending_fallback(self, caplog):
        ctx, _ = _make_mock_httpx_client(
            put_side_effect=lambda *_a, **_kw: _mock_response(
                202, {"status": "authorization_pending"}
            )
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002"
        )

        with caplog.at_level(logging.INFO, logger="fuzekeys_resolver"), patch(
            "fuzekeys_resolver.httpx.AsyncClient", return_value=ctx
        ):
            result = await resolver.store_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                secret_value=SAMPLE_CLAUDE_OAUTH,
                org_id="org_fuze",
                delegation_token=SAMPLE_DELEGATION_TOKEN,
            )

        assert result == {
            "stored_in_fuzekeys": False,
            "authorization_pending": True,
            "secret_ref": f"users/{TEST_USER_EMAIL}/claude-oauth-token",
            "provider": "fuzeagent-claude-oauth",
            "user_email": TEST_USER_EMAIL,
            "fallback": "integrations_vault",
        }
        assert SAMPLE_CLAUDE_OAUTH not in caplog.text
        assert SAMPLE_DELEGATION_TOKEN not in caplog.text

    @pytest.mark.asyncio
    async def test_store_user_secret_graceful_fallback_when_unreachable(self, caplog):
        ctx, _ = _make_mock_httpx_client(
            put_side_effect=httpx.ConnectError("FuzeKeys unreachable")
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002"
        )

        with caplog.at_level(logging.WARNING, logger="fuzekeys_resolver"), patch(
            "fuzekeys_resolver.httpx.AsyncClient", return_value=ctx
        ):
            result = await resolver.store_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                secret_value=SAMPLE_CLAUDE_OAUTH,
                org_id="org_fuze",
            )

        assert result == {
            "stored_in_fuzekeys": False,
            "secret_ref": f"users/{TEST_USER_EMAIL}/claude-oauth-token",
            "provider": "fuzeagent-claude-oauth",
            "user_email": TEST_USER_EMAIL,
            "fallback": "integrations_vault",
        }
        assert SAMPLE_CLAUDE_OAUTH not in caplog.text

    @pytest.mark.asyncio
    async def test_store_user_secret_graceful_fallback_on_non_2xx(self):
        ctx, _ = _make_mock_httpx_client(
            put_side_effect=lambda *_a, **_kw: _mock_response(503, {"error": "down"})
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002"
        )

        with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
            result = await resolver.store_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                secret_value=SAMPLE_CLAUDE_OAUTH,
                org_id="org_fuze",
            )

        assert result["stored_in_fuzekeys"] is False
        assert result["provider"] == "fuzeagent-claude-oauth"
        assert result["fallback"] == "integrations_vault"

    @pytest.mark.asyncio
    async def test_resolve_user_secret_from_fuzekeys_first(self):
        ctx, mock_client = _make_mock_httpx_client(
            get_side_effect=lambda *_a, **_kw: _mock_response(
                200, {"credential": {"value": SAMPLE_CLAUDE_OAUTH}}
            )
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002",
            service_token="svc-token-xyz",
        )

        with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
            val = await resolver.resolve_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                key_name="CLAUDE_CODE_OAUTH_TOKEN",
                org_id="org_fuze",
                delegation_token=SAMPLE_DELEGATION_TOKEN,
            )

        assert val == SAMPLE_CLAUDE_OAUTH
        assert resolver.get_last_resolution_source() == "fuzekeys"
        call_args = mock_client.get.call_args
        assert (
            call_args.args[0]
            == "http://fuzekeys.test:8002/api/v1/connectors/fuzeagent-claude-oauth/credential"
        )
        headers = call_args.kwargs["headers"]
        assert headers["Authorization"] == "Bearer svc-token-xyz"
        assert headers["X-Fuze-Delegation"] == f"Bearer {SAMPLE_DELEGATION_TOKEN}"
        assert headers["X-User-Email"] == TEST_USER_EMAIL
        assert headers["X-Organization-Id"] == "org_fuze"

    @pytest.mark.asyncio
    async def test_resolve_user_secret_falls_back_to_integrations_then_env(
        self, monkeypatch
    ):
        await integrations_store.save_integration(
            organization_id="org_fallback",
            provider="claude",
            auth_mode="oauth_token",
            secret_value=SAMPLE_CLAUDE_OAUTH,
            metadata={"user_email": TEST_USER_EMAIL},
        )
        ctx, _ = _make_mock_httpx_client(
            get_side_effect=httpx.ConnectError("FuzeKeys unreachable")
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:8002"
        )

        with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
            val = await resolver.resolve_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                key_name="CLAUDE_CODE_OAUTH_TOKEN",
                org_id="org_fallback",
            )

        assert val == SAMPLE_CLAUDE_OAUTH
        assert resolver.get_last_resolution_source() == "integrations_vault"

        # Now clear integrations store and verify env fallback
        integrations_store.reset_in_memory_store(reset_db_probe=False)
        monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", SAMPLE_CLAUDE_OAUTH)
        with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
            env_val = await resolver.resolve_user_secret(
                user_email=TEST_USER_EMAIL,
                secret_name="claude-oauth-token",
                key_name="CLAUDE_CODE_OAUTH_TOKEN",
                org_id="org_fallback",
            )
        assert env_val == SAMPLE_CLAUDE_OAUTH
        assert resolver.get_last_resolution_source() == "env"

    @pytest.mark.asyncio
    async def test_resolve_secrets_sends_x_user_email_header(self):
        ctx, mock_client = _make_mock_httpx_client(
            get_side_effect=lambda *_a, **_kw: _mock_response(
                200, {"value": SAMPLE_CLAUDE_OAUTH}
            )
        )
        resolver = fuzekeys_resolver.FuzeKeysResolver(
            base_url="http://fuzekeys.test:3000"
        )

        with patch("fuzekeys_resolver.httpx.AsyncClient", return_value=ctx):
            resolved = await resolver.resolve_secrets(
                [
                    {
                        "keyName": "CLAUDE_CODE_OAUTH_TOKEN",
                        "secretRef": f"users/{TEST_USER_EMAIL}/claude-oauth-token",
                    }
                ],
                org_id="org_fuze",
                user_email=TEST_USER_EMAIL,
            )

        assert resolved == {"CLAUDE_CODE_OAUTH_TOKEN": SAMPLE_CLAUDE_OAUTH}
        assert (
            mock_client.get.call_args.kwargs["headers"]["X-User-Email"]
            == TEST_USER_EMAIL
        )


# ---------------------------------------------------------------------------
# 3. POST /api/integrations/claude/connect Syncing to FuzeKeys
# ---------------------------------------------------------------------------


class TestClaudeConnectFuzeKeysSync:
    def test_claude_oauth_connect_syncs_to_fuzekeys_and_stores_metadata(
        self, client: TestClient
    ):
        anthropic_ctx, _ = _make_mock_httpx_client(
            get_side_effect=lambda *_a, **_kw: _mock_response(200, {"data": []})
        )
        fk_store_mock = AsyncMock(
            return_value={
                "stored_in_fuzekeys": True,
                "secret_ref": f"users/{TEST_USER_EMAIL}/claude-oauth-token",
                "user_email": TEST_USER_EMAIL,
            }
        )

        with patch(
            "integrations_router.httpx.AsyncClient", return_value=anthropic_ctx
        ), patch.object(
            integrations_router.fuzekeys_resolver,
            "store_user_secret",
            fk_store_mock,
        ):
            resp = client.post(
                "/api/integrations/claude/connect",
                json={
                    "token": SAMPLE_CLAUDE_OAUTH,
                    "auth_mode": "oauth_token",
                    "organization_id": "org_fuze",
                    "user_email": TEST_USER_EMAIL,
                    "store_in_fuzekeys": True,
                },
                headers={"X-Fuze-Delegation": f"Bearer {SAMPLE_DELEGATION_TOKEN}"},
            )

        assert resp.status_code == 200
        body = resp.json()
        assert body["connected"] is True
        assert body["auth_mode"] == "oauth_token"
        assert body["user_email"] == TEST_USER_EMAIL
        assert (
            body["fuzekeys_secret_ref"] == f"users/{TEST_USER_EMAIL}/claude-oauth-token"
        )
        assert body["fuzekeys_synced"] is True
        assert body["metadata"]["user_email"] == TEST_USER_EMAIL
        assert (
            body["metadata"]["fuzekeys_secret_ref"]
            == f"users/{TEST_USER_EMAIL}/claude-oauth-token"
        )
        assert body["metadata"]["fuzekeys_synced"] is True
        assert SAMPLE_CLAUDE_OAUTH not in resp.text

        fk_store_mock.assert_awaited_once()
        kwargs = fk_store_mock.call_args.kwargs
        assert kwargs["user_email"] == TEST_USER_EMAIL
        assert kwargs["secret_name"] == "claude-oauth-token"
        assert kwargs["secret_value"] == SAMPLE_CLAUDE_OAUTH
        assert kwargs["org_id"] == "org_fuze"
        assert kwargs["delegation_token"] == f"Bearer {SAMPLE_DELEGATION_TOKEN}"

        # Verify raw integrations_store metadata has no plaintext secret
        raw_entry = integrations_store._MEM_INTEGRATIONS[("org_fuze", "claude")]
        assert SAMPLE_CLAUDE_OAUTH not in json.dumps(raw_entry)
        assert raw_entry["metadata"]["fuzekeys_synced"] is True

    def test_claude_api_key_connect_reads_x_user_email_header_and_handles_fallback(
        self, client: TestClient
    ):
        shared_ctx, _ = _make_mock_httpx_client(
            get_side_effect=lambda *_a, **_kw: _mock_response(200, {"data": []}),
            put_side_effect=httpx.ConnectError("FuzeKeys offline"),
        )

        with patch("httpx.AsyncClient", return_value=shared_ctx):
            resp = client.post(
                "/api/integrations/claude/connect",
                json={
                    "token": SAMPLE_CLAUDE_API,
                    "auth_mode": "api_key",
                    "organization_id": "org_fuze",
                },
                headers={"X-User-Email": TEST_USER_EMAIL},
            )

        assert resp.status_code == 200
        body = resp.json()
        assert body["connected"] is True
        assert body["user_email"] == TEST_USER_EMAIL
        assert (
            body["fuzekeys_secret_ref"] == f"users/{TEST_USER_EMAIL}/anthropic-api-key"
        )
        assert body["fuzekeys_synced"] is False
        assert SAMPLE_CLAUDE_API not in resp.text


# ---------------------------------------------------------------------------
# 4. POST /api/coding/runs Injecting FuzeKeys CLAUDE_CODE_OAUTH_TOKEN into K8s
# ---------------------------------------------------------------------------


class TestCodingRunsFuzeKeysInjection:
    def test_coding_run_injects_fuzekeys_oauth_token_into_k8s_sandbox_secret(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("GITHUB_TOKEN", SAMPLE_GH_PAT)

        fk_ctx, mock_fk_client = _make_mock_httpx_client(
            get_side_effect=lambda *_a, **_kw: _mock_response(
                200, {"credential": {"value": SAMPLE_CLAUDE_OAUTH}}
            )
        )

        mock_core = MagicMock()
        mock_network = MagicMock()
        driver = KubernetesSandboxDriver(namespace="fuzeagent")
        driver.k8s_core_api = mock_core
        driver.k8s_network_api = mock_network

        with patch(
            "fuzekeys_resolver.httpx.AsyncClient", return_value=fk_ctx
        ), patch.object(
            coding_pipeline_router, "k8s_sandbox_driver", driver
        ), patch.object(
            coding_pipeline_router,
            "_watch_k8s_coding_pod",
            new_callable=AsyncMock,
        ):
            resp = client.post(
                "/api/coding/runs",
                json={
                    "repo": "FuzeOne/FuzeAgent",
                    "base_branch": "main",
                    "title": "Wire FuzeKeys identity vault",
                    "prompt": "Resolve user Claude OAuth token from FuzeKeys.",
                    "agent_id": "python-dev",
                    "execution_target": "k8s-sandbox",
                    "organization_id": "org_fuze",
                    "project_id": "proj_fuzeagent_01",
                    "user_email": TEST_USER_EMAIL,
                },
                headers={"X-Fuze-Delegation": SAMPLE_DELEGATION_TOKEN},
            )

        assert resp.status_code == 200
        data = resp.json()
        assert data["project_id"] == "proj_fuzeagent_01"
        assert data["user_email"] == TEST_USER_EMAIL
        assert (
            data["fuzekeys_secret_ref"] == f"users/{TEST_USER_EMAIL}/claude-oauth-token"
        )
        assert data["claude_credential_source"] == "fuzekeys"
        assert SAMPLE_CLAUDE_OAUTH not in resp.text

        # Verify FuzeKeys was queried with connector credential endpoint, X-User-Email & X-Fuze-Delegation
        mock_fk_client.get.assert_awaited_once()
        assert mock_fk_client.get.call_args.args[0].endswith(
            "/api/v1/connectors/fuzeagent-claude-oauth/credential"
        )
        fk_headers = mock_fk_client.get.call_args.kwargs["headers"]
        assert fk_headers["X-User-Email"] == TEST_USER_EMAIL
        assert fk_headers["X-Fuze-Delegation"] == f"Bearer {SAMPLE_DELEGATION_TOKEN}"

        # Verify K8s ephemeral Secret received the FuzeKeys-resolved CLAUDE_CODE_OAUTH_TOKEN
        assert mock_core.create_namespaced_secret.called
        secret_body = mock_core.create_namespaced_secret.call_args.kwargs["body"]
        assert (
            secret_body["stringData"]["CLAUDE_CODE_OAUTH_TOKEN"] == SAMPLE_CLAUDE_OAUTH
        )
        assert secret_body["stringData"]["GITHUB_TOKEN"] == SAMPLE_GH_PAT

        # Verify retry preserves project_id, user_email, and fuzekeys_secret_ref
        with patch(
            "fuzekeys_resolver.httpx.AsyncClient", return_value=fk_ctx
        ), patch.object(
            coding_pipeline_router, "k8s_sandbox_driver", driver
        ), patch.object(
            coding_pipeline_router,
            "_watch_k8s_coding_pod",
            new_callable=AsyncMock,
        ):
            retry_resp = client.post(f"/api/coding/runs/{data['id']}/retry", json={})

        assert retry_resp.status_code == 200
        retried = retry_resp.json()
        assert retried["project_id"] == "proj_fuzeagent_01"
        assert retried["user_email"] == TEST_USER_EMAIL
        assert (
            retried["fuzekeys_secret_ref"]
            == f"users/{TEST_USER_EMAIL}/claude-oauth-token"
        )
        assert retried["claude_credential_source"] == "fuzekeys"
        assert SAMPLE_CLAUDE_OAUTH not in retry_resp.text
