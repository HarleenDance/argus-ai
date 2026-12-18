# 配置、接口与维护

[返回首页](../README.md) · [团队集成](team-integrations.md) · [开发工作流](../CONTRIBUTING.md)

以下配置以 [环境变量示例](../.env.example) 和 [后端设置](../backend/app/core/config.py) 为准。首次部署请使用 `python scripts/init_env.py`。该脚本会随机生成密码，表中固定值仅用于识别模板。

## 环境变量配置说明 / Configuration Reference (`.env`)

| 变量名 | 默认值 / 示例 | 说明 |
|---|---|---|
| `ARGUS_BIND_HOST` | `127.0.0.1` | Compose 前端映射地址，团队入口需单独控制访问 |
| `SANDBOX_MODE` | Compose 为 `disabled` | [隔离运行与队列](team-integrations.md#三运行-python-的两种团队部署方式) |
| `APP_VERSION` | `0.27.0` | 配置示例版本号，`/health` 接口返回 |
| `MAX_DIFF_CHARS` | `60000` | Diff 最大字符上限，后端预处理会截断并记录提示，手动提交页面另有限制 |
| `JWT_SECRET` | *(强随机字符串)* | JWT HS256 签名密钥（至少 32 字节） |
| `JWT_ALGORITHM` | `HS256` | JWT 签名算法 |
| `JWT_EXPIRE_MINUTES` | `1440` | Token 过期时间（分钟，默认 24 小时） |
| `POSTGRES_USER` | `argus` | PostgreSQL 用户名 |
| `POSTGRES_PASSWORD` | `argus_dev_password` | PostgreSQL 密码 |
| `POSTGRES_DB` | `argus` | PostgreSQL 数据库名 |
| `DATABASE_URL` | `postgresql+asyncpg://argus:argus_dev_password@postgres:5432/argus` | 后端异步数据库连接串 |
| `LLM_API_KEY` | *(空)* | 平台默认模型密钥。已激活的个人模型优先生效，无可用配置时部分功能降级 |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容 API Base URL |
| `LLM_MODEL` | `gpt-4o-mini` | 审查/计划/解释等模型名称 |
| `LLM_TIMEOUT_SECONDS` | `120` | LLM HTTP 请求超时时间（秒） |
| `LLM_MAX_RETRIES` | `2` | LLM 失败指数退避最大重试次数 |
| `GITHUB_TOKEN` | *(空)* | GitHub PAT；配置后自动拉取 PR Diff 并回写 Markdown 审查评论，需配置 Webhook 和对应权限 |
| `GITHUB_WEBHOOK_SECRET` | *(单独配置)* | 与 GitHub 仓库 Webhook 配置一致，勿沿用示例值 |
| `GATE_COVERAGE_MIN` | `60.0` | 有测量数据任务的平均行覆盖率门槛。全部缺失时仅警告 |

SSH 和个人模型凭据的加密密钥由 `JWT_SECRET` 派生。变更该值前请安排凭据迁移或重新录入。

---

## 核心接口 / API Endpoints

- **项目空间**　`GET /api/projects` 列出本人项目，`GET /api/projects/{id}` 查看成员、需求摘要、晨会与决策。`GET /api/projects/shared/{rid}` 供需求作者核对共享对象。`POST /api/projects/{id}/advice` 由项目负责人按需触发，受模型配额约束。
- **交付验收**　`GET /api/handoffs` 按本人参与的任务筛选，支持 `role`、`state`、`q`、`offset` 和 `limit`。`GET /api/handoffs/{task_id}` 获取本轮详情，`POST /api/handoffs/{task_id}/events` 写入交接记录。任务角色与平台管理员身份分开判断。

- **Health**: `GET /health`、`GET /api/health`
- **Auth**:
  - `POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/me`、`PATCH /api/auth/me`
  - `POST /api/auth/change-password`（自助改密码）
  - `GET /api/auth/login-history`（本人最近登录记录）
- **Admin**（仅 admin 角色）:
  - `GET /api/admin/users`、`PATCH /api/admin/users/{id}`（角色/启用禁用）、`POST /api/admin/users/{id}/reset-password`
  - `GET /api/admin/login-history`（平台级，支持 `username` / `only_failed` 过滤）、`GET /api/admin/login-history/export`（CSV）
- **Reviews & SSE**: `POST /api/reviews`（支持 `idempotency_key`）、`GET /api/reviews`、`GET /api/reviews/{id}`、`GET /api/reviews/{id}/stream`
- **Issues**: `GET /api/issues`、`PATCH /api/issues/{id}`、`POST /api/issues/{id}/fix-prompt`
- **Requirements / Workspace / Dashboard / Stats / Ops**: `GET/POST /api/requirements*`、`POST /api/workspace/...`、`GET /api/dashboard`、`GET /api/stats`、`GET /api/ops/overview`
- **Deployments**: `GET /api/deployments`、`POST /api/deployments`、`POST /api/deployments/{id}/retry`、`POST /api/deployments/{id}/rollback`
- **Terminals**（智能终端）:
  - 主机管理：`GET/POST /api/terminals/hosts`、`PATCH/DELETE /api/terminals/hosts/{id}`、`POST /api/terminals/hosts/{id}/test`
  - 终端通道：`WS /api/terminals/ws`（token 鉴权 PTY 流）
  - AI：`POST /api/terminals/explain`、`POST /api/terminals/plans`、`POST /api/terminals/plans/{id}/run`、`POST /api/terminals/commands`
  - 审计：`GET /api/terminals/commands`、`GET /api/terminals/commands/export`（CSV）
  - 片段库：`GET/POST /api/terminals/snippets`、`PATCH/DELETE /api/terminals/snippets/{id}`
- **Skills 技能中心**:
  - `GET/POST /api/skills`、`PATCH/DELETE /api/skills/{id}`（CRUD + 启用切换）
  - `POST /api/skills/{id}/feedback`（正/负反馈，驱动自进化）
  - `POST /api/skills/evolve`（触发自进化：高频命令提炼 + 低效技能停用）
  - `GET /api/skills/evolution-logs`（进化审计记录）
- **GitHub Webhook**: `POST /api/webhooks/github`（校验 `X-Hub-Signature-256`，处理 `pull_request` opened/synchronize/reopened）

---

## 数据备份 / Database Backup

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup_db.ps1
```

自动从 `.env` 读取连接信息，执行 `pg_dump` 导出到 `backups/argus_时间戳.sql`（目录已被 `.gitignore` 忽略），默认保留最近 14 份。建议配合计划任务定期执行。
