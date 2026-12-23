"""Authentication (who is calling?) and tenancy (which brand may they touch?).

Two kinds of callers:

1. A logged-in USER of the dashboard (owner, manager, support).
   The Next.js dashboard already logs people in. For each call to this service it
   signs a short-lived JWT:  {"sub": <user id>, "brand": "zyvor", "iss", "aud", "iat", "exp"}
   We verify the signature, expiry, issuer and audience with PyJWT, then look the
   user up in our own database to confirm they still belong to that brand and to
   read their CURRENT role. The token says which brand the session is in; the
   database decides whether that is allowed. Removing someone from a brand
   therefore takes effect immediately, even if their token has not expired.

2. An internal SERVICE: webhooks, the background worker, the dashboard's own server.
   It sends `X-Service-Key: <shared secret>` and `X-Brand-ID: zyvor`. The key is
   compared in constant time (hmac.compare_digest) so its value can't be guessed
   from response timing.

Either way the result is one TenantContext. Every route and every database query
gets its brand from that object, never from the URL, the request body, or an LLM.
"""
import hmac
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import Annotated

import jwt
from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import Brand, Role, User, UserBrand
from app.db.session import get_session

logger = logging.getLogger("app.auth")


class Permission(str, Enum):
    ORDERS_READ = "orders:read"
    SETTINGS_READ = "settings:read"
    SETTINGS_WRITE = "settings:write"
    EVENTS_WRITE = "events:write"       # webhooks and workers push events (step 12)
    DOCS_READ = "docs:read"             # list the brand's knowledge documents (step 6)
    DOCS_WRITE = "docs:write"           # add, update or delete them
    METRICS_READ = "metrics:read"       # business metrics: RTO, revenue, NDR (step 9)
    ORDERS_WRITE = "orders:write"       # REQUEST order changes (cancel); a human approves (step 9/12)


# Which role may do what. One table, easy to review, easy to test.
ROLE_PERMISSIONS: dict[str, frozenset[Permission]] = {
    Role.owner.value: frozenset({Permission.ORDERS_READ, Permission.SETTINGS_READ, Permission.SETTINGS_WRITE,
                                 Permission.DOCS_READ, Permission.DOCS_WRITE, Permission.METRICS_READ,
                                 Permission.ORDERS_WRITE}),
    Role.manager.value: frozenset({Permission.ORDERS_READ, Permission.SETTINGS_READ, Permission.DOCS_READ,
                                   Permission.DOCS_WRITE, Permission.METRICS_READ, Permission.ORDERS_WRITE}),
    Role.support.value: frozenset({Permission.ORDERS_READ, Permission.DOCS_READ, Permission.ORDERS_WRITE}),
    # the WhatsApp agent acts as "service": it may read orders and REQUEST changes, never approve them
    "service": frozenset({Permission.ORDERS_READ, Permission.EVENTS_WRITE, Permission.ORDERS_WRITE}),
}


@dataclass(frozen=True)
class TenantContext:
    """Who is calling and for which brand. frozen=True: nothing can change it mid-request."""
    brand_id: str
    role: str                       # "owner" | "manager" | "support" | "service"
    user_id: uuid.UUID | None       # None for service callers
    auth_type: str                  # "user" | "service"

    @property
    def actor(self) -> str:
        """How this caller is written in the audit log."""
        return f"user:{self.user_id}" if self.user_id else "service"

    def can(self, permission: Permission) -> bool:
        return permission in ROLE_PERMISSIONS.get(self.role, frozenset())


# ----------------------------------------------------------------------------- errors
def _unauthorized(message: str) -> HTTPException:
    # 401 = "we don't know who you are". The header tells clients which scheme to use.
    return HTTPException(status.HTTP_401_UNAUTHORIZED, message, headers={"WWW-Authenticate": "Bearer"})


def _forbidden(message: str) -> HTTPException:
    # 403 = "we know who you are, and you may not do this".
    return HTTPException(status.HTTP_403_FORBIDDEN, message)


# ----------------------------------------------------------------------------- tokens
def create_access_token(user_id: uuid.UUID | str, brand_id: str, *, ttl_minutes: int | None = None,
                        now: datetime | None = None) -> str:
    """Sign a token the same way the dashboard does. Used by tests and scripts/make_token.py.

    Note: the role is NOT in the token. It is read from the database on every request.
    """
    s = get_settings()
    now = now or datetime.now(timezone.utc)
    claims = {"sub": str(user_id), "brand": brand_id, "iss": s.jwt_issuer, "aud": s.jwt_audience,
              "iat": now, "exp": now + timedelta(minutes=ttl_minutes or s.jwt_ttl_minutes)}
    return jwt.encode(claims, s.jwt_secret.get_secret_value(), algorithm="HS256")


def decode_access_token(token: str) -> dict:
    """Verify signature, expiry, issuer and audience, and require the claims we use.

    algorithms=["HS256"] is a fixed list: a token that says "alg": "none", or any
    other algorithm, is rejected. Never take the algorithm from the token itself.
    """
    s = get_settings()
    try:
        return jwt.decode(token, s.jwt_secret.get_secret_value(), algorithms=["HS256"],
                          audience=s.jwt_audience, issuer=s.jwt_issuer, leeway=s.jwt_leeway_s,
                          options={"require": ["sub", "brand", "exp", "iat", "iss", "aud"]})
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Token has expired") from None
    except jwt.InvalidTokenError as exc:
        # Log the precise reason for us; tell the caller only that the token is invalid.
        logger.info("invalid token", extra={"fields": {"reason": type(exc).__name__}})
        raise _unauthorized("Invalid token") from None


# ----------------------------------------------------------------------------- the dependency
def _active_brand(db: Session, brand_id: str) -> Brand:
    brand = db.get(Brand, brand_id)
    if brand is None or not brand.active:
        raise _forbidden("Brand not available")
    return brand


def get_tenant(
    db: Annotated[Session, Depends(get_session)],
    authorization: Annotated[str | None, Header()] = None,
    x_service_key: Annotated[str | None, Header()] = None,
    x_brand_id: Annotated[str | None, Header()] = None,
) -> TenantContext:
    """FastAPI dependency: every protected route takes `tenant: Tenant`."""
    # --- internal service ---
    if x_service_key is not None:
        expected = get_settings().service_key.get_secret_value()
        if not hmac.compare_digest(x_service_key.encode(), expected.encode()):
            raise _unauthorized("Invalid service key")
        if not x_brand_id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "X-Brand-ID header is required for service calls")
        _active_brand(db, x_brand_id)
        return TenantContext(brand_id=x_brand_id, role="service", user_id=None, auth_type="service")

    # --- logged-in user ---
    if not authorization or not authorization.lower().startswith("bearer "):
        raise _unauthorized("Missing bearer token")
    claims = decode_access_token(authorization.split(" ", 1)[1].strip())
    try:
        user_id = uuid.UUID(claims["sub"])
    except ValueError:
        raise _unauthorized("Invalid token") from None
    brand_id = claims["brand"]

    _active_brand(db, brand_id)
    membership = db.scalar(select(UserBrand).join(User).where(UserBrand.user_id == user_id,
                                                              UserBrand.brand_id == brand_id))
    if membership is None:
        # Valid signature, but this user has no access to this brand (removed, or never had it).
        logger.warning("brand access denied", extra={"fields": {"user_id": str(user_id), "brand": brand_id}})
        raise _forbidden("No access to this brand")
    return TenantContext(brand_id=brand_id, role=membership.role.value, user_id=user_id, auth_type="user")


Tenant = Annotated[TenantContext, Depends(get_tenant)]


def require(permission: Permission):
    """Route guard:  tenant: TenantContext = Depends(require(Permission.SETTINGS_WRITE))."""
    def checker(tenant: Tenant) -> TenantContext:
        if not tenant.can(permission):
            raise _forbidden(f"Role '{tenant.role}' may not {permission.value}")
        return tenant
    return checker
