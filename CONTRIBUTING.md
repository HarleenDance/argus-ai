# 开发、提交与发版

[回到首页](README.md) · [版本记录](CHANGELOG.md) · [配置与 API](docs/reference.md)

## 复现与验证

用独立开发目录和测试数据。后端会读取工作目录及上一级的 `.env`，运行测试前确认未关联真实模型、GitHub 令牌或生产数据库。单元测试使用临时 SQLite 数据库。

```sh
python -m venv .venv
# Linux / macOS
. .venv/bin/activate
# Windows PowerShell 可改用 .\.venv\Scripts\Activate.ps1
python -m pip install -r backend/requirements.txt
python -m pytest -q -c backend/pyproject.toml backend/tests
python scripts/check_version.py
```

前端使用 Node.js 20。`npm run build` 包含 TypeScript 检查。启动开发服务器前，确认后端运行在 `localhost:8000`，Vite 会转发 API 和 WebSocket。

```sh
cd frontend
npm ci
npm run build
npm run dev
```

需要联调时按[快速启动](README.md#快速启动)启动整套服务。浏览器测试见 [tests/e2e](tests/e2e)，仅在可丢弃的实例上运行。测试会写入用户、审查和任务等数据。直接运行后端做调试时，请显式设置 `SANDBOX_MODE=disabled`，开发环境的默认模式允许在宿主机上执行 Python。

## 一个改动一个主题

1. 改动前写下场景和预期行为，修复缺陷时先补复现测试。
2. 提交前运行相关测试、核对 `git diff --cached`，剔除密钥、日志、个人路径和业务数据。界面改动附上脱敏截图。
3. 使用 `类型(模块): 动作 + 对象`，例如 `feat(handoffs): 在验收记录中展示 CI 提交号`。正文写用户收益、验证步骤和迁移影响。可用 `feat`、`fix`、`docs`、`test`、`refactor`、`chore`。
4. 提交 PR 时说明失败场景与回退方式。不要把尚未验证的性能数字写入发布说明。

## 每个新版本保留一条发布记录

- 兼容功能更新递增次版本，修复递增补丁版本。发生不兼容改动时在发版前列出迁移和回退步骤。
- 在 [CHANGELOG.md](CHANGELOG.md) 顶部增加 `## vX.Y.Z`，写清新增功能、使用场景、影响范围和已知限制。同步 [应用内更新日志](frontend/src/data/changelogData.ts) 顶部记录与 `CURRENT_VERSION`。演示记录单独维护。
- 同步 `.env.example`、后端配置和 `pyproject.toml`。在 `frontend` 和 `desktop` 分别运行 `npm version X.Y.Z --no-git-tag-version`。既有部署单独检查 `APP_VERSION`。插件有独立版本号。
- 运行 `python scripts/check_version.py` 和测试。手册变化后用浏览器按原样打印 HTML 为 PDF，核对分页，运行 `python scripts/package_team_kit.py` 检查交接包。启动干净实例，验证健康检查和两条示例。
- 用 `chore(release): vX.Y.Z 版本主题` 汇总本轮变更。主分支 CI 通过后为对应提交创建带说明的 `vX.Y.Z` 标签，再发布 GitHub Release。发布后保留标签，后续修复发新版本。
