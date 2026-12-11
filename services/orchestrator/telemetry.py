"""
OpenTelemetry tracing for the orchestrator (fleet observability rollout).

Exports OTLP/HTTP spans to FuzeInfra's collector (never to Tempo directly). The collector
fans traces out to Tempo. Configuration is the standard OTel environment:

- ``OTEL_EXPORTER_OTLP_ENDPOINT``  e.g. ``http://fuzeinfra-otel-collector.fuzeinfra.svc.cluster.local:4318``.
  Unset means tracing stays off (local dev / tests).
- ``OTEL_SERVICE_NAME``  defaults to ``fuzeagent-orchestrator``.
- ``OTEL_SDK_DISABLED=true``  is the kill switch.

Instrumented: inbound FastAPI requests (continuing the browser's ``traceparent``) and outbound
httpx calls (FuzeFront security, Anthropic). Health probes are excluded. Setup never raises:
a missing package or a bad endpoint logs a warning and the app runs untraced.
"""

import logging
import os
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_SERVICE_NAME = "fuzeagent-orchestrator"
_EXCLUDED_URLS = "health,healthz,ready,readiness,live,liveness,metrics"


def tracing_enabled() -> bool:
    if (os.getenv("OTEL_SDK_DISABLED") or "").strip().lower() == "true":
        return False
    return bool((os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT") or "").strip())


def setup_tracing(app: Any) -> bool:
    """Install the tracer provider and instrument ``app``. Returns whether tracing is on."""
    if not tracing_enabled():
        logger.info("OpenTelemetry tracing off (OTEL_EXPORTER_OTLP_ENDPOINT unset)")
        return False
    try:
        from opentelemetry import trace
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import (
            OTLPSpanExporter,
        )
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
        from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        service = (os.getenv("OTEL_SERVICE_NAME") or "").strip() or DEFAULT_SERVICE_NAME
        resource = Resource.create(
            {
                "service.name": service,
                "service.namespace": "fuzeagent",
                "deployment.environment": os.getenv("ENVIRONMENT", "development"),
            }
        )
        provider = TracerProvider(resource=resource)
        # The exporter reads OTEL_EXPORTER_OTLP_ENDPOINT itself and appends /v1/traces.
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(provider)

        FastAPIInstrumentor.instrument_app(
            app, tracer_provider=provider, excluded_urls=_EXCLUDED_URLS
        )
        HTTPXClientInstrumentor().instrument(tracer_provider=provider)
        logger.info("OpenTelemetry tracing on (service.name=%s)", service)
        return True
    except Exception as exc:  # never break startup over telemetry
        logger.warning("OpenTelemetry setup failed; running untraced: %s", exc)
        return False
