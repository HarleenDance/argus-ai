# Argus AI 团队接入与验收

先用一个测试项目、一条试验分支和两个普通账号做验证。正式启用前核对数据边界、模型预算、接收群和负责人。界面操作见[手册第 14 页](../frontend/src/handbook/team-guide.html#automation)和[第 15 页](../frontend/src/handbook/team-guide.html#connect)。

| 模块 | 从哪里开始 | 一次可观察的验收结果 |
|---|---|---|
| P0 · 提交与 CI | 项目内「集成与审计」核对工作流，再由需求作者绑定 | 成功运行的 SHA 出现在提交及验收记录，后续新运行使旧结论待复验 |
| P0 · 隔离运行 | 「项目空间 → 组织架构与执行环境」核对后端模式 | 获准样例实测通过，超时或执行节点不可用时不会写入新的通过结果 |
| P0 · 组织与治理 | 平台管理员分配部门，项目负责人管理权限 | 从成员列表核对部门，从审计查看变化，归档后不能发布和群发 |
| P1 · 并行任务 | 需求作者进入「AI 任务」，勾选两条自己的共享需求 | 暂停一条，另一条仍能完成。恢复后保留已完成步骤 |
| P1 · 测试设计 | 展开生成结果，点击「导出用例」 | 验收、边界、回归三组输出各含场景、步骤和预期，并标明生成来源 |
| P1 · 群机器人 | 项目负责人在「集成与审计」预览 | 预览没有网络发送。确认后按指定渠道获取一次回执 |
| P1 · 项目知识 | 在「规范与决策」发布、修订并检索 | 默认匹配最新记录，勾选历史版本后旧文带有已替换标记，AI 回答有来源编号 |
| P2 · IDE 插件 | 安装下方对应包，设置团队地址 | 暂存与未暂存内容不同时，剪贴板只含暂存差异 |

实测页面包括[测试设计](guide-images/team-qa.png)和[集成与审计](guide-images/team-ops.png)。截图中的项目、账号、工作流和群地址均为本地演练数据。遇到故障先查[常见问题与求助模板](../frontend/src/handbook/team-guide.html#faq)，可离线搜索。

## 一、升级与权限

1. 先备份数据库，在副本上演练升级。前后端一起部署，应用启动时创建新表，无需把旧需求批量改成共享。保留现有应用和数据库备份用于回退。
2. 平台管理员在「项目空间」展开「组织架构与执行环境」，按用户名设置路径，例如 `研发中心/平台部/支付组`。路径最多六级，每级最多 40 字。点成员姓名可调整部门，清空路径可撤销归属。组织目录显式维护，不自动从企业通讯录同步。
3. 成员只能通过项目角色获得项目访问权。已有平台管理员的数据范围、任务分配和导出副本独立管理。平台角色、账号停用与部门变化记入组织操作记录，页面展示最近 50 条。项目负责人可分页查看本项目权限与操作审计。普通数据库记录不提供外部不可篡改存证。
4. 负责人离职前，先移交给仍有效的协作者，再停用账号。归档后仍能读取内容、撤权和同步已共享的需求与 CI，不能新增共享、修订记录、生成 AI 结果或确认群发。若要冻结某个时点，请另外保存简报和凭证。
5. 降为只读、退出或被移除时，共享关系撤下，对应 CI 绑定与项目测试草案一并移除。源需求和已发布的规范、决策保留。删除一条项目记录会删除其历史版本。请先按团队要求留档。

## 二、GitHub Actions 与提交凭证

先在「集成与审计」复制完整项目 ID，使用专门的测试分支。以下为后端环境变量的占位示例。真实值由服务端配置管理，避免写入前端或提交到仓库。

```dotenv
GITHUB_WEBHOOK_SECRET=<与仓库设置一致的独立密钥>
PROJECT_CONNECTIONS='{"<项目UUID>":{"repo":"org/repo","branch":"release-demo","workflow_id":1234567}}'
```

- 按[GitHub Webhook 事件说明](https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run)，将 JSON 事件发往团队入口的 `/api/webhooks/github`，订阅 Workflow runs。沿用现有签名验证。单独接收 CI 事件无需仓库写入令牌。填写数字工作流 ID，勿填运行编号。更改后重启后端。
- 本版只处理同仓库、同分支、指定工作流由 `push` 触发的运行，跟踪开始、进行中和完成。按工作流运行序号、重试次数及阶段拒绝较旧或重复结果。切换项目工作流后需要核对并重绑。一条需求同时只能跟踪一个项目工作流。
- 作者展开共享需求，点「绑定 CI」。未收到成功结果时，双人任务不能提交或确认通过。待验收双方可看到运行编号与提交 SHA。新运行、重试或绑定调整会使原验收过期。未绑定需求保留原来的人工凭证流程。
- 可选实时核对默认关闭。在项目对象内添加 `"verify_live":1` 并在服务端配置 `GITHUB_TOKEN`，确保其能读取目标仓库的内容与 Actions。重新启动后，已绑定且缓存结果为成功时，每次提交验收、确认通过或检查发布门禁会向 GitHub 发起两次 API 请求，分别读取[分支最新提交](https://docs.github.com/en/rest/branches/branches#get-a-branch)与[工作流最近一次推送运行](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)。缺少权限、请求失败、提交变化、重试次数或结论不符都会阻止通过。先查配额与连接，若事件漏送则在 GitHub 补发对应 Webhook。实时核对不会改写本地凭证。
- 绑定后，需求发布门禁同时检查工作流成功和本轮双人验收。分支级结果不能证明某一条需求确实包含在该提交内。若跳过 CI、事件漏送或该分支混入无关改动，必须核对真实 HEAD、变更内容和原 CI。保留仓库分支保护及正式发布流程。解除绑定或撤下共享会移除相应门禁条件，需从操作审计复核。

## 三、运行 Python 的两种团队部署方式

Compose 默认 `disabled`。离线生成用例和阅读项目不依赖代码执行。开发机直接启动后端且未指定模式时，`development` 和 `test` 可使用 `local` 运行可信样例。该模式使用宿主机解释器，不能用于执行团队提交的未知代码。

### 方式 A　后端已有独立 Docker 运行环境

在运行后端的专用节点预置审核过的 Python 镜像及 Docker CLI，设置 `SANDBOX_MODE=docker`、`SANDBOX_IMAGE=python:3.12-alpine`、`SANDBOX_PARALLEL=2`。生产环境建议固定镜像摘要。每次使用临时容器，运行时不会自动拉取镜像。

### 方式 B　Compose 后端配独立执行进程

在项目根目录启用覆盖文件。该配置把数据库端口映射到本机回环地址，默认端口 55432。容器中的后端只投递任务，无需挂载 Docker 控制接口。

```powershell
docker compose -f docker-compose.yml -f docker-compose.runner.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.runner.yml up -d --build
```

后端建表完成后，在装有项目 Python 依赖和 Docker CLI 的宿主机启动执行进程。单独为这个进程设置 `DATABASE_URL`，使用对应数据库的真实受控连接，主机为 `127.0.0.1`，端口为 `55432`。执行账号只需访问 `sandbox_requests` 队列表。使用独立数据库时可直接配置该节点的连接，不必开放 Compose 端口。

```powershell
$env:SANDBOX_MODE = 'docker'
$env:SANDBOX_IMAGE = 'python:3.12-alpine'
$env:SANDBOX_PARALLEL = '2'
docker image inspect python:3.12-alpine --format '{{.Id}}'
Set-Location backend
..\.venv\Scripts\python.exe -m app.services.sandbox_queue
```

执行镜像须已存在。按[Docker 运行参数](https://docs.docker.com/reference/cli/docker/container/run/)配置无网络、只读根文件系统、非特权用户、0.5 CPU、128 MiB 内存、32 个进程和 16 MiB 临时目录。单段代码限时 5 秒，TDD 测试限时 12 秒，输出超过 64 KiB 中止。队列另给 6 秒调度及回传时间。额度按进程计算，多节点会增加总并发。容器仍与节点共享内核，对高风险或不可信来源还应使用独立计算节点。

### 执行节点自检

选对应方式在空闲时运行。自检会依次运行五个固定样例，验证运行用户、计算结果、测试通过和失败、覆盖率、输出上限和超时中止。会短暂占用节点，最后一个样例预期在 5 秒超时。成功退出码为 0，非零时请先排查节点。自检不读取业务用例，也不替代对网络、内存和 CPU 限额的部署核验。

```powershell
# 方式 A，在 backend 目录，使用与服务一致的 docker 模式和镜像
..\.venv\Scripts\python.exe -m app.services.check_runner

# 方式 B，节点运行后，在项目根目录通过容器内的后端验证整个队列
docker compose -f docker-compose.yml -f docker-compose.runner.yml exec -T backend python -m app.services.check_runner
```

队列表短暂保存 Python 源文，领取时清空源文，响应完成后删除，执行进程定时清除过期记录。业务 JSON 备份排除队列，数据库物理备份和事务日志仍可能留存。Python 任务每次重跑前会清除上一轮通过结论和覆盖率。节点不可用、执行中断时，任务显示「运行未完成」，阻止验收和发布门禁通过。恢复节点后重新运行。运行期间若任务或 CI 凭证发生变化，旧结果会被丢弃。

## 四、AI 任务与知识

查看任务、导出用例时，系统会比对当前需求标题、正文、任务、验收标准和验证记录。输入变化时，原输出仍可用「导出旧版」留档，文件会注明历史草案。导出时若刚好发现输入变化，会先停止下载，待确认后再导出。导出文件含需求和任务编号、已完成步骤、任务状态及最后更新时间。文件离开平台后不会自动更新，应按最新记录复核。

- 仅需求作者可批量生成测试设计。每人每项目最多保有 10 条排队、运行或暂停的任务，每条有三个检查点。每个后端进程的并发上限用 `PROJECT_AI_PARALLEL` 配置，默认 2。调用走有效模型、配额和用量记录。超额、缺少模型或生成失败时可显示本地模板。业务输入超过 18000 字符请拆分。
- 每次生成会发送需求标题、正文、任务标题、验收标准及前序场景。结果是测试草案，需人工评审和另行运行。暂停或取消会丢弃未完成步骤的迟到结果，已发出的调用仍可能收费。服务正常关闭时会暂停本进程的任务。后端每 20 秒检查一次，排队或运行中的任务超过 90 秒没有心跳会自动暂停，保留已完成步骤。全部节点停机时要等后端恢复后才能检查。确认后点「恢复」继续生成，避免自动重复计费。输入或证据变化后重新建任务。当前任务类型是测试设计，未开放自动写代码或执行任意命令。
- 项目知识按项目成员授权。关键词匹配在本地执行，最多显示四条命中。负责人确认使用 AI 后，问题、标题和每条最多 1800 字的正文摘录会发送给生效模型。引用编号可展开核查，编号存在并不能证明结论正确。勾选历史时也会传入命中的旧版摘录。需按业务数据级别审批。
- 项目晨会的 AI 议程只发送固定计数，与知识回答和测试设计的输入范围不同。用量分别记为 `project_brief`、`project_knowledge`、`project_qa`。

## 五、飞书、钉钉和企业微信

在同一个 `PROJECT_CONNECTIONS` 项目对象中按需追加以下字段。使用完整机器人地址，避免把该值放进日志或截图。服务端只接受指定官方 HTTPS 主机，不跟随跳转。

| 渠道 | 地址字段 | 可选签名字段 |
|---|---|---|
| [飞书自定义机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot) | `feishu`，主机 `open.feishu.cn` | `feishu_secret` |
| [钉钉自定义机器人](https://open.dingtalk.com/document/robots/custom-robot-access) | `dingtalk`，主机 `oapi.dingtalk.com` | `dingtalk_secret` |
| [企业微信群机器人](https://developer.work.weixin.qq.com/document/path/91770) | `wecom`，主机 `qyapi.weixin.qq.com` | 使用机器人地址中的配置 |

确认租户允许对应的群机器人。项目负责人预览后再次确认才会发送，内容含项目短编号、汇总指标和最多六项提醒。数据或目的地变化后需重新预览。先在指定测试群确认一次接收。没有成功回执时先查群内记录，系统不会自动重发。本次实现为单向文本通知，不包含企业登录、自动同步人员或群内对话。

## 六、IDE 插件

| 安装包 | 安装后使用 |
|---|---|
| [VS Code 1.85+](../output/plugins/Argus-Team-0.1.0.vsix) | 从 VSIX 安装。在可信工作区打开命令面板，搜索 Argus AI |
| [JetBrains 2025.2 平台起](../output/plugins/Argus-Team-JetBrains-0.1.0.zip) | 从磁盘安装 ZIP。在 Tools → Argus AI 选择操作。实际兼容性按目标 IDE 版本验证 |

先设置团队 HTTPS 根地址，本机演练可使用 `http://localhost:8080`。两个插件都可打开项目空间、交付验收和新审查。先在本地 Git 暂存本次文件，点「复制暂存区 Diff 并打开审查」，确认覆盖剪贴板，粘贴并检查后主动提交。未暂存内容不会包含在 Diff 中。超过 60000 字符需拆分。插件不保存平台口令，登录由浏览器处理。请注意剪贴板历史和跨设备同步。

插件提供协作与审查入口，未包含 IDE 行内补全或调试器。安装包为本地构建，未发布到市场。可参考 [VS Code 扩展激活机制](https://code.visualstudio.com/api/references/activation-events)和 [IntelliJ 动作系统](https://plugins.jetbrains.com/docs/intellij/action-system.html)。源码与验证脚本在 [plugins](../plugins)。

```powershell
# 在项目根目录构建 JetBrains 包。将参数替换为本机的 IDE 安装根目录。
.\.venv\Scripts\python.exe plugins/jetbrains/build.py "<IDE安装目录>"
Push-Location plugins/vscode
npx --yes @vscode/vsce@4.1.1 package --no-dependencies --allow-missing-repository --skip-license --out ../../output/plugins/Argus-Team-0.1.0.vsix
Pop-Location
.\.venv\Scripts\python.exe plugins/check_packages.py "<IDE安装目录>"
```

## 七、上线前复核

在隔离副本核对 PostgreSQL 升级、模型费用、真实工作流事件、失败重跑、容器超时、机器人测试群回执、两个目标 IDE 安装与权限回收。先用少量真实需求验证漏报、误报和复验人工成本。需要暂停试点时，停掉执行节点、暂停任务并归档试点项目。归档不冻结外部 CI 和原需求数据，必要时按审批流程撤下共享及取消外部订阅。
