# Step 1: Project skeleton, configuration, health checks and logging

**Goal:** a running FastAPI service with the foundations every later step depends on: settings from the environment, health checks, a request ID on every log line, one error format, and a local stack (Postgres, Qdrant, Redis) in Docker.

**Done when:** `pytest` passes (9 tests), `/v1/health/live` returns 200, and `/v1/health/ready` turns green once `docker compose up -d` is running.

## What each file does (and which tool)

| File | Tool / package | Job |
|---|---|---|
| `pyproject.toml` | pip / setuptools | Declares the project and its dependencies in one place. `pip install -e ".[dev]"` installs it in editable mode, so code changes apply without reinstalling. |
| `app/core/config.py` | **pydantic-settings** | Reads every setting from environment variables or `.env`, validates types at startup, and hides secrets with `SecretStr`. |
| `app/core/logging.py` | Python `logging` + `contextvars` | Prints one JSON object per log line, always including the current `request_id`. |
| `app/core/middleware.py` | Starlette middleware | Gives every request an ID (reusing the caller's `X-Request-ID` if safe), times it, writes one access-log line, and returns the ID in the response header. |
| `app/core/errors.py` | FastAPI exception handlers | Turns every error into `{"error": {"code", "message", "request_id"}}`; logs unexpected crashes but never leaks stack traces. |
| `app/api/health.py` | FastAPI router + `asyncio` | `/v1/health/live` (is the process up?) and `/v1/health/ready` (are Postgres, Qdrant and Redis reachable?). |
| `app/main.py` | FastAPI | `create_app()` wires settings, logging, middleware, error handlers and routes together. |
| `tests/test_health.py` | **pytest** + FastAPI `TestClient` (httpx2) | 9 tests covering both health endpoints, request IDs, the error shape and the JSON log line. |
| `docker-compose.yml` | Docker Compose | Starts Postgres 16, Qdrant and Redis locally, each with a data volume. |
| `Dockerfile` | Docker | Builds the API image: two stages, slim base, non-root user, built-in health check. |
| `.env.example` | – | Template for local settings; copy it to `.env` (which git ignores). |
| `Makefile` | make | Shortcuts: `make setup`, `make test`, `make run`, `make stack-up`. |

## Key ideas to understand

**1. Configuration comes from the environment, never from code.**
The same code runs on your Mac, in Docker and in production; only environment variables change. `pydantic-settings` validates them when the app starts, so a typo such as `POSTGRES_PORT=abc` fails immediately instead of during a customer request. `SecretStr` means `print(settings)` shows `**********` for the service key.

**2. Liveness and readiness are different questions.**
- *Liveness*: is the process alive? If not, restart it.
- *Readiness*: can it serve real work? If Postgres is down, restarting the API won't help, so liveness stays green while readiness returns **503**, and the load balancer stops sending traffic until Postgres is back.
Readiness runs the three dependency checks **in parallel** with `asyncio.gather`, so it takes about 0.5 s instead of 1.5 s.

**3. A request ID ties everything together.**
A single WhatsApp message will later pass through the webhook, the queue, the agent graph, several LLM calls and tools. The request ID (stored in a `ContextVar`, so concurrent requests never mix) appears on every log line and is returned in the `X-Request-ID` header. Later steps pass it into the agent run and the Langfuse trace.

**4. One error format.**
The dashboard handles every failure the same way, and the `request_id` in the error lets anyone find the matching logs. Unexpected exceptions are logged with their stack trace, but the caller only sees `internal_error`.

**5. The Docker image is production-minded from day one.**
Multi-stage build (dependencies installed in a builder, copied into a slim runtime), a non-root user, no secrets baked in (`.dockerignore` excludes `.env`), and a `HEALTHCHECK` that calls the liveness endpoint.

## Run it on your Mac

You need Python 3.11+ (your system Python 3.9 is too old; install one with `brew install python@3.12` or `uv`) and Docker Desktop.

```bash
cd shipmantra-ai
cp .env.example .env
make setup            # virtualenv + install
make test             # 9 passed
make stack-up         # Postgres, Qdrant, Redis in Docker
make run              # API on http://localhost:8000
```

Then try:

```bash
curl -i localhost:8000/v1/health/live      # 200, note the x-request-id header
curl -i localhost:8000/v1/health/ready     # 200 "ready" with the stack up
docker compose stop redis
curl -i localhost:8000/v1/health/ready     # 503 "degraded", redis: down
docker compose start redis
curl localhost:8000/v1/nope                # 404 in the standard error shape
```

Watch the terminal running `make run`: each request prints one JSON line with its `request_id`, path, status and duration. Open `http://localhost:8000/docs` for the interactive API docs.

## Interview angle

"I started the service with the production basics before any AI: environment-based config validated at startup, separate liveness and readiness probes, structured JSON logs with request IDs for tracing, a single error contract, and a non-root multi-stage Docker image. Everything later, the guards, the agents and the evals, sits on top of that."

## Next: Step 2

Database schema with **SQLAlchemy 2** and **Alembic** migrations: the tenant tables (`brands`, `users`, `user_brands`), `events`, `agent_runs`, `support_cases`, `approvals`, chat tables, `audit_log` and eval tables, each with `brand_id`; readiness switches from a TCP check to a real `SELECT 1`; and a script to import orders and shipments from the dashboard's SQLite files.
