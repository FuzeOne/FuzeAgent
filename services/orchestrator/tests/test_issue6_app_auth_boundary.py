"""Exercise the production FastAPI app's app-wide authentication boundary."""

import importlib
import os

import pytest
from fastapi.testclient import TestClient

# Configure fail-closed JWT verification before resolving the dependency imported
# by the production app. The auth module may have been loaded by conftest already.
os.environ["JWT_SECRET"] = (  # nosec B105 -- JWT signing fixture, not a real secret
    "test-secret-for-issue-6-authz"
)
os.environ["JWT_ALGORITHM"] = "HS256"
os.environ.pop("AUTH_DISABLED", None)
os.environ.pop("JWT_AUDIENCE", None)
os.environ.pop("JWT_ISSUER", None)

import auth as auth_module

importlib.reload(auth_module)

from services.orchestrator.main import app  # noqa: E402


@pytest.fixture
def client():
    # Not using a context manager avoids running the database-dependent lifespan.
    return TestClient(app)


def test_production_routes_require_bearer_token(client):
    response = client.get("/agents")
    assert response.status_code == 401


def test_health_remains_public(client):
    response = client.get("/health")
    assert response.status_code == 200
