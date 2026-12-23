"""Application settings.

Every value comes from an environment variable (or the .env file in local
development), never from code. pydantic-settings validates the types at startup,
so a missing or malformed setting fails fast instead of breaking a request later.
"""
from functools import lru_cache

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore",
                                      populate_by_name=True)

    # --- service ---
    app_name: str = "shipmantra-ai"
    app_env: str = Field(default="local", description="local | test | staging | production")
    log_level: str = "INFO"

    # Shared secret that only the Next.js dashboard knows. Used from step 3 on
    # to reject calls that do not come from our own backend. SecretStr keeps it
    # out of logs and reprs.
    service_key: SecretStr = SecretStr("change-me")

    # --- auth (step 3) ---
    # The Next.js dashboard signs a short-lived JWT for the logged-in user with
    # this secret (HS256); this service only verifies it. In production it must
    # be a long random value (python -c "import secrets; print(secrets.token_urlsafe(48))").
    jwt_secret: SecretStr = SecretStr("dev-only-jwt-secret-change-me-0123456789")
    jwt_issuer: str = "shipmantra-dashboard"
    jwt_audience: str = "shipmantra-ai"
    jwt_ttl_minutes: int = 15           # short life: a stolen token is useful only briefly
    jwt_leeway_s: int = 30              # tolerate small clock differences between servers

    # --- infrastructure (from docker-compose) ---
    postgres_host: str = "localhost"
    postgres_port: int = 5432
    postgres_user: str = "shipmantra"
    postgres_password: SecretStr = SecretStr("shipmantra")
    postgres_db: str = "shipmantra_ai"
    # Set DATABASE_URL to override everything above (tests use SQLite this way).
    database_url_override: str | None = Field(default=None, alias="DATABASE_URL")
    qdrant_host: str = "localhost"
    qdrant_port: int = 6333
    redis_host: str = "localhost"
    redis_port: int = 6379

    # --- LLM (step 4) ---
    # AWS credentials are NEVER set here. boto3 reads them from the named profile in
    # ~/.aws/credentials on your Mac (aws configure --profile shipmantra), and from
    # the server's IAM role in production (leave aws_profile empty there).
    aws_profile: str | None = "shipmantra"
    aws_region: str = "ap-south-1"          # Mumbai: data stays in India, lower latency from Gurugram
    # OpenAI-compatible server (Ollama on the Mac, vLLM on a GPU box) for local models.
    llm_base_url: str = "http://localhost:11434/v1"
    llm_timeout_s: float = 60.0
    llm_max_retries: int = 2            # retries per model, only for temporary errors
    # Which models each step uses, in order: the first is tried, then the fallbacks.
    # Format "provider:model". Override with LLM_ROUTES='{"default": [...], "classify": [...]}'.
    llm_routes: dict[str, list[str]] = {
        "default": ["bedrock:openai.gpt-oss-120b-1:0", "bedrock:openai.gpt-oss-20b-1:0"],
        "classify": ["bedrock:openai.gpt-oss-20b-1:0", "bedrock:openai.gpt-oss-120b-1:0"],
        # safety classifier first; the general 20B model is the fallback
        "input_guard": ["bedrock:openai.gpt-oss-safeguard-20b", "bedrock:openai.gpt-oss-20b-1:0"],
        "rerank": ["bedrock:openai.gpt-oss-20b-1:0"],
        "verify_output": ["bedrock:openai.gpt-oss-20b-1:0", "bedrock:openai.gpt-oss-120b-1:0"],
        # the support agent writes customer replies and calls tools: the big model first
        "support_reply": ["bedrock:openai.gpt-oss-120b-1:0", "bedrock:openai.gpt-oss-20b-1:0"],
    }

    # --- RAG (step 6) ---
    rag_embedder: str = "bedrock"        # bedrock | fake  (fake: offline, no AWS, for quick local runs)
    # --- retrieval (step 7) ---
    rag_reranker: str = "llm"            # none | bedrock | llm. llm won the step 8 eval (#1 hit 0.96 vs 0.76)
    rag_dense_weight: float = 1.0        # weights in the RRF fusion; step 8 evals compare settings
    rag_sparse_weight: float = 1.0
    rag_rerank_model: str = "cohere.rerank-v3-5:0"
    rag_candidates: int = 20             # per search, before fusion and reranking
    rag_top_k: int = 5
    rag_min_dense: float = 0.47          # abstain below this cosine; calibrated on the dev split in step 8
    rag_min_rerank: float = 0.35         # abstain unless a chunk is graded >= 2 ("closely related"); calibrated in step 9
                                         # (balanced accuracy 1.00 vs 0.80 for the cosine threshold)
    rag_context_chars: int = 6000

    # --- input guard (step 5) ---
    guard_max_chars: int = 2000          # longer messages are cut (WhatsApp messages are short)
    guard_llm_mode: str = "always"       # always | suspicious | off  (when to ask the safeguard model)
    guard_msgs_per_minute: int = 8
    guard_msgs_per_hour: int = 60
    guard_repeat_limit: int = 3          # same text this many times in 10 min = a loop

    # --- support agent (step 10) ---
    agent_max_tool_rounds: int = 4       # model -> tools -> model loops per message, then hand off to a human
    agent_history_turns: int = 6         # earlier messages of the conversation given to the model

    # Seconds to wait when the readiness probe checks a dependency.
    dependency_timeout_s: float = 0.5

    def assert_safe_for_production(self) -> None:
        """Refuse to start in production with the development secrets."""
        if self.app_env != "production":
            return
        weak = [name for name, value in (("SERVICE_KEY", self.service_key), ("JWT_SECRET", self.jwt_secret))
                if "change-me" in value.get_secret_value() or len(value.get_secret_value()) < 32]
        if weak:
            raise RuntimeError(f"Set strong values for {', '.join(weak)} before running in production")

    @property
    def redis_url(self) -> str:
        return f"redis://{self.redis_host}:{self.redis_port}/0"

    @property
    def database_url(self) -> str:
        """SQLAlchemy URL. 'postgresql+psycopg' = PostgreSQL through the psycopg 3 driver."""
        if self.database_url_override:
            return self.database_url_override
        return (f"postgresql+psycopg://{self.postgres_user}:{self.postgres_password.get_secret_value()}"
                f"@{self.postgres_host}:{self.postgres_port}/{self.postgres_db}")


@lru_cache
def get_settings() -> Settings:
    """Settings are read once and cached; tests can clear the cache to override."""
    return Settings()
