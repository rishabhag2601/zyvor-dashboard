"""Rate and loop limits, counted in Redis.

Why: one customer (or a bot) sending 50 messages a minute would cost money on
every message and could pull our agent into an endless reply loop with another
bot. Limits are checked BEFORE any model call, so abuse costs us nothing.

Counters are "fixed windows": INCR a key and give it an expiry the first time.
    guard:zyvor:<customer hash>:m:<minute>   -> messages this minute
Keys contain a hash of the phone number, never the number itself.
"""
import hashlib
import time
from dataclasses import dataclass
from typing import Callable, Protocol


class Counter(Protocol):
    def incr(self, key: str, ttl_s: int) -> int: ...
    def get(self, key: str) -> int: ...


class RedisCounter:
    def __init__(self, client):
        self.r = client

    def incr(self, key, ttl_s):
        pipe = self.r.pipeline()
        pipe.incr(key)
        pipe.expire(key, ttl_s, nx=True)       # set the expiry only once: the window doesn't slide
        return int(pipe.execute()[0])

    def get(self, key):
        return int(self.r.get(key) or 0)


class MemoryCounter:
    """Same behaviour without Redis: for tests and local runs."""
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock, self.data = clock, {}

    def incr(self, key, ttl_s):
        value, expires = self.data.get(key, (0, 0.0))
        if expires and self.clock() >= expires:
            value, expires = 0, 0.0
        self.data[key] = (value + 1, expires or self.clock() + ttl_s)
        return value + 1

    def get(self, key):
        value, expires = self.data.get(key, (0, 0.0))
        return 0 if expires and self.clock() >= expires else value


def customer_hash(brand_id: str, customer: str) -> str:
    digits = "".join(ch for ch in customer if ch.isdigit())
    ident = digits[-10:] if len(digits) >= 10 else customer.strip().lower()   # same phone, any format
    return hashlib.sha256(f"{brand_id}:{ident}".encode()).hexdigest()[:16]


@dataclass(frozen=True)
class LimitResult:
    exceeded: tuple[str, ...]         # e.g. ("per_minute",), empty if fine
    repeated: int                     # how many times this exact message was seen in 10 minutes


class Limiter:
    def __init__(self, counter: Counter, *, per_minute: int, per_hour: int, repeat_limit: int,
                 clock: Callable[[], float] = time.time):
        self.c, self.clock = counter, clock
        self.per_minute, self.per_hour, self.repeat_limit = per_minute, per_hour, repeat_limit

    def check_inbound(self, brand_id: str, customer: str, text: str) -> LimitResult:
        who, now = f"guard:{brand_id}:{customer_hash(brand_id, customer)}", int(self.clock())
        exceeded = []
        if self.c.incr(f"{who}:m:{now // 60}", 60) > self.per_minute:
            exceeded.append("per_minute")
        if self.c.incr(f"{who}:h:{now // 3600}", 3600) > self.per_hour:
            exceeded.append("per_hour")
        # the same text again and again = a stuck customer or another bot in a loop with ours
        digest = hashlib.sha256(text.strip().lower().encode()).hexdigest()[:12]
        repeated = self.c.incr(f"{who}:rep:{digest}", 600)
        if repeated >= self.repeat_limit:
            exceeded.append("repeated_message")
        return LimitResult(exceeded=tuple(exceeded), repeated=repeated)

    # ---- automatic replies per customer per day (limit from the brand's settings) ----
    def _reply_key(self, brand_id, customer):
        return f"guard:{brand_id}:{customer_hash(brand_id, customer)}:replies:{int(self.clock()) // 86400}"

    def auto_replies_left(self, brand_id: str, customer: str, daily_limit: int) -> int:
        return max(0, daily_limit - self.c.get(self._reply_key(brand_id, customer)))

    def record_auto_reply(self, brand_id: str, customer: str) -> None:
        """Called when the agent actually sends a reply (step 12)."""
        self.c.incr(self._reply_key(brand_id, customer), 86400)
