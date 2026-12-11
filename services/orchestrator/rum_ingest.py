"""Bounded same-origin browser RUM ingest for FuzeFront telemetry."""

from __future__ import annotations

import time
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from fuzefront_telemetry import get_logger, redact, with_trace_context
from pydantic import BaseModel, Field, ValidationError

router = APIRouter()
MAX_BODY_BYTES = 64 * 1024
MAX_EVENTS = 50
MAX_REQUESTS_PER_MINUTE = 60
_hits: dict[str, tuple[float, int]] = {}


class RumEvent(BaseModel):
    type: Literal["web-vital", "navigation", "resource", "error", "log"]
    ts: int
    name: str = Field(max_length=128)
    route: str = Field(max_length=2048)
    message: Optional[str] = Field(default=None, max_length=500)
    value: Optional[float] = None
    attrs: Dict[str, Any] = Field(default_factory=dict)
    trace_id: Optional[str] = Field(default=None, max_length=64)
    span_id: Optional[str] = Field(default=None, max_length=32)


class RumPayload(BaseModel):
    v: Literal[1]
    service: str = Field(max_length=128)
    release: str = Field(max_length=128)
    session_id: str = Field(max_length=128)
    events: List[RumEvent] = Field(max_length=MAX_EVENTS)


def _allow_request(ip: str, now: float) -> bool:
    start, count = _hits.get(ip, (now, 0))
    if now - start >= 60:
        _hits[ip] = (now, 1)
        return True
    if count >= MAX_REQUESTS_PER_MINUTE:
        return False
    _hits[ip] = (start, count + 1)
    if len(_hits) > 5000:
        _hits.clear()
    return True


@router.post("/api/v1/rum", status_code=204, include_in_schema=False)
async def ingest_rum(request: Request) -> Response:
    """Accept pre-login RUM beacons; cap size/rate and redact before logging."""
    ip = request.client.host if request.client else "unknown"
    if not _allow_request(ip, time.monotonic()):
        raise HTTPException(status_code=429, detail="RUM rate limit exceeded")

    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY_BYTES:
            raise HTTPException(status_code=413, detail="RUM payload too large")

    try:
        payload = RumPayload.model_validate_json(body)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail="Invalid RUM payload") from exc

    logger = with_trace_context(get_logger(), request.scope)
    for event in payload.events:
        logger.info(
            {
                "source": "rum",
                "rum_service": payload.service,
                "release": payload.release,
                "session_id": payload.session_id,
                "event": redact(event.model_dump(exclude_none=True)),
            },
            "rum",
        )
    return Response(status_code=204)
