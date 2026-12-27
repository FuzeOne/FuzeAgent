import asyncio
import base64
import subprocess
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from services.orchestrator.git_workflow_manager import GitWorkflowManager


def _manager(monkeypatch, workspace="/tmp/fuzeagent-signing-test"):
    monkeypatch.setenv("GITHUB_TOKEN", "test-installation-token")
    manager = GitWorkflowManager(
        "agent-12345678",
        "task-12345678",
        {
            "repository_url": "https://github.com/FuzeOne/FuzeAgent.git",
            "workspace_path": workspace,
        },
    )
    manager.feature_branch = "feature/signature-check"
    return manager


def test_signed_commit_uses_app_identity_and_no_custom_signer(monkeypatch):
    manager = _manager(monkeypatch)
    calls = []

    async def graphql(query, variables):
        calls.append((query, variables))
        if "query { viewer" in query:
            return {"viewer": {"login": "fuze-agent[bot]"}}
        if "BranchState" in query:
            return {
                "repository": {
                    "id": "repo-node-id",
                    "featureRef": None,
                    "baseRef": {"target": {"oid": "b" * 40}},
                }
            }
        if "CreateSignedCommitBranch" in query:
            return {"createRef": {"ref": {"name": "refs/heads/feature/signature-check"}}}
        return {
            "createCommitOnBranch": {
                "commit": {
                    "oid": "a" * 40,
                    "signature": {"isValid": True, "wasSignedByGitHub": True},
                }
            }
        }

    manager._github_graphql = graphql
    manager._staged_file_changes = AsyncMock(
        return_value=([{"path": "readme.bin", "contents": "AP8="}], [])
    )
    manager._run_git_command = AsyncMock(
        return_value=subprocess.CompletedProcess([], 0, "b" * 40 + "\n", "")
    )

    oid = asyncio.run(manager._create_github_signed_commit("Update binary\nDetails"))

    assert oid == "a" * 40
    branch_query, branch_variables = calls[1]
    assert "BranchState" in branch_query
    assert "repository(owner: $owner, name: $name)" in branch_query
    assert "featureRef: ref(qualifiedName: $branch)" in branch_query
    assert "baseRef: ref(qualifiedName: $base)" in branch_query
    assert branch_variables["owner"] == "FuzeOne"
    assert branch_variables["name"] == "FuzeAgent"
    assert branch_variables["branch"] == "refs/heads/feature/signature-check"
    query, variables = calls[-1]
    assert "createCommitOnBranch" in query
    assert "author:" not in query
    assert "committer:" not in query
    assert "signature:" not in query
    assert variables["repo"] == "FuzeOne/FuzeAgent"
    assert variables["message"] == {"headline": "Update binary", "body": "Details"}
    assert variables["fileChanges"]["additions"][0]["contents"] == "AP8="
    assert variables["expectedHeadOid"] == "b" * 40


def test_signed_commit_rejects_non_app_credentials(monkeypatch):
    manager = _manager(monkeypatch)
    manager._github_graphql = AsyncMock(return_value={"viewer": {"login": "ari"}})

    with pytest.raises(RuntimeError, match="not the configured App bot"):
        asyncio.run(manager._create_github_signed_commit("Update"))

    assert manager._github_graphql.await_count == 1


def test_signed_commit_uses_existing_feature_ref_alias(monkeypatch):
    manager = _manager(monkeypatch)
    calls = []

    async def graphql(query, variables):
        calls.append((query, variables))
        if "query { viewer" in query:
            return {"viewer": {"login": "fuze-agent[bot]"}}
        if "BranchState" in query:
            return {
                "repository": {
                    "id": "repo-node-id",
                    "featureRef": {"target": {"oid": "b" * 40}},
                    "baseRef": {"target": {"oid": "c" * 40}},
                }
            }
        return {
            "createCommitOnBranch": {
                "commit": {
                    "oid": "a" * 40,
                    "signature": {"isValid": True, "wasSignedByGitHub": True},
                }
            }
        }

    manager._github_graphql = graphql
    manager._staged_file_changes = AsyncMock(
        return_value=([{"path": "README.md", "contents": "dGVzdA=="}], [])
    )
    manager._run_git_command = AsyncMock(
        return_value=subprocess.CompletedProcess([], 0, "b" * 40 + "\n", "")
    )

    assert asyncio.run(manager._create_github_signed_commit("Update README")) == "a" * 40
    assert all("CreateSignedCommitBranch" not in query for query, _ in calls)
    assert calls[-1][1]["expectedHeadOid"] == "b" * 40


def test_signed_commit_rejects_unverified_github_signature(monkeypatch):
    manager = _manager(monkeypatch)
    calls = []

    async def graphql(query, variables):
        calls.append(query)
        if "query { viewer" in query:
            return {"viewer": {"login": "fuze-agent[bot]"}}
        if "BranchState" in query:
            return {
                "repository": {
                    "id": "repo-node-id",
                    "featureRef": None,
                    "baseRef": {"target": {"oid": "b" * 40}},
                }
            }
        if "CreateSignedCommitBranch" in query:
            return {"createRef": {"ref": {"name": "refs/heads/feature/signature-check"}}}
        return {
            "createCommitOnBranch": {
                "commit": {
                    "oid": "a" * 40,
                    "signature": {"isValid": False, "wasSignedByGitHub": False},
                }
            }
        }

    manager._github_graphql = graphql
    manager._staged_file_changes = AsyncMock(
        return_value=([{"path": "README.md", "contents": "dGVzdA=="}], [])
    )
    manager._run_git_command = AsyncMock(
        return_value=subprocess.CompletedProcess([], 0, "b" * 40 + "\n", "")
    )

    with pytest.raises(RuntimeError, match="did not return a verified"):
        asyncio.run(manager._create_github_signed_commit("Update README"))


def test_commit_changes_uses_api_commit_and_updates_local_head(monkeypatch):
    manager = _manager(monkeypatch)
    commands = []

    async def run_git(args):
        commands.append(args)
        if args == ["diff", "--staged", "--name-only"]:
            return subprocess.CompletedProcess(args, 0, "README.md\n", "")
        return subprocess.CompletedProcess(args, 0, "", "")

    manager._run_git_command = run_git
    manager.push_branch = AsyncMock(return_value=True)
    manager._create_github_signed_commit = AsyncMock(return_value="c" * 40)

    commit_oid = asyncio.run(manager.commit_changes("Update README"))

    assert commit_oid == "c" * 40
    assert ["fetch", "origin", "feature/signature-check"] in commands
    assert ["reset", "--mixed", "c" * 40] in commands
    assert all(args[:1] != ["commit"] for args in commands)
    manager._create_github_signed_commit.assert_awaited_once()


def test_commit_changes_fails_closed_without_token(monkeypatch):
    manager = _manager(monkeypatch)
    manager.github_token = None
    manager._run_git_command = AsyncMock(
        return_value=subprocess.CompletedProcess([], 0, "README.md\n", "")
    )
    manager.push_branch = AsyncMock()

    with pytest.raises(RuntimeError, match="GitHub App installation token"):
        asyncio.run(manager.commit_changes("Update README"))

    manager.push_branch.assert_not_awaited()


def test_push_branch_never_pushes_local_unsigned_commit(monkeypatch):
    manager = _manager(monkeypatch)
    calls = []

    async def run_git(args):
        calls.append(args)
        if args == ["rev-parse", "HEAD"]:
            return subprocess.CompletedProcess(args, 0, "a" * 40 + "\n", "")
        return subprocess.CompletedProcess(
            args, 0, "b" * 40 + "\trefs/heads/feature/signature-check\n", ""
        )

    manager._run_git_command = run_git

    assert asyncio.run(manager.push_branch()) is False
    assert all(args[0] != "push" for args in calls)


def test_mints_repo_scoped_app_token_with_required_permissions(monkeypatch):
    manager = _manager(monkeypatch)
    monkeypatch.setenv("FUZE_AGENT_APP_ID", "app-id-for-test")
    monkeypatch.setenv("FUZE_AGENT_APP_PRIVATE_KEY", "test-private-key")
    jwt_claims = {}

    def encode(claims, key, algorithm):
        jwt_claims.update(claims)
        assert key == "test-private-key"
        assert algorithm == "RS256"
        return "test-app-jwt"

    monkeypatch.setattr(
        "services.orchestrator.git_workflow_manager.jwt.encode",
        encode,
    )
    manager._github_rest = AsyncMock(
        side_effect=[{"id": 123}, {"token": "short-lived-installation-token"}]
    )

    asyncio.run(manager._ensure_github_app_token())

    assert manager.github_token == "short-lived-installation-token"
    assert jwt_claims["iss"] == "app-id-for-test"
    assert 0 < jwt_claims["exp"] - jwt_claims["iat"] <= 600
    assert manager._github_rest.await_args_list[0].args == (
        "GET",
        "/repos/FuzeOne/FuzeAgent/installation",
        "test-app-jwt",
    )
    token_call = manager._github_rest.await_args_list[1]
    assert token_call.args == (
        "POST",
        "/app/installations/123/access_tokens",
        "test-app-jwt",
        {
            "repositories": ["FuzeAgent"],
            "permissions": {
                "contents": "write",
                "pull_requests": "write",
                "workflows": "write",
            },
        },
    )


def test_partial_app_configuration_fails_closed(monkeypatch):
    manager = _manager(monkeypatch)
    monkeypatch.setenv("FUZE_AGENT_APP_ID", "app-id-for-test")
    monkeypatch.delenv("FUZE_AGENT_APP_PRIVATE_KEY", raising=False)

    with pytest.raises(RuntimeError, match="Both FUZE_AGENT_APP_ID"):
        asyncio.run(manager._ensure_github_app_token())


def test_configured_app_precedes_stored_repository_token(monkeypatch):
    monkeypatch.setenv("FUZE_AGENT_APP_ID", "app-id-for-test")
    monkeypatch.setenv("FUZE_AGENT_APP_PRIVATE_KEY", "test-private-key")
    monkeypatch.delenv("FUZE_ENCRYPTION_KEY", raising=False)

    manager = GitWorkflowManager(
        "agent-12345678",
        "task-12345678",
        {
            "repository_url": "https://github.com/FuzeOne/FuzeAgent.git",
            "github_token": "legacy-value-not-used",
        },
    )

    assert manager.github_token is None


def test_app_private_key_is_not_inherited_by_git_subprocess(monkeypatch, tmp_path):
    manager = _manager(monkeypatch, str(tmp_path))
    monkeypatch.setenv("FUZE_AGENT_APP_PRIVATE_KEY", "test-private-key")
    captured = {}

    class Process:
        returncode = 0

        async def communicate(self):
            return b"", b""

    async def create_process(*args, **kwargs):
        captured.update(kwargs["env"])
        return Process()

    monkeypatch.setattr(
        "services.orchestrator.git_workflow_manager.asyncio.create_subprocess_exec",
        create_process,
    )

    asyncio.run(manager._run_command(["git", "status"]))

    assert "FUZE_AGENT_APP_PRIVATE_KEY" not in captured
    assert captured["GITHUB_TOKEN"] == "test-installation-token"


def test_staged_file_changes_preserve_binary_content_and_deletions(monkeypatch, tmp_path):
    workspace = Path(tmp_path)

    def git(*args):
        subprocess.run(["git", *args], cwd=workspace, check=True, capture_output=True)

    git("init")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")
    (workspace / "keep.txt").write_text("before\n")
    (workspace / "remove.txt").write_text("remove\n")
    git("add", ".")
    git("commit", "-m", "base")

    (workspace / "keep.txt").write_text("after\n")
    (workspace / "binary.dat").write_bytes(b"\x00\xff\x10")
    (workspace / "remove.txt").unlink()
    git("add", "-A")

    manager = _manager(monkeypatch, str(workspace))
    additions, deletions = asyncio.run(manager._staged_file_changes())

    payloads = {item["path"]: base64.b64decode(item["contents"]) for item in additions}
    assert payloads == {"binary.dat": b"\x00\xff\x10", "keep.txt": b"after\n"}
    assert deletions == [{"path": "remove.txt"}]


def test_staged_file_mode_change_fails_closed(monkeypatch, tmp_path):
    workspace = Path(tmp_path)

    def git(*args):
        subprocess.run(["git", *args], cwd=workspace, check=True, capture_output=True)

    git("init")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")
    script = workspace / "script.sh"
    script.write_text("#!/bin/sh\nexit 0\n")
    script.chmod(0o644)
    git("add", "script.sh")
    git("commit", "-m", "base")
    script.write_text("#!/bin/sh\nexit 1\n")
    script.chmod(0o755)
    git("add", "script.sh")

    manager = _manager(monkeypatch, str(workspace))

    with pytest.raises(RuntimeError, match="cannot preserve staged mode 100755"):
        asyncio.run(manager._staged_file_changes())


def test_graphql_api_failure_is_sanitized(monkeypatch):
    manager = _manager(monkeypatch)
    secret = manager.github_token

    def fail_request(_request, timeout):
        raise __import__("urllib.error").error.HTTPError(
            "https://api.github.com/graphql", 403, secret, {}, None
        )

    monkeypatch.setattr(
        "services.orchestrator.git_workflow_manager.urlopen", fail_request
    )

    with pytest.raises(RuntimeError, match="HTTP 403") as exc:
        asyncio.run(manager._github_graphql("query { viewer { login } }", {}))

    assert secret not in str(exc.value)
    assert exc.value.__suppress_context__ is True


def test_docker_sandbox_does_not_receive_repository_github_token(monkeypatch):
    pytest.importorskip("docker")
    pytest.importorskip("asyncpg")
    from services.orchestrator.sandbox_manager import AgentSandboxManager

    manager = AgentSandboxManager.__new__(AgentSandboxManager)
    config = asyncio.run(
        manager._build_sandbox_config(
            "agent-123",
            "task-456",
            {"resource_limits": {"memory": "512Mi", "cpu": "1.0"}, "base_image": "test"},
            {
                "repository_url": "https://github.com/FuzeOne/FuzeAgent.git",
                "github_token": "never-forward-this-value",
            },
        )
    )

    assert config.environment_vars["REPOSITORY_URL"].endswith("FuzeAgent.git")
    assert "GITHUB_TOKEN" not in config.environment_vars
    assert "never-forward-this-value" not in repr(config.environment_vars)
