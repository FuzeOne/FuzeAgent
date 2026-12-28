"""Keep React sandbox listener defaults aligned across backend and UI seeds."""

from pathlib import Path
import re


REPO_ROOT = Path(__file__).resolve().parents[3]


def test_react_dev_vite_host_defaults_are_localhost_in_backend_and_ui():
    backend_path = REPO_ROOT / "services/orchestrator/studio_store.py"
    backend_source = backend_path.read_text(encoding="utf-8")

    ui_path = REPO_ROOT / "services/ui-react/src/fuzeagent-ui/studioTypes.ts"
    ui_source = ui_path.read_text(encoding="utf-8")
    assert re.search(r'"VITE_HOST":\s*"127\.0\.0\.1"', backend_source)
    assert "VITE_HOST: '127.0.0.1'" in ui_source
