"""The A2A gate's echo adapter is registered but restricted to acceptance runs."""

import pytest

from providers import get_provider
from providers.echo.adapter import EchoProvider


def test_echo_provider_is_restricted_outside_acceptance_mode(monkeypatch):
    monkeypatch.delenv("A2A_ACCEPTANCE_MODE", raising=False)
    with pytest.raises(ValueError, match="restricted to A2A acceptance"):
        get_provider("echo")


def test_echo_provider_is_available_in_acceptance_mode(monkeypatch):
    monkeypatch.setenv("A2A_ACCEPTANCE_MODE", "1")
    assert isinstance(get_provider("echo"), EchoProvider)
