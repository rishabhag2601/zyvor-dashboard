"""Shared test setup.

Every test that needs a database gets a brand-new SQLite file, migrated with the
REAL Alembic migrations (not Base.metadata.create_all). That way the tests also
prove the migrations work.
"""
import pytest
from alembic import command
from alembic.config import Config

from app.core.config import get_settings
from app.db.session import get_engine, get_sessionmaker


def _clear_caches():
    get_settings.cache_clear()
    get_engine.cache_clear()
    get_sessionmaker.cache_clear()


@pytest.fixture
def db_url(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'test.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    _clear_caches()
    yield url
    get_engine().dispose()
    _clear_caches()


@pytest.fixture
def migrated_db(db_url):
    command.upgrade(Config("alembic.ini"), "head")
    return db_url


@pytest.fixture
def session(migrated_db):
    s = get_sessionmaker()()
    yield s
    s.rollback()
    s.close()
