"""Application configuration loaded from environment variables and .env files."""

from __future__ import annotations

import json
from functools import lru_cache

from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings for the Argus AI backend."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    APP_NAME: str = "Argus AI"
    APP_VERSION: str = "0.60.0"
    ENVIRONMENT: str = "development"

    DATABASE_URL: str = "postgresql+asyncpg://argus:argus_dev_password@postgres:5432/argus"
    DB_ECHO: bool = False

    JWT_SECRET: str = "argus-dev-jwt-secret-please-override-in-env-32bytes"
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 1440
    BCRYPT_ROUNDS: int = 12

    # Default bootstrap admin account seeded on first boot when the users table is empty.
    DEFAULT_ADMIN_ENABLED: bool = True
    DEFAULT_ADMIN_USERNAME: str = "admin"
    DEFAULT_ADMIN_EMAIL: str = "admin@argus.local"
    DEFAULT_ADMIN_PASSWORD: str = "123456"

    MAX_DIFF_CHARS: int = 60000
    REVIEW_VERIFICATION_ENABLED: bool = True
    REVIEW_VERIFICATION_USERS: str = ""
    REVIEW_VERIFICATION_PARALLEL: int = Field(default=2, ge=1, le=12)
    QUALITY_PARALLEL: int = Field(default=3, ge=1, le=8)
    QUALITY_MAX_CALLS: int = Field(default=60, ge=1, le=200)
    QUALITY_MAX_USD: float = Field(default=2.0, gt=0, le=1000)
    CORS_ORIGINS: str = "http://localhost:8080,http://127.0.0.1:8080,http://localhost:5173"

    LLM_API_KEY: str = ""
    LLM_BASE_URL: str = "https://api.openai.com/v1"
    LLM_MODEL: str = "gpt-4o-mini"
    LLM_TIMEOUT_SECONDS: float = 120.0
    LLM_MAX_RETRIES: int = 2
    LLM_INPUT_COST_PER_1M: float = 0.15
    LLM_OUTPUT_COST_PER_1M: float = 0.60
    # RAG retrieval: embedding model for the /embeddings endpoint; empty string
    # disables semantic search (falls back to keyword search over rag_chunks).
    LLM_EMBEDDING_MODEL: str = "text-embedding-3-small"
    RAG_SIMILAR_LIMIT: int = 4
    RAG_COSINE_MIN: float = 0.55

    # Release gate: minimum average line coverage (%) measured by the sandbox
    # TDD runner; tasks without coverage data trigger a non-blocking warning.
    GATE_COVERAGE_MIN: float = 60.0

    PR_REVIEW_ROUTES: str = ""
    GITHUB_TOKEN: str = ""
    GITHUB_WEBHOOK_SECRET: str = ""
    GITHUB_API_BASE_URL: str = "https://api.github.com"
    PROJECT_CONNECTIONS: dict[str, dict[str, str | int]] = {}
    SANDBOX_MODE: Literal["docker", "worker", "local", "disabled"] = "local"
    SANDBOX_IMAGE: str = "python:3.12-alpine"
    SANDBOX_PARALLEL: int = Field(default=2, ge=1, le=8)
    PROJECT_AI_PARALLEL: int = Field(default=2, ge=1, le=6)

    # v0.25.0 scheduled full JSON backups (business data only, no secrets).
    BACKUP_ENABLED: bool = True
    BACKUP_DIR: str = "data/backups"
    BACKUP_INTERVAL_HOURS: int = 24
    BACKUP_KEEP_COUNT: int = 7

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def _normalize_database_url(cls, value: str) -> str:
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed.startswith("postgres://"):
                return "postgresql+asyncpg://" + trimmed[len("postgres://") :]
            if trimmed.startswith("postgresql://"):
                return "postgresql+asyncpg://" + trimmed[len("postgresql://") :]
            return trimmed
        return value

    @property
    def cors_origin_list(self) -> list[str]:
        raw = (self.CORS_ORIGINS or "").strip()
        if not raw:
            return []
        if raw.startswith("["):
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, list):
                    return [str(item).strip() for item in parsed if str(item).strip()]
            except json.JSONDecodeError:
                pass
        return [origin.strip() for origin in raw.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()


settings = get_settings()
