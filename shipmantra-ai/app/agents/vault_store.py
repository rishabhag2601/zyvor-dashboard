"""Where a conversation's PII vault lives between messages.

The vault maps <PHONE_1> -> the real number. It must survive between WhatsApp messages (so the
same number keeps the same placeholder), but it must NOT live in the LangGraph state, because
checkpoints are stored and replayed. So it has its own store, with an expiry:
  RedisVaultStore   24 hours, in Redis (encrypted at rest in step 17)
  MemoryVaultStore  tests and local runs
"""
import json
from typing import Protocol

from app.guards.pii import PiiVault

TTL_S = 24 * 3600


class VaultStore(Protocol):
    def load(self, thread_id: str) -> PiiVault: ...
    def save(self, thread_id: str, vault: PiiVault) -> None: ...


class MemoryVaultStore:
    def __init__(self):
        self.data: dict[str, dict] = {}

    def load(self, thread_id):
        return PiiVault.from_dict(self.data[thread_id]) if thread_id in self.data else PiiVault()

    def save(self, thread_id, vault):
        self.data[thread_id] = vault.to_dict()


class RedisVaultStore:
    def __init__(self, client):
        self.r = client

    def load(self, thread_id):
        raw = self.r.get(f"vault:{thread_id}")
        return PiiVault.from_dict(json.loads(raw)) if raw else PiiVault()

    def save(self, thread_id, vault):
        self.r.set(f"vault:{thread_id}", json.dumps(vault.to_dict()), ex=TTL_S)
