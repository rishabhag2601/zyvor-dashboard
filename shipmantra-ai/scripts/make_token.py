"""Mint a development token for a user, the way the dashboard will.

    python -m scripts.make_token support@zyvor.example.com zyvor
    TOKEN=$(python -m scripts.make_token owner@zyvor.example.com zyvor)
    curl -H "Authorization: Bearer $TOKEN" localhost:8000/v1/me

Refuses to run in production: there, only the dashboard issues tokens.
"""
import argparse

from sqlalchemy import select

from app.core.auth import create_access_token
from app.core.config import get_settings
from app.db.models import User
from app.db.session import get_sessionmaker

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("email")
    p.add_argument("brand")
    p.add_argument("--minutes", type=int, default=60)
    a = p.parse_args()
    if get_settings().app_env == "production":
        raise SystemExit("make_token is for development only")
    with get_sessionmaker()() as s:
        user = s.scalar(select(User).where(User.email == a.email))
        if user is None:
            raise SystemExit(f"No user {a.email}. Run: python -m scripts.generate_sample_data")
        print(create_access_token(user.id, a.brand, ttl_minutes=a.minutes))
