#!/usr/bin/env python3
"""Record an approved design flow through the signed GitHub App PR path."""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from services.orchestrator.git_workflow_manager import GitWorkflowManager  # noqa: E402


def required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"required environment value {name} is missing")
    return value


async def main() -> int:
    repo = required("GITHUB_REPOSITORY")
    default_branch = required("DEFAULT_BRANCH")
    issue_number = required("ISSUE_NUMBER")
    feature = required("FEATURE")
    flow_id = required("FLOW")
    author = required("APPROVER")
    expected_stamp = required("FRAME_STAMP")
    if not issue_number.isdigit():
        raise SystemExit("ISSUE_NUMBER must be numeric")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", feature):
        raise SystemExit("FEATURE contains unsupported characters")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", flow_id):
        raise SystemExit("FLOW contains unsupported characters")

    branch = f"design-approval/issue-{issue_number}"
    env = os.environ.copy()
    env["GH_TOKEN"] = required("GITHUB_TOKEN")
    env["FUZE_GITHUB_APP_BOT_LOGIN"] = required("FUZE_GITHUB_APP_BOT_LOGIN")
    existing = subprocess.run(
        [
            "gh", "pr", "list", "--repo", repo, "--head", f"{repo.split('/')[0]}:{branch}",
            "--base", default_branch, "--state", "open", "--json", "number,url",
        ],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )
    open_prs = json.loads(existing.stdout)
    if open_prs:
        pr = open_prs[0]
    else:
        subprocess.run(["git", "fetch", "origin", default_branch], check=True, cwd=ROOT, env=env)
        subprocess.run(["git", "checkout", "--detach", "FETCH_HEAD"], check=True, cwd=ROOT, env=env)

        stamp_result = subprocess.run(
            ["node", "scripts/stamp-frames.mjs", "--feature", feature, "--json"],
            check=True,
            capture_output=True,
            text=True,
            cwd=ROOT,
            env=env,
        )
        stamp_json = stamp_result.stdout[stamp_result.stdout.find("{") :]
        actual_stamp = json.loads(stamp_json).get(feature)
        if actual_stamp != expected_stamp:
            raise SystemExit(
                f"frame stamp changed before PR creation (issue={expected_stamp}, current={actual_stamp or 'missing'})"
            )

        manifest_path = ROOT / "design" / "frames" / feature / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        flow = next(
            (item for item in manifest.get("build", {}).get("flows", []) if item.get("id") == flow_id),
            None,
        )
        if flow is None:
            raise SystemExit(f"flow {flow_id} is absent from the current default branch")
        if flow.get("approved") is True and manifest.get("stamp") == actual_stamp:
            raise SystemExit("flow was already approved at the current stamp; no duplicate PR created")
        flow["approved"] = True
        flow["approvedBy"] = author
        from datetime import datetime, timezone

        flow["approvedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

        manager = GitWorkflowManager(
            "design-approval",
            f"issue-{issue_number}",
            {
                "repository_url": f"https://github.com/{repo}.git",
                "default_branch": default_branch,
                "workspace_path": str(ROOT),
                "auto_create_pr": True,
                "require_review": True,
            },
        )
        manager.feature_branch = branch
        title = f"Design approval: {feature}/{flow_id}"
        description = (
            f"Records the approved flow from issue #{issue_number}.\n\n"
            f"- Feature: `{feature}`\n- Flow: `{flow_id}`\n"
            f"- Frame stamp: `{actual_stamp}`\n\n"
            f"Closes #{issue_number} after this PR merges."
        )
        await manager.commit_changes(
            f"design(approve): {feature}/{flow_id} from issue #{issue_number}",
            files=[str(manifest_path.relative_to(ROOT))],
        )
        pull_request = await manager.create_pull_request(title, description, default_branch)
        if pull_request is None:
            raise SystemExit("GitHub App signed commit succeeded, but PR creation did not return a pull request")
        pr = {"number": pull_request.number, "url": pull_request.url}

    output_path = os.environ.get("GITHUB_OUTPUT")
    if output_path:
        with open(output_path, "a", encoding="utf-8") as output:
            output.write(f"pr_number={pr['number']}\npr_url={pr['url']}\n")
    print(f"Created or reused signed design approval PR #{pr['number']}: {pr['url']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
