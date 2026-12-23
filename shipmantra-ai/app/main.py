"""Application factory.

`create_app()` builds a fresh FastAPI app. Using a factory (instead of a single
global app built at import time) lets tests create an app with different
settings, and keeps startup steps in one readable place.

Run locally:  uvicorn app.main:app --reload
"""
import logging

from fastapi import FastAPI

from app import __version__
from app.api import brand, documents, guard, health, llm, search, support
from app.core.config import get_settings
from app.core.errors import register_error_handlers
from app.core.logging import setup_logging
from app.core.middleware import RequestContextMiddleware


def create_app() -> FastAPI:
    settings = get_settings()
    settings.assert_safe_for_production()
    setup_logging(settings.log_level)

    app = FastAPI(
        title="ShipMantra AI service",
        version=__version__,
        # Interactive docs only outside production.
        docs_url="/docs" if settings.app_env != "production" else None,
        redoc_url=None,
    )
    app.add_middleware(RequestContextMiddleware)
    register_error_handlers(app)
    app.include_router(health.router)
    app.include_router(brand.router)
    app.include_router(llm.router)
    app.include_router(guard.router)
    app.include_router(documents.router)
    app.include_router(search.router)
    app.include_router(support.router)
    if settings.app_env == "local":
        # browser playground for the support bot; never mounted outside local development
        from app.api import dev
        app.include_router(dev.router)

    logging.getLogger("app").info(
        "startup", extra={"fields": {"env": settings.app_env, "version": __version__}}
    )
    return app


app = create_app()
