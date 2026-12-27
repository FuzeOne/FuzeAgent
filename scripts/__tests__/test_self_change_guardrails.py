import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from self_change_guardrails import design_approval_violations  # noqa: E402


class DesignApprovalGuardrailTests(unittest.TestCase):
    def setUp(self):
        self.workflow = (ROOT / ".github/workflows/design-approval.yml").read_text()
        self.helper = (ROOT / "scripts/design_approval_pr.py").read_text()
        self.manager = (ROOT / "services/orchestrator/git_workflow_manager.py").read_text()

    def test_current_approval_path_uses_verified_app_commit_and_pr(self):
        self.assertEqual(design_approval_violations(self.workflow, self.helper, self.manager), [])

    def test_direct_deploy_key_push_is_rejected(self):
        workflow = self.workflow + "\n# DESIGN_APPROVAL_DEPLOY_KEY\ngit push origin HEAD:main\n"
        violations = design_approval_violations(workflow, self.helper, self.manager)
        self.assertTrue(any("deploy-key credential" in item for item in violations))
        self.assertTrue(any("direct branch push" in item for item in violations))

    def test_unverified_or_non_github_signed_commit_path_is_rejected(self):
        manager = self.manager.replace('signature.get("isValid") is not True', "True")
        manager = manager.replace('signature.get("wasSignedByGitHub") is not True', "True")
        violations = design_approval_violations(self.workflow, self.helper, manager)
        self.assertTrue(any("invalid GitHub commit signature" in item for item in violations))
        self.assertTrue(any("signing authority" in item for item in violations))

    def test_workflows_write_is_required_in_both_app_token_paths(self):
        workflow = self.workflow.replace("permission-workflows: write", "")
        manager = self.manager.replace('"workflows": "write",', "")
        violations = design_approval_violations(workflow, self.helper, manager)
        self.assertTrue(any("workflows write grant" in item for item in violations))
        self.assertTrue(any("must request workflows:write" in item for item in violations))


if __name__ == "__main__":
    unittest.main()
