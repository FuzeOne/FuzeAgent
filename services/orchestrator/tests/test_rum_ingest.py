"""Bounds and validation for unauthenticated browser RUM ingest."""

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from services.orchestrator.auth import get_current_user
from services.orchestrator.rum_ingest import MAX_BODY_BYTES, _hits, router


def _client():
    app = FastAPI(dependencies=[Depends(get_current_user)])
    app.include_router(router)
    return TestClient(app)


def test_rum_ingest_accepts_v1_beacons():
    _hits.clear()
    response = _client().post(
        "/api/v1/rum",
        json={
            "v": 1,
            "service": "fuzeagent-ui",
            "release": "test",
            "session_id": "session-1",
            "events": [{"type": "web-vital", "ts": 1, "name": "LCP", "route": "/"}],
        },
    )
    assert response.status_code == 204


def test_rum_ingest_rejects_invalid_payload():
    _hits.clear()
    assert _client().post("/api/v1/rum", json={"events": []}).status_code == 400


def test_rum_ingest_rejects_oversized_body():
    _hits.clear()
    response = _client().post(
        "/api/v1/rum",
        content=b"{" + (b" " * MAX_BODY_BYTES),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 413
