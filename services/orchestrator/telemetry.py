"""Shared FuzeFront telemetry bootstrap for the orchestrator ASGI app."""

import logging
import os
from typing import Any

from fuzefront_telemetry import TelemetryASGIMiddleware, init_telemetry

logger = logging.getLogger(__name__)


def tracing_enabled() -> bool:
    return (os.getenv("OTEL_SDK_DISABLED") or "").strip().lower() != "true" and bool(
        (os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT") or "").strip()
    )


def setup_tracing(app: Any) -> bool:
    """Install shared request telemetry and enable OTLP when configured."""
    enabled = tracing_enabled()
    if enabled:
        try:
            init_telemetry(
                os.getenv("OTEL_SERVICE_NAME") or "fuzeagent-orchestrator",
                service_version=os.getenv("APP_VERSION"),
                resource_attributes={
                    "service.namespace": "fuzeagent",
                    "deployment.environment": os.getenv("ENVIRONMENT", "development"),
                },
            )
            # Keep outbound FuzeFront Security/HTTP calls in the incoming trace.
            from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor

            HTTPXClientInstrumentor().instrument()
        except Exception as exc:  # telemetry failures must never take down the API
            logger.warning("Shared telemetry bootstrap failed: %s", exc)
            enabled = False
    app.add_middleware(TelemetryASGIMiddleware)
    return enabled
