"""Database engine and sessions.

- ENGINE: one per process; owns a pool of connections to Postgres.
  pool_pre_ping=True tests each pooled connection before use, so a connection
  killed by a Postgres restart is replaced instead of failing a request.
- SESSION: a unit of work. One per request (or per job): open, do work, commit
  or roll back, close. `get_session` is a FastAPI dependency that does this.

We use SQLAlchemy's synchronous API with the psycopg 3 driver. FastAPI runs
plain `def` endpoints in a thread pool, so blocking database calls do not block
the event loop. It is simpler to learn than the async API and fast enough here.
"""
from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings


@lru_cache
def get_engine() -> Engine:
    url = get_settings().database_url
    if url.startswith("sqlite"):
        engine = create_engine(url, connect_args={"check_same_thread": False})

        @event.listens_for(engine, "connect")
        def _sqlite_fk_on(dbapi_conn, _):  # SQLite ignores foreign keys unless asked
            dbapi_conn.execute("PRAGMA foreign_keys=ON")
        return engine
    return create_engine(url, pool_size=5, max_overflow=10, pool_pre_ping=True, pool_recycle=1800)


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    # expire_on_commit=False: objects stay readable after commit (handy in APIs).
    return sessionmaker(bind=get_engine(), autoflush=False, expire_on_commit=False)


def get_session() -> Iterator[Session]:
    """FastAPI dependency: one session per request, always closed."""
    session = get_sessionmaker()()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def ping_database() -> bool:
    """Real readiness check: can we run a query? (replaces the TCP check)."""
    try:
        with get_engine().connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False
