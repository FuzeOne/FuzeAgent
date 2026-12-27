"""
Unit & Integration Tests for Autonomous Claude SDK Coding & PR Pipeline:
- Repo & branch input validation (rejecting shell metacharacters / traversal)
- Missing GitHub / Claude credential handling (clean HTTP 400)
- Launching coding runs in `k8s-sandbox` mode with ephemeral Secret,
  `ghcr-pull-fuzeone` pull secret, and `/usr/local/bin/fuze-code-pr-runner`
- Callback endpoint constant-time token verification (401 on invalid/missing,
  200 updating run to `pr_opened` with `pr_url`, never leaking `callback_token`)
- Path traversal jail & secret redaction in `fuze-code-pr-runner.py`
- `KubernetesSandboxDriver` legacy `izzywdev` -> `fuzeone` image normalization
  and `ghcr-pull-fuzeone` pull secret injection
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import coding_pipeline_router
import integrations_store
from coding_pipeline_router import coding_callback_router, router
from kubernetes_sandbox_driver import KubernetesSandboxDriver

RUNNER_SCRIPT_PATH = (
    Path(__file__).resolve().parents[3]
    / "containers"
    / "claude-runner-base"
    / "fuze-code-pr-runner.py"
)


def _load_runner_module():
    spec = importlib.util.spec_from_file_location(
        "fuze_code_pr_runner_test", str(RUNNER_SCRIPT_PATH)
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["fuze_code_pr_runner_test"] = module
    spec.loader.exec_module(module)
    return module


def test_orchestrator_worker_runner_is_packaged_by_release_image():
    repo_root = RUNNER_SCRIPT_PATH.parents[2]
    dockerfile = (repo_root / "services/orchestrator/Dockerfile").read_text(
        encoding="utf-8"
    )
    release_workflow = (repo_root / ".github/workflows/release.yml").read_text(
        encoding="utf-8"
    )
    ci_workflow = (repo_root / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    router_source = (
        repo_root / "services/orchestrator/coding_pipeline_router.py"
    ).read_text(encoding="utf-8")

    assert (
        "COPY --from=runner /fuze-code-pr-runner.py "
        "/usr/local/bin/fuze-code-pr-runner.py"
    ) in dockerfile
    assert "runner=containers/claude-runner-base" in release_workflow
    assert "--build-context runner=containers/claude-runner-base" in ci_workflow
    assert 'Path("/usr/local/bin/fuze-code-pr-runner.py")' in router_source


def test_container_runner_candidate_handles_flat_orchestrator_package():
    candidates = coding_pipeline_router._code_pr_runner_candidates(
        Path("/app/coding_pipeline_router.py")
    )

    assert candidates[0] == Path("/usr/local/bin/fuze-code-pr-runner.py")
    assert candidates[1] == Path("/app/fuze-code-pr-runner.py")


@pytest.mark.asyncio
async def test_orchestrator_worker_invokes_repository_pr_runner(monkeypatch):
    captured = {}
    updates = []

    class FakeRunnerModule:
        class CodingRunConfig:
            def __init__(self, **values):
                self.__dict__.update(values)

        @staticmethod
        def run_coding_pipeline(config, on_progress):
            captured["config"] = config
            on_progress({"status": "coding", "step": "editing_repository"})
            return SimpleNamespace(
                status="pr_opened",
                branch=config.feature_branch,
                commit_sha="0123456789abcdef",
                pr_url="https://github.com/FuzeOne/example/pull/42",
                pr_number=42,
                files_changed=["src/app.py"],
                diff_stat="1 file changed",
                error=None,
            )

    async def apply_update(run_id, update):
        updates.append((run_id, update))
        return update

    monkeypatch.setattr(
        coding_pipeline_router,
        "_load_code_pr_runner_module",
        lambda: FakeRunnerModule,
    )
    monkeypatch.setattr(coding_pipeline_router, "_apply_run_update", apply_update)
    request = coding_pipeline_router.CodingRunCreateRequest(
        repo="FuzeOne/example",
        base_branch="main",
        title="Add example feature",
        prompt="Implement the example feature",
        execution_target="orchestrator-worker",
        test_command="pytest -q",
    )

    await coding_pipeline_router._execute_in_orchestrator_worker(
        run_id="run-worker-integration",
        req=request,
        feature_branch="fuzeagent/example-42",
        creds={
            "github_token": "github-test-token",
            "claude_code_oauth_token": "claude-test-token",
            "anthropic_api_key": "",
        },
    )

    config = captured["config"]
    assert config.target_repo == "FuzeOne/example"
    assert config.base_branch == "main"
    assert config.feature_branch == "fuzeagent/example-42"
    assert config.task_prompt == "Implement the example feature"
    assert config.test_command == "pytest -q"
    assert updates[0][1]["step"] == "editing_repository"
    final_update = updates[-1][1]
    assert final_update["status"] == "pr_opened"
    assert final_update["pr_url"] == "https://github.com/FuzeOne/example/pull/42"
    assert final_update["files_changed"] == ["src/app.py"]


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    """Isolate in-memory stores, DB probes, and credential env vars per test."""
    coding_pipeline_router.reset_in_memory_runs(reset_db_probe=False)
    integrations_store.reset_in_memory_store(reset_db_probe=False)

    # Bypass DB timeouts so tests stay deterministic and fast without Postgres
    monkeypatch.setattr(coding_pipeline_router, "_should_try_db", lambda: False)
    monkeypatch.setattr(integrations_store, "_should_try_db", lambda: False)

    for env_key in (
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "GHCR_PULL_SECRET",
    ):
        monkeypatch.delenv(env_key, raising=False)

    yield

    coding_pipeline_router.reset_in_memory_runs(reset_db_probe=False)
    integrations_store.reset_in_memory_store(reset_db_probe=False)


@pytest.fixture
def test_app():
    app = FastAPI(title="FuzeAgent Coding Pipeline Test API")
    app.include_router(router)
    app.include_router(coding_callback_router)
    return app


@pytest.fixture
def client(test_app):
    return TestClient(test_app)


# ---------------------------------------------------------------------------
# 1. Input Validation Tests
# ---------------------------------------------------------------------------


class TestCodingRunValidation:
    @pytest.mark.parametrize(
        "bad_repo",
        [
            "FuzeOne/FuzeAgent; rm -rf /",
            "FuzeOne/FuzeAgent && id",
            "../etc/passwd",
            "FuzeOne/../other",
            "onlyonepart",
            "FuzeOne/FuzeAgent/extra",
            "FuzeOne/Fuze Agent",
            "$(whoami)/repo",
            "",
        ],
    )
    def test_rejects_invalid_repo_strings(self, client: TestClient, bad_repo: str):
        resp = client.post(
            "/api/coding/runs",
            json={
                "repo": bad_repo,
                "title": "Fix bug",
                "prompt": "Fix the login handler",
            },
        )
        assert resp.status_code == 422

    @pytest.mark.parametrize(
        "bad_branch",
        [
            "main; rm -rf /",
            "../escape",
            "-leading-dash",
            "branch.lock",
            "branch with spaces",
        ],
    )
    def test_rejects_invalid_base_branch(self, client: TestClient, bad_branch: str):
        resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "base_branch": bad_branch,
                "title": "Fix bug",
                "prompt": "Fix the login handler",
            },
        )
        assert resp.status_code == 422


# ---------------------------------------------------------------------------
# 2. Missing Credentials Error Handling
# ---------------------------------------------------------------------------


class TestCodingRunCredentials:
    def test_missing_both_credentials_returns_400(self, client: TestClient):
        resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "title": "Add health endpoint",
                "prompt": "Add /healthz endpoint",
            },
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert "GitHub" in detail
        assert "Claude" in detail

    def test_missing_claude_credential_returns_400(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("GITHUB_TOKEN", "ghp_testtoken1234567890")
        resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "title": "Add health endpoint",
                "prompt": "Add /healthz endpoint",
            },
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert "Claude" in detail
        assert "GitHub" not in detail

    def test_missing_github_credential_returns_400(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-mocktoken12345")
        resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "title": "Add health endpoint",
                "prompt": "Add /healthz endpoint",
            },
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert "GitHub" in detail


# ---------------------------------------------------------------------------
# 3. K8s Sandbox Mode Launch & Callback Lifecycle
# ---------------------------------------------------------------------------


class TestK8sSandboxCodingLifecycle:
    def test_launch_k8s_sandbox_spawns_pod_with_secret_and_pull_secret(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("GITHUB_TOKEN", "ghp_live_mock_token_12345")
        monkeypatch.setenv(
            "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-oauth-mock-token-99999"
        )

        mock_core = MagicMock()
        mock_network = MagicMock()
        driver = KubernetesSandboxDriver(namespace="fuzeagent")
        driver.k8s_core_api = mock_core
        driver.k8s_network_api = mock_network

        with patch.object(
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
                    "title": "Add autonomous coding status badge",
                    "prompt": "Add a status badge component.",
                    "agent_id": "python-dev",
                    "model": "claude-sonnet-4-20250514",
                    "execution_target": "k8s-sandbox",
                    "test_command": "pytest -q",
                    "organization_id": "org_test",
                },
            )

        assert resp.status_code == 200
        data = resp.json()
        assert data["id"].startswith("run-")
        assert data["status"] == "running"
        assert data["execution_mode"] == "k8s-sandbox"
        assert data["branch"].startswith("fuzeagent/add-autonomous-coding")
        assert data["image"] == (
            "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
        )
        assert "callback_token" not in data

        # Verify ephemeral Secret was created with GitHub, Claude OAuth, and Callback tokens
        assert mock_core.create_namespaced_secret.called
        secret_body = mock_core.create_namespaced_secret.call_args.kwargs["body"]
        assert secret_body["stringData"]["GITHUB_TOKEN"] == "ghp_live_mock_token_12345"
        assert (
            secret_body["stringData"]["CLAUDE_CODE_OAUTH_TOKEN"]
            == "sk-ant-oat01-oauth-mock-token-99999"
        )
        assert len(secret_body["stringData"]["CALLBACK_TOKEN"]) >= 20

        # Verify Pod spec uses /usr/local/bin/fuze-code-pr-runner, envFrom, and ghcr-pull-fuzeone
        assert mock_core.create_namespaced_pod.called
        pod_body = mock_core.create_namespaced_pod.call_args.kwargs["body"]
        container = pod_body["spec"]["containers"][0]
        assert container["command"] == ["/usr/local/bin/fuze-code-pr-runner"]
        assert container["image"] == (
            "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
        )
        assert container["envFrom"] == [{"secretRef": {"name": data["secret_name"]}}]
        assert pod_body["spec"]["activeDeadlineSeconds"] == 1800

        pull_secrets = [s["name"] for s in pod_body["spec"]["imagePullSecrets"]]
        assert "ghcr-pull-fuzeone" in pull_secrets

        env_map = {item["name"]: item["value"] for item in container["env"]}
        assert env_map["TARGET_REPO"] == "FuzeOne/FuzeAgent"
        assert env_map["TEST_COMMAND"] == "pytest -q"
        assert env_map["CALLBACK_URL"].endswith(
            f"/api/coding/runs/{data['id']}/callback"
        )

        # Verify callback rejects missing or invalid token with 401
        bad_cb = client.post(
            f"/api/coding/runs/{data['id']}/callback",
            json={
                "status": "pr_opened",
                "pr_url": "https://github.com/FuzeOne/FuzeAgent/pull/999",
            },
            headers={"X-Fuze-Callback-Token": "wrong-token"},
        )
        assert bad_cb.status_code == 401

        missing_cb = client.post(
            f"/api/coding/runs/{data['id']}/callback",
            json={"status": "coding", "log_line": "hello"},
        )
        assert missing_cb.status_code == 401

        # Verify callback accepts valid per-run token and updates run to pr_opened
        valid_token = secret_body["stringData"]["CALLBACK_TOKEN"]
        ok_cb = client.post(
            f"/api/coding/runs/{data['id']}/callback",
            json={
                "status": "pr_opened",
                "step": "completed",
                "log_line": "Pull Request #3001 opened!",
                "commit_sha": "abc123def456",
                "pr_url": "https://github.com/FuzeOne/FuzeAgent/pull/3001",
                "pr_number": 3001,
                "files_changed": ["services/orchestrator/coding_pipeline_router.py"],
                "diff_stat": "1 file changed, 42 insertions(+)",
            },
            headers={"X-Fuze-Callback-Token": valid_token},
        )
        assert ok_cb.status_code == 200
        cb_data = ok_cb.json()
        assert cb_data["ok"] is True
        assert cb_data["run"]["status"] == "pr_opened"
        assert (
            cb_data["run"]["pr_url"] == "https://github.com/FuzeOne/FuzeAgent/pull/3001"
        )
        assert cb_data["run"]["pr_number"] == 3001
        assert "callback_token" not in cb_data["run"]

        # Verify GET /runs and GET /runs/{id} never expose callback_token
        list_resp = client.get(
            "/api/coding/runs", params={"organization_id": "org_test"}
        )
        assert list_resp.status_code == 200
        listed = list_resp.json()["runs"]
        assert len(listed) == 1
        assert listed[0]["id"] == data["id"]
        assert listed[0]["pr_url"] == "https://github.com/FuzeOne/FuzeAgent/pull/3001"
        assert "callback_token" not in listed[0]

        get_resp = client.get(f"/api/coding/runs/{data['id']}")
        assert get_resp.status_code == 200
        detail = get_resp.json()
        assert detail["commit_sha"] == "abc123def456"
        assert "callback_token" not in detail

    def test_cancel_coding_run_terminates_pod(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("GITHUB_TOKEN", "ghp_live_mock_token_12345")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-api03-mock-key-12345")

        mock_core = MagicMock()
        mock_network = MagicMock()
        driver = KubernetesSandboxDriver(namespace="fuzeagent")
        driver.k8s_core_api = mock_core
        driver.k8s_network_api = mock_network

        with patch.object(
            coding_pipeline_router, "k8s_sandbox_driver", driver
        ), patch.object(
            coding_pipeline_router,
            "_watch_k8s_coding_pod",
            new_callable=AsyncMock,
        ):
            create_resp = client.post(
                "/api/coding/runs",
                json={
                    "repo": "FuzeOne/FuzeAgent",
                    "title": "Update React button",
                    "prompt": "Update primary button padding",
                    "agent_id": "react-dev",
                    "execution_target": "k8s-sandbox",
                },
            )
            assert create_resp.status_code == 200
            run = create_resp.json()
            assert run["image"] == (
                "ghcr.io/fuzeone/fuzeagent/claude-runner-react-dev:latest"
            )

            cancel_resp = client.post(f"/api/coding/runs/{run['id']}/cancel")
            assert cancel_resp.status_code == 200
            cancelled = cancel_resp.json()
            assert cancelled["status"] == "cancelled"
            assert mock_core.delete_namespaced_pod.called
            assert mock_core.delete_namespaced_secret.called


# ---------------------------------------------------------------------------
# 4. Path Traversal Jail & Secret Redaction in fuze-code-pr-runner.py
# ---------------------------------------------------------------------------


class TestCodePrRunnerSecurity:
    def test_path_traversal_jail_blocks_escape_and_git_dir(self, tmp_path: Path):
        runner = _load_runner_module()
        workspace = tmp_path / "repo"
        workspace.mkdir()
        (workspace / "src").mkdir()
        (workspace / "src" / "app.py").write_text("print('ok')\n", encoding="utf-8")
        (workspace / ".git").mkdir()
        (workspace / ".git" / "config").write_text("[core]\n", encoding="utf-8")

        # Valid relative paths succeed
        ok_path = runner.resolve_workspace_path(workspace, "src/app.py")
        assert ok_path == (workspace / "src" / "app.py").resolve()

        # Parent traversal and absolute escape attempts are blocked
        for malicious in (
            "../etc/passwd",
            "../../etc/passwd",
            "src/../../etc/passwd",
            "/etc/passwd",
            ".git/config",
            "src/file\x00.py",
        ):
            with pytest.raises(PermissionError):
                runner.resolve_workspace_path(workspace, malicious)

    def test_secret_redaction_scrubs_tokens(self):
        runner = _load_runner_module()
        raw = (
            "git push failed with token ghp_supersecret12345 and sk-ant-oat01-secret999"
        )
        scrubbed = runner.redact_secrets(
            raw, ["ghp_supersecret12345", "sk-ant-oat01-secret999"]
        )
        assert "ghp_supersecret12345" not in scrubbed
        assert "sk-ant-oat01-secret999" not in scrubbed
        assert scrubbed.count("[REDACTED]") == 2


# ---------------------------------------------------------------------------
# 5. KubernetesSandboxDriver Normalization & Pull Secret Tests
# ---------------------------------------------------------------------------


class TestKubernetesSandboxDriverNormalization:
    @pytest.mark.asyncio
    async def test_normalizes_legacy_izzywdev_image_and_adds_ghcr_pull_fuzeone(self):
        driver = KubernetesSandboxDriver(namespace="fuzeagent")
        mock_core = MagicMock()
        mock_network = MagicMock()
        driver.k8s_core_api = mock_core
        driver.k8s_network_api = mock_network

        res = await driver.spawn_sandbox_pod(
            template_id="python-dev-v2",
            image="ghcr.io/izzywdev/fuzeagent/claude-runner-python-dev:latest",
            env_vars={"RUN_ID": "run-123"},
            secrets={"GITHUB_TOKEN": "ghp_mock123"},  # nosec B105
            command=["/usr/local/bin/fuze-code-pr-runner"],
            timeout_seconds=1500,
        )

        expected_image = "ghcr.io/fuzeone/fuzeagent/claude-runner-python-dev:latest"
        assert res["image"] == expected_image

        pod_body = mock_core.create_namespaced_pod.call_args.kwargs["body"]
        container = pod_body["spec"]["containers"][0]
        assert container["image"] == expected_image
        assert container["envFrom"] == [{"secretRef": {"name": res["secretName"]}}]
        assert pod_body["spec"]["activeDeadlineSeconds"] == 1500

        pull_secrets = [s["name"] for s in pod_body["spec"]["imagePullSecrets"]]
        assert "ghcr-pull-fuzeone" in pull_secrets
        assert "ghcr-pull" in pull_secrets
        assert "harbor-pull-secret" in pull_secrets


# ---------------------------------------------------------------------------
# 6. Coding Run Retry & Live PR Status / Diff Tests
# ---------------------------------------------------------------------------


class TestCodingRunRetryAndPrStatus:
    def test_retry_unknown_run_returns_404(self, client: TestClient):
        resp = client.post("/api/coding/runs/run-does-not-exist/retry", json={})
        assert resp.status_code == 404

    def test_retry_clones_run_with_overrides_and_fresh_branch(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("GITHUB_TOKEN", "ghp_retry_test_token")
        monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-retry-test")

        fake_worker = AsyncMock(return_value=None)
        monkeypatch.setattr(
            coding_pipeline_router, "_execute_in_orchestrator_worker", fake_worker
        )
        monkeypatch.setattr(
            coding_pipeline_router.k8s_sandbox_driver, "k8s_core_api", None
        )

        orig_resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "base_branch": "main",
                "title": "Add PR inspector",
                "prompt": "Implement PR inspector endpoint",
                "agent_id": "python-dev",
                "model": "claude-sonnet-4-20250514",
                "execution_target": "orchestrator-worker",
            },
        )
        assert orig_resp.status_code == 200
        orig_run = orig_resp.json()

        retry_resp = client.post(
            f"/api/coding/runs/{orig_run['id']}/retry",
            json={
                "model": "claude-opus-4-20250514",
                "prompt": "Implement PR inspector endpoint with diff truncation",
            },
        )
        assert retry_resp.status_code == 200
        retried = retry_resp.json()
        assert retried["id"] != orig_run["id"]
        assert retried["branch"] != orig_run["branch"]
        assert retried["repo"] == "FuzeOne/FuzeAgent"
        assert retried["model"] == "claude-opus-4-20250514"
        assert (
            retried["prompt"] == "Implement PR inspector endpoint with diff truncation"
        )
        assert retried["retried_from_run_id"] == orig_run["id"]
        assert "callback_token" not in retried
        assert any(orig_run["id"] in line for line in retried["logs"])

    def test_pr_status_errors_when_missing_or_no_pr_yet(
        self, client: TestClient, monkeypatch
    ):
        assert client.get("/api/coding/runs/run-missing/pr-status").status_code == 404

        monkeypatch.setenv("GITHUB_TOKEN", "ghp_pr_status_token")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-api03-test")
        monkeypatch.setattr(
            coding_pipeline_router,
            "_execute_in_orchestrator_worker",
            AsyncMock(return_value=None),
        )
        monkeypatch.setattr(
            coding_pipeline_router.k8s_sandbox_driver, "k8s_core_api", None
        )

        create_resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "base_branch": "main",
                "title": "Pending PR run",
                "prompt": "Build feature",
                "execution_target": "orchestrator-worker",
            },
        )
        run_id = create_resp.json()["id"]
        no_pr_resp = client.get(f"/api/coding/runs/{run_id}/pr-status")
        assert no_pr_resp.status_code == 400
        assert "does not have an opened pull request" in no_pr_resp.json()["detail"]

    def test_pr_status_returns_checks_and_files(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("GITHUB_TOKEN", "ghp_pr_status_live")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-api03-test")
        monkeypatch.setattr(
            coding_pipeline_router,
            "_execute_in_orchestrator_worker",
            AsyncMock(return_value=None),
        )
        monkeypatch.setattr(
            coding_pipeline_router.k8s_sandbox_driver, "k8s_core_api", None
        )

        create_resp = client.post(
            "/api/coding/runs",
            json={
                "repo": "FuzeOne/FuzeAgent",
                "base_branch": "main",
                "title": "Live PR status test",
                "prompt": "Build feature",
                "execution_target": "orchestrator-worker",
            },
        )
        run_id = create_resp.json()["id"]
        stored = coding_pipeline_router._MEM_CODING_RUNS[run_id]
        stored["pr_number"] = 2990
        stored["pr_url"] = "https://github.com/FuzeOne/FuzeAgent/pull/2990"
        stored["status"] = "pr_opened"

        long_patch = "+" + ("x" * 4500)

        class _FakeResponse:
            def __init__(self, status_code: int, payload):
                self.status_code = status_code
                self._payload = payload

            def json(self):
                return self._payload

        class _FakeAsyncClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def get(self, url: str, params=None):
                if url.endswith("/pulls/2990"):
                    return _FakeResponse(
                        200,
                        {
                            "title": "Live PR status test",
                            "html_url": "https://github.com/FuzeOne/FuzeAgent/pull/2990",
                            "state": "open",
                            "draft": False,
                            "merged": False,
                            "mergeable": True,
                            "mergeable_state": "clean",
                            "head": {
                                "ref": "fuzeagent/live-pr",
                                "sha": "abcdef1234567",
                            },
                            "base": {"ref": "main"},
                            "additions": 42,
                            "deletions": 7,
                            "changed_files": 2,
                            "updated_at": "2026-12-19T19:00:00Z",
                        },
                    )
                if url.endswith("/pulls/2990/files"):
                    return _FakeResponse(
                        200,
                        [
                            {
                                "filename": "services/orchestrator/coding_pipeline_router.py",
                                "status": "modified",
                                "additions": 40,
                                "deletions": 5,
                                "changes": 45,
                                "patch": long_patch,
                            },
                            {
                                "filename": "services/ui-react/src/services/studioApi.ts",
                                "status": "modified",
                                "additions": 2,
                                "deletions": 2,
                                "changes": 4,
                                "patch": "@@ -1,2 +1,2 @@\n-old\n+new",
                            },
                        ],
                    )
                if url.endswith("/commits/abcdef1234567/check-runs"):
                    return _FakeResponse(
                        200,
                        {
                            "check_runs": [
                                {
                                    "name": "lint-and-test-backend",
                                    "status": "completed",
                                    "conclusion": "success",
                                    "html_url": "https://github.com/FuzeOne/FuzeAgent/runs/1",
                                },
                                {
                                    "name": "CodeQL",
                                    "status": "in_progress",
                                    "conclusion": None,
                                    "html_url": "https://github.com/FuzeOne/FuzeAgent/runs/2",
                                },
                            ]
                        },
                    )
                return _FakeResponse(404, {})

        with patch.object(
            coding_pipeline_router.httpx, "AsyncClient", _FakeAsyncClient
        ):
            resp = client.get(f"/api/coding/runs/{run_id}/pr-status")

        assert resp.status_code == 200
        body = resp.json()
        assert body["run_id"] == run_id
        assert body["pr_number"] == 2990
        assert body["state"] == "open"
        assert body["mergeable"] is True
        assert body["checks_summary"] == {
            "total": 2,
            "passed": 1,
            "failed": 0,
            "pending": 1,
        }
        assert len(body["files"]) == 2
        assert body["files"][0]["patch_truncated"] is True
        assert (
            len(body["files"][0]["patch"])
            == coding_pipeline_router.MAX_PATCH_PREVIEW_CHARS
        )
        assert body["files"][1]["patch_truncated"] is False
