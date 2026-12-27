#!/usr/bin/env python3
"""Enforce signed-PR handling for design approvals."""

from __future__ import annotations

import re
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def design_approval_violations(workflow: str, helper: str, manager: str) -> list[str]:
    """Return design approval workflow violations without touching GitHub state."""
    violations: list[str] = []
    forbidden = {
        "deploy-key credential": r"DESIGN_APPROVAL_DEPLOY_KEY",
        "SSH push setup": r"ssh-keyscan|GIT_SSH_COMMAND",
        "direct branch push": r"(?m)^\s*git\s+push\b",
        "ruleset bypass dependency": r"DeployKey\s+bypass|bypass_actor",
    }
    for label, pattern in forbidden.items():
        if re.search(pattern, workflow, re.IGNORECASE):
            violations.append(f"design-approval.yml contains forbidden {label}")

    required_workflow = {
        "App token action": "actions/create-github-app-token@",
        "contents write grant": "permission-contents: write",
        "pull requests write grant": "permission-pull-requests: write",
        "workflows write grant": "permission-workflows: write",
        "PR helper invocation": "python scripts/design_approval_pr.py",
    }
    for label, marker in required_workflow.items():
        if marker not in workflow:
            violations.append(f"design-approval.yml is missing {label}")

    required_helper = {
        "App-backed commit helper": "manager.commit_changes(",
        "reviewable PR creation": "manager.create_pull_request(",
        "close issue only after merge": "Closes #{issue_number} after this PR merges.",
    }
    for label, marker in required_helper.items():
        if marker not in helper:
            violations.append(f"design_approval_pr.py is missing {label}")

    if "createCommitOnBranch" not in manager:
        violations.append("git_workflow_manager.py must create approval commits through createCommitOnBranch")
    if 'signature.get("isValid") is not True' not in manager:
        violations.append("git_workflow_manager.py must reject an invalid GitHub commit signature")
    if 'signature.get("wasSignedByGitHub") is not True' not in manager:
        violations.append("git_workflow_manager.py must require GitHub to be the signing authority")
    if '"workflows": "write"' not in manager:
        violations.append("git_workflow_manager.py must request workflows:write for workflow-file commits")
    return violations


def main() -> int:
    workflow = (ROOT / ".github/workflows/design-approval.yml").read_text(encoding="utf-8")
    helper = (ROOT / "scripts/design_approval_pr.py").read_text(encoding="utf-8")
    manager = (ROOT / "services/orchestrator/git_workflow_manager.py").read_text(encoding="utf-8")
    violations = design_approval_violations(workflow, helper, manager)
    if violations:
        for violation in violations:
            print(f"::error title=self-change-guardrails::{violation}")
        return 1
    print("self-change-guardrails: PASS (design approvals use verified App-signed PRs)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
