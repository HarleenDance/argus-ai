# Argus AI 迭代记录

[首页](README.md) · [GitHub 发布页](https://github.com/HarleenDance/argus-ai/releases) · [提交规范](CONTRIBUTING.md)

## v0.37.0 · 多语言代码图谱与调用链浏览

2026-12-22 · 质量工作台支持浏览函数、调用方、路由、SQL 表与关联测试。

区分导入与名称匹配，保留歧义与跳过文件提示。

## v0.36.0 · 修复后复跑测试，区分写入和真正解决

2026-12-22 · 完整 Python 文件可起草复现测试、隔离比较补丁前后及已有测试，允许一次失败重试。原文件变更会阻止过期补丁覆盖。

自动关闭需验证通过并人工批准。片段或未验证补丁写入后保留问题状态。自动新增可空 validation 字段。

## v0.35.0 · 修正未检出争议时的判断，增加抽检与漏报反馈

2026-12-20 · 两边均未报问题时不计算一致度。开启质证后可对变更随机抽检，记录证据出处和抽检依据，新增疑点可回流质证。

证据不足时最多追加一次重查，仍受原预算限制。本人登记漏报后 30 天内，同仓库后续复核使用更严格门槛。数据库自动补充可空反馈时间字段。

## v0.34.0 · 按风险和预算分配复核资源，比较初审与复核结果

2026-12-19 · 为单次审查设置条数、调用次数、时间和 Token 停止阈值，支持按账号开放。竞技场可修订人工标注，并列比较相同初审输出在复核前后的质量与开销。

单次审查默认不复核。Token 按响应累加，最后一次可能超出阈值。已有部署需同步 APP_VERSION 并重启后端，首次启动自动补充可空字段。

## v0.33.0 · 在报告里查看质证时间线和代码引用

2026-12-19 · 新建审查可选第二模型和质证目录。报告可逐项查看质疑、证据、判断、额外耗时与估算费用，点击关联编号跳转。

竞技场展开运行记录可查看质量指标。没有模型价格时不把空估值当作实际免费。

## v0.32.0 · 用代码证据区分重复和关联问题

2026-12-19 · 只自动合并位置、风险与描述等相同且锚点核验通过的重复项。对一组可能相关的问题查找调用证据，保留不同影响。

模型建议合并但位置或影响不同的条目只做关联。没有证据时保持独立，最多追加一次关联判断。

## v0.31.0 · 对高风险争议执行一轮质疑、举证与决策

2026-12-19 · 优先复查严重问题，使用受约束的结构化响应和本地证据编号。没有新证据立即停，业务规则不明时保留人工确认。

单轮最多增加三次质证调用，默认不开启。启用后会向主审和复核模型发送相关代码片段。

## v0.30.0 · 在指定工作区检索函数与调用位置

2026-12-19 · 对所选目录建立只读快照，用 Python AST 找定义和调用点，用文本检索其他语言。核对改动行和上下文后才接受锚点。

仅读取本人的虚拟工作区，过滤常见敏感内容。快照校验无法证明目录与远程提交完全一致。

## v0.29.0 · 为单次审查选择独立的第二模型

2026-12-19 · 仅向本人指定的不同模型发送预处理后的差异。任一方独有的问题保留并标记待确认，复核超时保留主审报告。

默认关闭。启动时为 reviews 增加两个可空 JSON 字段，旧数据无需重写。复核会额外消耗模型额度。

## v0.28.0 · 用人工确认的样本衡量审查质量

2026-12-19 · 模型竞技场按文件、类别和行号逐条匹配，增加精确率、召回率、人工确认率、重复率、干净样本误报率与结论准确率。

统计只计入有标注且未降级的有效样本，分母为空时不显示分数。历史运行需重新评测。

## v0.27.0 · 项目协作与交付验收

2026-12-18 · [完整源码](https://github.com/HarleenDance/argus-ai/tree/v0.27.0) · [团队接入与验收](docs/team-integrations.md)

| 新增或调整 | 使用场景 |
| --- | --- |
| 项目空间、成员角色、共享范围和项目晨会 | 负责人筛选未分配、未测试和待验收的任务，导出 Markdown 简报 |
| 双人交接与 GitHub Actions 绑定 | 执行人提交凭证，需求负责人复核。绑定后核对分支、运行和 SHA，新运行或重试后复验 |
| 测试设计、项目知识和通知 | 从共享需求批量起草测试，回看决策历史，确认后再向指定群发送摘要 |
| 隔离执行与 IDE 插件 | 按需把 Python 任务交给独立节点，从 VS Code 或 JetBrains 复制暂存差异 |
| 首次部署与维护 | 新实例生成独立密钥，补齐画板静态资源，修正桌面路径，统一应用版本，加入持续集成检查 |

**升级提示**　备份数据库与原配置。已有实例请手动核对 `APP_VERSION`。Compose 默认绑定 `127.0.0.1`，局域网接入需检查 `ARGUS_BIND_HOST`、入口代理和 `CORS_ORIGINS`。Python 执行默认关闭。已绑定 CI 的任务要核对本轮运行记录，未绑定任务可沿用手工凭证。

## 如何阅读早期记录

项目迁入 GitHub 时仅保留当前源码。[应用内日志](frontend/src/data/changelogData.ts) 的常规记录从 v0.5.0 开始。以下按功能回溯整理，同一文件跨多个版本时归入一个主要主题。中间提交可能缺少依赖或包含后续改动，请从 v0.27.0 或更新的正式标签运行。

- v0.1.0 至 v0.4.0 仅是这次为梳理基础代码划分的四个阶段，无法核实当时的版本号和发布时间。
- v0.5.0 至 v0.26.0 按现有记录整理，含六次补丁迭代。演示数据中的 v0.5.3 和模拟 v0.6.0 未计入，常规 v0.6.0 只记一次。历史条目编号不对应本仓库 PR。
- 提交时间为整理时间。仅为完整发布基线打标签。

### 需求流水线与结对编程

| 版本与提交 | 迭代主题 | 功能与用途 |
| --- | --- | --- |
| [v0.26.0](https://github.com/HarleenDance/argus-ai/commit/8b61f956358de8baea7d6826c56b2f20df9f8d85) | 补全代码、审阅多文件提案并分派任务 | 支持 @codebase 检索、项目规则、行内补全和逐文件确认。将测试与实现整理为目录树，汇总待办、提醒与日报。 |
| [v0.25.0](https://github.com/HarleenDance/argus-ai/commit/72cc5377e99071ec2ff6243145072b20f13217d0) | 加入设计模板、模型评估、配额与快照 | 从模板起草设计文档并转需求，比较模型输出、复盘失败样本，管理月度额度与业务备份。 |
| [v0.24.0](https://github.com/HarleenDance/argus-ai/commit/f9e90d980db661eaeb615a4bfa37405b745bc977) | 检索历史知识，检查覆盖率并创建 PR | 引入历史记录检索、测试失败后的修复重试和覆盖率检查。配置 GitHub 写权限后可发起 PR。 |
| [v0.23.0](https://github.com/HarleenDance/argus-ai/commit/10628e85730b4a63e6409516faf1eac6e05096e9) | 按实际产物推进需求流水线 | 汇总拆解、测试、审查与人工复核结果，展示阻塞项及下一阶段。 |
| [v0.22.0](https://github.com/HarleenDance/argus-ai/commit/ad6d53e3baf52d041e937aaff8ad5f619bc16495) | 引入智能体、多模态对话和 Python 运行环境 | 为不同任务选择智能体与工具，支持图片上下文。代码执行受服务端策略控制。 |
| [v0.21.0](https://github.com/HarleenDance/argus-ai/commit/885c75e1efefd22b77c0351b7f2e0f43c9723c66) | 提供可安装的技能目录 | 浏览、安装和停用不同用途的指令型插件，团队可复用常用工作方式。 |

### 工作区、问题处理与审查

| 版本与提交 | 迭代主题 | 功能与用途 |
| --- | --- | --- |
| [v0.20.0](https://github.com/HarleenDance/argus-ai/commit/5787cc4fed3f9ca6d003a733819882db6e0a43f1) | 把文件树、编辑器与对话放在同一屏 | 选择上下文文件后可边看代码边讨论，按需连接 SSH 命令通道。 |
| [v0.19.0](https://github.com/HarleenDance/argus-ai/commit/637c2c6a9ef1068d468061c025900c4a6a3be6d0) | 分开记录补丁审核与报告复核 | 补丁通过人工审核后才能写回，整份报告另行记录复核意见。 |
| [v0.18.0](https://github.com/HarleenDance/argus-ai/commit/e0fe3f42522257e35046a30a0068b810f9a076f1) | 为问题生成修复补丁 | 根据问题和工作区文件生成修复建议，展示前后差异供人工核对。 |
| [v0.17.0](https://github.com/HarleenDance/argus-ai/commit/92a0af45c7c11fc8e3044f47fc9f586483ef589d) | 导出审查报告并批量处理问题 | 支持重跑、导出 Markdown、批量解决或重开问题，以及失败部署的重试。 |
| [v0.16.0](https://github.com/HarleenDance/argus-ai/commit/7da80d189d09b058ecbdb18e57c71dc2534c2a4e) | 集中提醒审查与部署结果 | 通过通知服务与顶栏铃铛展示新结果，支持查询未读和标记已读。 |
| [v0.15.0](https://github.com/HarleenDance/argus-ai/commit/8d7d7da06d616b4a8ecfba70f60fef72673264eb) | 切换分支、生成提交说明并交换技能 | 在 Git 面板核对分支并根据变更生成提交草稿，技能可以导入和导出。 |
| [v0.14.0](https://github.com/HarleenDance/argus-ai/commit/89744d7fd0ed59cd0fcd5906d0a9c50a66d78d66) | 嵌入离线 draw.io 画板 | 项目内编辑与保存架构图，随前端分发画板资源和第三方说明。 |
| [v0.13.0](https://github.com/HarleenDance/argus-ai/commit/ae97036d91a1f2baee7aed401b715d96f02790d4) | 让对话请求读写文件和执行工具 | 工作区支持多轮调用和差异预览，开发者可以核对工具请求与执行结果。 |
| [v0.12.0](https://github.com/HarleenDance/argus-ai/commit/f4b0415009d2078f4c4ff3f78429462154046682) | 引用文件并连接本地 Git 与终端 | 借助可选本地进程读取暂存差异和执行命令，减少在编辑器与终端之间切换。 |

### 代码审查、编辑器和运维

| 版本与提交 | 迭代主题 | 功能与用途 |
| --- | --- | --- |
| [v0.11.0](https://github.com/HarleenDance/argus-ai/commit/2e0f1567d01c25393b6528846aea351da3204d19) | 在浏览器中打开本地目录 | 通过文件系统访问接口读取授权目录，将保存的修改写回本机。 |
| [v0.10.1](https://github.com/HarleenDance/argus-ai/commit/55de8c8b8a54358ff88529bcdca703e59d79a1ae) | 按相对路径批量导入项目 | 保留目录结构，重复导入时更新已有文件。测试覆盖路径校验、批量上限与用户隔离。 |
| [v0.10.0](https://github.com/HarleenDance/argus-ai/commit/4ae85c3cf4fc3feefc957c32dd2091654342be48) | 接入个人模型配置与编辑辅助 | 允许用户配置和切换自己的兼容模型服务，界面提示当前模型是否可用。 |
| [v0.9.1](https://github.com/HarleenDance/argus-ai/commit/ced0fc9096d6314fd1301a426491728e17227bc5) | 复用对话和终端技能 | 按场景启用指令，依据反馈和高频命令调整技能，并查看变更记录。 |
| [v0.9.0](https://github.com/HarleenDance/argus-ai/commit/fae6ef7d016f9585178277528df23cc088bffc10) | 管理账号、登录审计和数据库备份 | 管理员可调整角色、停用账号和查看登录记录。补充登录与操作审计、数据库导出工具。 |
| [v0.8.0](https://github.com/HarleenDance/argus-ai/commit/7cea9d3f8d5ca52e23127b29f3d880142f017215) | 通过 WebSocket 连接 SSH 终端 | 增加主机管理、多标签终端、命令片段与计划确认，便于在排障时查阅命令记录。 |
| [v0.7.2](https://github.com/HarleenDance/argus-ai/commit/6d9f2093f844338e13c0a786ccc540e96628ae73) | 加入全宽布局与 Windows 启动器 | Electron 启动器检查 Docker 和平台健康状态，浏览器与桌面共用同一套服务。 |
| [v0.7.1](https://github.com/HarleenDance/argus-ai/commit/533fb6a6550bf7d1b559849ff39cfa6a2123121c) | 按研发流程重排导航 | 用侧栏和顶栏连接需求、编码、审查、修复和部署，便于切换工作环节。 |
| [v0.7.0](https://github.com/HarleenDance/argus-ai/commit/f9d8e5830e3a30556e49eaf7bbfd1e494fe8e284) | 在 Monaco 工作区编辑并送审 | 增加工作区文件、编辑器和选区辅助，支持对同一段代码解释、修改和送审。 |
| [v0.6.0](https://github.com/HarleenDance/argus-ai/commit/8771e5a14ca1d1db003e9c098433c7234dc251a7) | 将需求拆解、测试任务与发布演练串联 | 按需求记录验收条件、任务和测试产物，支持对话追问、发布演练与运行概览。 |
| [v0.5.2](https://github.com/HarleenDance/argus-ai/commit/9b718c897db6861fd4fb66de0bd604d15e3f55ce) | 重放审查事件，提供规则修复建议 | SSE 断线后可重放进度。未配置模型时仍能根据规则分析示例并生成修复提示词。 |
| [v0.5.1](https://github.com/HarleenDance/argus-ai/commit/7698315134604d315b7a7a734b8819250a32be7b) | 过滤衍生文件，接入 GitHub PR | 审查前过滤锁文件和压缩资源，记录截断信息。验证 Webhook 签名并支持回写审查评论。 |
| [v0.5.0](https://github.com/HarleenDance/argus-ai/commit/3e475387ec25198e6fd94356f354c446bd5300a5) | 区分个人与管理视角，展示审查进度 | 增加权限隔离测试、四步审查进度和全局命令面板，评审人能看出任务执行到哪一步。 |

### 基础阶段划分 · 无历史快照

| 版本与提交 | 迭代主题 | 功能与用途 |
| --- | --- | --- |
| [v0.4.0](https://github.com/HarleenDance/argus-ai/commit/2ec0e684aee11a79c7eddf7ae13a6c6145b5d0ff) | 问题跟踪与工作台 | 整理问题状态、统计概览和前端构建配置，方便从报告进入逐项处理。 |
| [v0.3.0](https://github.com/HarleenDance/argus-ai/commit/f96f760e42cdfaa4ce3eb559e5b439e1c4c863dc) | 代码审查与模型调用 | 整理审查数据结构、提示词、模型客户端和执行器，将 Git 差异转成结构化结论和逐项问题。 |
| [v0.2.0](https://github.com/HarleenDance/argus-ai/commit/62a4bb35d6be215b1efcd04e9fba319c673f8ee5) | 注册、登录与会话鉴权 | 整理用户模型、密码校验和令牌鉴权，让审查与任务能对应到具体账号。 |
| [v0.1.0](https://github.com/HarleenDance/argus-ai/commit/51b8fe238510f5e5e90d6b77b737006d0bb83323) | 服务骨架与数据存储 | 整理 FastAPI 健康检查、SQLAlchemy 会话、数据库初始化与容器构建文件，区分服务存活和数据库就绪。 |
