"""Async SQLAlchemy engine, session factory, FastAPI dependency, and idempotent schema init."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator
from typing import Any

from sqlalchemy import Connection, event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import settings
from app.db.base import Base

logger = logging.getLogger(__name__)


def build_engine(database_url: str, *, echo: bool = False) -> AsyncEngine:
    """Create an async SQLAlchemy engine configured for SQLite or PostgreSQL."""
    if database_url.startswith("sqlite"):
        eng = create_async_engine(
            database_url,
            echo=echo,
            connect_args={"check_same_thread": False},
            pool_pre_ping=True,
        )

        is_memory_db = ":memory:" in database_url

        @event.listens_for(eng.sync_engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection: Any, connection_record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA busy_timeout=10000")
            if not is_memory_db:
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.close()

        return eng

    return create_async_engine(
        database_url,
        echo=echo,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=20,
    )


engine: AsyncEngine = build_engine(settings.DATABASE_URL, echo=settings.DB_ECHO)
async_session_factory: async_sessionmaker[AsyncSession] = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async database session for FastAPI request dependencies."""
    async with async_session_factory() as session:
        yield session


def _add_missing_columns(
    conn: Connection,
    table: str,
    specs: list[tuple[str, str]],
) -> None:
    """Idempotently add missing columns to an existing table.

    ``create_all`` never alters existing tables, so upgrades on old databases
    need explicit ``ALTER TABLE`` statements (column presence is checked first).
    """
    dialect = conn.dialect.name
    if dialect == "sqlite":
        rows = conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
        existing = {str(row[1]) for row in rows}
    else:
        # Table names come from hardcoded call sites (not user input), so
        # inline interpolation is safe; driver-level parameters cannot be
        # used for identifiers anyway.
        rows = conn.exec_driver_sql(
            f"SELECT column_name FROM information_schema.columns WHERE table_name = '{table}'"
        ).fetchall()
        existing = {str(row[0]) for row in rows}
    if not existing:
        return
    for column, ddl in specs:
        if column not in existing:
            conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
            logger.info("Migration: added %s.%s (%s)", table, column, dialect)


def _add_missing_user_columns(conn: Connection) -> None:
    """v0.9.0 lightweight migration: add new columns to an existing users table.

    New tables (login_audit, terminal_snippets) are created by ``create_all``.
    """
    dialect = conn.dialect.name
    specs: list[tuple[str, str]] = [
        (
            "is_active",
            "BOOLEAN NOT NULL DEFAULT 1" if dialect == "sqlite" else "BOOLEAN NOT NULL DEFAULT TRUE",
        ),
        ("last_login_at", "DATETIME" if dialect == "sqlite" else "TIMESTAMP WITH TIME ZONE"),
        ("failed_login_count", "INTEGER NOT NULL DEFAULT 0"),
        ("locked_until", "DATETIME" if dialect == "sqlite" else "TIMESTAMP WITH TIME ZONE"),
    ]
    _add_missing_columns(conn, "users", specs)


def _add_missing_workspace_file_columns(conn: Connection) -> None:
    """v0.10.1 lightweight migration: workspace_files.path for folder imports."""
    _add_missing_columns(
        conn,
        "workspace_files",
        [("path", "VARCHAR(512) NOT NULL DEFAULT ''")],
    )


def _add_missing_chat_message_columns(conn: Connection) -> None:
    """v0.13.0 lightweight migration: chat agent tool columns."""
    _add_missing_columns(
        conn,
        "chat_messages",
        [
            ("tool_call", "TEXT"),
            ("tool_status", "VARCHAR(16) NOT NULL DEFAULT ''"),
        ],
    )


def _add_missing_v022_chat_columns(conn: Connection) -> None:
    """v0.22.0 lightweight migration: agent platform + multimodal attachments."""
    _add_missing_columns(
        conn,
        "chat_messages",
        [
            ("agent_key", "VARCHAR(64) NOT NULL DEFAULT ''"),
            ("attachments", "TEXT"),
        ],
    )


def _add_missing_autofix_columns(conn: Connection) -> None:
    """v0.19.0 lightweight migration: human review columns on issue_auto_fixes."""
    dialect = conn.dialect.name
    _add_missing_columns(
        conn,
        "issue_auto_fixes",
        [
            ("validation", "JSON" if dialect == "sqlite" else "JSONB"),
            ("review_status", "VARCHAR(32) NOT NULL DEFAULT 'unreviewed'"),
            ("review_comment", "TEXT"),
            (
                "reviewed_at",
                "DATETIME" if dialect == "sqlite" else "TIMESTAMP WITH TIME ZONE",
            ),
        ],
    )


def _add_missing_review_columns(conn: Connection) -> None:
    """v0.19.0 lightweight migration: manual review columns on reviews."""

    def _datetime_ddl(dialect: str) -> str:
        return "DATETIME" if dialect == "sqlite" else "TIMESTAMP WITH TIME ZONE"

    dialect = conn.dialect.name
    _add_missing_columns(
        conn,
        "reviews",
        [
            ("missed_issue_at", _datetime_ddl(dialect)),
            ("engineering", "JSON" if dialect == "sqlite" else "JSONB"),
            ("verification_options", "JSON" if dialect == "sqlite" else "JSONB"),
            ("verification_trace", "JSON" if dialect == "sqlite" else "JSONB"),
            ("manual_review_status", "VARCHAR(16)"),
            ("manual_review_comment", "TEXT"),
            (
                "manual_reviewer_id",
                "VARCHAR(36)" if dialect == "sqlite" else "UUID",
            ),
            ("manual_reviewed_at", _datetime_ddl(dialect)),
        ],
    )


def _add_missing_v023_pipeline_columns(conn: Connection) -> None:
    """v0.23.0 lightweight migration: integrated pipeline linkage columns.

    - requirements.pipeline_stage tracks the SDLC pipeline stage.
    - reviews.requirement_id links code reviews back to their requirement.
    - deployments gain version / review_id / gate_summary for gated releases.
    """

    def _datetime_ddl(dialect: str) -> str:
        return "DATETIME" if dialect == "sqlite" else "TIMESTAMP WITH TIME ZONE"

    dialect = conn.dialect.name
    _uuid_ddl = "VARCHAR(36)" if dialect == "sqlite" else "UUID"
    _add_missing_columns(
        conn,
        "requirements",
        [("pipeline_stage", "VARCHAR(32) NOT NULL DEFAULT 'requirement'")],
    )
    _add_missing_columns(
        conn,
        "reviews",
        [("requirement_id", _uuid_ddl)],
    )
    _add_missing_columns(
        conn,
        "deployments",
        [
            ("version", "VARCHAR(64)"),
            ("review_id", _uuid_ddl),
            ("gate_summary", "TEXT" if dialect == "sqlite" else "JSON"),
        ],
    )


def _add_missing_v024_coverage_columns(conn: Connection) -> None:
    """v0.24.0 lightweight migration: TDD line coverage on requirement_tasks."""
    _add_missing_columns(
        conn,
        "requirement_tasks",
        [("last_coverage_percent", "FLOAT")],
    )


def _add_missing_v025_quota_columns(conn: Connection) -> None:
    """v0.25.0 lightweight migration: monthly token quota on users."""
    _add_missing_columns(
        conn,
        "users",
        [("monthly_token_quota", "INTEGER")],
    )


def _add_missing_v026_task_columns(conn: Connection) -> None:
    """Task assignment, due date and versioned evidence for existing installs."""
    dialect = conn.dialect.name
    _add_missing_columns(
        conn,
        "requirement_tasks",
        [
            ("assignee_id", "VARCHAR(36)" if dialect == "sqlite" else "UUID"),
            ("due_date", "DATE"),
            ("last_test_mode", "VARCHAR(24)"),
            ("evidence_version", "VARCHAR(32) NOT NULL DEFAULT 'initial'"),
            ("assignment_round", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )


# v0.25.0 built-in SDD templates (requirement factory). Keys are stable so
# generated documents can be re-templated; titles/hints feed the LLM prompt.
_BUILTIN_SDD_TEMPLATES: list[dict] = [
    {
        "name": "标准研发流程",
        "description": "通用软件需求规格：从背景目标到架构决策的完整章节链",
        "sections": [
            {"key": "background", "title": "背景与目标", "hint": "业务背景、要解决的问题、量化目标（可度量）"},
            {"key": "requirements", "title": "功能需求", "hint": "功能点清单，每条独立可验证，含优先级"},
            {"key": "acceptance", "title": "验收标准", "hint": "可执行的验收清单：Given-When-Then 或输入/输出契约"},
            {"key": "data", "title": "数据契约", "hint": "数据模型、字段定义、校验规则、迁移策略"},
            {"key": "evaluation", "title": "测评方案", "hint": "单元/集成/端到端测试策略、覆盖范围、性能基准"},
            {"key": "nonfunctional", "title": "非功能要求", "hint": "性能、安全、可用性、兼容性、可观测性约束"},
            {"key": "design", "title": "技术设计", "hint": "模块划分、接口设计、关键算法与实现策略"},
            {"key": "architecture", "title": "架构决策", "hint": "架构图说明、技术选型理由、风险与权衡"},
        ],
    },
    {
        "name": "API 服务设计",
        "description": "面向 HTTP/gRPC 服务的接口规格模板",
        "sections": [
            {"key": "overview", "title": "接口概述", "hint": "服务定位、使用者、整体边界"},
            {"key": "api", "title": "API 契约", "hint": "端点、方法、参数、响应结构、示例"},
            {"key": "data", "title": "数据模型", "hint": "实体关系、schema 定义、索引策略"},
            {"key": "errors", "title": "错误处理", "hint": "错误码体系、状态码映射、重试语义"},
            {"key": "acceptance", "title": "验收标准", "hint": "每个端点的成功/失败场景清单"},
            {"key": "performance", "title": "性能与限流", "hint": "延迟目标、吞吐目标、限流与配额策略"},
            {"key": "security", "title": "安全与鉴权", "hint": "认证方式、授权模型、数据脱敏"},
        ],
    },
    {
        "name": "数据平台建设",
        "description": "数据管道/指标体系/数据质量的建设模板",
        "sections": [
            {"key": "scenario", "title": "业务场景", "hint": "使用方、消费场景、决策链路"},
            {"key": "pipeline", "title": "数据源与管道", "hint": "数据源清单、采集方式、调度频率、依赖"},
            {"key": "schema", "title": "数据模型", "hint": "分层模型（ODS/DWD/DWS/ADS）、表结构、血缘"},
            {"key": "quality", "title": "质量与校验", "hint": "完整性/一致性/时效性规则、告警阈值"},
            {"key": "metrics", "title": "指标口径", "hint": "指标定义、计算公式、维度、口径变更流程"},
            {"key": "acceptance", "title": "验收标准", "hint": "数据准确性核对方式、上线验收清单"},
            {"key": "ops", "title": "运维与告警", "hint": "监控面板、告警分级、故障恢复预案"},
        ],
    },
]


async def _seed_builtin_sdd_templates(eng: AsyncEngine) -> None:
    """v0.25.0 seed: insert built-in SDD templates once (idempotent by name).

    Uses the ORM against the same engine so UUID/datetime storage formats
    match regular inserts (raw driver SQL would break id lookups on SQLite).
    """
    from sqlalchemy import select

    from app.models.sdd import SddTemplate

    factory = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        for tpl in _BUILTIN_SDD_TEMPLATES:
            existing = (
                await session.execute(
                    select(SddTemplate).where(SddTemplate.name == tpl["name"])
                )
            ).scalar_one_or_none()
            if existing is not None:
                continue
            session.add(
                SddTemplate(
                    owner_id=None,
                    name=tpl["name"],
                    description=tpl["description"],
                    sections=tpl["sections"],
                    is_system=True,
                )
            )
            logger.info("Seeded built-in SDD template: %s", tpl["name"])
        await session.commit()


async def init_db(target_engine: AsyncEngine | None = None) -> None:
    """Idempotently create database tables on startup with retry on transient DB errors."""
    import app.models  # noqa: F401  # Register all ORM models on Base.metadata

    eng = target_engine or engine
    last_error: Exception | None = None
    for attempt in range(1, 6):
        try:
            async with eng.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
                await conn.run_sync(_add_missing_user_columns)
                await conn.run_sync(_add_missing_workspace_file_columns)
                await conn.run_sync(_add_missing_chat_message_columns)
                await conn.run_sync(_add_missing_v022_chat_columns)
                await conn.run_sync(_add_missing_autofix_columns)
                await conn.run_sync(_add_missing_review_columns)
                await conn.run_sync(_add_missing_v023_pipeline_columns)
                await conn.run_sync(_add_missing_v024_coverage_columns)
                await conn.run_sync(_add_missing_v025_quota_columns)
                await conn.run_sync(_add_missing_v026_task_columns)
            await _seed_builtin_sdd_templates(eng)
            return
        except Exception as exc:  # pragma: no cover - startup retry guard
            last_error = exc
            logger.warning("Database init attempt %d/5 failed: %s", attempt, exc)
            if attempt < 5:
                await asyncio.sleep(1.0)
    if last_error is not None:
        raise last_error


async def seed_default_admin(session_factory: async_sessionmaker[AsyncSession] | None = None) -> bool:
    """Seed default admin (admin / 123456) on fresh databases when users table is empty."""
    if not settings.DEFAULT_ADMIN_ENABLED:
        return False
    username = (settings.DEFAULT_ADMIN_USERNAME or "").strip()
    password = settings.DEFAULT_ADMIN_PASSWORD or ""
    email = (settings.DEFAULT_ADMIN_EMAIL or "admin@argus.local").strip().lower()
    if not username or not password:
        return False

    from sqlalchemy import func, select
    from app.core.security import hash_password
    from app.models.user import User

    factory = session_factory or async_session_factory
    async with factory() as session:
        count = (await session.scalar(select(func.count(User.id)))) or 0
        if count > 0:
            return False
        admin = User(
            username=username,
            email=email,
            display_name="管理员",
            password_hash=hash_password(password),
            role="admin",
            is_active=True,
        )
        session.add(admin)
        try:
            await session.commit()
            logger.info("Seeded default admin user: %s", username)
            return True
        except Exception as exc:  # pragma: no cover - concurrent boot guard
            await session.rollback()
            logger.warning("Default admin seed skipped: %s", exc)
            return False
