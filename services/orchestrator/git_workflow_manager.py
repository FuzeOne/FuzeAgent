"""
Git Workflow Manager for FuzeAgent Autonomous Execution

Manages Git operations for agent development tasks including:
- Repository cloning and setup
- Feature branch creation and management
- Commit tracking and history
- Pull request creation
- Merge conflict handling
"""

import asyncio
import base64
import json
import logging
import os
import subprocess  # nosec B404 -- used for CompletedProcess/CalledProcessError types and create_subprocess_exec (shell=False) with static arg lists
import tempfile
import time
import jwt
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from urllib.parse import urlsplit

from cryptography.fernet import Fernet

logger = logging.getLogger(__name__)


@dataclass
class GitCommit:
    """Represents a git commit"""

    hash: str
    message: str
    author: str
    timestamp: datetime
    files_changed: List[str]


@dataclass
class GitBranch:
    """Represents a git branch"""

    name: str
    is_current: bool
    commit_hash: str
    upstream: Optional[str] = None


@dataclass
class PullRequest:
    """Represents a pull request"""

    number: int
    title: str
    url: str
    branch: str
    status: str
    created_at: datetime


class GitWorkflowManager:
    """
    Manages Git workflows for agent development tasks.

    Features:
    - Secure credential handling
    - Repository cloning and branching
    - Atomic commits with descriptive messages
    - Pull request automation
    - Conflict detection and resolution
    """

    def __init__(self, agent_id: str, task_id: str, repo_settings: Dict[str, Any]):
        self.agent_id = agent_id
        self.task_id = task_id
        self.repo_url = repo_settings.get("repository_url")
        if self.repo_url:
            parsed_repo_url = urlsplit(self.repo_url)
            if parsed_repo_url.username or parsed_repo_url.password:
                raise ValueError("repository_url must not contain credentials")
        self.default_branch = repo_settings.get("default_branch", "main")
        self.workspace_path = repo_settings.get(
            "workspace_path", f"/workspaces/{task_id}"
        )
        self.auto_create_pr = repo_settings.get("auto_create_pr", True)
        self.require_review = repo_settings.get("require_review", True)

        # Git configuration
        self.git_user_name = f"FuzeAgent-{agent_id[:8]}"
        self.git_user_email = f"agent-{agent_id}@fuzeagent.ai"

        # Encrypted token handling. Never generate an ephemeral key here: it cannot
        # decrypt values written by another process and previously encouraged fallback.
        self.fernet: Optional[Fernet] = None
        encryption_key = os.environ.get("FUZE_ENCRYPTION_KEY")
        if encryption_key:
            try:
                self.fernet = Fernet(encryption_key.encode())
            except Exception as exc:
                raise ValueError("FUZE_ENCRYPTION_KEY is invalid") from exc

        # Decrypt GitHub token. Legacy plaintext repository_settings values are
        # rejected instead of being silently accepted as credentials.
        encrypted_token = repo_settings.get("github_token")
        app_credentials_configured = bool(
            os.environ.get("FUZE_AGENT_APP_ID")
            or os.environ.get("FUZE_AGENT_APP_PRIVATE_KEY")
        )
        if app_credentials_configured:
            # The App token minted at setup takes precedence over any older stored token.
            self.github_token = None
        elif encrypted_token:
            if not self.fernet:
                raise ValueError(
                    "FUZE_ENCRYPTION_KEY is required for repository GitHub credentials"
                )
            self.github_token = self._decrypt_token(encrypted_token)
        else:
            self.github_token = os.environ.get("GITHUB_TOKEN")

        # Current branch tracking
        self.current_branch: Optional[str] = None
        self.feature_branch: Optional[str] = None

    async def setup_workspace(self) -> str:
        """
        Set up Git workspace for the task.
        Returns the feature branch name.
        """
        logger.info(f"Setting up Git workspace for task {self.task_id}")

        try:
            await self._ensure_github_app_token()

            # Create workspace directory
            workspace = Path(self.workspace_path)
            workspace.mkdir(parents=True, exist_ok=True)

            # Clone repository if it doesn't exist
            git_dir = workspace / ".git"
            if not git_dir.exists():
                await self._clone_repository()
            else:
                # Update existing repository
                await self._update_repository()

            # Configure Git
            await self._configure_git()

            # Create feature branch
            branch_name = await self._create_feature_branch()
            self.feature_branch = branch_name

            logger.info(f"✅ Git workspace ready on branch: {branch_name}")
            return branch_name

        except Exception as e:
            logger.error(f"❌ Failed to setup Git workspace: {e}")
            raise

    async def commit_changes(
        self,
        message: str,
        files: Optional[List[str]] = None,
        iteration_number: Optional[int] = None,
    ) -> str:
        """
        Commit changes with descriptive message.
        Returns the commit hash.
        """
        try:
            await self._ensure_github_app_token()

            # Stage files
            if files:
                for file_path in files:
                    await self._run_git_command(["add", file_path])
            else:
                await self._run_git_command(["add", "."])

            # Check if there are changes to commit
            result = await self._run_git_command(["diff", "--staged", "--name-only"])
            if not result.stdout.strip():
                logger.info("No changes to commit")
                return ""

            # Create commit message
            full_message = self._build_commit_message(message, iteration_number)

            if not self.github_token:
                raise RuntimeError(
                    "A GitHub App installation token is required to create verified commits"
                )
            if not self.feature_branch:
                raise RuntimeError("A feature branch is required to create a signed commit")

            commit_hash = await self._create_github_signed_commit(full_message)

            # Align the local branch and index with GitHub's signed commit. Any worktree
            # edits made after staging remain unstaged and are preserved by --mixed.
            await self._run_git_command(["fetch", "origin", self.feature_branch])
            await self._run_git_command(["reset", "--mixed", commit_hash])

            logger.info(f"✅ Committed changes: {commit_hash[:8]} - {message}")
            return commit_hash

        except subprocess.CalledProcessError as e:
            if "nothing to commit" in e.stderr:
                logger.info("No changes to commit")
                return ""
            else:
                logger.error(f"❌ Failed to commit changes: {e.stderr}")
                raise

    async def _create_github_signed_commit(self, message: str) -> str:
        """Create and verify a GitHub-signed commit as the installed GitHub App."""
        if not self.github_token:
            raise RuntimeError("GitHub App token is required for signed commits")
        if not self.feature_branch:
            raise RuntimeError("Feature branch is required for signed commits")

        repo = self._github_repository_name()
        viewer = await self._github_graphql("query { viewer { login } }", {})
        login = (viewer.get("viewer") or {}).get("login")
        expected_login = os.environ.get(
            "FUZE_GITHUB_APP_BOT_LOGIN", "fuze-agent[bot]"
        )
        if login != expected_login:
            raise RuntimeError(
                "GitHub credential is not the configured App bot; refusing unsigned or user-authored commit"
            )

        additions, deletions = await self._staged_file_changes()
        if not additions and not deletions:
            raise RuntimeError("No staged file changes found for signed commit")

        head = await self._run_git_command(["rev-parse", "HEAD"])
        local_head = head.stdout.strip()
        owner, repository_name = repo.split("/", 1)
        branch_state = await self._github_graphql(
            """
            query BranchState($owner: String!, $name: String!, $branch: String!, $base: String!) {
              repository(owner: $owner, name: $name) {
                id
                featureRef: ref(qualifiedName: $branch) { target { oid } }
                baseRef: ref(qualifiedName: $base) { target { oid } }
              }
            }
            """,
            {
                "owner": owner,
                "name": repository_name,
                "branch": f"refs/heads/{self.feature_branch}",
                "base": f"refs/heads/{self.default_branch}",
            },
        )
        remote_repo = branch_state.get("repository") or {}
        if not remote_repo.get("id"):
            raise RuntimeError("GitHub repository was not found for signed commit")
        remote_branch = remote_repo.get("featureRef")
        if remote_branch is None:
            base_ref = remote_repo.get("baseRef")
            base_oid = (base_ref or {}).get("target", {}).get("oid")
            if not base_oid or local_head != base_oid:
                raise RuntimeError(
                    "Local branch does not match the remote default branch; refusing to seed feature branch"
                )
            await self._github_graphql(
                """
                mutation CreateSignedCommitBranch($repositoryId: ID!, $name: String!, $oid: GitObjectID!) {
                  createRef(input: { repositoryId: $repositoryId, name: $name, oid: $oid }) {
                    ref { name }
                  }
                }
                """,
                {
                    "repositoryId": remote_repo["id"],
                    "name": f"refs/heads/{self.feature_branch}",
                    "oid": base_oid,
                },
            )
            expected_head_oid = base_oid
        else:
            expected_head_oid = (remote_branch.get("target") or {}).get("oid")
            if not expected_head_oid or local_head != expected_head_oid:
                raise RuntimeError(
                    "Local feature branch is not at the remote head; refusing to overwrite or rebase it"
                )

        mutation = """
        mutation CreateSignedCommit(
          $repo: String!, $branch: String!, $expectedHeadOid: GitObjectID!,
          $message: CommitMessage!, $fileChanges: FileChanges!
        ) {
          createCommitOnBranch(input: {
            branch: { repositoryNameWithOwner: $repo, branchName: $branch }
            expectedHeadOid: $expectedHeadOid
            message: $message
            fileChanges: $fileChanges
          }) {
            commit { oid signature { isValid wasSignedByGitHub } }
          }
        }
        """
        lines = message.splitlines()
        result = await self._github_graphql(
            mutation,
            {
                "repo": repo,
                "branch": self.feature_branch,
                "expectedHeadOid": expected_head_oid,
                "message": {
                    "headline": lines[0] if lines else "FuzeAgent update",
                    "body": "\n".join(lines[1:]),
                },
                "fileChanges": {"additions": additions, "deletions": deletions},
            },
        )
        commit = (result.get("createCommitOnBranch") or {}).get("commit") or {}
        signature = commit.get("signature") or {}
        oid = commit.get("oid")
        if (
            not oid
            or signature.get("isValid") is not True
            or signature.get("wasSignedByGitHub") is not True
        ):
            raise RuntimeError("GitHub did not return a verified GitHub-signed commit")
        return oid

    async def _ensure_github_app_token(self) -> None:
        """Mint a short-lived repository-scoped token when App credentials are configured."""
        app_id = os.environ.get("FUZE_AGENT_APP_ID")
        private_key = os.environ.get("FUZE_AGENT_APP_PRIVATE_KEY")
        if not app_id and not private_key:
            return
        if not app_id or not private_key:
            raise RuntimeError(
                "Both FUZE_AGENT_APP_ID and FUZE_AGENT_APP_PRIVATE_KEY are required"
            )

        repo = self._github_repository_name()
        now = int(time.time())
        try:
            app_jwt = jwt.encode(
                {"iat": now - 30, "exp": now + 540, "iss": app_id},
                private_key,
                algorithm="RS256",
            )
        except Exception as exc:
            raise RuntimeError(
                "Unable to create GitHub App authentication assertion"
            ) from None

        installation = await self._github_rest(
            "GET", f"/repos/{repo}/installation", app_jwt
        )
        installation_id = installation.get("id")
        if not installation_id:
            raise RuntimeError("GitHub App is not installed for the target repository")
        installation_token = await self._github_rest(
            "POST",
            f"/app/installations/{installation_id}/access_tokens",
            app_jwt,
            {
                "repositories": [repo.split("/", 1)[1]],
                "permissions": {
                    "contents": "write",
                    "pull_requests": "write",
                    "workflows": "write",
                },
            },
        )
        token = installation_token.get("token")
        if not token:
            raise RuntimeError("GitHub did not return an installation token")
        self.github_token = token

    async def _github_rest(
        self,
        method: str,
        path: str,
        token: str,
        payload: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Call GitHub REST API without logging credentials or response bodies."""
        request = Request(
            f"https://api.github.com{path}",
            data=json.dumps(payload).encode() if payload is not None else None,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            method=method,
        )

        def send_request() -> Dict[str, Any]:
            with urlopen(request, timeout=30) as response:
                return json.loads(response.read())

        try:
            return await asyncio.to_thread(send_request)
        except HTTPError as exc:
            raise RuntimeError(
                f"GitHub REST request failed with HTTP {exc.code}"
            ) from None
        except URLError as exc:
            raise RuntimeError("GitHub REST request failed") from None

    def _github_repository_name(self) -> str:
        """Return owner/repository for a supported GitHub HTTPS remote."""
        parsed = urlsplit(self.repo_url or "")
        if parsed.hostname != "github.com" or parsed.username or parsed.password:
            raise RuntimeError("Signed commits require a credential-free github.com HTTPS remote")
        parts = parsed.path.strip("/").removesuffix(".git").split("/")
        if len(parts) != 2 or not all(parts):
            raise RuntimeError("repository_url must identify github.com/owner/repository")
        return "/".join(parts)

    async def _github_graphql(
        self, query: str, variables: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Call GitHub GraphQL without logging credentials or response bodies."""
        if not self.github_token:
            raise RuntimeError("GitHub App token is required for GraphQL requests")
        try:
            request = Request(
                "https://api.github.com/graphql",
                data=json.dumps({"query": query, "variables": variables}).encode(),
                headers={
                    "Authorization": f"Bearer {self.github_token}",
                    "Accept": "application/vnd.github+json",
                    "Content-Type": "application/json",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
                method="POST",
            )

            def send_request() -> Dict[str, Any]:
                with urlopen(request, timeout=30) as response:
                    return json.loads(response.read())

            payload = await asyncio.to_thread(send_request)
            if payload.get("errors"):
                raise RuntimeError("GitHub GraphQL request was rejected")
            data = payload.get("data")
            if not isinstance(data, dict):
                raise RuntimeError("GitHub GraphQL returned no data")
            return data
        except HTTPError as exc:
            raise RuntimeError(
                f"GitHub GraphQL request failed with HTTP {exc.code}"
            ) from None
        except URLError as exc:
            raise RuntimeError("GitHub GraphQL request failed") from None

    async def _staged_file_changes(
        self,
    ) -> Tuple[List[Dict[str, str]], List[Dict[str, str]]]:
        """Read staged files as GraphQL additions/deletions, preserving binary bytes."""
        changed = await self._run_git_bytes(
            ["diff", "--cached", "--name-only", "--no-renames", "-z"]
        )
        additions: List[Dict[str, str]] = []
        deletions: List[Dict[str, str]] = []
        for raw_path in changed.split(b"\0"):
            if not raw_path:
                continue
            try:
                path = raw_path.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise RuntimeError("GitHub GraphQL commits require UTF-8 file paths") from exc
            index_entries = await self._run_git_bytes(
                ["ls-files", "--stage", "-z", "--", f":(literal){path}"]
            )
            entries = [entry for entry in index_entries.split(b"\0") if entry]
            if not entries:
                deletions.append({"path": path})
                continue
            if len(entries) != 1:
                raise RuntimeError(f"Cannot commit unmerged path: {path}")
            metadata, indexed_path = entries[0].split(b"\t", 1)
            mode, blob_oid, stage = metadata.decode("ascii").split()
            if stage != "0":
                raise RuntimeError(f"Cannot commit unmerged path: {path}")
            if mode != "100644":
                raise RuntimeError(
                    f"GitHub signed-commit API cannot preserve staged mode {mode} for {path}"
                )
            blob = await self._run_git_bytes(["cat-file", "blob", blob_oid])
            additions.append(
                {
                    "path": indexed_path.decode("utf-8"),
                    "contents": base64.b64encode(blob).decode("ascii"),
                }
            )
        return additions, deletions

    async def _run_git_bytes(self, args: List[str]) -> bytes:
        """Run a Git command and return raw stdout for binary-safe index reads."""
        env = {
            key: value
            for key, value in os.environ.items()
            if key != "FUZE_AGENT_APP_PRIVATE_KEY"
        }
        env["GIT_TERMINAL_PROMPT"] = "0"
        if self.github_token:
            env["GITHUB_TOKEN"] = self.github_token
        process = await asyncio.create_subprocess_exec(
            "git",
            *args,
            cwd=self.workspace_path,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=env,
        )
        stdout, stderr = await process.communicate()
        if process.returncode != 0:
            detail = stderr.decode("utf-8", errors="replace")
            if self.github_token:
                detail = detail.replace(self.github_token, "[REDACTED]")
            raise subprocess.CalledProcessError(
                process.returncode, ["git", *args], stdout, detail
            )
        return stdout

    async def push_branch(self) -> bool:
        """Verify the signed local branch already matches its GitHub ref."""
        await self._ensure_github_app_token()
        if not self.feature_branch:
            raise ValueError("No feature branch to push")

        try:
            local = await self._run_git_command(["rev-parse", "HEAD"])
            remote = await self._run_git_command(
                ["ls-remote", "--heads", "origin", f"refs/heads/{self.feature_branch}"]
            )
            remote_lines = remote.stdout.strip().splitlines()
            remote_oid = remote_lines[0].split(None, 1)[0] if remote_lines else ""
            if remote_oid != local.stdout.strip():
                logger.error(
                    "Refusing to push local commit; feature branch must first be updated by the GitHub signed-commit API"
                )
                return False
            return True

        except subprocess.CalledProcessError as e:
            logger.error(f"❌ Failed to push branch: {e.stderr}")
            return False

    async def create_pull_request(
        self, title: str, description: str, target_branch: Optional[str] = None
    ) -> Optional[PullRequest]:
        """Create a pull request using GitHub CLI"""
        if not self.feature_branch:
            raise ValueError("No feature branch for pull request")

        target_branch = target_branch or self.default_branch

        try:
            # Push branch first
            if not await self.push_branch():
                raise RuntimeError("Feature branch is not synchronized to its signed remote head")

            # Create PR using GitHub CLI
            pr_title = f"🤖 {title}"
            pr_body = self._build_pr_description(description)

            result = await self._run_command(
                [
                    "gh",
                    "pr",
                    "create",
                    "--title",
                    pr_title,
                    "--body",
                    pr_body,
                    "--base",
                    target_branch,
                    "--head",
                    self.feature_branch,
                ]
            )

            # Parse PR URL from output
            pr_url = result.stdout.strip()

            # Get PR details
            pr_info = await self._get_pr_info(pr_url)

            logger.info(f"✅ Created pull request: {pr_url}")
            return pr_info

        except subprocess.CalledProcessError as e:
            logger.error(f"❌ Failed to create pull request: {e.stderr}")
            return None

    async def get_commit_history(self, limit: int = 10) -> List[GitCommit]:
        """Get commit history for the current branch"""
        try:
            # Get commit information
            result = await self._run_git_command(
                [
                    "log",
                    f"--max-count={limit}",
                    "--pretty=format:%H|%s|%an|%ai",
                    self.feature_branch or "HEAD",
                ]
            )

            commits = []
            for line in result.stdout.strip().split("\n"):
                if not line:
                    continue

                parts = line.split("|", 3)
                if len(parts) >= 4:
                    commit_hash, message, author, timestamp = parts

                    # Get files changed in this commit
                    files_result = await self._run_git_command(
                        [
                            "diff-tree",
                            "--no-commit-id",
                            "--name-only",
                            "-r",
                            commit_hash,
                        ]
                    )
                    files_changed = [
                        f.strip() for f in files_result.stdout.split("\n") if f.strip()
                    ]

                    commits.append(
                        GitCommit(
                            hash=commit_hash,
                            message=message,
                            author=author,
                            timestamp=datetime.fromisoformat(
                                timestamp.replace(" ", "T")
                            ),
                            files_changed=files_changed,
                        )
                    )

            return commits

        except subprocess.CalledProcessError as e:
            logger.error(f"❌ Failed to get commit history: {e.stderr}")
            return []

    async def get_branch_status(self) -> Dict[str, Any]:
        """Get current branch status and information"""
        try:
            # Get current branch
            result = await self._run_git_command(["branch", "--show-current"])
            current_branch = result.stdout.strip()

            # Get branch list
            result = await self._run_git_command(["branch", "-v"])
            branches = []
            for line in result.stdout.split("\n"):
                if line.strip():
                    parts = line.strip().split()
                    if len(parts) >= 3:
                        is_current = line.startswith("*")
                        branch_name = parts[1] if is_current else parts[0]
                        commit_hash = parts[2] if is_current else parts[1]

                        branches.append(
                            GitBranch(
                                name=branch_name,
                                is_current=is_current,
                                commit_hash=commit_hash,
                            )
                        )

            # Check for uncommitted changes
            result = await self._run_git_command(["status", "--porcelain"])
            has_changes = bool(result.stdout.strip())

            # Get remote status
            try:
                await self._run_git_command(["fetch", "origin", "--dry-run"])
                result = await self._run_git_command(["status", "-uno"])
                remote_status = "up-to-date"
                if "ahead" in result.stdout:
                    remote_status = "ahead"
                elif "behind" in result.stdout:
                    remote_status = "behind"
                elif "diverged" in result.stdout:
                    remote_status = "diverged"
            except:
                remote_status = "unknown"

            return {
                "current_branch": current_branch,
                "feature_branch": self.feature_branch,
                "branches": branches,
                "has_uncommitted_changes": has_changes,
                "remote_status": remote_status,
                "workspace_path": self.workspace_path,
            }

        except subprocess.CalledProcessError as e:
            logger.error(f"❌ Failed to get branch status: {e.stderr}")
            return {}

    async def cleanup_workspace(self):
        """Clean up the workspace and remove feature branch"""
        try:
            # Switch to default branch
            await self._run_git_command(["checkout", self.default_branch])

            # Delete feature branch locally
            if self.feature_branch:
                await self._run_git_command(["branch", "-D", self.feature_branch])

                # Delete remote branch (optional)
                try:
                    await self._run_git_command(
                        ["push", "origin", "--delete", self.feature_branch]
                    )
                except subprocess.CalledProcessError:
                    # Remote branch might not exist or already deleted
                    pass

            logger.info(f"✅ Cleaned up Git workspace")

        except subprocess.CalledProcessError as e:
            logger.error(f"❌ Failed to cleanup workspace: {e.stderr}")

    # Private methods

    async def _clone_repository(self):
        """Clone the repository to workspace"""
        await self._run_command(["git", "clone", self.repo_url, self.workspace_path])

    async def _update_repository(self):
        """Update existing repository"""
        await self._run_git_command(["fetch", "origin"])
        await self._run_git_command(["checkout", self.default_branch])
        await self._run_git_command(["pull", "origin", self.default_branch])

    async def _configure_git(self):
        """Configure Git user settings"""
        await self._run_git_command(["config", "user.name", self.git_user_name])
        await self._run_git_command(["config", "user.email", self.git_user_email])

        # Credentials are supplied transiently with GIT_ASKPASS in _run_command;
        # never persist them in repository or global Git configuration.

    async def _create_feature_branch(self) -> str:
        """Create and checkout feature branch"""
        branch_name = f"feature/agent-{self.agent_id[:8]}-task-{self.task_id[:8]}"

        try:
            # Check if branch already exists
            result = await self._run_git_command(["branch", "--list", branch_name])
            if result.stdout.strip():
                # Branch exists, checkout and update
                await self._run_git_command(["checkout", branch_name])
                await self._run_git_command(["rebase", self.default_branch])
            else:
                # Create new branch
                await self._run_git_command(["checkout", "-b", branch_name])

        except subprocess.CalledProcessError:
            # If rebase fails, create a new branch with timestamp
            timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            branch_name = (
                f"feature/agent-{self.agent_id[:8]}-task-{self.task_id[:8]}-{timestamp}"
            )
            await self._run_git_command(["checkout", "-b", branch_name])

        return branch_name

    def _build_commit_message(
        self, message: str, iteration: Optional[int] = None
    ) -> str:
        """Build a descriptive commit message"""
        prefix = "🤖"
        if iteration:
            prefix += f" Iteration {iteration}:"

        full_message = f"""{prefix} {message}

Agent: {self.agent_id[:8]}
Task: {self.task_id[:8]}
Timestamp: {datetime.now().isoformat()}

Generated by FuzeAgent autonomous development system.
"""
        return full_message

    def _build_pr_description(self, description: str) -> str:
        """Build pull request description"""
        return f"""{description}

## 🤖 Autonomous Development Details

- **Agent ID**: `{self.agent_id}`
- **Task ID**: `{self.task_id}`  
- **Branch**: `{self.feature_branch}`
- **Generated**: {datetime.now().strftime("%Y-%m-%d %H:%M:%S UTC")}

## 🔍 Review Checklist

- [ ] Code follows project conventions
- [ ] Tests are included and passing
- [ ] Documentation is updated
- [ ] No sensitive information exposed
- [ ] Performance impact considered

---
*This pull request was generated automatically by FuzeAgent.*
"""

    async def _get_pr_info(self, pr_url: str) -> PullRequest:
        """Get pull request information"""
        try:
            # Extract PR number from URL
            pr_number = int(pr_url.split("/")[-1])

            # Get PR details using GitHub CLI
            result = await self._run_command(
                [
                    "gh",
                    "pr",
                    "view",
                    str(pr_number),
                    "--json",
                    "title,url,headRefName,state,createdAt",
                ]
            )

            pr_data = json.loads(result.stdout)

            return PullRequest(
                number=pr_number,
                title=pr_data["title"],
                url=pr_data["url"],
                branch=pr_data["headRefName"],
                status=pr_data["state"],
                created_at=datetime.fromisoformat(
                    pr_data["createdAt"].replace("Z", "+00:00")
                ),
            )

        except Exception as e:
            logger.error(f"Failed to get PR info: {e}")
            # Return basic info
            return PullRequest(
                number=0,
                title="Unknown",
                url=pr_url,
                branch=self.feature_branch or "unknown",
                status="unknown",
                created_at=datetime.now(),
            )

    async def _run_git_command(self, args: List[str]) -> subprocess.CompletedProcess:
        """Run git command in workspace directory"""
        return await self._run_command(["git"] + args, cwd=self.workspace_path)

    async def _run_command(
        self, args: List[str], cwd: Optional[str] = None
    ) -> subprocess.CompletedProcess:
        """Run shell command asynchronously"""
        env = {
            key: value
            for key, value in os.environ.items()
            if key != "FUZE_AGENT_APP_PRIVATE_KEY"
        }
        env.update({
            "GITHUB_TOKEN": self.github_token or "",
            "GIT_TERMINAL_PROMPT": "0",
        })
        askpass_path: Optional[str] = None
        if self.github_token:
            # Git invokes askpass once for username and once for password. The
            # script contains no secret; the short-lived child environment does.
            try:
                with tempfile.NamedTemporaryFile(
                    mode="w", prefix="fuze-git-askpass-", delete=False
                ) as askpass:
                    askpass.write(
                        "#!/bin/sh\n"
                        "case \"$1\" in *github.com*) ;; *) exit 1 ;; esac\n"
                        "case \"$1\" in\n"
                        "  *sername*) printf '%s\\n' 'x-access-token' ;;\n"
                        "  *) printf '%s\\n' \"$FUZE_GIT_PASSWORD\" ;;\n"
                        "esac\n"
                    )
                    askpass_path = askpass.name
            except Exception:
                if askpass_path:
                    try:
                        os.unlink(askpass_path)
                    except FileNotFoundError:
                        pass
                raise
            os.chmod(askpass_path, 0o700)
            env["GIT_ASKPASS"] = askpass_path
            env["FUZE_GIT_PASSWORD"] = self.github_token

        try:
            process = await asyncio.create_subprocess_exec(
                *args,
                cwd=cwd or self.workspace_path,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
            stdout, stderr = await process.communicate()
        finally:
            if askpass_path:
                try:
                    os.unlink(askpass_path)
                except FileNotFoundError:
                    pass

        token = self.github_token or ""
        stdout_text = stdout.decode("utf-8", errors="replace")
        stderr_text = stderr.decode("utf-8", errors="replace")
        if token:
            stdout_text = stdout_text.replace(token, "[REDACTED]")
            stderr_text = stderr_text.replace(token, "[REDACTED]")

        result = subprocess.CompletedProcess(
            args=args,
            returncode=process.returncode,
            stdout=stdout_text,
            stderr=stderr_text,
        )

        if result.returncode != 0:
            raise subprocess.CalledProcessError(
                result.returncode, args, result.stdout, result.stderr
            )

        return result

    def _encrypt_token(self, token: str) -> str:
        """Encrypt a token for secure storage"""
        if not self.fernet:
            raise ValueError("FUZE_ENCRYPTION_KEY is required to encrypt credentials")
        return base64.b64encode(self.fernet.encrypt(token.encode())).decode()

    def _decrypt_token(self, encrypted_token: str) -> str:
        """Decrypt a stored token"""
        try:
            if not self.fernet:
                raise ValueError("FUZE_ENCRYPTION_KEY is required to decrypt credentials")
            encrypted_bytes = base64.b64decode(encrypted_token.encode())
            return self.fernet.decrypt(encrypted_bytes).decode()
        except Exception as exc:
            raise ValueError("Stored GitHub credential is not valid encrypted data") from exc
