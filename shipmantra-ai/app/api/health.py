"""Health endpoints.

Two different questions, two endpoints (the same split Kubernetes uses):

- /v1/health/live  -> "Is the process running?"  Always 200 if the app can answer.
                      Used to decide whether to RESTART the container.
- /v1/health/ready -> "Can it do useful work right now?"  Checks Postgres, Qdrant
                      and Redis. Returns 503 if any is unreachable.
                      Used to decide whether to SEND TRAFFIC to this instance.

Keeping them separate matters: if Postgres is down, restarting the API would not
help, so liveness must stay green while readiness goes red.

Postgres is checked with a real `SELECT 1` through SQLAlchemy (step 2), because
an open port does not prove the database accepts our credentials and queries.
Qdrant and Redis are still checked with a TCP connection until their clients
arrive (steps 6 and 12).
"""
import asyncio

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app import __version__
from app.core.config import get_settings
from app.db.session import ping_database

router = APIRouter(prefix="/v1/health", tags=["health"])


async def tcp_check(host: str, port: int, timeout: float) -> bool:
    """True if a TCP connection to host:port opens within the timeout."""
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout)
        writer.close()
        await writer.wait_closed()
        return True
    except (OSError, asyncio.TimeoutError):
        return False


async def db_check(timeout: float) -> bool:
    """SELECT 1 runs in a worker thread (it is a blocking call) with a time limit."""
    try:
        return await asyncio.wait_for(asyncio.to_thread(ping_database), timeout * 4)
    except asyncio.TimeoutError:
        return False


async def check_dependencies() -> dict[str, str]:
    s = get_settings()
    t = s.dependency_timeout_s
    # Run the three checks at the same time, so the probe is as slow as the slowest one.
    pg, qd, rd = await asyncio.gather(
        db_check(t),
        tcp_check(s.qdrant_host, s.qdrant_port, t),
        tcp_check(s.redis_host, s.redis_port, t),
    )
    return {"postgres": "up" if pg else "down", "qdrant": "up" if qd else "down", "redis": "up" if rd else "down"}


@router.get("/live")
async def live() -> dict:
    return {"status": "ok", "service": get_settings().app_name, "version": __version__}


@router.get("/ready")
async def ready() -> JSONResponse:
    components = await check_dependencies()
    all_up = all(v == "up" for v in components.values())
    return JSONResponse(
        status_code=200 if all_up else 503,
        content={"status": "ready" if all_up else "degraded", "components": components},
    )
