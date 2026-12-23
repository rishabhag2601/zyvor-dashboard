"""Step 1 tests: health endpoints, request IDs and the error shape.

Run:  pytest
TestClient calls the app in-process (no server needed) using httpx.
"""
import json
import logging

import pytest
from fastapi.testclient import TestClient

from app.api import health
from app.main import create_app


@pytest.fixture
def client():
    return TestClient(create_app())


def test_live_is_always_ok(client):
    r = client.get("/v1/health/live")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_ready_reports_each_dependency(client, monkeypatch):
    async def all_up():
        return {"postgres": "up", "qdrant": "up", "redis": "up"}
    monkeypatch.setattr(health, "check_dependencies", all_up)
    r = client.get("/v1/health/ready")
    assert r.status_code == 200
    assert r.json() == {"status": "ready", "components": {"postgres": "up", "qdrant": "up", "redis": "up"}}


def test_ready_is_503_when_a_dependency_is_down(client, monkeypatch):
    async def redis_down():
        return {"postgres": "up", "qdrant": "up", "redis": "down"}
    monkeypatch.setattr(health, "check_dependencies", redis_down)
    r = client.get("/v1/health/ready")
    assert r.status_code == 503
    assert r.json()["status"] == "degraded"


def test_request_id_is_generated_and_returned(client):
    r = client.get("/v1/health/live")
    assert len(r.headers["X-Request-ID"]) == 32          # uuid4 hex


def test_caller_request_id_is_reused(client):
    r = client.get("/v1/health/live", headers={"X-Request-ID": "dash-abc-123"})
    assert r.headers["X-Request-ID"] == "dash-abc-123"


def test_unsafe_request_id_is_replaced(client):
    r = client.get("/v1/health/live", headers={"X-Request-ID": "bad id\n<script>"})
    assert r.headers["X-Request-ID"] != "bad id\n<script>"


def test_unknown_route_uses_error_shape(client):
    r = client.get("/v1/nope", headers={"X-Request-ID": "trace-1"})
    assert r.status_code == 404
    assert r.json() == {"error": {"code": "not_found", "message": "Not Found", "request_id": "trace-1"}}


def test_access_log_is_json_with_request_id(client, capsys):
    client.get("/v1/health/live", headers={"X-Request-ID": "log-check-1"})
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
    access = [l for l in lines if l["msg"] == "request"]
    assert access and access[-1]["request_id"] == "log-check-1"
    assert access[-1]["status"] == 200 and access[-1]["path"] == "/v1/health/live"


def test_real_tcp_check_reports_down_for_closed_port():
    import asyncio
    assert asyncio.run(health.tcp_check("127.0.0.1", 1, 0.2)) is False
