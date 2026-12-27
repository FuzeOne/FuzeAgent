"""Regression checks for the post-sync auth smoke test and release path filter."""

import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
POST_SYNC = (
    ROOT / "deploy/helm/fuzeagent/templates/post-sync-verification-job.yaml"
).read_text()
RELEASE = (ROOT / ".github/workflows/release.yml").read_text()


class ReleasePostSyncGuardrailTests(unittest.TestCase):
    def test_protected_routes_are_checked_as_expected_unauthenticated(self):
        self.assertIn("check_unauthenticated_endpoint()", POST_SYNC)
        probe = POST_SYNC.split("check_unauthenticated_endpoint() {", 1)[1].split(
            "\n              }", 1
        )[0]
        curl_line = next(line for line in probe.splitlines() if "curl " in line)
        for path in ("/api/templates", "/api/agents", "/api/brains"):
            with self.subTest(path=path):
                self.assertIn(f'check_unauthenticated_endpoint "{path}"', POST_SYNC)

        self.assertIn("-w '%{http_code}'", probe)
        self.assertIn('[ "$status_code" != "401" ]', probe)
        self.assertIn(
            "grep -Eqi '^WWW-Authenticate:[[:space:]]*Bearer'", probe
        )
        self.assertNotIn("-f", curl_line.split())
        self.assertNotIn("Authorization:", probe)

    def test_health_probes_remain_http_success_checks(self):
        for path in (
            "$UI_HOST/health",
            "$UI_HOST/apps/fuzeagent/remoteEntry.js",
            "$ORCH_HOST/health",
        ):
            with self.subTest(path=path):
                self.assertIn(f'curl -s -f -m 10 "{path}"', POST_SYNC)

    def test_release_path_filter_excludes_its_generated_values_files(self):
        push_block = RELEASE.split("  push:", 1)[1].split("\n\nconcurrency:", 1)[0]
        path_lines = [
            line.strip()
            for line in push_block.splitlines()
            if line.strip().startswith("-")
        ]
        self.assertIn("- 'deploy/helm/fuzeagent/**'", path_lines)
        self.assertIn("- 'deploy/helm/a2a-shared/**'", path_lines)
        for path in (
            "!deploy/helm/fuzeagent/values-prod.yaml",
            "!deploy/helm/a2a-shared/values-prod.yaml",
        ):
            with self.subTest(path=path):
                self.assertIn(f"- '{path}'", path_lines)

        positives = [
            i for i, line in enumerate(path_lines) if not line.startswith("- '!")
        ]
        negatives = [
            i for i, line in enumerate(path_lines) if line.startswith("- '!")
        ]
        self.assertTrue(positives)
        self.assertTrue(negatives)
        self.assertGreater(min(negatives), max(positives))


if __name__ == "__main__":
    unittest.main()
