"""telemetry.setup_tracing: off without an endpoint, instruments the app with one, never raises."""

from fastapi import FastAPI

import telemetry


def test_off_without_endpoint(monkeypatch):
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    assert telemetry.setup_tracing(FastAPI()) is False


def test_kill_switch(monkeypatch):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.test:4318")
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    assert telemetry.tracing_enabled() is False


def test_on_with_endpoint(monkeypatch):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.test:4318")
    monkeypatch.delenv("OTEL_SDK_DISABLED", raising=False)
    app = FastAPI()
    assert telemetry.setup_tracing(app) is True
    assert any(m.cls.__name__ == "TelemetryASGIMiddleware" for m in app.user_middleware)
