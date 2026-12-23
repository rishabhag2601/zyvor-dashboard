# Step 2: Database schema, migrations and data import

**Goal:** every table the AI service needs, created through versioned migrations, with tenant isolation built into the schema; plus scripts to create the brands and copy orders and shipments from the dashboard.

**Done when:** `pytest` passes (24 tests), `alembic upgrade head` creates 15 tables in Postgres, `/v1/health/ready` checks Postgres with a real query, and the import runs twice without duplicates.

## What each file does (and which tool)

| File | Tool / package | Job |
|---|---|---|
| `app/db/base.py` | **SQLAlchemy 2** | Base class with a constraint **naming convention**, UUID primary keys, UTC timestamps, `JSONType` (JSONB on Postgres), and `TenantMixin`, which adds a required, indexed `brand_id` foreign key. |
| `app/db/models.py` | SQLAlchemy ORM | The 15 tables, grouped: tenancy, business copy, knowledge, agent runtime, chat, audit and evals. |
| `app/db/session.py` | SQLAlchemy + **psycopg 3** | One engine per process with a connection pool; `get_session` (one session per request, commit or roll back); `ping_database` (`SELECT 1`). |
| `alembic.ini`, `migrations/env.py` | **Alembic** | Migration setup. The database URL comes from `.env`, never from the ini file. |
| `migrations/versions/2026..._initial_schema.py` | Alembic | The first migration: creates all 15 tables, indexes and constraints. |
| `app/api/health.py` | FastAPI + asyncio | Readiness now runs `SELECT 1` for Postgres (in a worker thread, with a time limit). |
| `scripts/seed_brands.py` | SQLAlchemy | Creates or updates Zyvor, ToWish and Shukham with their default `config`. Safe to rerun. |
| `scripts/import_sqlite_brands.py` | `sqlite3` + SQLAlchemy | Copies orders and shipments from the dashboard's Prisma SQLite file into Postgres. Read-only on the source, idempotent, one transaction, and reports every skipped row. |
| `tests/conftest.py` | pytest fixtures | Each test gets a fresh SQLite database built by the **real migrations**. |
| `tests/test_db.py` | pytest | 15 tests: migrations up and down, brand rules, duplicate webhooks, exact money, roles, seed, and import. |

## The tables

| Group | Tables | Why they exist |
|---|---|---|
| Tenancy | `brands`, `users`, `user_brands` | Who the tenants are, who can act for which brand, and with which role (owner, manager, support). |
| Business copy | `orders`, `shipments` | A read-only copy for the agents' tools (step 9). The dashboard stays the source of truth. |
| Knowledge | `documents` | One row per RAG source document; `content_hash` decides when to re-index (step 6). |
| Agent runtime | `events`, `agent_runs`, `support_cases`, `approvals` | Incoming triggers, each workflow run with its cost, the customer case, and paused risky actions. |
| Chat | `chat_sessions`, `chat_messages` | Admin chatbot history, locked to one brand and one user. |
| Audit and evals | `audit_log`, `eval_runs`, `eval_results` | Append-only record of actions; eval history for the release gate (step 8). |

## Key ideas to understand

**1. Migrations, not `create_all`.**
A migration is a versioned script that changes the schema (`upgrade`) and can undo it (`downgrade`). Alembic records which version a database is on, so every environment (your Mac, CI, production) reaches the same schema in the same order. `alembic revision --autogenerate` compares the models with the database and drafts the migration, but **you must read it**: here it generated `Text()` without importing it, which we fixed. `alembic check` then confirms the models and migrations match.

**2. Tenant isolation starts in the schema.**
`brand_id` is `NOT NULL` with a foreign key, so a row can't exist without a real brand, and it's indexed, because nearly every query filters by it. Step 3 adds the second half: code that always adds `WHERE brand_id = ...`.

**3. The database enforces the rules that matter.**
- `UNIQUE (brand_id, type, external_id)` on `events`: if Meta resends the same WhatsApp webhook, the second insert fails, so the customer never gets two replies, even if two workers race.
- `UNIQUE (brand_id, order_no)` and `(brand_id, awb)`: the import can match rows and never duplicate them.
Checks in code can be skipped by a bug; database constraints can't.

**4. Money is `Numeric(12, 2)`, never float.**
Floats can't store 0.1 exactly. Decimals keep `₹1299.10` as `1299.10`.

**5. The naming convention matters later.**
Without it, Postgres invents names for constraints, and a future migration that needs to drop one can't find it. With it, names are predictable, like `uq_events_brand_id_type_external_id`.

**6. Enums are stored as checked strings.**
`native_enum=False` stores roles and statuses as text plus a CHECK constraint, which is portable to SQLite for tests and easy to extend without Postgres `ALTER TYPE`.

**7. A safe import script.**
It opens the dashboard file read-only, matches existing rows instead of inserting duplicates, runs in one transaction (all or nothing), and never drops data silently: it reports skipped rows (an order without a number, a shipment without an AWB) and warnings (a shipment whose order wasn't imported).

**8. Tests use the real migrations.**
Each test builds a fresh SQLite database with `alembic upgrade head`, so the tests also prove the migrations work. In production, the same migration runs on Postgres; `alembic upgrade head --sql` shows the exact SQL first.

## Run it on your Mac

From `zyvor-dashboard/shipmantra-ai`, with the virtualenv active:

```bash
uv pip install -e ".[dev]"
pytest
docker compose up -d postgres qdrant redis
alembic upgrade head
python -m scripts.seed_brands
python -m scripts.import_sqlite_brands --sqlite ../prisma/zyvor.db --brand zyvor
```

Check the path to the dashboard's SQLite file in its `.env` (`DATABASE_URL`) before running the import. Then look inside Postgres:

```bash
docker compose exec postgres psql -U shipmantra -d shipmantra_ai -c "\dt"
docker compose exec postgres psql -U shipmantra -d shipmantra_ai -c "select brand_id, count(*) from orders group by 1;"
curl localhost:8000/v1/health/ready
```

Useful Alembic commands: `alembic current` (which version am I on?), `alembic history`, `alembic downgrade -1` (undo the last migration), and `alembic upgrade head --sql` (print the SQL without running it).

## Interview angle

"Tenant isolation starts in the schema: every brand table has a non-null, indexed brand foreign key, and the uniqueness rules that protect correctness, like one event per webhook ID, are database constraints, so retries are idempotent even under concurrency. Schema changes go through Alembic migrations, reviewed before commit and tested by building every test database from them."

## Next: Step 3

Auth and tenancy in code: the service key check, JWT verification, `TenantContext`, brand-scoped repositories that always filter by `brand_id`, role checks, and tests proving a Zyvor token can never read ToWish data.

---

# Step 2b: Sample data (10,000 orders per brand)

**Goal:** realistic test data at production volume, so tools, analytics questions, RAG, evals and load tests have something real to work on, without using any real customer's data.

**Done when:** `python -m scripts.generate_sample_data` creates 30,000 orders, about 27,700 shipments and 10 users in a few seconds, and `pytest` passes (32 tests).

## What changed

| File | Tool | Job |
|---|---|---|
| `app/db/models.py` | SQLAlchemy | `orders` gains `shipping_city`, `shipping_state`, `shipping_pincode` and an index on `(brand_id, shipping_pincode)`. |
| `migrations/versions/..._add_shipping_address_to_orders.py` | **Alembic** | Migration 2. The new columns can be empty, so existing rows stay valid; `downgrade` removes them. |
| `scripts/generate_sample_data.py` | Python `random` + SQLAlchemy bulk `insert()` | Builds the data and writes it in batches of 2,000 rows. |
| `tests/test_sample_data.py` | pytest | 8 tests: volume, rerun safety, determinism, fake personal data, brand consistency, COD vs prepaid returns, users and roles, and a reset that keeps real data. |

## What the data looks like

- **Brands and products:** Zyvor jewellery, ToWish ottomans and boards, Shukham crystals, each with realistic INR prices; 1 to 3 items per order, coupons on a quarter of orders.
- **Payments:** about 55% COD. COD orders are marked paid only once delivered.
- **Statuses:** recent orders are still in transit or out for delivery; older ones are mostly delivered; about 4% are cancelled; some are in NDR or lost.
- **Patterns for analytics to find:**
  - COD returns (RTO) far more than prepaid.
  - Couriers differ: DTDC and Ecom Express return about twice as much as Blue Dart.
  - Cities differ: Patna, Lucknow and Gorakhpur have the highest return rates.
- **Users for step 3:** an owner, manager and support user per brand (`owner@zyvor.example.com` and so on), plus `founder@example.com`, who owns all three brands.

## Key ideas

**1. Deterministic data.** A fixed random seed and a fixed "now" give the same names, amounts, dates and statuses on every run. Eval answers like "Which courier had the highest RTO last month?" then have a stable correct answer.

**2. Fake personal data that can't be confused with real data.** Emails use `example.com` (a domain reserved for examples), phone numbers start with `+91 5` (no Indian mobile number does), external IDs start with `sample-` and AWBs with `SMPL`.

**3. Bulk inserts.** Building rows in Python and sending thousands per `INSERT` is about 100 times faster than adding objects one by one: 30,000 orders take about 2 seconds.

**4. Safe reruns and cleanup.** Running it again replaces the sample rows instead of duplicating them, and `--reset` deletes only rows created by the script. A test proves a real imported order survives the reset.

**5. A real schema change.** Adding columns went through a reviewed migration, the same way it will in production. Columns added to a live table should be nullable (or have a default), so existing rows remain valid.

## Run it

```bash
alembic upgrade head                      # applies migration 2
python -m scripts.generate_sample_data    # 10,000 orders per brand
docker compose exec postgres psql -U shipmantra -d shipmantra_ai \
  -c "select courier, count(*), round(avg((status='rto')::int)*100,1) as rto_pct from shipments where brand_id='zyvor' group by 1 order by 3 desc;"
python -m scripts.generate_sample_data --reset   # remove the sample data
```
