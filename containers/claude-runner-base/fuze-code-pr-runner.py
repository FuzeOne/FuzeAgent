#!/usr/bin/env python3
"""
FuzeAgent Autonomous Claude SDK Coding & Pull Request Runner.

Runs either:
1. Directly inside an ephemeral Kubernetes `claude-runner-*` sandbox pod
   (reading configuration & credentials from environment variables), OR
2. Imported and invoked programmatically by `coding_pipeline_router.py`
   for `orchestrator-worker` execution mode.

Pipeline stages:
  1. Zero-leakage Git clone via ephemeral GIT_ASKPASS helper (never puts
     GITHUB_TOKEN into remote URLs, `.git/config`, or stdout/callback logs).
  2. Autonomous coding via Claude SDK:
     - Engine A (primary when `claude` CLI is on PATH): `@anthropic-ai/claude-code`
       supporting BOTH `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY`.
     - Engine B (fallback / `orchestrator-worker` mode): `anthropic.Anthropic`
       agentic tool-use loop with workspace-jailed file & command tools.
  3. Optional test command verification & non-empty diff check.
  4. Commit, push feature branch via `GIT_ASKPASS`, open real GitHub Pull
     Request via GitHub REST API, and emit final `pr_opened` callback.
"""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

try:
    import httpx
except ImportError:  # pragma: no cover - fallback to stdlib urllib
    httpx = None  # type: ignore[assignment]

try:
    import anthropic
except ImportError:  # pragma: no cover - optional when only CLI is used
    anthropic = None  # type: ignore[assignment]

REPO_REGEX = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
BRANCH_REGEX = re.compile(r"^[A-Za-z0-9._/-]+$")

DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-20250514"
MAX_CLI_TURNS = 25
MAX_SDK_TURNS = 20
CLAUDE_CLI_TIMEOUT_SECONDS = 900
TEST_COMMAND_TIMEOUT_SECONDS = 180
TOOL_COMMAND_TIMEOUT_SECONDS = 120
MAX_READ_CHARS = 40000
MAX_SEARCH_MATCHES = 80
MAX_LIST_ENTRIES = 250


@dataclass
class CodingRunConfig:
    """Configuration for a single autonomous coding + PR run."""

    target_repo: str
    pr_title: str
    task_prompt: str
    feature_branch: str
    base_branch: str = "main"
    claude_model: str = DEFAULT_CLAUDE_MODEL
    test_command: Optional[str] = None
    run_id: str = ""
    agent_id: str = "python-dev"
    github_token: str = ""
    claude_code_oauth_token: str = ""
    anthropic_api_key: str = ""
    callback_url: str = ""
    callback_token: str = ""

    @classmethod
    def from_env(cls) -> "CodingRunConfig":
        """Construct configuration from process environment variables."""
        return cls(
            target_repo=os.environ.get("TARGET_REPO", "").strip(),
            base_branch=os.environ.get("BASE_BRANCH", "main").strip() or "main",
            feature_branch=os.environ.get("FEATURE_BRANCH", "").strip(),
            pr_title=os.environ.get("PR_TITLE", "").strip(),
            task_prompt=os.environ.get("TASK_PROMPT", "").strip(),
            claude_model=(
                os.environ.get("CLAUDE_MODEL", DEFAULT_CLAUDE_MODEL).strip()
                or DEFAULT_CLAUDE_MODEL
            ),
            test_command=(os.environ.get("TEST_COMMAND", "").strip() or None),
            run_id=os.environ.get("RUN_ID", "").strip(),
            agent_id=os.environ.get("AGENT_ID", "python-dev").strip() or "python-dev",
            github_token=os.environ.get("GITHUB_TOKEN", "").strip(),
            claude_code_oauth_token=os.environ.get(
                "CLAUDE_CODE_OAUTH_TOKEN", ""
            ).strip(),
            anthropic_api_key=os.environ.get("ANTHROPIC_API_KEY", "").strip(),
            callback_url=os.environ.get("CALLBACK_URL", "").strip(),
            callback_token=os.environ.get("CALLBACK_TOKEN", "").strip(),
        )


@dataclass
class CodingRunResult:
    """Outcome of a single autonomous coding + PR run."""

    status: str
    branch: str = ""
    commit_sha: Optional[str] = None
    pr_url: Optional[str] = None
    pr_number: Optional[int] = None
    files_changed: List[str] = field(default_factory=list)
    diff_stat: str = ""
    error: Optional[str] = None
    engine: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "branch": self.branch,
            "commit_sha": self.commit_sha,
            "pr_url": self.pr_url,
            "pr_number": self.pr_number,
            "files_changed": self.files_changed,
            "diff_stat": self.diff_stat,
            "error": self.error,
            "engine": self.engine,
        }


# ---------------------------------------------------------------------------
# Security & Path Validation Helpers
# ---------------------------------------------------------------------------


def validate_repo(repo: str) -> str:
    """Validate owner/name repository slug to prevent URL or shell injection."""
    cleaned = (repo or "").strip()
    if not REPO_REGEX.match(cleaned) or ".." in cleaned:
        raise ValueError(
            f"Invalid TARGET_REPO '{repo}': must match owner/repo with alphanumeric, '.', '_', or '-'."
        )
    return cleaned


def validate_branch_name(branch: str, label: str = "branch") -> str:
    """Validate a Git branch name against safe ref rules."""
    cleaned = (branch or "").strip()
    if (
        not cleaned
        or not BRANCH_REGEX.match(cleaned)
        or ".." in cleaned
        or cleaned.startswith("-")
        or cleaned.startswith("/")
        or cleaned.endswith("/")
        or cleaned.endswith(".lock")
    ):
        raise ValueError(f"Invalid {label} '{branch}': unsafe Git branch reference.")
    return cleaned


def redact_secrets(text: str, secret_values: Sequence[str]) -> str:
    """Scrub any configured secret values from log or error strings."""
    if not text:
        return ""
    scrubbed = str(text)
    for secret in secret_values:
        if secret and len(secret) >= 6:
            scrubbed = scrubbed.replace(secret, "[REDACTED]")
    return scrubbed


def resolve_workspace_path(
    workspace_root: Path,
    rel_path: str,
    *,
    allow_git_dir: bool = False,
) -> Path:
    """Resolve a relative path strictly inside `workspace_root`.

    Raises PermissionError on path traversal attempts (`../`, absolute paths
    outside the workspace, NUL bytes, or `.git` internal mutations).
    """
    if rel_path is None or "\x00" in rel_path:
        raise PermissionError("Invalid file path.")

    root = Path(workspace_root).resolve()
    raw = rel_path.strip()
    if not raw or raw == ".":
        return root

    candidate_input = Path(raw)
    if candidate_input.is_absolute():
        resolved = candidate_input.resolve()
    else:
        resolved = (root / candidate_input).resolve()

    try:
        relative = resolved.relative_to(root)
    except ValueError as exc:
        raise PermissionError(
            f"Path '{rel_path}' escapes workspace root '{root}'."
        ) from exc

    if not allow_git_dir and relative.parts and relative.parts[0] == ".git":
        raise PermissionError("Direct access to '.git' directory is not permitted.")

    return resolved


# ---------------------------------------------------------------------------
# Progress Reporter
# ---------------------------------------------------------------------------


class ProgressReporter:
    """Emits redacted progress updates to stdout, HTTP callback, and Python hook."""

    def __init__(
        self,
        config: CodingRunConfig,
        on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        self.config = config
        self.on_progress = on_progress
        self._secrets = [
            config.github_token,
            config.claude_code_oauth_token,
            config.anthropic_api_key,
            config.callback_token,
        ]

    def sanitize(self, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return redact_secrets(value, self._secrets)

    def emit(
        self,
        *,
        status: Optional[str] = None,
        step: Optional[str] = None,
        log_line: Optional[str] = None,
        branch: Optional[str] = None,
        commit_sha: Optional[str] = None,
        pr_url: Optional[str] = None,
        pr_number: Optional[int] = None,
        files_changed: Optional[List[str]] = None,
        diff_stat: Optional[str] = None,
        error: Optional[str] = None,
    ) -> None:
        safe_log = self.sanitize(log_line)
        safe_error = self.sanitize(error)
        safe_diff = self.sanitize(diff_stat)

        if safe_log:
            print(f"[fuze-code-pr] {safe_log}", flush=True)
        if safe_error:
            print(f"[fuze-code-pr] ERROR: {safe_error}", file=sys.stderr, flush=True)

        payload: Dict[str, Any] = {}
        if status is not None:
            payload["status"] = status
        if step is not None:
            payload["step"] = step
        if safe_log is not None:
            payload["log_line"] = safe_log
        if branch is not None:
            payload["branch"] = branch
        if commit_sha is not None:
            payload["commit_sha"] = commit_sha
        if pr_url is not None:
            payload["pr_url"] = pr_url
        if pr_number is not None:
            payload["pr_number"] = pr_number
        if files_changed is not None:
            payload["files_changed"] = files_changed
        if safe_diff is not None:
            payload["diff_stat"] = safe_diff
        if safe_error is not None:
            payload["error"] = safe_error

        if self.on_progress is not None:
            try:
                self.on_progress(dict(payload))
            except Exception as exc:  # pragma: no cover - defensive
                print(
                    f"[fuze-code-pr] Local progress callback error: {exc}",
                    file=sys.stderr,
                    flush=True,
                )

        if self.config.callback_url and self.config.callback_token:
            self._post_http_callback(payload)

    def _post_http_callback(self, payload: Dict[str, Any]) -> None:
        headers = {
            "Content-Type": "application/json",
            "X-Fuze-Callback-Token": self.config.callback_token,
            "User-Agent": "FuzeAgent-Code-PR-Runner/1.0",
        }
        retry_delays = (0.5, 1.5)
        max_attempts = len(retry_delays) + 1
        last_exc: Optional[Exception] = None

        for attempt in range(max_attempts):
            try:
                if httpx is not None:
                    with httpx.Client(timeout=15.0) as client:
                        resp = client.post(
                            self.config.callback_url,
                            json=payload,
                            headers=headers,
                        )
                    if resp.status_code >= 500:
                        raise OSError(f"HTTP {resp.status_code}")
                    return
                else:
                    req = urllib.request.Request(
                        self.config.callback_url,
                        data=json.dumps(payload).encode("utf-8"),
                        headers=headers,
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=15.0) as resp:
                        status = getattr(resp, "status", 200) or 200
                        if status >= 500:
                            raise OSError(f"HTTP {status}")
                    return
            except urllib.error.HTTPError as exc:
                last_exc = exc
                if exc.code < 500 or attempt >= len(retry_delays):
                    break
                time.sleep(retry_delays[attempt])
            except (urllib.error.URLError, OSError) as exc:
                last_exc = exc
                if attempt >= len(retry_delays):
                    break
                time.sleep(retry_delays[attempt])
            except Exception as exc:
                last_exc = exc
                if (
                    httpx is not None
                    and isinstance(exc, httpx.HTTPError)
                    and attempt < len(retry_delays)
                ):
                    time.sleep(retry_delays[attempt])
                    continue
                break

        if last_exc is not None:
            safe_exc = self.sanitize(str(last_exc))
            print(
                f"[fuze-code-pr] Callback delivery warning: {safe_exc}",
                file=sys.stderr,
                flush=True,
            )


# ---------------------------------------------------------------------------
# Zero-Leakage Git Helpers
# ---------------------------------------------------------------------------


def _create_git_askpass(askpass_dir: Path) -> Path:
    """Create an ephemeral GIT_ASKPASS helper that reads token from env.

    The GitHub token is NEVER written into the repository, `.git/config`,
    remote URLs, or command-line arguments.
    """
    askpass_dir.mkdir(parents=True, exist_ok=True)
    if platform.system().lower().startswith("win"):
        script_path = askpass_dir / "git-askpass.cmd"
        script_body = (
            "@echo off\n"
            'echo %~1 | findstr /i "Username" >nul\n'
            "if %errorlevel%==0 (\n"
            "  echo x-access-token\n"
            ") else (\n"
            "  echo %FUZE_GIT_TOKEN%\n"
            ")\n"
        )
        script_path.write_text(script_body, encoding="utf-8", newline="\n")
        return script_path

    script_path = askpass_dir / "git-askpass.sh"
    script_body = (
        "#!/bin/sh\n"
        'case "$1" in\n'
        '  *Username*|*username*) printf "%s\\n" "x-access-token" ;;\n'
        '  *) printf "%s\\n" "$FUZE_GIT_TOKEN" ;;\n'
        "esac\n"
    )
    script_path.write_text(script_body, encoding="utf-8", newline="\n")
    os.chmod(script_path, 0o700)
    return script_path


def _build_git_env(askpass_path: Path, github_token: str) -> Dict[str, str]:
    env = dict(os.environ)
    env["GIT_ASKPASS"] = str(askpass_path)
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "never"
    env["FUZE_GIT_TOKEN"] = github_token
    return env


def _build_scrubbed_coding_env(
    *,
    claude_oauth_token: str = "",
    anthropic_api_key: str = "",
    include_claude_creds: bool = True,
) -> Dict[str, str]:
    """Return a clean env for coding/test subprocesses without GitHub/callback tokens."""
    env = dict(os.environ)
    for sensitive in (
        "GITHUB_TOKEN",
        "FUZE_GIT_TOKEN",
        "CALLBACK_TOKEN",
        "CALLBACK_URL",
        "GIT_ASKPASS",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
    ):
        env.pop(sensitive, None)

    if include_claude_creds:
        if claude_oauth_token:
            env["CLAUDE_CODE_OAUTH_TOKEN"] = claude_oauth_token
        if anthropic_api_key:
            env["ANTHROPIC_API_KEY"] = anthropic_api_key

    env["CI"] = "1"
    env["FORCE_COLOR"] = "0"
    return env


def _run_git(
    args: List[str],
    *,
    cwd: Optional[Path] = None,
    env: Optional[Dict[str, str]] = None,
    timeout: int = 180,
    reporter: Optional[ProgressReporter] = None,
) -> str:
    """Execute a git subprocess cleanly with `shell=False`."""
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd) if cwd else None,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        shell=False,
        check=False,
    )
    if proc.returncode != 0:
        err_out = (proc.stderr or proc.stdout or "").strip()
        if reporter is not None:
            err_out = reporter.sanitize(err_out) or ""
        raise RuntimeError(
            f"git {' '.join(args[:2])} failed (exit {proc.returncode}): {err_out[:1200]}"
        )
    return (proc.stdout or "").strip()


def _run_shell_command(
    command: str,
    *,
    cwd: Path,
    env: Dict[str, str],
    timeout: int,
) -> Tuple[int, str]:
    """Run a user/agent shell command inside `cwd` without `shell=True`."""
    if platform.system().lower().startswith("win"):
        cmd = ["cmd.exe", "/c", command]
    else:
        cmd = ["/bin/sh", "-c", command]

    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        shell=False,
        check=False,
    )
    combined = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    return proc.returncode, combined


# ---------------------------------------------------------------------------
# Claude Prompt & Engine A (`claude` CLI)
# ---------------------------------------------------------------------------


def _build_full_prompt(config: CodingRunConfig) -> str:
    test_hint = (
        f"\n- After making your edits, you may verify with: `{config.test_command}`"
        if config.test_command
        else ""
    )
    return (
        "You are FuzeAgent Autonomous Engineer working inside a clean local git checkout "
        f"of `{config.target_repo}` on feature branch `{config.feature_branch}` "
        f"(branched from `{config.base_branch}`).\n\n"
        "Instructions:\n"
        "- Inspect the relevant files in the repository before making changes.\n"
        "- Implement the requested change cleanly, minimally, and accurately following "
        "existing repository conventions and formatting.\n"
        "- Do NOT commit, push, or open a Pull Request yourself; the runner handles "
        "git add/commit/push and PR creation after you finish.\n"
        "- Do NOT touch `.git` internals or leave stray temporary files behind."
        f"{test_hint}\n\n"
        f"Pull Request Title: {config.pr_title}\n\n"
        f"Task Specification:\n{config.task_prompt}\n"
    )


def _run_engine_a_claude_cli(
    claude_bin: str,
    workspace: Path,
    config: CodingRunConfig,
    reporter: ProgressReporter,
) -> None:
    """Engine A: Invoke `@anthropic-ai/claude-code` CLI (supports OAuth & API Key)."""
    full_prompt = _build_full_prompt(config)
    cmd = [
        claude_bin,
        "-p",
        full_prompt,
        "--model",
        config.claude_model,
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "--max-turns",
        str(MAX_CLI_TURNS),
    ]
    auth_kind = (
        "Claude OAuth" if config.claude_code_oauth_token else "Anthropic API key"
    )
    reporter.emit(
        status="coding",
        step="claude_cli",
        log_line=f"Launching Claude Code CLI ({config.claude_model}) via {auth_kind}...",
    )

    env = _build_scrubbed_coding_env(
        claude_oauth_token=config.claude_code_oauth_token,
        anthropic_api_key=config.anthropic_api_key,
        include_claude_creds=True,
    )

    proc = subprocess.Popen(
        cmd,
        cwd=str(workspace),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        shell=False,
    )

    collected_lines: List[str] = []
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.rstrip("\r\n")
            if line:
                collected_lines.append(line)
                reporter.emit(status="coding", step="claude_cli", log_line=line[:500])
        returncode = proc.wait(timeout=CLAUDE_CLI_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired as exc:
        proc.kill()
        proc.wait()
        raise RuntimeError(
            f"Claude Code CLI timed out after {CLAUDE_CLI_TIMEOUT_SECONDS}s."
        ) from exc

    if returncode != 0:
        tail = "\n".join(collected_lines[-10:])
        raise RuntimeError(
            f"Claude Code CLI exited with code {returncode}: {tail[:1000]}"
        )


# ---------------------------------------------------------------------------
# Engine B (Anthropic Python SDK Agentic Tool-Use Loop)
# ---------------------------------------------------------------------------

SDK_TOOLS: List[Dict[str, Any]] = [
    {
        "name": "list_files",
        "description": "List files and directories inside the repository workspace.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Relative directory path inside workspace (default '.').",
                },
                "max_depth": {
                    "type": "integer",
                    "description": "Maximum directory traversal depth (1-5, default 3).",
                },
            },
        },
    },
    {
        "name": "search_files",
        "description": "Search for a text or regex pattern across repository files.",
        "input_schema": {
            "type": "object",
            "properties": {
                "pattern": {
                    "type": "string",
                    "description": "Substring or regular expression to search for.",
                },
                "path": {
                    "type": "string",
                    "description": "Optional relative subdirectory to restrict search.",
                },
            },
            "required": ["pattern"],
        },
    },
    {
        "name": "read_file",
        "description": "Read a text file inside the workspace with optional line bounds.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Relative file path."},
                "start_line": {
                    "type": "integer",
                    "description": "1-based start line (default 1).",
                },
                "end_line": {
                    "type": "integer",
                    "description": "1-based inclusive end line (default 300).",
                },
            },
            "required": ["path"],
        },
    },
    {
        "name": "edit_file",
        "description": "Replace an exact target text block inside an existing workspace file.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Relative file path."},
                "old_string": {
                    "type": "string",
                    "description": "Exact existing text to replace.",
                },
                "new_string": {
                    "type": "string",
                    "description": "Replacement text.",
                },
            },
            "required": ["path", "old_string", "new_string"],
        },
    },
    {
        "name": "write_file",
        "description": "Create or overwrite a text file inside the workspace.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Relative file path."},
                "content": {"type": "string", "description": "Full file contents."},
            },
            "required": ["path", "content"],
        },
    },
    {
        "name": "run_command",
        "description": "Execute a shell command inside the workspace (e.g. pytest, npm test, git diff).",
        "input_schema": {
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "Shell command to run inside the workspace root.",
                }
            },
            "required": ["command"],
        },
    },
]


def _execute_workspace_tool(
    workspace: Path,
    name: str,
    tool_input: Dict[str, Any],
    reporter: ProgressReporter,
) -> str:
    """Execute one workspace-jailed tool call for Engine B."""
    try:
        if name == "list_files":
            rel = str(tool_input.get("path", ".") or ".")
            max_depth = max(1, min(int(tool_input.get("max_depth", 3) or 3), 5))
            target_dir = resolve_workspace_path(workspace, rel)
            if not target_dir.exists() or not target_dir.is_dir():
                return f"Error: directory '{rel}' does not exist."
            root_resolved = workspace.resolve()
            entries: List[str] = []
            base_depth = len(target_dir.relative_to(root_resolved).parts)
            for current_root, dirs, files in os.walk(target_dir):
                cur_path = Path(current_root)
                cur_rel = cur_path.relative_to(root_resolved)
                depth = len(cur_rel.parts) - base_depth
                dirs[:] = sorted(
                    d
                    for d in dirs
                    if d not in (".git", "node_modules", "__pycache__", ".venv", "dist")
                )
                if depth >= max_depth:
                    dirs[:] = []
                for fname in sorted(files):
                    rel_file = (
                        (cur_rel / fname).as_posix() if str(cur_rel) != "." else fname
                    )
                    entries.append(rel_file)
                    if len(entries) >= MAX_LIST_ENTRIES:
                        entries.append("... (truncated)")
                        return "\n".join(entries)
            return "\n".join(entries) if entries else "(empty directory)"

        if name == "search_files":
            pattern = str(tool_input.get("pattern", ""))
            rel = str(tool_input.get("path", ".") or ".")
            if not pattern:
                return "Error: 'pattern' is required."
            target_dir = resolve_workspace_path(workspace, rel)
            root_resolved = workspace.resolve()
            try:
                regex = re.compile(pattern)
            except re.error:
                regex = re.compile(re.escape(pattern))
            matches: List[str] = []
            for current_root, dirs, files in os.walk(target_dir):
                dirs[:] = sorted(
                    d
                    for d in dirs
                    if d not in (".git", "node_modules", "__pycache__", ".venv", "dist")
                )
                for fname in sorted(files):
                    fpath = Path(current_root) / fname
                    try:
                        if fpath.stat().st_size > 1_000_000:
                            continue
                        content = fpath.read_text(encoding="utf-8", errors="ignore")
                    except OSError:
                        continue
                    rel_posix = fpath.relative_to(root_resolved).as_posix()
                    for idx, line in enumerate(content.splitlines(), start=1):
                        if regex.search(line):
                            matches.append(f"{rel_posix}:{idx}: {line[:200]}")
                            if len(matches) >= MAX_SEARCH_MATCHES:
                                matches.append("... (truncated)")
                                return "\n".join(matches)
            return "\n".join(matches) if matches else "No matches found."

        if name == "read_file":
            rel = str(tool_input.get("path", ""))
            start_line = max(1, int(tool_input.get("start_line", 1) or 1))
            end_line = max(start_line, int(tool_input.get("end_line", 300) or 300))
            target = resolve_workspace_path(workspace, rel)
            if not target.exists() or not target.is_file():
                return f"Error: file '{rel}' does not exist."
            lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
            slice_lines = lines[start_line - 1 : end_line]
            numbered = [
                f"{idx}: {line}"
                for idx, line in enumerate(slice_lines, start=start_line)
            ]
            out = "\n".join(numbered)
            if len(out) > MAX_READ_CHARS:
                out = out[:MAX_READ_CHARS] + "\n... (truncated)"
            return out or "(empty file)"

        if name == "edit_file":
            rel = str(tool_input.get("path", ""))
            old_string = str(tool_input.get("old_string", ""))
            new_string = str(tool_input.get("new_string", ""))
            target = resolve_workspace_path(workspace, rel)
            if not target.exists() or not target.is_file():
                return f"Error: file '{rel}' does not exist."
            original = target.read_text(encoding="utf-8")
            if old_string not in original:
                return f"Error: exact target string not found in '{rel}'."
            updated = original.replace(old_string, new_string, 1)
            target.write_text(updated, encoding="utf-8", newline="\n")
            return f"Successfully edited '{rel}'."

        if name == "write_file":
            rel = str(tool_input.get("path", ""))
            content = str(tool_input.get("content", ""))
            target = resolve_workspace_path(workspace, rel)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8", newline="\n")
            return f"Successfully wrote '{rel}' ({len(content)} bytes)."

        if name == "run_command":
            command = str(tool_input.get("command", "")).strip()
            if not command:
                return "Error: 'command' is required."
            env = _build_scrubbed_coding_env(include_claude_creds=False)
            code, output = _run_shell_command(
                command,
                cwd=workspace,
                env=env,
                timeout=TOOL_COMMAND_TIMEOUT_SECONDS,
            )
            safe_out = reporter.sanitize(output) or ""
            if len(safe_out) > 12000:
                safe_out = safe_out[:12000] + "\n... (truncated)"
            return f"Exit code: {code}\n{safe_out}"

        return f"Error: unknown tool '{name}'."
    except PermissionError as exc:
        return f"Security error: {exc}"
    except subprocess.TimeoutExpired:
        return f"Error: command timed out after {TOOL_COMMAND_TIMEOUT_SECONDS}s."
    except Exception as exc:
        return f"Tool error ({type(exc).__name__}): {reporter.sanitize(str(exc))}"


def _run_engine_b_anthropic_sdk(
    workspace: Path,
    config: CodingRunConfig,
    reporter: ProgressReporter,
) -> None:
    """Engine B: Anthropic Python SDK agentic tool-use loop."""
    if anthropic is None:
        raise RuntimeError(
            "The 'anthropic' Python package is not installed and 'claude' CLI is unavailable."
        )
    if not config.anthropic_api_key:
        raise RuntimeError(
            "Engine B (Anthropic Python SDK) requires ANTHROPIC_API_KEY because the "
            "`claude` CLI is not installed in this runtime. Switch execution_target to "
            "`k8s-sandbox` to run with CLAUDE_CODE_OAUTH_TOKEN or configure an Anthropic API key."
        )

    reporter.emit(
        status="coding",
        step="claude_sdk",
        log_line=f"Launching Anthropic Python SDK agentic loop ({config.claude_model})...",
    )

    client = anthropic.Anthropic(api_key=config.anthropic_api_key)
    system_prompt = (
        "You are FuzeAgent Autonomous Engineer. You have workspace-jailed file and "
        "command tools inside a clean Git feature branch checkout. Inspect relevant "
        "files, implement the requested change cleanly, and verify your edits. Do NOT "
        "commit, push, or create a PR — the runner handles Git push and PR creation."
    )
    messages: List[Dict[str, Any]] = [
        {"role": "user", "content": _build_full_prompt(config)}
    ]

    for turn in range(1, MAX_SDK_TURNS + 1):
        reporter.emit(
            status="coding",
            step="claude_sdk",
            log_line=f"Claude SDK turn {turn}/{MAX_SDK_TURNS}...",
        )
        response = client.messages.create(
            model=config.claude_model,
            max_tokens=4096,
            system=system_prompt,
            tools=SDK_TOOLS,
            messages=messages,
        )

        assistant_blocks: List[Dict[str, Any]] = []
        tool_uses: List[Any] = []
        for block in response.content:
            block_type = getattr(block, "type", None)
            if block_type == "text":
                text_val = getattr(block, "text", "").strip()
                assistant_blocks.append({"type": "text", "text": text_val})
                if text_val:
                    first_line = text_val.splitlines()[0][:240]
                    reporter.emit(
                        status="coding",
                        step="claude_sdk",
                        log_line=f"Claude: {first_line}",
                    )
            elif block_type == "tool_use":
                tool_uses.append(block)
                assistant_blocks.append(
                    {
                        "type": "tool_use",
                        "id": block.id,
                        "name": block.name,
                        "input": block.input,
                    }
                )

        messages.append({"role": "assistant", "content": assistant_blocks})

        if response.stop_reason == "end_turn" or not tool_uses:
            reporter.emit(
                status="coding",
                step="claude_sdk",
                log_line=f"Claude SDK completed implementation in {turn} turn(s).",
            )
            return

        tool_results: List[Dict[str, Any]] = []
        for tool_call in tool_uses:
            tool_input = tool_call.input if isinstance(tool_call.input, dict) else {}
            target_hint = tool_input.get("path") or tool_input.get("command") or ""
            reporter.emit(
                status="coding",
                step="claude_sdk",
                log_line=f"Tool `{tool_call.name}` {str(target_hint)[:120]}".strip(),
            )
            result_text = _execute_workspace_tool(
                workspace, tool_call.name, tool_input, reporter
            )
            tool_results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": tool_call.id,
                    "content": result_text,
                }
            )
        messages.append({"role": "user", "content": tool_results})

    reporter.emit(
        status="coding",
        step="claude_sdk",
        log_line=f"Reached max {MAX_SDK_TURNS} SDK turns; proceeding to verification.",
    )


# ---------------------------------------------------------------------------
# GitHub Pull Request API
# ---------------------------------------------------------------------------


def _create_github_pr(
    config: CodingRunConfig,
    files_changed: List[str],
    diff_stat: str,
    commit_sha: str,
) -> Tuple[str, int]:
    """Create a real Pull Request on GitHub via REST API."""
    url = f"https://api.github.com/repos/{config.target_repo}/pulls"
    files_md = "\n".join(f"- `{path}`" for path in files_changed[:50])
    if len(files_changed) > 50:
        files_md += f"\n- ... and {len(files_changed) - 50} more file(s)"

    body_lines = [
        "## Autonomous Coding Summary",
        "",
        f"**Task:** {config.task_prompt}",
        "",
        f"**Agent:** `{config.agent_id}` | **Model:** `{config.claude_model}`",
    ]
    if config.run_id:
        body_lines.append(f"**Run ID:** `{config.run_id}`")
    body_lines.extend(
        [
            f"**Commit:** `{commit_sha[:12]}`",
            "",
            "### Files Changed",
            files_md or "- (none)",
            "",
            "### Diff Stat",
            "```",
            diff_stat or "(no diff stat)",
            "```",
            "",
            "---",
            "*Generated autonomously by FuzeAgent using Claude SDK.*",
        ]
    )

    payload = {
        "title": config.pr_title,
        "head": config.feature_branch,
        "base": config.base_branch,
        "body": "\n".join(body_lines),
    }
    headers = {
        "Authorization": f"Bearer {config.github_token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "FuzeAgent-Autonomous-Engineer",
        "Content-Type": "application/json",
    }

    if httpx is not None:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(url, json=payload, headers=headers)
        if resp.status_code not in (200, 201):
            raise RuntimeError(
                f"GitHub PR API returned HTTP {resp.status_code}: {resp.text[:800]}"
            )
        data = resp.json()
    else:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(
                f"GitHub PR API returned HTTP {exc.code}: {err_body[:800]}"
            ) from exc

    pr_url = str(data.get("html_url") or "")
    pr_number = int(data.get("number") or 0)
    if not pr_url:
        raise RuntimeError("GitHub PR API response missing html_url.")
    return pr_url, pr_number


# ---------------------------------------------------------------------------
# End-to-End Orchestration
# ---------------------------------------------------------------------------


def run_coding_pipeline(
    config: CodingRunConfig,
    on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
) -> CodingRunResult:
    """Execute the full autonomous coding + test + commit + push + PR pipeline."""
    reporter = ProgressReporter(config, on_progress=on_progress)

    try:
        target_repo = validate_repo(config.target_repo)
        base_branch = validate_branch_name(config.base_branch, "BASE_BRANCH")
        feature_branch = validate_branch_name(config.feature_branch, "FEATURE_BRANCH")
        if not config.pr_title:
            raise ValueError("PR_TITLE is required.")
        if not config.task_prompt:
            raise ValueError("TASK_PROMPT is required.")
        if not config.github_token:
            raise ValueError("GITHUB_TOKEN is required.")
        if not config.claude_code_oauth_token and not config.anthropic_api_key:
            raise ValueError(
                "Either CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY is required."
            )

        workspace_base_dir = (
            "/workspace"
            if os.path.isdir("/workspace") and os.access("/workspace", os.W_OK)
            else None
        )
        with tempfile.TemporaryDirectory(
            prefix="fuze-code-pr-", dir=workspace_base_dir
        ) as tmpdir:
            tmp_path = Path(tmpdir)
            askpass_path = _create_git_askpass(tmp_path / "askpass")
            workspace = tmp_path / "workspace"
            git_env = _build_git_env(askpass_path, config.github_token)

            # 1. Zero-leakage Git clone
            reporter.emit(
                status="cloning",
                step="git_clone",
                branch=feature_branch,
                log_line=f"Cloning https://github.com/{target_repo}.git (base: {base_branch})...",
            )
            clone_url = f"https://github.com/{target_repo}.git"
            _run_git(
                [
                    "clone",
                    "--depth=50",
                    "--branch",
                    base_branch,
                    clone_url,
                    str(workspace),
                ],
                env=git_env,
                timeout=240,
                reporter=reporter,
            )
            _run_git(
                ["config", "user.name", "FuzeAgent Autonomous Engineer"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            _run_git(
                ["config", "user.email", "fuzeagent@fuzeone.io"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            _run_git(
                ["config", "core.autocrlf", "false"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            _run_git(
                ["checkout", "-b", feature_branch],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            reporter.emit(
                status="coding",
                step="branch_created",
                branch=feature_branch,
                log_line=f"Checked out new feature branch `{feature_branch}`.",
            )

            # 2. Claude SDK Coding Execution
            claude_bin = shutil.which("claude")
            engine_used = "claude-cli"
            if claude_bin:
                _run_engine_a_claude_cli(claude_bin, workspace, config, reporter)
            else:
                engine_used = "anthropic-python-sdk"
                _run_engine_b_anthropic_sdk(workspace, config, reporter)

            # 3. Optional test command
            if config.test_command:
                reporter.emit(
                    status="testing",
                    step="running_tests",
                    log_line=f"Running verification command: `{config.test_command}`",
                )
                test_env = _build_scrubbed_coding_env(include_claude_creds=False)
                code, test_out = _run_shell_command(
                    config.test_command,
                    cwd=workspace,
                    env=test_env,
                    timeout=TEST_COMMAND_TIMEOUT_SECONDS,
                )
                safe_test_out = reporter.sanitize(test_out) or ""
                if safe_test_out:
                    for line in safe_test_out.splitlines()[-15:]:
                        reporter.emit(
                            status="testing",
                            step="running_tests",
                            log_line=line[:400],
                        )
                if code != 0:
                    raise RuntimeError(
                        f"Verification command failed (exit {code}): {safe_test_out[-1000:]}"
                    )
                reporter.emit(
                    status="testing",
                    step="tests_passed",
                    log_line="Verification tests passed.",
                )

            # 4. Verify non-empty diff
            porcelain = _run_git(
                ["status", "--porcelain"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            if not porcelain.strip():
                raise RuntimeError("Claude SDK finished without modifying any files")

            # Stage, inspect diff stat, commit, push
            _run_git(["add", "-A"], cwd=workspace, env=git_env, reporter=reporter)
            staged_names = _run_git(
                ["diff", "--cached", "--name-only"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            files_changed = [
                line.strip() for line in staged_names.splitlines() if line.strip()
            ]
            diff_stat = _run_git(
                ["diff", "--cached", "--stat"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )

            reporter.emit(
                status="pushing",
                step="git_commit",
                branch=feature_branch,
                files_changed=files_changed,
                diff_stat=diff_stat,
                log_line=f"Committing {len(files_changed)} changed file(s)...",
            )
            _run_git(
                ["commit", "-m", config.pr_title],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )
            commit_sha = _run_git(
                ["rev-parse", "HEAD"],
                cwd=workspace,
                env=git_env,
                reporter=reporter,
            )

            reporter.emit(
                status="pushing",
                step="git_push",
                branch=feature_branch,
                commit_sha=commit_sha,
                log_line=f"Pushing branch `{feature_branch}` ({commit_sha[:10]}) to origin...",
            )
            _run_git(
                ["push", "-u", "origin", feature_branch],
                cwd=workspace,
                env=git_env,
                timeout=240,
                reporter=reporter,
            )

            # 5. Create real GitHub PR
            reporter.emit(
                status="opening_pr",
                step="github_pr",
                branch=feature_branch,
                commit_sha=commit_sha,
                log_line=f"Opening Pull Request on {target_repo} ({feature_branch} -> {base_branch})...",
            )
            pr_url, pr_number = _create_github_pr(
                config=config,
                files_changed=files_changed,
                diff_stat=diff_stat,
                commit_sha=commit_sha,
            )

            reporter.emit(
                status="pr_opened",
                step="completed",
                branch=feature_branch,
                commit_sha=commit_sha,
                pr_url=pr_url,
                pr_number=pr_number,
                files_changed=files_changed,
                diff_stat=diff_stat,
                log_line=f"Pull Request #{pr_number} opened: {pr_url}",
            )

            return CodingRunResult(
                status="pr_opened",
                branch=feature_branch,
                commit_sha=commit_sha,
                pr_url=pr_url,
                pr_number=pr_number,
                files_changed=files_changed,
                diff_stat=diff_stat,
                engine=engine_used,
            )

    except Exception as exc:
        safe_error = reporter.sanitize(str(exc)) or "Unknown error"
        reporter.emit(
            status="failed",
            step="failed",
            branch=config.feature_branch,
            error=safe_error,
            log_line=f"Run failed: {safe_error}",
        )
        return CodingRunResult(
            status="failed",
            branch=config.feature_branch,
            error=safe_error,
        )


def main() -> int:
    config = CodingRunConfig.from_env()
    result = run_coding_pipeline(config)
    return 0 if result.status == "pr_opened" else 1


if __name__ == "__main__":
    sys.exit(main())
