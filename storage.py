#
# Zyvor voice agent — small local call/recording log.
#
# Deliberately just sqlite (Python stdlib, no new dependency) rather than a
# real DB — this service has no persistence story yet at all (Phase 3 is
# where dashboard/zyvor.db integration happens). This is the "small log/DB
# keyed by order_id + call" the recording feature needs to exist somewhere
# reviewable NOW, not a permanent architecture decision. GET /calls exposes
# it as JSON in the meantime.
#
# Keyed by Plivo's call_uuid, not order_id alone, because an order can be
# called more than once (retries) and each real call gets its own recording.

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "calls.db")


@contextmanager
def _conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db():
    with _conn() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS calls (
                call_uuid TEXT PRIMARY KEY,
                order_id TEXT,
                customer_name TEXT,
                customer_phone TEXT,
                item_category TEXT,
                started_at TEXT,
                recording_id TEXT,
                recording_url TEXT,
                recording_duration_ms INTEGER,
                recording_callback_raw TEXT,
                updated_at TEXT
            )
            """
        )


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def save_call_started(call_uuid: str, order: dict) -> None:
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO calls (call_uuid, order_id, customer_name, customer_phone, item_category, started_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(call_uuid) DO UPDATE SET
                order_id=excluded.order_id,
                customer_name=excluded.customer_name,
                customer_phone=excluded.customer_phone,
                item_category=excluded.item_category,
                updated_at=excluded.updated_at
            """,
            (
                call_uuid,
                order.get("order_id"),
                order.get("customer_name"),
                order.get("customer_phone"),
                order.get("item_category"),
                _now(),
                _now(),
            ),
        )


def save_recording_started(call_uuid: str, recording_id: str | None, url: str | None) -> None:
    """From the Record API's own synchronous response — a first, possibly-not-yet-final URL, in case the completion callback never arrives."""
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO calls (call_uuid, recording_id, recording_url, started_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(call_uuid) DO UPDATE SET
                recording_id=COALESCE(excluded.recording_id, calls.recording_id),
                recording_url=COALESCE(excluded.recording_url, calls.recording_url),
                updated_at=excluded.updated_at
            """,
            (call_uuid, recording_id, url, _now(), _now()),
        )


def save_recording_result(call_uuid: str | None, recording_id: str | None, url: str | None, duration_ms: int | None, raw: dict) -> None:
    """From Plivo's callback_url POST once the recording file is actually ready."""
    with _conn() as conn:
        if call_uuid:
            conn.execute(
                """
                INSERT INTO calls (call_uuid, recording_id, recording_url, recording_duration_ms, recording_callback_raw, started_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(call_uuid) DO UPDATE SET
                    recording_id=COALESCE(excluded.recording_id, calls.recording_id),
                    recording_url=COALESCE(excluded.recording_url, calls.recording_url),
                    recording_duration_ms=COALESCE(excluded.recording_duration_ms, calls.recording_duration_ms),
                    recording_callback_raw=excluded.recording_callback_raw,
                    updated_at=excluded.updated_at
                """,
                (call_uuid, recording_id, url, duration_ms, json.dumps(raw), _now(), _now()),
            )
        else:
            # No CallUUID in the callback (uncertain from Plivo's docs whether
            # it's always sent) — still keep the raw payload so nothing is
            # silently lost; matchable by recording_id later if needed.
            conn.execute(
                "INSERT INTO calls (call_uuid, recording_id, recording_url, recording_duration_ms, recording_callback_raw, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (f"unknown-{recording_id or _now()}", recording_id, url, duration_ms, json.dumps(raw), _now(), _now()),
            )


def get_call(call_uuid: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute("SELECT * FROM calls WHERE call_uuid = ?", (call_uuid,)).fetchone()
        return dict(row) if row else None


def list_calls(limit: int = 50) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM calls ORDER BY updated_at DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]
