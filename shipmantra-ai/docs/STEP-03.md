# Step 3: Authentication and tenancy

**Goal:** every request proves who is calling, and can only ever touch that caller's brand.

**Done when:** `pytest` shows 62 passed, and a Zyvor token gets a 404 for a ToWish order.

## The big picture

```
Dashboard (Next.js) ── logs the user in ── signs a 15-min JWT {sub: user id, brand: "zyvor"}
        │
        ▼  Authorization: Bearer <jwt>                Webhook / worker ── X-Service-Key + X-Brand-ID
        │                                                     │
        └──────────────► get_tenant()  (app/core/auth.py) ◄───┘
                           1. verify JWT (PyJWT): signature, exp, iss, aud, required claims
                           2. brand exists and is active?            (database)
                           3. user still a member of that brand?     (database)  → role
                           ▼
                     TenantContext(brand_id, role, user_id, auth_type)   frozen, read-only
                           ▼
              require(Permission.X)   role → permissions table      → 403 if not allowed
                           ▼
              OrderRepository(db, tenant)   every query adds WHERE brand_id = tenant.brand_id
```

## Files

| File | Tool | Job |
|---|---|---|
| `app/core/auth.py` | **PyJWT**, `hmac`, FastAPI `Depends`/`Header` | Verifies tokens and the service key, builds `TenantContext`, holds the role → permission table and the `require()` guard. |
| `app/db/repositories.py` | SQLAlchemy | `OrderRepository` and `BrandSettingsRepository`: every query is filtered by the tenant's brand. Settings changes write an `audit_log` row. |
| `app/api/brand.py` | FastAPI + Pydantic | `GET /v1/me`, `GET /v1/orders`, `GET /v1/orders/{order_no}`, `GET/PATCH /v1/brand/settings`. Response models decide exactly which fields leave the API. |
| `app/core/config.py` | pydantic-settings | `JWT_SECRET`, issuer, audience, 15-minute lifetime, 30 s clock leeway; refuses to start in production with default secrets. |
| `app/core/errors.py` | Starlette | Now keeps headers, so 401s carry `WWW-Authenticate: Bearer`. |
| `scripts/make_token.py` | PyJWT | Mints a development token for a sample user. Disabled in production. |
| `tests/test_auth.py`, `tests/test_repositories.py` | pytest + FastAPI `TestClient` | 30 tests, each trying a way past the brand boundary. |

## Key ideas

**1. Authentication vs authorization.** Authentication answers "who are you?" (a bad or missing token → **401**). Authorization answers "may you do this?" (a valid user without the right membership or role → **403**).

**2. JWT in one paragraph.** A JWT is three base64 parts: header, claims, signature. Anyone can *read* the claims; only someone with the secret can *produce a valid signature*. So we trust the claims only after verifying the signature, and we check `exp` (not expired), `iss` (made by our dashboard) and `aud` (made for this service, not some other one).

**3. Never let the token choose the algorithm.** `jwt.decode(..., algorithms=["HS256"])` uses a fixed list. Old libraries accepted `"alg": "none"` (no signature at all); a test proves we reject it.

**4. The token says the brand; the database says whether that's allowed.** The role is not trusted from the token at all. Checking membership on every request costs one small indexed query, and in return removing someone from a brand works instantly instead of after their token expires (a test proves this).

**5. Brand never comes from the request.** No URL, body field or query string sets the brand. `?brand_id=towish` is ignored. Later, when the LLM picks tools (step 9), the same rule holds: the model chooses *what* to look up, the code supplies *which brand*.

**6. 404, not 403, for another brand's data.** A 403 would confirm "this order exists, just not for you". Returning the same 404 as a missing order reveals nothing.

**7. Repositories make the safe path the only path.** Routes never write raw queries on tenant tables; the repository adds `brand_id` itself. Two layers of defence: the dependency decides the brand, the repository enforces it.

**8. Least privilege for data.** Order lists don't return phone or email; only the single-order view returns the phone. Page size is capped at 100.

**9. Service key.** Compared with `hmac.compare_digest` (constant time), so response timing can't leak how many characters were right. Services must say which brand they act for, and get only `orders:read` and `events:write`.

**10. Audit log.** Every settings change records who, which brand, before and after. When an agent changes something later, it writes the same kind of row.

## Roles

| Permission | owner | manager | support | service |
|---|:-:|:-:|:-:|:-:|
| orders:read | ✓ | ✓ | ✓ | ✓ |
| settings:read | ✓ | ✓ | | |
| settings:write | ✓ | | | |
| events:write | | | | ✓ |

## Try it

```bash
uvicorn app.main:app --reload                       # terminal 1
TOKEN=$(python -m scripts.make_token support@zyvor.example.com zyvor)     # terminal 2
curl -s localhost:8000/v1/me -H "Authorization: Bearer $TOKEN"
curl -s "localhost:8000/v1/orders?limit=3" -H "Authorization: Bearer $TOKEN"
curl -s localhost:8000/v1/orders/TO1001 -H "Authorization: Bearer $TOKEN"     # ToWish order -> 404
curl -s localhost:8000/v1/brand/settings -H "Authorization: Bearer $TOKEN"    # support -> 403
```
Or open http://localhost:8000/docs, click **Authorize**, and paste the token.

## Interview angle

*"How do you stop one tenant seeing another's data in a multi-tenant AI system?"* The tenant is resolved once, from a verified token plus a database membership check, into an immutable context. Every data access goes through repositories that apply the tenant filter, the brand is never taken from user input or model output, cross-tenant lookups return 404, and the test suite tries each bypass explicitly.
