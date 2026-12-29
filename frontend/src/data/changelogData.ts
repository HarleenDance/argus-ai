import { SimulatedRelease } from '../types';

export interface ChangelogItem {
  type: 'feat' | 'fix' | 'perf' | 'security';
  text: string;
  pr: string;
}

export interface ChangelogRelease {
  version: string;
  title: string;
  date: string;
  isMajor: boolean;
  isLive?: boolean;
  isSimulated?: boolean;
  summary: string;
  items: ChangelogItem[];
}

export const CURRENT_VERSION = 'v0.60.1';

export const CHANGELOG_RELEASES: ChangelogRelease[] = [
  {
    version: 'v0.60.1',
    title: 'AI 工作区新增 Git 合并冲突可视化一键合并器',
    date: '2026-12-29',
    isMajor: false,
    isLive: true,
    summary: '支持 Git 面板一键合并分支、自动识别未合并冲突文件并在主编辑器内以绿/琥珀/蓝色高亮冲突块，提供逐块与批量「采用当前 / 采用传入 / 保留两者 / AI 智能合并」、一键暂存标记已解决与完成合并提交，覆盖全部 4 端本地执行引擎与只读沙箱防越权。',
    items: [
      { type: 'feat', text: '编辑器可视化冲突合并栏（ConflictResolverBar）：支持标准 2-way 与 diff3 3-way 冲突标记、上一处/下一处快速定位、单块或批量采纳、一键填入 AI 助手智能合并，清空冲突后可一键保存并执行 git add。', pr: 'workspace' },
      { type: 'feat', text: 'Git 面板冲突优先区与分支合并流：新增合并分支选择器、拉取分叉时显式进入合并、放弃合并（git merge --abort）与完成合并提交（git commit --no-edit），拒绝以连字符开头的分支名防参数注入。', pr: 'git' },
    ],
  },
  {
    version: 'v0.60.0',
    title: 'AI 工作区全面升级、零配置内嵌终端、30 天免登录缓存与高精度神经语音转写',
    date: '2026-12-28',
    isMajor: true,
    isLive: true,
    summary: 'AI 工作区新增分组智能体选择与智能生成弹窗、沙盒审批策略（手动/自动/完全访问）、左右气泡对话与代码变更高亮、悬浮极简滚动条；桌面端内置零配置同源终端与 Git 面板、DPAPI 30 天加密免登录，以及复用 BYOK 模型的高精度神经语音转写（支持智谱 glm-asr-2512、SenseVoice、Whisper 等）。',
    items: [
      { type: 'feat', text: 'AI 工作区升级：分组智能体菜单（Chat / Agent + 自定义专家 + AI 智能生成弹窗）、沙盒三级审批策略、悬浮 6px 滚动条、模型直选下拉与可视化代码变更高亮。', pr: 'workspace' },
      { type: 'feat', text: '零配置内嵌终端与 Git 面板：本地与桌面端自动接入同源执行引擎及原生流式终端，无需手动启动伴侣脚本。', pr: 'terminal' },
      { type: 'feat', text: '高精度神经语音转写（POST /api/chat/transcribe）：16kHz 降噪 WAV 实时波形录音，复用已配置 BYOK 模型自动路由 glm-asr-2512 / SenseVoice / Whisper。', pr: 'voice' },
      { type: 'feat', text: '桌面端 30 天安全免登录缓存：持久化本地 JWT 密钥并经 Windows DPAPI 加密缓存会话，重启无需重复输入密码。', pr: 'desktop' },
    ],
  },
  {
    version: 'v0.59.2',
    title: '修复项目导入后 AI 工作区加载失败、布局与保存覆盖',
    date: '2026-12-27',
    isMajor: false,
    isLive: true,
    summary: '修复本地快照与 GitHub 导入后工作区返回 500 的问题，已有项目无需重新导入。窄窗口能展开文件树与 AI 助手，保存和审查按钮不再被侧栏盖住。',
    items: [{ type: 'fix', text: '保留保存期间继续输入的文字。项目草稿按账号和目录分开，桌面文件夹访问由用户确认。', pr: 'review' }],
  },
  {
    version: 'v0.59.1',
    title: '稳定 Docker 多文件修复验证',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '修正服务端隔离执行时异常堆栈晚于结果摘要到达，导致已复现的问题偶发显示为未知。',
    items: [{ type: 'fix', text: '复现步骤保留原始异常，结果仍需通过退出状态和末尾摘要检查。此修正仅影响执行节点，Windows 安装版继续使用 v0.59.0。', pr: 'review' }],
  },
  {
    version: 'v0.59.0',
    title: 'Windows 本地安装版与独立数据目录',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '安装包内置前端、Python 服务和 SQLite，创建桌面与开始菜单入口，首次使用可离线浏览示例与公开评测。',
    items: [{ type: 'feat', text: '仅支持 Windows x64。安装版限制本地连接，默认禁用代码执行。卸载保留账号和工作区，模型服务另行配置。', pr: 'review' }],
  },
  {
    version: 'v0.58.0',
    title: '可复现公开评测与线程调用追踪',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '发布 32 条规则审查样本、8 个真实源码探针、离线交互报告和盲测评分入口。',
    items: [{ type: 'feat', text: '修复 Python 线程回调和导入别名误连，保留修正前结果。公开回归集参与调试，不能代表真实模型表现。', pr: 'review' }],
  },
  {
    version: 'v0.57.0',
    title: '从项目目录直达变更审查',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '质量工作台支持本地源码预选、GitHub 快照、最近导入和自动构图，补丁可直接带入审查草稿。',
    items: [{ type: 'feat', text: '每批最多 20 个文件、500 KB。导入和影响分析不调用模型，发送审查前仍需确认。', pr: 'review' }],
  },
  {
    version: 'v0.56.0',
    title: '双语验证中心与免登录交互示例',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '登录页、导航和质量工作台支持中英切换，无需账号或密钥即可体验边界反例与修复。',
    items: [{ type: 'feat', text: '示例在浏览器本地计算，审查结论为模拟数据。原有业务详情和服务端提示仍以中文为主。', pr: 'review' }],
  },
  {
    version: 'v0.55.0',
    title: '只分享统计摘要的可撤销链接',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '按报告创建 1–168 小时的匿名访问链接，支持独立撤销。',
    items: [{ type: 'feat', text: '公开页仅返回固定字段，排除源码、文件名、仓库、账号与模型自由文本。', pr: 'review' }],
  },
  {
    version: 'v0.54.0',
    title: '按提交导入 GitHub 源文件与模块架构导航',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '选择仓库和文件后固定提交导入本人工作区，按文件聚合调用关系。',
    items: [{ type: 'feat', text: '仅访问 GitHub API，凭证不写入仓库记录，限制文本体积并拒绝符号链接。', pr: 'review' }],
  },
  {
    version: 'v0.53.0',
    title: '仓库健康趋势和研发效能看板',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '查看近 7、30、90 天审查、重复问题、验证修复、Token 用量和估算费用。',
    items: [{ type: 'feat', text: '用配对样本计算误报与漏报，区分用户反馈、已应用补丁和经测试验证的修复。', pr: 'review' }],
  },
  {
    version: 'v0.52.0',
    title: '模型评测任务可暂停、单步与断点续跑',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '每次调用保存独立检查点，刷新后恢复同一仓库最近一次实验。',
    items: [{ type: 'feat', text: '复用已保存步骤，监测模型、样本和质证快照变化，拒绝并发重复推进。', pr: 'review' }],
  },
  {
    version: 'v0.51.0',
    title: '线上故障沉淀为回归测试与待确认样本',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '将失败用例绑定原报告新增行，修复版通过同一用例后保存个人根因和两种样本。',
    items: [{ type: 'feat', text: '仅人工确认漏报后才登记，评测样本由竞技场再次审核。', pr: 'review' }],
  },
  {
    version: 'v0.50.0',
    title: '配对评测模型与审查提示词',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '保存实验时自动比较同一批人工确认样本，按需对照检索、路由和复核配置。',
    items: [{ type: 'feat', text: '统计 P95、均价和质量变化，排除未完成配对。不会自动更换生产模型。', pr: 'review' }],
  },
  {
    version: 'v0.49.0',
    title: '可配置的审查质量门禁',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '按仓库设置风险等级、禁用文本、审查预算和证据要求。',
    items: [{ type: 'feat', text: '默认仅建议，CI 可传提交号校验并按已启用的阻断策略返回冲突。', pr: 'review' }],
  },
  {
    version: 'v0.48.0',
    title: 'API 契约变化与调用方线索',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '支持比较 OpenAPI 3 JSON 中的接口、参数、成功响应和枚举变化。',
    items: [{ type: 'feat', text: '可选工作区按路径查找潜在调用方，拒绝外部引用及未支持的复杂结构。', pr: 'review' }],
  },
  {
    version: 'v0.47.0',
    title: '多文件修复预览、验证与整批写入',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '支持编辑本人工作区同级 Python 模块和测试，也可按需请求模型草稿。',
    items: [{ type: 'feat', text: '基线、复现、修复和原测试全部满足预期后才允许批准，快照变化拒绝写入。', pr: 'review' }],
  },
  {
    version: 'v0.46.0',
    title: '同一 PR 按文件增量审查',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '对照本人同一 PR 的两次提交，保留未处理文件与可定位的关联调用。',
    items: [{ type: 'feat', text: '默认全量审查，增量模式只提供局部结论。未再报告的问题标为待复验。', pr: 'review' }],
  },
  {
    version: 'v0.45.0',
    title: '变异测试识别无效断言',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '对小型 Python 函数逐次替换运算符，查看仍通过的变异。',
    items: [{ type: 'feat', text: '先验证基线，排除未执行样本，并在 CI 中运行真实隔离测试。', pr: 'review' }],
  },
  {
    version: 'v0.44.0',
    title: '按业务预期主动寻找反例',
    date: '2026-12-26',
    isMajor: false,
    isLive: true,
    summary: '验证中心支持本地边界输入、模型建议与可复现的 Python 测试。',
    items: [{ type: 'feat', text: '人工核对期望值或预期异常后，只在 Docker 或独立节点执行。', pr: 'review' }],
  },
  {
    version: 'v0.43.0',
    title: '审查回放与跨模型对比',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '逐步查看变更、调用耗时、用量、检索证据与裁定。',
    items: [{ type: 'feat', text: '重跑保留原报告，在相同变更上新建单模型对比，标注统计口径。', pr: 'review' }],
  },
  {
    version: 'v0.42.0',
    title: '按复杂度与价格选择主审模型',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '新建审查可指定轻量与复杂任务模型，报告保留决策依据与估价。',
    items: [{ type: 'feat', text: '缺少单价时保守选择，执行前重新检查模型归属与配置变更。', pr: 'review' }],
  },
  {
    version: 'v0.41.0',
    title: 'GitHub PR 按仓库绑定双模型复核',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '由服务端绑定账号和复核策略，检查 PR 提交版本并去重。',
    items: [{ type: 'feat', text: '新模式默认只保存站内报告，可显式启用仅含计数的回评。', pr: 'review' }],
  },
  {
    version: 'v0.40.0',
    title: '验收条件与实现、测试证据矩阵',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '支持从个人任务导入条件或逐行填写，先预览再按需送模型核对。',
    items: [{ type: 'feat', text: '服务端校验证据引用，缺失、越界、重复或单边支持降级为待核实。', pr: 'review' }],
  },
  {
    version: 'v0.39.0',
    title: '可更正、会过期的个人缺陷记忆',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '按仓库保存人工确认的根因，支持更正、停用和有效期设置。',
    items: [{ type: 'feat', text: '新审查按需召回至多三条历史线索，在报告中标注匹配依据。', pr: 'review' }],
  },
  {
    version: 'v0.38.0',
    title: '沿变更行分析接口影响并推荐测试',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '校验改后快照并沿调用方反向追踪，逐条列出行号与路径。',
    items: [{ type: 'feat', text: '检测循环，显式提示纯删除、歧义推测和六层上限。', pr: 'review' }],
  },
  {
    version: 'v0.37.0',
    title: '多语言代码图谱与调用链浏览',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '质量工作台支持浏览函数、调用方、路由、SQL 表与关联测试。',
    items: [{ type: 'feat', text: '区分导入与名称匹配，保留歧义与跳过文件提示。', pr: 'review' }],
  },
  {
    version: 'v0.36.0',
    title: '修复后复跑测试，区分写入和真正解决',
    date: '2026-12-22',
    isMajor: false,
    isLive: true,
    summary: '完整 Python 文件可起草复现测试、隔离比较补丁前后及已有测试，允许一次失败重试。原文件变更会阻止过期补丁覆盖。',
    items: [{ type: 'feat', text: '自动关闭需验证通过并人工批准。片段或未验证补丁写入后保留问题状态。自动新增可空 validation 字段。', pr: 'review' }],
  },
  {
    version: 'v0.35.0',
    title: '修正未检出争议时的判断，增加抽检与漏报反馈',
    date: '2026-12-20',
    isMajor: false,
    isLive: true,
    summary: '两边均未报问题时不计算一致度。开启质证后可对变更随机抽检，记录证据出处和抽检依据，新增疑点可回流质证。',
    items: [{ type: 'feat', text: '证据不足时最多追加一次重查，仍受原预算限制。本人登记漏报后 30 天内，同仓库后续复核使用更严格门槛。数据库自动补充可空反馈时间字段。', pr: 'review' }],
  },
  {
    version: 'v0.34.0',
    title: '按风险和预算分配复核资源，比较初审与复核结果',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '为单次审查设置条数、调用次数、时间和 Token 停止阈值，支持按账号开放。竞技场可修订人工标注，并列比较相同初审输出在复核前后的质量与开销。',
    items: [{ type: 'feat', text: '单次审查默认不复核。Token 按响应累加，最后一次可能超出阈值。已有部署需同步 APP_VERSION 并重启后端，首次启动自动补充可空字段。', pr: 'review' }],
  },
  {
    version: 'v0.33.0',
    title: '在报告里查看质证时间线和代码引用',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '新建审查可选第二模型和质证目录。报告可逐项查看质疑、证据、判断、额外耗时与估算费用，点击关联编号跳转。',
    items: [{ type: 'feat', text: '竞技场展开运行记录可查看质量指标。没有模型价格时不把空估值当作实际免费。', pr: 'review' }],
  },
  {
    version: 'v0.32.0',
    title: '用代码证据区分重复和关联问题',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '只自动合并位置、风险与描述等相同且锚点核验通过的重复项。对一组可能相关的问题查找调用证据，保留不同影响。',
    items: [{ type: 'feat', text: '模型建议合并但位置或影响不同的条目只做关联。没有证据时保持独立，最多追加一次关联判断。', pr: 'review' }],
  },
  {
    version: 'v0.31.0',
    title: '对高风险争议执行一轮质疑、举证与决策',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '优先复查严重问题，使用受约束的结构化响应和本地证据编号。没有新证据立即停，业务规则不明时保留人工确认。',
    items: [{ type: 'feat', text: '单轮最多增加三次质证调用，默认不开启。启用后会向主审和复核模型发送相关代码片段。', pr: 'review' }],
  },
  {
    version: 'v0.30.0',
    title: '在指定工作区检索函数与调用位置',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '对所选目录建立只读快照，用 Python AST 找定义和调用点，用文本检索其他语言。核对改动行和上下文后才接受锚点。',
    items: [{ type: 'feat', text: '仅读取本人的虚拟工作区，过滤常见敏感内容。快照校验无法证明目录与远程提交完全一致。', pr: 'review' }],
  },
  {
    version: 'v0.29.0',
    title: '为单次审查选择独立的第二模型',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '仅向本人指定的不同模型发送预处理后的差异。任一方独有的问题保留并标记待确认，复核超时保留主审报告。',
    items: [{ type: 'feat', text: '默认关闭。启动时为 reviews 增加两个可空 JSON 字段，旧数据无需重写。复核会额外消耗模型额度。', pr: 'review' }],
  },
  {
    version: 'v0.28.0',
    title: '用人工确认的样本衡量审查质量',
    date: '2026-12-19',
    isMajor: false,
    isLive: true,
    summary: '模型竞技场按文件、类别和行号逐条匹配，增加精确率、召回率、人工确认率、重复率、干净样本误报率与结论准确率。',
    items: [{ type: 'feat', text: '统计只计入有标注且未降级的有效样本，分母为空时不显示分数。历史运行需重新评测。', pr: 'review' }],
  },
  {
    version: 'v0.27.0',
    title: '项目空间、双人验收与 GitHub Actions 联动',
    date: '2026-12-18',
    isMajor: true,
    isLive: true,
    summary:
      '团队可以共享需求、分派和复核任务，按同一份提交与测试凭证验收。新一轮 CI 到来时，旧的确认需要复验。',
    items: [
      { type: 'feat', text: '按项目管理成员和共享范围，汇总待办、测试结果与验收进度，导出晨会简报。', pr: 'projects' },
      { type: 'feat', text: '执行人提交凭证，需求负责人确认或退回。绑定 GitHub Actions 后同步运行编号与提交 SHA。', pr: 'handoffs' },
      { type: 'feat', text: '批量生成测试草案，检索历史决策，预览群通知。在 VS Code 或 JetBrains 中复制暂存差异。', pr: 'team' },
      { type: 'security', text: 'Compose 默认只监听本机，关闭 Python 执行。需要运行时可接入独立执行节点。', pr: 'runner' },
    ],
  },
  {
    version: 'v0.26.0',
    title: 'AI 结对编程工作台：行内补全 / @codebase / 项目规则 / Composer / Builder + 智能下一步与指令库 + 团队协作',
    date: '2026-12-15',
    isMajor: false,
    isLive: true,
    summary:
      '平台从「研发流水线」进化为「平替 WorkBuddy / Trae / Cursor 的 AI 结对工作台」：编辑器获得 Tab 行内补全（幽灵文本，光标前后缀上下文 + RAG 知识注入，节流防抖可开关）；聊天框 @codebase 一键全库检索，最相关代码摘要自动注入对话；项目规则（AGENTS.md）把团队规范强制注入全部 AI 生成面并可在线维护；Composer 以多文件 diff 提案方式批量修改代码、逐文件审阅写入或放弃；Builder 把整个需求的 TDD 产物一键落盘为 {需求}/src|tests 真实目录树（重复执行原地 upsert 并自动迁移旧平铺文件）；需求详情新增「智能下一步」——零 LLM 的确定性建议链（拆解 → TDD 缺口 → 管道推进 → 审查修复）直指此刻最该做的事；自定义指令库沉淀常用 prompt，聊天框一键插入并统计使用次数；团队侧补齐任务分配/截止日/我的待办、AI 日报周报（Markdown 导出）、通知中心升级（任务到期/里程碑/管道推进自动提醒 + 来源标签）与今日工作台四卡聚合，一站式开启每一天。',
    items: [
      {
        type: 'feat',
        text: 'Tab 行内补全（Cursor 平替）：LLM 补全端点（光标前后缀上下文 + 语言感知 + 知识注入，未配置模型降级空建议不报错）+ Monaco InlineCompletionsProvider 幽灵文本（Tab 接受 / Esc 忽略，输入节流防抖，设置页开关）',
        pr: '#351',
      },
      {
        type: 'feat',
        text: '@codebase 全库检索（Cursor 平替）：工作区文件与 compose 产物全量 RAG 索引；聊天输入框 @codebase 触发词全库检索（标题/内容/语言多维召回），最相关代码摘要化注入对话上下文，命中数与模式前端提示',
        pr: '#352',
      },
      {
        type: 'feat',
        text: '项目规则 AGENTS.md（Cursor 平替）：ProjectRule 服务（规则条目 + AGENTS.md 全文生成/下载）+ 5 个 AI 生成 builder（SDD 拆解/TDD 测试/实现/审查/补全）自动注入项目规则 + 规则管理页（增删改查一键插入模板）',
        pr: '#353',
      },
      {
        type: 'feat',
        text: 'Composer 多文件编辑（Cursor 平替）：compose 端点按自然语言指令产出多文件 diff 提案（含依赖文件上下文）+ 前端提案面板逐文件审阅——写入工作区 / 放弃单文件，产物自动进 RAG 索引',
        pr: '#354',
      },
      {
        type: 'feat',
        text: 'Builder 落盘（Trae 平替）：POST /workspace/builder/write 把需求下全部任务的 TDD 产物一键写入 {需求}/src|tests 真实目录树（文件名 task{序号}_{标题}.{语言后缀}）；重复执行按 (owner, task, slot) upsert 原地刷新并迁移早期平铺导入的路径；空槽位计入 skipped 不中断；需求详情「Builder 一键落盘」按钮 + 结果横幅',
        pr: '#355',
      },
      {
        type: 'feat',
        text: '智能下一步（Trae 平替）：next_step_service 确定性建议链（无任务→拆解；TDD 缺口→生成测试/实现/跑测/自愈；全完成→送审；审查 open 问题→修复；人工门禁→复核；gate/testing→推进；release→发 PR；兜底 all_done）+ GET /requirements/{id}/next-steps + 需求详情「智能下一步」卡片（最多 3 条，一键跳转对应任务卡/管道区/审查页）',
        pr: '#356',
      },
      {
        type: 'feat',
        text: '自定义指令库（Trae 平替）：Instruction ORM（owner 级唯一名 + usage_count 使用计数）+ CRUD 端点（重名 409 引导走更新）+ /instructions 管理页（创建/编辑/删除/使用徽标）+ 聊天输入框与助手面板可复用指令选择器（懒加载，点选插入并计数）',
        pr: '#357',
      },
      {
        type: 'feat',
        text: '任务分配与我的待办（WorkBuddy 平替）：RequirementTask.assignee/due_date + PATCH 更新端点（鉴权隔离）+ 我的待办视图（按 owner/assignee 聚合，逾期高亮）+ 需求详情任务卡指派与截止日编辑',
        pr: '#358',
      },
      {
        type: 'feat',
        text: 'AI 日报周报（WorkBuddy 平替）：daily_report service 聚合当日需求/任务/测试/审查/发布事实生成结构化日报（LLM 可用加 AI 点评，未配置降纯事实版）+ /daily-reports 页（日/周切换、指标卡、Markdown 一键导出）+ 侧边栏/命令面板/面包屑入口',
        pr: '#359',
      },
      {
        type: 'feat',
        text: '通知中心升级：reminder_service 定时扫描任务到期/里程碑临近/管道阶段推进（结果持久化去重，不重复打扰）+ 铃铛轮询挂载 + 通知列表来源标签（task_due/pipeline/review/system）着色区分',
        pr: '#360',
      },
      {
        type: 'feat',
        text: '今日工作台 Dashboard：今日聚焦四卡聚合——我的待办（逾期/今日到期）、Token 配额用量、失败洞察（自愈建议入口）、最新日报；一屏纵览当日状态，快速跳转对应页面',
        pr: '#361',
      },
    ],
  },
  {
    version: 'v0.25.0',
    title: 'SDD 文档工厂 + 黄金评估集与模型竞技场 + Prompt 自进化 + 配额与备份',
    date: '2026-12-14',
    isMajor: false,
    isLive: true,
    summary:
      '把「需求工厂」升级为完整的 SDD 文档工厂：模板库（3 套预置 + 自定义）与关键字 AI 生成章节，设计文档可在线编辑、一键转需求并全文进 RAG 索引；新增黄金评估集与模型竞技场——跨 Provider 配置对打、Elo 式排行榜、人工确认的黄金样本一键导出 OpenAI 微调 JSONL；Prompt 自进化闭环把失败遥测聚合为 LLM 诊断建议，人工采纳后写入知识库进入 RAG 注入；管理员可为用户设置月度 Token 配额（超限降级或拦截、不重复计费）并在用量看板多维透视；全量 JSON 备份（13 张业务表、密钥永不导出）+ 定时快照调度；内置帮助中心一站式速查。',
    items: [
      {
        type: 'feat',
        text: 'SDD 模板库：SddTemplate ORM（模板名/描述/章节结构 JSON/是否预置）+ 启动时 seed 3 增预置模板（轻量/标准/完整）+ 模板 CRUD 端点（预置模板只读防删）+ SDD 工厂页模板选择器',
        pr: '#341',
      },
      {
        type: 'feat',
        text: '关键字生成 SDD 文档：SddDocument ORM（关键字/标题/章节内容/模板引用）+ LLM 逐章节生成（未配置模型时降级为结构化草稿）+ 章节在线编辑保存 + 一键「转为需求」+ SddFactoryPage 全流程 UI',
        pr: '#342',
      },
      {
        type: 'feat',
        text: 'SDD 文档与拆解整合：convert 序列化全文（章节结构 + 修订内容）写入 requirement.description，供既有 SDD 拆解流水线消费，并自动进入 RAG 索引供后续生成检索',
        pr: '#343',
      },
      {
        type: 'feat',
        text: '黄金评估集 + 模型竞技场：EvalCase/EvalRun ORM + 竞技场对决（同一需求分别投给两个 Provider 配置，任务完成度/测试通过率/审查结论综合计分）+ 排行榜 + 对决产物自动沉淀候选样本 + 人工确认转黄金级 + ArenaPage（发起对决/排行榜/样本管理）',
        pr: '#344',
      },
      {
        type: 'feat',
        text: '微调数据集导出：黄金样本导出为 OpenAI 微调 JSONL（messages 格式，含系统/用户/助手三轮）；非黄金样本拒绝导出保证训练数据质量',
        pr: '#345',
      },
      {
        type: 'feat',
        text: '用量配额与看板：User.monthly_token_quota（NULL 不限）+ 月度聚合门禁（quota_exceeded 记录不重复计费；超限按配置走降级或抛错）+ 用量看板端点（月窗口/自定义窗口/按模型含降级次数/按操作/按日）+ StatsPage 用量面板 + AdminUserPage 配额列（留空清空恢复不限）',
        pr: '#346',
      },
      {
        type: 'feat',
        text: 'Prompt 自进化建议：失败遥测（降级/报错/配额拦截）按操作聚合去重 → LLM 生成失败模式诊断与 Prompt 改进建议 → PromptInsight 持久化（pending/adopted/dismissed）→ 人工采纳写入知识库（source=prompt_evolution）自动 RAG 索引注入后续生成 + OpsPage 进化面板（窗口切换/采纳/忽略/删除）',
        pr: '#347',
      },
      {
        type: 'feat',
        text: '数据备份与导出：13 张业务表全量 JSON 导出（剥离密码哈希，密钥凭据表整表排除，meta 注明排除清单）+ 磁盘快照（argus-backup-时间戳.json，按 mtime 降序保留 N 份自动裁剪）+ 后台调度器（间隔下限 300s，随 lifespan 启停）+ AdminUserPage 备份面板（立即备份/导出/快照列表）',
        pr: '#348',
      },
      {
        type: 'feat',
        text: '内置帮助中心：HelpPage（快速上手五步 / 十项核心概念速查 / 最佳实践 / 8 条 FAQ 折叠）+ 路由、侧边栏、命令面板与面包屑全入口',
        pr: '#349',
      },
    ],
  },
  {
    version: 'v0.24.0',
    title: 'RAG 记忆 + 覆盖率门禁 + 自愈修复回路 + GitHub 主动 PR',
    date: '2026-12-14',
    isMajor: false,
    isLive: true,
    summary:
      '平台从「按次生成」升级为「越用越聪明的研发闭环」：RAG 检索增强把历史任务、代码审查报告与 TDD 失败教训向量化沉淀（pgvector/JSON 双模式，无 embedding 时自动降级关键词检索），SDD 拆解与 TDD 生成时自动检索注入最相关的知识上下文；沙盒 runner 通过 sys.settrace 实测行覆盖率并回写任务，发布门禁新增覆盖率检查（低于阈值阻塞、无数据告警不误伤降级环境）；测试失败自动沉淀教训，任务级自愈回路一键完成「失败感知重生成 → 沙盒重测 → 恢复后自动重送审」；一键把 TDD 产物推送到 GitHub 新分支并开 PR，AI 审查结论自动回写为 PR 评论；需求详情新增任务依赖图（DAG），状态/测试/覆盖率一屏纵览。',
    items: [
      {
        type: 'feat',
        text: 'RAG 检索增强：RagChunk 知识块表（pgvector 镜像 + JSON embedding 降级）+ llm.embed_texts 封装；rag_service 索引/检索（余弦相似 + 无向量时关键词降级）/build_rag_context 全 best-effort 不阻塞主流程；SDD 拆解与 TDD 测试/实现生成自动检索注入（source_type 过滤），相关度与命中模式写入前端提示',
        pr: '#331',
      },
      {
        type: 'feat',
        text: '覆盖率进门禁：沙盒 TDD runner 用 sys.settrace 实测实现模块行覆盖率（TDD-COVERAGE marker 回传，静态降级无数据不误报）；RequirementTask.last_coverage_percent 回写（重生成测试时清空旧值）；发布门禁新增 coverage 检查——平均行覆盖率低于 GATE_COVERAGE_MIN(60%) 阻塞、无覆盖率数据仅 warn 不卡降级环境；任务卡与测试明细展示行覆盖率徽标',
        pr: '#332',
      },
      {
        type: 'feat',
        text: '自愈修复回路：run-tests 失败自动把「任务 + 验收标准 + 失败输出」沉淀为 tdd_failure 教训进 RAG；POST /tasks/{id}/auto-heal 失败感知重生成（最近失败输出注入 prompt，针对性消除失败用例）→ 沙盒重测 → 修复成功且需求曾送审时自动重送审；409 前置校验（无产物/无失败记录），任务卡失败态一键「自愈修复」按钮 + 结果横幅（覆盖率/重送审链接/说明）',
        pr: '#333',
      },
      {
        type: 'feat',
        text: 'GitHub 主动 PR：github_service 新增 get_default_branch/create_branch（幂等）/commit_file（contents API）/create_pull_request（422 时复用已开 PR）；POST /pipeline/submit-pr 把全部 TDD 产物逐文件推送到 argus/req-* 新分支并开 PR（PR 描述携带任务/测试/覆盖率摘要），创建带 repo/branch/pr_number 元数据的关联审查——AI 审查完成后结论自动回写为 PR 评论（复用既有回写链路）；需求详情仓库输入框 + 推送按钮 + PR 结果横幅',
        pr: '#334',
      },
      {
        type: 'feat',
        text: '任务依赖图（DAG）：需求详情任务列表新增节点链视图——每个任务一节点（状态色环 + 序号 + 标题 + 测试通过/失败/未跑 + 覆盖率徽标），第一个未完成任务高亮为当前焦点，横向滚动适配长链路',
        pr: '#335',
      },
      {
        type: 'fix',
        text: '修复一键流水线测试明细执行模式标签笔误（executed→sandbox，与后端实际返回 sandbox/static_fallback/static 对齐）',
        pr: '#336',
      },
    ],
  },
  {
    version: 'v0.23.0',
    title: '研发流水线一体化：需求 → SDD → TDD → 审查 → 门禁 → 发布',
    date: '2026-12-14',
    isMajor: false,
    isLive: true,
    summary:
      '把此前各自独立的 SDD 拆解、TDD 生成、AI 审查、人工复核、部署发布缝合成一条七阶段流水线（需求 → 设计拆解 → 测试先行 → AI 审查 → 人工门禁 → 测试验证 → 版本发布）：阶段基于事实推进（只进不退），一键流水线自动完成「拆解 → 逐任务 TDD → 沙盒真实跑测 → 自动送审」；发布前必须通过五项质量门禁（任务全部完成、单元测试全绿、AI 审查通过、人工门禁批准、无严重未决问题）；发布自动生成版本号（v1.0、v1.1…）并携带门禁快照，出问题可一键回滚到上一成功版本；团队知识库让平台越用越强——规范/教训/模式注入全部 AI 生成面，人工驳回的审查自动沉淀为教训。',
    items: [
      {
        type: 'feat',
        text: '七阶段流水线：Requirement.pipeline_stage（requirement→sdd→tdd→review→gate→testing→release）基于事实推导（拆解产物/测试代码/任务状态/审查结论/人工复核）只进不退；POST /pipeline/advance 一键推进并在条件不满足时返回中文原因（先拆解/先生成测试/先送审/人工未批准/门禁未过）',
        pr: '#321',
      },
      {
        type: 'feat',
        text: '一键流水线 POST /pipeline/auto：无任务先 SDD 拆解，逐任务生成测试+实现，每个任务真实跑测后汇总 test_runs（真实执行/降级双模式明细），全部通过自动组装 TDD 产物为统一 diff 送 AI 审查；发布质量门禁 GET /pipeline/gate 返回结构化 GateReport（五检查 pass/fail + 阻塞项 + 最近关联审查摘要）',
        pr: '#322',
      },
      {
        type: 'feat',
        text: '沙盒真实测试：任务 run-tests 在临时目录真实执行 TDD 测试对（python -I 隔离、超时强杀、语法/第三方导入/异步用例自动降级静态契约校验，绝不误报），部署 build 步骤对需求全部任务真跑测试并汇总执行明细',
        pr: '#323',
      },
      {
        type: 'feat',
        text: '门禁版本发布与回滚：POST /pipeline/release 门禁通过才可发布（409 返回阻塞详情），自动版本号 v1.0/v1.1…，部署携带 gate_summary 发布快照（检查清单+关联审查）；POST /deployments/{id}/rollback 标记当前版本 rolled_back 并生成携带回滚快照（source/target/target_version）的新部署走完整审计流水线',
        pr: '#324',
      },
      {
        type: 'feat',
        text: '团队知识库（越用越强）：TeamKnowledge 三类条目（规范/教训/模式）+ 四种来源（人工/人工驳回/审查问题/TDD 失败）；启用条目注入 SDD 拆解、TDD 生成与代码审查 prompt（最多 8 条），usage_count 统计注入次数；人工驳回审查自动沉淀教训（同审查去重）；/api/knowledge 全套 CRUD 按账号隔离',
        pr: '#325',
      },
      {
        type: 'feat',
        text: '审查与需求双向关联：Review 增加 requirement_id（流水线送审 source=pipeline），审查列表支持 ?requirement_id= 过滤；前端需求详情成为流水线编排中枢——七阶段进度条、一键流水线、提交审查、推进阶段、门禁通过才可用的发布面板（环境+SSH 主机）、五检查门禁面板、关联审查列表；新建团队知识库页面（三类 tab/启停/行内编辑/注入次数），部署页版本徽标+门禁快照+回滚按钮，报告页支持需求关联过滤',
        pr: '#326',
      },
      {
        type: 'fix',
        text: '修复知识库列表 500（sqlalchemy func 未导入）与流水线发布接口状态码（200→201，与部署创建语义对齐）',
        pr: '#327',
      },
    ],
  },
  {
    version: 'v0.22.0',
    title: 'Agent 平台 + 多模态对话 + 服务端沙盒',
    date: '2026-12-14',
    isMajor: false,
    isLive: true,
    summary:
      '对话升级为多模态智能体平台：内置 4 个预置 Agent（代码审查官/Python 导师/运维工程师/架构师），对话输入框下拉框即可选定接管人设与工具集；插件市场新增「智能体」分类，agent 型插件一键安装后进入对话下拉框，卡片与已安装列表提供「去对话」直达跳转；平台 Agent 可调用服务端受限 Python 沙盒（隔离执行、5 秒超时、输出截断、全量审计）并在同一轮对话内最多两轮「执行 → 回喂」闭环；对话支持上传附件（文本文件提取内容进入上下文、图片走多模态 vision 输入，未配置模型时降级确认收到），并支持浏览器语音识别输入。',
    items: [
      {
        type: 'feat',
        text: 'Agent 平台：AgentProfile 模型 + 4 个预置 Agent（人设+工具集，内置 sandbox_run）+ 自定义 Agent 创建/启停/删除（/api/agents 全套接口，按用户隔离）；对话输入框下拉框选定 agent，user 消息持久化 agent_key，人设注入系统提示',
        pr: '#311',
      },
      {
        type: 'feat',
        text: '服务端沙盒：sandbox_run 工具在受限环境执行 Python（python -I 隔离模式、5 秒超时强杀、输出截断 4000 字符、代码长度 ≤5000、禁交互输入、全量审计日志）；chat 服务端循环最多两轮「模型请求工具 → 沙盒执行 → 结果回喂 → 生成结论」，回复尾注标记执行次数',
        pr: '#312',
      },
      {
        type: 'feat',
        text: '多模态附件：对话支持上传文件（≤4 个）——文本类提取内容拼接进模型上下文、图片转 OpenAI 兼容 image_url vision 输入；user 消息持久化附件元数据并显示附件标签；未配置模型时降级回复确认「已收到附件」',
        pr: '#313',
      },
      {
        type: 'feat',
        text: '市场智能体插件：目录新增「智能体」分类（sql-analyst/algo-solver/data-wrangler/tech-writer-agent）；安装前透明预览人设与工具集；安装生成 AgentProfile（source=market）进入对话下拉框，安装卡片与已安装列表提供「去对话」跳转并自动选定；卸载走市场（/api/agents 直接删除返回 409 引导）',
        pr: '#314',
      },
      {
        type: 'feat',
        text: '语音识别输入：对话输入区新增麦克风按钮（Web Speech API），点击开始中文语音识别、识别结果自动写入输入框、再次点击结束；不支持语音识别的浏览器给出明确提示',
        pr: '#315',
      },
    ],
  },
  {
    version: 'v0.21.0',
    title: '插件市场：DeepSeek Harness 式市场交互 + 技能即插即用',
    date: '2026-12-14',
    isMajor: false,
    isLive: true,
    summary:
      '参考 DeepSeek Harness 的「Everything is a Plugin」市场交互形态（不引入其 JS 插件运行时，复用平台技能体系保证安全）：内置 12 个精选插件、6 大分类，支持目录浏览/分类筛选/关键词与 AI 双搜索；安装前可透明预览插件将注入的每个技能与完整提示词（纯提示词注入、无代码执行）；一键安装即把技能装进技能中心并注入对话/审查/终端全部 AI 面，停用/卸载即时生效，目录更新提供重装更新入口。',
    items: [
      {
        type: 'feat',
        text: '插件市场后端：内置插件目录常量（12 插件 × 6 分类：代码审查/编码规范/测试/安全/运维/文档）+ PluginInstall 安装记录（owner+slug 唯一约束）；浏览支持关键词搜索、分类筛选、热门/最新/名称三种排序，安装计数 = 目录基数 + 全局真实安装数',
        pr: '#301',
      },
      {
        type: 'feat',
        text: '一键安装与透明预览：安装前可查看插件捆绑技能的完整提示词（DSH 式透明：纯提示词注入、无代码执行）；安装把技能复制进用户技能中心（source=market、默认启用），即时注入 AI 对话/审查/智能终端；同版本重复安装返回 409，目录版本升级时提示更新（重装自动替换旧技能）',
        pr: '#302',
      },
      {
        type: 'feat',
        text: '已安装管理：启停开关一键控制插件全部技能的注入与停止（与技能中心同步）；卸载两步确认并精确移除安装产生的技能；安装/启停/卸载全部按账号隔离（跨用户操作 403）',
        pr: '#303',
      },
      {
        type: 'feat',
        text: 'AI 搜索：用你自己配置的 BYOK 模型从目录中挑选插件（直接描述需求即可，operation=market_search）；未配置模型时自动降级为确定性关键词打分排序，全程可用',
        pr: '#304',
      },
      {
        type: 'feat',
        text: '插件市场页：发现/已安装双 tab、分类 pill、DSH 式安装确认对话框（每个技能的说明与完整提示词折叠预览 + 透明度提示条）、启停 toggle、卸载两步确认、更新入口；侧边栏「智能辅助」新增「插件市场」入口',
        pr: '#305',
      },
    ],
  },
  {
    version: 'v0.20.0',
    title: '融合式工作区：WaLiCode 同屏布局 + 云端 SSH 命令通道',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '工作区升级为 WaLiCode 式融合布局：文件树、Monaco 编辑器与 AI 对话面板在同一屏幕共存，无需模式切换即可「边写边聊」。文件树行内勾选即把文件加入对话上下文，编辑器文件级 assist（解释/优化/修复/注释）并入对话面板快捷区，Agent 可通过云端 SSH 主机远程执行命令，完整走通「编辑 → Diff 确认 → 提交审查 → 问题 → 修复 → 审核」平台全流程。',
    items: [
      {
        type: 'feat',
        text: '融合式布局：左文件树 + 中 Monaco 编辑器 + 右 AI 对话面板三栏常驻同屏，移除 IDE/对话二元模式切换；@ 引用、Agent 开关、Diff 确认卡片、架构图/分析/审查快捷动作全部收进右栏对话面板',
        pr: '#291',
      },
      {
        type: 'feat',
        text: '云端 SSH 命令通道：Agent 的 run_command 在云端模式通过所选 SSH 主机远程执行（POST /api/terminals/hosts/{id}/commands，classify_command 危险命令拦截/确认命令拒绝 + 全量审计）；未选主机时工具列表自动移除 run_command；本地模式仍走本地伴侣进程',
        pr: '#292',
      },
      {
        type: 'feat',
        text: '项目级分析报告：POST /api/workspace/analyze 收集工作区项目文件（每文件 4000 字、60 文件、总 60000 字预算），LLM 生成固定 5 章节 Markdown 报告（技术栈/模块结构/业务逻辑/依赖关系/风险建议），可选保存为 analysis/PROJECT_ANALYSIS.md（重复分析 upsert 不重复、排除自引用）；LLM 失败降级为确定性目录树报告',
        pr: '#293',
      },
      {
        type: 'feat',
        text: '无文件上下文对话：发送不再要求先打开文件——会话标题与上下文自动适配；文件树行内勾选的文件随消息拼接进上下文（上限 8 个），与 @ 引用去重合并',
        pr: '#294',
      },
      {
        type: 'feat',
        text: '快捷动作与文件级 assist 入驻对话面板：快捷动作行提供「生成架构图」（自动填充 Agent 指令写 diagrams/board.drawio）、「项目分析报告」（报告横幅内嵌折叠查看 + 落库刷新文件列表）、「提交 AI 审查」（复用审查闭环并展示报告链接）；编辑器解释/优化/修复/注释网格与自定义指令输入一并迁入',
        pr: '#295',
      },
    ],
  },
  {
    version: 'v0.19.0',
    title: '人工审核双闭环：补丁审核门禁与报告人工复核',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '为 AI 生成的内容加上人工把关：自动修复补丁必须先经人工审核通过才能写回工作区（可留审核意见、驳回需重新生成，重新生成自动重置审核状态）；审查报告完成后支持人工复核整体结论（通过/驳回 + 意见，记录复核人与时间，重跑自动清空）。AI 负责「产」，人负责「定」，形成完整的 AI 生产 + 人工审核双闭环。',
    items: [
      {
        type: 'feat',
        text: '补丁审核门禁：新增 POST /api/issues/{id}/auto-fix/review（verdict=approved/rejected + 意见 ≤2000 字），fix.review_status 走 unreviewed→approved/rejected 生命周期；apply 端点对非 approved 补丁返回 409，审核可重复提交直到补丁被应用（applied 后 409）',
        pr: '#281',
      },
      {
        type: 'feat',
        text: '审核抽屉：AutoFixDrawer 新增审核面板——审核状态徽章（待审核灰/已通过绿/已驳回红）、上次审核意见展示、意见输入与通过/驳回按钮；「应用到工作区」按钮仅在人工审核通过后出现；重新生成修复自动重置审核状态并再次锁定',
        pr: '#282',
      },
      {
        type: 'feat',
        text: '报告人工复核：新增 POST /api/reviews/{id}/manual-review（通过/驳回 + 意见 ≤2000 字），记录复核人、复核时间与意见（manual_review_status/comment/reviewer_id/reviewed_at）；仅 completed 状态报告可复核，复核结论可覆盖，重跑审查自动清空复核状态',
        pr: '#283',
      },
      {
        type: 'feat',
        text: '复核 UI：报告详情页新增「人工复核」按钮（仅已完成报告可用）与复核状态徽章（人工复核通过/驳回 + 时间悬浮提示）；复核弹窗展示 AI 结论参考（结论徽章/评分/问题数/摘要）、已有结论覆盖提示、通过/驳回双卡片选择与意见输入',
        pr: '#284',
      },
      {
        type: 'feat',
        text: '通知与守卫：补丁审核、报告复核完成均推送通知（通过=success/驳回=warning）；四层守卫——ghost 404、越权 403、状态非法 409（生成中/运行中/失败/已应用）、verdict 非法 422；复核历史与状态在报告列表/详情 API 全量暴露',
        pr: '#285',
      },
    ],
  },
  {
    version: 'v0.18.0',
    title: 'AI 自动修复：问题一键生成修复代码并写回工作区',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '问题闭环再进一步：为每个审查问题提供 AI 自动修复。LLM 读取问题上下文（优先匹配工作区同名文件的完整内容，否则用缺陷片段）生成修复代码与说明，双列对比原缺陷代码与修复后代码，确认后一键写入工作区（覆盖原文件或落到 autofix/ 目录）并自动把该问题标记为已处理；LLM 失败时自动降级为确定性 TODO 模板。',
    items: [
      {
        type: 'feat',
        text: '自动修复生命周期：POST /api/issues/{id}/auto-fix 发起生成（后台任务 pending→running→completed/failed，2 秒轮询）、GET 状态查询、POST /auto-fix/apply 写回工作区；每问题一条修复记录，可随时重新生成',
        pr: '#271',
      },
      {
        type: 'feat',
        text: '双上下文模式：问题文件在工作区能按同名匹配到且内容非空时用完整文件上下文（apply 整体覆盖原文件），否则用缺陷证据片段（apply 新建 autofix/ 目录文件）；自动识别 .py/.ts/.tsx/.js/.jsx/.go/.java 等语言',
        pr: '#272',
      },
      {
        type: 'feat',
        text: '修复对比抽屉：模型/置信度/降级标记/上下文模式徽章、修复说明、原缺陷代码（红）与修复后代码（绿）对比视图、复制代码、应用后显示写入位置；修复应用成功自动把问题标记为已处理并同步列表计数',
        pr: '#273',
      },
      {
        type: 'feat',
        text: 'BYOK 与降级：自动修复走用户启用的 BYOK provider（记录 model_used/is_fallback，usage 归入 auto_fix 操作），LLM 异常时降级为确定性 TODO 注释模板（低置信度标记）而非失败；生成完成/失败自动推送通知',
        pr: '#274',
      },
      {
        type: 'feat',
        text: '入口覆盖：问题中心与审查报告详情页的问题卡片新增「AI 自动修复」按钮，与既有「生成 AI 修复提示词」并列；409 守卫（生成中重复发起、未生成先应用、失败后应用均拒绝），apply 幂等（已应用直接返回上次结果）',
        pr: '#275',
      },
    ],
  },
  {
    version: 'v0.17.0',
    title: '闭环补全：审查生命周期 · 问题批量处理 · 部署重试',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '功能审计补全：前后端契约全量对齐后补齐 6 组闭环能力——代码审查支持删除/重跑/导出 Markdown 报告；问题中心支持单选/全选与批量解决/重开；失败或回滚的部署管道一键重试；通知支持单条删除与清空已读；技能中心与管理员用户列表支持关键词搜索。',
    items: [
      {
        type: 'feat',
        text: '审查生命周期：DELETE /api/reviews/{id}（运行中 409 守卫，级联清理问题与 LLM 用量日志）、POST /{id}/rerun（清空结论与评分重新排队）、GET /{id}/export/markdown（中文报告：结论/评分/模型/Token/问题清单含证据代码块与修复建议，附件下载）',
        pr: '#265',
      },
      {
        type: 'feat',
        text: '问题批量操作：POST /api/issues/bulk 一次最多 500 条批量解决/重开（幂等，scope 外条目计入 missing 回报，不越权）；问题中心新增单选 checkbox、全选本页、批量解决/批量重开工具栏',
        pr: '#266',
      },
      {
        type: 'feat',
        text: '部署重试：POST /api/deployments/{id}/retry 仅允许 failed/rolled_back（running/succeeded 409），重置管道步骤与错误信息后重新执行；部署列表与详情页一键重试',
        pr: '#267',
      },
      {
        type: 'feat',
        text: '通知管理：DELETE /api/notifications/{id} 单条删除（403 越权守卫）、POST /clear-read 一键清空已读；铃铛下拉支持单条删除与清空已读',
        pr: '#268',
      },
      {
        type: 'feat',
        text: '关键词搜索：GET /api/skills?q= 按名称/描述/分类模糊匹配、GET /api/admin/users?q= 按用户名/邮箱/昵称模糊匹配；技能中心与管理员用户列表新增防抖搜索框',
        pr: '#269',
      },
      {
        type: 'feat',
        text: '审查详情页操作栏：重跑审查（运行中禁用）/ 导出报告 / 删除（二次确认）与 AI 讨论入口并列',
        pr: '#270',
      },
    ],
  },
  {
    version: 'v0.16.0',
    title: '消息提醒与预警中心 · 真 AI 审查全链路',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '接入真实 LLM（BYOK GLM-5.2 已验证）后，代码审查由模型逐条判断严重度与类别（SQL 注入/除零等安全漏洞真实可审出）；新增预警中心：审查结论、部署成败自动生成通知，顶栏铃铛 30 秒轮询未读红点，严重/预警事件脉冲高亮。',
    items: [
      {
        type: 'feat',
        text: '预警中心：审查完成（verdict/评分/问题数/最高严重度）、审查失败、部署成功/失败自动推送通知（info/success/warning/critical 四级），按严重度映射告警级别',
        pr: '#260',
      },
      {
        type: 'feat',
        text: '顶栏消息铃铛：未读红点计数、下拉最近 30 条、类型着色（严重红/预警黄/成功绿）、点击标记已读、一键全部已读，30 秒轮询，严重事件图标脉冲提醒',
        pr: '#261',
      },
      {
        type: 'feat',
        text: '通知 API：GET /api/notifications（unread_only 过滤）、PATCH /{id}/read、POST /read-all，用户数据严格隔离（403 守卫），管理视角全量可见',
        pr: '#262',
      },
      {
        type: 'feat',
        text: 'BYOK Provider 实测接入智谱 GLM-5.2（open.bigmodel.cn OpenAI 兼容端点），全流程验证：SDD 分解→TDD 生成→代码审查（审出 SQL 注入 critical + 除零 high）→AI 修复提示→部署→AI 运维洞察',
        pr: '#263',
      },
      {
        type: 'fix',
        text: '后台代码审查真正走 BYOK 模型：审查任务先以短会话解析当前用户激活的 Provider（GLM 等）再调用 LLM，model_used / is_fallback 如实上报；修复此前「已激活 Provider 仍静默走 deterministic-fallback」的假审核问题，并附回归测试守卫',
        pr: '#264',
      },
    ],
  },
  {
    version: 'v0.15.0',
    title: 'Git 分支切换 · AI 提交信息 · 技能导入导出',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      '开发工作流补全（对标 WaLiCode 的 Git 面板与 Skills 市场）：Git 面板支持分支下拉切换（checkout 白名单校验）；提交区「AI 生成」按钮把当前 diff 交给 BYOK 模型产出 Conventional Commits 一行提交信息；技能中心新增导入/导出，技能库以可移植 JSON bundle 在账号/实例间迁移，同名自动跳过。',
    items: [
      {
        type: 'feat',
        text: 'Git 分支切换：面板头部改为分支下拉（git branch 列表），选中即 checkout；local_agent 新增 branch/checkout 动作，分支名走白名单正则校验，杜绝命令注入',
        pr: '#250',
      },
      {
        type: 'feat',
        text: 'AI 生成提交信息：POST /api/chat/commit-message 把 diff（截断 20000 字符）+ 分支名交给 BYOK 模型，产出 Conventional Commits 格式一行信息并填入提交框；未配置 Provider 返回 409 明确提示',
        pr: '#251',
      },
      {
        type: 'feat',
        text: '技能导入导出：GET /api/skills/export 导出全部技能为可移植 JSON bundle，POST /api/skills/import 批量导入（1..100 条，同名跳过并回报名单）；技能中心页一键导出下载 / 粘贴导入弹窗',
        pr: '#252',
      },
    ],
  },
  {
    version: 'v0.14.0',
    title: 'draw.io 离线画板',
    date: '2026-12-13',
    isMajor: true,
    isLive: true,
    summary:
      '右栏新增「画板」面板：完整离线 draw.io（WaLiCode 同源 Apache-2.0 资产包，1184 文件 63MB，零外网请求），流程图/UML/ER/架构图随手画；画板内容持久化为项目文件 diagrams/board.drawio（本地模式写真实磁盘、云端走工作区），并与 Agent 打通——AI 可直接生成 mxGraphModel 写入画板文件。',
    items: [
      {
        type: 'feat',
        text: 'draw.io 离线画板：完整版编辑器（图形库/样式/快捷键/多页），iframe + JSON postMessage 协议嵌入，深色模式联动',
        pr: '#245',
      },
      {
        type: 'feat',
        text: '画板持久化：保存为 diagrams/board.drawio（本地模式写本地磁盘、云端模式存工作区文件），首次打开自动加载，支持导出 PNG',
        pr: '#246',
      },
      {
        type: 'feat',
        text: 'AI 生成架构图：画板工具栏「AI 架构图」一键预填提示词，Agent 用 write_file 输出 mxGraphModel XML 写入画板文件（Diff 确认后生效）',
        pr: '#247',
      },
      {
        type: 'feat',
        text: 'WaLiCode 资产融合：搬运其 drawio 离线资源包（Apache-2.0）进 frontend/public/drawio，全程相对路径加载，无 CDN 依赖',
        pr: '#248',
      },
    ],
  },
  {
    version: 'v0.13.0',
    title: 'AI Agent 化：AI 真正动手写代码',
    date: '2026-12-13',
    isMajor: true,
    isLive: true,
    summary:
      '工作区对话升级为 Agent 模式：AI 可请求 read_file / write_file / run_command 工具，前端在浏览器/本地伴侣进程真实执行并把结果回传，AI 持续多轮循环直到给出最终答案（Cursor / Claude Code 式体验）。协议为纯 prompt JSON，不依赖 function calling，任意 BYOK 模型可用。',
    items: [
      {
        type: 'feat',
        text: 'Agent 工具循环：模型回复中输出工具调用 JSON（围栏或裸对象均可），后端解析校验、前端执行、结果以 [TOOL_RESULT] 回传，循环直到最终答案；双端守卫（服务端 10 轮 / 客户端 6 步）',
        pr: '#240',
      },
      {
        type: 'feat',
        text: 'write_file 人工确认：AI 的文件修改先渲染统一 Diff（+/- 行着色），用户「应用修改 / 拒绝」后才写盘（本地模式写真实磁盘，云端模式走工作区 API）；拒绝结果同样回传给 AI 继续推理',
        pr: '#241',
      },
      {
        type: 'feat',
        text: 'read_file / run_command 自动执行：读取任意项目文件（本地磁盘 / 云端工作区）、本地模式经伴侣进程在项目目录真实执行命令（exit code + stdout/stderr 回传）',
        pr: '#242',
      },
      {
        type: 'feat',
        text: '工具调用卡片 UI：请求 chip（文件/命令图标 + 路径）、Diff 确认卡（可折叠、applied/rejected 状态条）、工具结果紧凑块；工具过程对用户全程可见并落库（role=tool 消息）',
        pr: '#243',
      },
      {
        type: 'feat',
        text: 'Agent 模式开关：聊天面板顶部一键切换（Bot 徽标），关闭时退回纯问答，兼容历史会话；工具白名单按模式自动裁剪（云端无 run_command）',
        pr: '#244',
      },
    ],
  },
  {
    version: 'v0.12.0',
    title: '@文件引用 + 内嵌终端 + Git 集成',
    date: '2026-12-13',
    isMajor: true,
    isLive: true,
    summary:
      'AI 对话支持 @ 引用任意项目文件（输入 @ 弹出文件建议，键盘/点击选择，引用文件内容随消息发送）；右栏升级为三面板（AI 助手 / 终端 / Git）；配套可选本地伴侣进程（纯 Python 标准库，127.0.0.1），在工作区内嵌终端真实执行命令、查看 Git 状态/Diff/提交历史、一键暂存提交与 Push。',
    items: [
      {
        type: 'feat',
        text: '对话 @文件引用：聊天输入 @ 触发项目文件自动补全（↑↓/Enter/Esc 键盘操作或点击），发送时自动读取引用文件内容（本地模式读磁盘）附进消息，与「项目上下文」叠加',
        pr: '#230',
      },
      {
        type: 'feat',
        text: '内嵌终端（本地模式）：右栏「终端」面板在你的机器上真实执行 shell 命令，支持 cd 导航、上下方向键命令历史、彩色 exit code 提示',
        pr: '#231',
      },
      {
        type: 'feat',
        text: 'Git 集成（本地模式）：分支与变更文件列表（新增/修改/删除/重命名标记）、统一 Diff 视图（+/- 行着色）、暂存全部并提交、Push、最近 10 条提交记录',
        pr: '#232',
      },
      {
        type: 'feat',
        text: 'Argus Local Agent（tools/local_agent.py）：零依赖本地伴侣进程（纯 Python 标准库），仅绑定 127.0.0.1，CORS 白名单限制来源；未运行时界面显示启动指引与重新检测',
        pr: '#233',
      },
      {
        type: 'fix',
        text: 'File System Access 沙箱不暴露绝对路径：终端/Git 面板首次使用时一次性询问项目磁盘路径并按项目名记忆（localStorage）',
        pr: '#234',
      },
    ],
  },
  {
    version: 'v0.11.0',
    title: '打开本地项目：Cursor 式真实磁盘读写',
    date: '2026-12-13',
    isMajor: true,
    isLive: true,
    summary:
      '工作区新增「打开本地项目」模式（File System Access API）：像 Cursor 一样直接打开本地任意项目文件夹，文件树来自真实磁盘，编辑/AI 改动/Ctrl+S 全部直接写回本地文件；项目授权持久化，刷新后一键恢复；AI 对话自动附带整个项目结构与当前文件上下文；本地文件可提交 AI 审查进入完整审查闭环。云端工作区模式保留。',
    items: [
      {
        type: 'feat',
        text: '「打开本地项目」：浏览器原生目录选择器（readwrite 授权）打开真实磁盘项目，扫描生成目录树（跳过 node_modules/.git/venv 等依赖目录与二进制，最多 800 个文件），Chrome/Edge 支持',
        pr: '#220',
      },
      {
        type: 'feat',
        text: '真实磁盘读写：点击文件实时读取内容，Ctrl+S / 保存按钮直接写回本地磁盘（非云端副本）；Ctrl+K 内联 AI 编辑、AI 助手对话在本地模式全部可用',
        pr: '#221',
      },
      {
        type: 'feat',
        text: '项目授权持久化：目录句柄存 IndexedDB，页面刷新后静默恢复（授权仍有效时）或一键「恢复本地项目」重新授权',
        pr: '#222',
      },
      {
        type: 'feat',
        text: 'AI 全项目上下文：对话自动附带项目目录结构（最多 120 个路径）+ 当前打开文件内容，AI 基于整个代码库回答；可用「项目上下文」开关控制（本地/云端模式均可用）',
        pr: '#223',
      },
      {
        type: 'feat',
        text: '本地文件审查闭环：本地模式「提交 AI 审查」合成 diff 走通用审查管道，自动跳转审查报告，问题修复直接改本地代码',
        pr: '#224',
      },
    ],
  },
  {
    version: 'v0.10.1',
    title: '整项目文件夹导入（目录树工作区）',
    date: '2026-12-13',
    isMajor: false,
    isLive: true,
    summary:
      'AI 工作区支持一键导入整个本地项目文件夹：浏览器目录选择器保留相对路径，自动跳过依赖目录与二进制文件，分批上传后以目录树呈现，搜索覆盖路径。重复导入走 upsert，不产生重复文件。',
    items: [
      {
        type: 'feat',
        text: '「导入项目文件夹」：点选本地任意项目根目录，前端按 webkitRelativePath 还原相对结构，自动过滤 node_modules/.git/venv 等依赖目录、二进制扩展名与 >200KB 大文件，每 50 个文件一批调用批量接口',
        pr: '#210',
      },
      {
        type: 'feat',
        text: '批量导入 API（POST /api/workspace/files/batch）：单请求最多 200 个文件，(path, filename) upsert 语义，重复导入原地刷新内容；路径严格校验（拒绝 ../ 穿越与绝对路径），owner 完全隔离',
        pr: '#211',
      },
      {
        type: 'feat',
        text: 'WorkspaceFile 新增 path 目录字段（历史库自动轻量迁移，旧文件视为根目录）；创建/保存接口支持带路径写入',
        pr: '#212',
      },
      {
        type: 'feat',
        text: '文件树左栏：按目录分组渲染（可折叠/展开、文件计数徽标），搜索支持文件名与路径匹配；编辑器工具栏显示完整相对路径',
        pr: '#213',
      },
      {
        type: 'fix',
        text: '通用轻量列迁移框架：users 与 workspace_files 的新增列共用同一幂等 ALTER 机制，升级旧数据库无需手动操作',
        pr: '#214',
      },
    ],
  },
  {
    version: 'v0.10.0',
    title: 'Cursor 式 AI 编辑器 + BYOK 自定义模型（平台 AI 能力全面开放）',
    date: '2026-12-13',
    isMajor: true,
    isLive: true,
    summary:
      'AI 工作区升级为 Cursor 式编辑器：多标签页编辑、Ctrl+K 内联 AI 编辑、AI 面板实时显示生效模型。新增 BYOK 模型配置中心：任何 OpenAI 兼容服务商（OpenAI / DeepSeek / Kimi / 智谱 / Ollama 本地）的密钥均可加密接入，一键切换后平台的对话、编辑器 AI、代码审查、终端 Agent 全部走你自己的模型。',
    items: [
      {
        type: 'feat',
        text: 'BYOK 模型配置（/models）：多 provider 管理，API Key Fernet 加密落库、列表仅显示掩码；预设模板一键填表（OpenAI / DeepSeek / Kimi / 智谱 / Ollama）；「测试连接」真实探测连通性与延迟；单激活切换，全平台 AI 调用即时生效',
        pr: '#200',
      },
      {
        type: 'feat',
        text: 'LLM 客户端 BYOK 路由：chat_structured / chat_text 按调用用户解析激活的 provider（base_url / api_key / model / 计费费率），无个人配置时自动回退全局 LLM_* 环境变量；Ollama 无密钥模式同样可用',
        pr: '#201',
      },
      {
        type: 'feat',
        text: 'Cursor 式编辑器：多标签页（独立缓冲与未保存标记，一键关闭切换）、Ctrl+K 内联 AI 编辑（选中代码或全文按指令直接改写，Ctrl+Z 可撤销）、工具栏 AI 编辑按钮',
        pr: '#202',
      },
      {
        type: 'feat',
        text: '模型透明化：AI 工作区右栏常驻当前生效模型徽标（点击直达模型配置）；模型配置页顶部展示「当前生效模型」及来源（个人配置 / 平台默认）',
        pr: '#203',
      },
      {
        type: 'feat',
        text: 'BYOK 成本核算：provider 支持自定义输入/输出每百万 token 单价，LLMUsageLog 按用户费率精确计费；6 项新增后端测试（CRUD / 隔离 / 激活唯一 / 路由覆盖）',
        pr: '#204',
      },
    ],
  },
  {
    version: 'v0.9.1',
    title: 'Skill 技能中心与自进化机制（可切换的 AI 技能库）',
    date: '2026-12-12',
    isMajor: true,
    isLive: true,
    summary:
      '新增 Skill 技能中心：技能是一段注入平台 AI 的专业指令，启用后自动作用于 AI 对话与终端 AI Agent 计划生成，可随时切换/编辑/反馈。自进化引擎从终端高频命令中自动提炼新技能，并自动停用持续负反馈的技能，全程留有进化审计记录。',
    items: [
      {
        type: 'feat',
        text: 'Skill 技能中心页面（/skills）：技能卡片（分类/来源/调用数/正负反馈/版本）、一键启用停用开关、新建/编辑/删除、分类筛选（对话助手/终端 Agent/通用）',
        pr: '#190',
      },
      {
        type: 'feat',
        text: 'AI 注入闭环：启用的技能自动拼接进 AI 对话与终端 AI Agent 计划生成的 system prompt，按分类精确生效（chat/terminal/universal），每次注入累计调用统计',
        pr: '#191',
      },
      {
        type: 'feat',
        text: '自进化引擎（确定性规则，无 LLM 依赖）：近 30 天高频命令（≥3 次）自动提炼为终端技能；连续 3 次负反馈且零正反馈的技能自动停用；幂等去重，手动可随时重新启用',
        pr: '#192',
      },
      {
        type: 'feat',
        text: '技能反馈与进化审计：卡片上点赞/点踩驱动进化决策；自进化记录面板完整留痕（自动创建/自动停用事件 + 原因 + 时间）',
        pr: '#193',
      },
      {
        type: 'feat',
        text: '预置技能集：首次进入自动播种 3 个生产级技能（简洁中文回复 / 高危命令双确认 / SRE 排障流程）',
        pr: '#194',
      },
    ],
  },
  {
    version: 'v0.9.0',
    title: '企业级安全与运维增强（账户治理 / SSH 私钥 / 审计导出 / 命令片段库）',
    date: '2026-12-12',
    isMajor: true,
    isLive: true,
    summary:
      '面向真实企业使用场景补齐账户与安全治理能力：登录限速锁定与全量登录审计、自助改密码、管理员用户管理页（角色/禁用/重置密码）、SSH 私钥认证（企业标准）、终端命令与登录历史 CSV 导出（Excel 兼容）、Termius 式命令片段库，以及旧库无损自动迁移与数据库备份脚本。',
    items: [
      {
        type: 'security',
        text: '账户安全治理：登录限速（连续 5 次失败锁定 10 分钟，返回剩余秒数）、登录全量审计（含未知用户名攻击记录，IP 取 x-forwarded-for 优先）、禁用账户已签发 token 立即失效（403）',
        pr: '#180',
      },
      {
        type: 'feat',
        text: '个人安全中心：自助修改密码（旧密码校验/新旧一致性校验）+ 最近登录记录卡片（成功/失败原因徽章与来源 IP）',
        pr: '#181',
      },
      {
        type: 'feat',
        text: '管理员用户管理页（/admin/users，仅 admin 可见）：用户列表（角色/状态/最后登录）、角色切换、启用/禁用、强制重置密码（同时清除锁定）；内置自保护护栏（不能禁用/降级自己与最后一个 active 管理员）',
        pr: '#182',
      },
      {
        type: 'feat',
        text: 'SSH 私钥认证：主机注册支持 auth_type=key（PEM 私钥 Fernet 加密落库，注册时即校验格式），终端/AI/部署全链路私钥连接',
        pr: '#183',
      },
      {
        type: 'feat',
        text: '审计 CSV 导出：终端命令审计（按主机过滤）与平台登录历史（用户名/仅失败过滤）一键导出，UTF-8 BOM 保证 Excel 中文不乱码',
        pr: '#184',
      },
      {
        type: 'feat',
        text: '命令片段库（参考 Termius）：AI 助手面板新增「片段」Tab，常用命令保存/编辑/删除，一键发送到当前活动终端或填入快捷命令',
        pr: '#185',
      },
      {
        type: 'feat',
        text: '升级体验：旧数据库无损自动迁移（users 表补列幂等 ALTER + 新表自动创建，SQLite/PostgreSQL 双方言），新增 scripts/backup_db.ps1 数据库备份脚本',
        pr: '#186',
      },
    ],
  },
  {
    version: 'v0.8.0',
    title: '智能终端：Chaterm 式 SSH AI 终端（AI Agent / 智能补全 / 语音命令）',
    date: '2026-12-12',
    isMajor: true,
    isLive: true,
    summary:
      '参考 Chaterm.ai 的智能 AI 终端能力全面融入平台：SSH 主机管理（Fernet 加密存凭证）、xterm.js 多标签在线终端（WebSocket PTY 直连真实服务器）、AI Agent 目标→计划→逐步执行、Tab 键智能补全、语音命令，以及部署管道绑定真实主机的 SSH 闭环执行。',
    items: [
      {
        type: 'feat',
        text: 'SSH 主机管理：主机注册/编辑/删除，密码经 Fernet 加密落库，一键测试连接返回内核与延迟；权限按 owner 隔离',
        pr: '#173',
      },
      {
        type: 'feat',
        text: '在线终端：xterm.js 多标签页 + WebSocket PTY 双向流（token 鉴权、动态 resize、断线重连），命令分级护栏（dangerous 拦截 / confirm 确认），全部击键审计留痕',
        pr: '#174',
      },
      {
        type: 'feat',
        text: 'AI Agent：自然语言目标 → 计划生成（LLM 降级链）→ 分步执行确认，命令可直发活动终端或走 REST 安全通道，高危命令强制确认',
        pr: '#175',
      },
      {
        type: 'feat',
        text: '智能补全 + 语音命令：终端内 Tab 键弹出命令补全建议（↑↓ 选择），Web Speech API 中文语音输入（“执行 xxx”前缀直达终端）',
        pr: '#176',
      },
      {
        type: 'feat',
        text: 'P3 闭环：部署管道可绑定 SSH 主机，deploy/verify 步骤真实 SSH 远程执行（manifest 写入与读回校验），运维总览新增智能终端统计卡片与洞察行',
        pr: '#177',
      },
      {
        type: 'fix',
        text: '修复 WebSocket 终端三处缺陷：握手鉴权访问不存在的 is_active 字段导致 500；命令审计漏传 db 会话导致连接被异常关闭；ops overview 响应漏传 terminal 统计',
        pr: '#178',
      },
    ],
  },
  {
    version: 'v0.7.2',
    title: '全宽布局 + Windows 桌面启动器',
    date: '2026-12-12',
    isMajor: false,
    isLive: true,
    summary:
      '主内容区解除 1280px 宽度限制，大屏铺满不再两侧留白；新增 Electron 桌面启动器（单文件 exe），双击自动拉起 Docker 服务并进入独立窗口。',
    items: [
      {
        type: 'feat',
        text: '桌面启动器（desktop/）：Electron 壳自动检查/启动 Docker Desktop → docker compose up → 等待健康检查 → 加载平台，含启动进度画面与失败重试',
        pr: '#170',
      },
      {
        type: 'feat',
        text: '打包为免安装单文件 Argus-AI-Desktop.exe（67.8MB portable），外链走系统默认浏览器，项目路径可在 userData config.json 中调整',
        pr: '#171',
      },
      {
        type: 'perf',
        text: '全宽布局：主内容区去掉 max-w-7xl 限制，宽屏下工作区三栏与列表表格完整铺满',
        pr: '#172',
      },
    ],
  },
  {
    version: 'v0.7.1',
    title: '导航重组：从 0 到 1 研发流水线 + 编辑器乱码数据修复',
    date: '2026-12-12',
    isMajor: false,
    isLive: true,
    summary:
      '侧边栏按「需求 → 编码 → 审查 → 修复 → 部署 → 运维」六步研发主流程重新分组，移除冗余菜单；「我的提交」并入审查报告一键筛选；清理历史 GBK 双重编码导致的编辑器乱码数据。',
    items: [
      {
        type: 'feat',
        text: '侧边栏导航重组：总览（工作台/数据统计）+ 研发流程 0→1 六步（需求工厂 → AI 工作区 → 审查报告 → 问题中心 → 部署管道 → 运维洞察）+ 智能辅助三区结构',
        pr: '#165',
      },
      {
        type: 'feat',
        text: '「我的提交」并入审查报告：筛选栏新增范围切换按钮，/submissions 旧链接自动重定向到 /reports?mine=1',
        pr: '#166',
      },
      {
        type: 'fix',
        text: '修复 AI 工作区编辑器乱码：清理历史 GBK 双重编码脏数据，重新生成 TDD 代码并重新导入，数据库层验证为正常 UTF-8 中文',
        pr: '#167',
      },
    ],
  },
  {
    version: 'v0.7.0',
    title: 'AI 工作区：Monaco 在线 IDE 与 Cursor 式行内 AI 编辑体验',
    date: '2026-12-12',
    isMajor: true,
    isLive: true,
    summary:
      '在平台内直接写代码：Monaco 编辑器（本地打包、离线可用）+ 文件树 + 行内 AI 操作（解释/优化/修复/注释/自定义指令）+ 选中代码感知对话，编辑后一键提交 AI 审查，与 TDD 任务双向同步。',
    items: [
      {
        type: 'feat',
        text: 'AI 工作区三栏 IDE：文件树（普通/TDD 分组、搜索、新建）+ Monaco 编辑器（Ctrl+S 保存、脏状态、行号统计）+ AI 助手面板',
        pr: '#161',
      },
      {
        type: 'feat',
        text: '行内 AI 操作：对选中代码或整个文件执行解释/优化/修复/生成注释/自定义指令，建议代码一键“替换选区/全文”或“插入光标处”',
        pr: '#158',
      },
      {
        type: 'feat',
        text: '文件感知对话：AI 面板聊天自动携带当前文件上下文（行数/符号/内容摘要），围绕代码连续追问',
        pr: '#156',
      },
      {
        type: 'feat',
        text: '编辑后一键提交 AI 审查：文件内容合成为 new-file diff 走完整审查管道，报告页实时查看结论与问题',
        pr: '#154',
      },
      {
        type: 'feat',
        text: 'TDD 双向同步：需求工厂任务卡“在 AI 工作区打开”一键导入测试/实现代码，工作区保存自动回写任务',
        pr: '#153',
      },
      {
        type: 'security',
        text: '行内 AI 降级引擎：无 LLM 密钥时输出规则化分析（SQL 注入/硬编码密钥/宽异常捕获检出、符号识别、TODO 文档注释）',
        pr: '#150',
      },
    ],
  },
  {
    version: 'v0.6.0',
    title: '研发全流程一体化：智能对话、SDD 需求工厂、TDD 生命周期与部署管道',
    date: '2026-12-12',
    isMajor: true,
    isLive: true,
    summary:
      '从代码审查平台升级为研发全流程 AI 平台：新增智能对话（支持审查/问题上下文追问）、SDD 需求文档 AI 拆解、TDD 红绿灯任务生命周期、五步部署管道与 AIOps 运维洞察。',
    items: [
      {
        type: 'feat',
        text: '智能对话模块：会话管理 + 上下文追问，可绑定审查报告/问题上下文，LLM 失败自动降级永不 500',
        pr: '#152',
      },
      {
        type: 'feat',
        text: 'SDD 需求工厂：需求文档一键 AI 拆解为带验收标准的任务列表，支持重新拆解与任务计数统计',
        pr: '#149',
      },
      {
        type: 'feat',
        text: 'TDD 生命周期：① 生成失败测试（红灯）→ ② 生成实现（绿灯）→ ③ 静态契约校验（AST 解析，不执行任意代码）',
        pr: '#146',
      },
      {
        type: 'feat',
        text: '部署管道：prepare → build → test → deploy → verify 五步状态机，测试门禁受 TDD 任务状态约束阻断',
        pr: '#144',
      },
      {
        type: 'feat',
        text: 'AIOps 运维洞察：聚合审查/问题/SDD/部署/LLM 遥测，一键生成 AI 运维分析报告（含降级引擎）',
        pr: '#141',
      },
      {
        type: 'perf',
        text: 'chat/sdd_decompose/tdd_generate/ops_insight 四类新 LLM 操作统一接入 llm_usage_logs 计费审计',
        pr: '#139',
      },
    ],
  },
  {
    version: 'v0.5.2',
    title: 'SSE 流式重放稳定化与 AI 修复提示词降级引擎',
    date: '2026-11-28',
    isMajor: false,
    isLive: true,
    summary:
      '提升审查过程矩阵在断线重连后的事件重放可靠性，完善无 LLM 密钥时的规则降级修复提示词生成与暗黑模式对比度。',
    items: [
      {
        type: 'fix',
        text: 'SSE 订阅引入事件重放缓冲与单进程状态同步，刷新详情页可无缝恢复进度矩阵',
        pr: '#148',
      },
      {
        type: 'feat',
        text: 'POST /api/issues/{id}/fix-prompt 新增独立提示词模板与确定性规则降级，确保永不返回 500',
        pr: '#145',
      },
      {
        type: 'perf',
        text: '优化亮/暗双主题语义徽章与代码块对比度，消除首屏挂载闪烁 (FOUC)',
        pr: '#142',
      },
    ],
  },
  {
    version: 'v0.5.1',
    title: 'Diff 智能预处理与 GitHub Webhook 双向评论',
    date: '2026-11-14',
    isMajor: false,
    summary:
      '支持自动忽略 lockfile 与压缩资源文件，超长 Diff 自动截断并展示预处理提示；打通 GitHub PR Webhook 验签与评论回写。',
    items: [
      {
        type: 'feat',
        text: 'Diff 预处理自动跳过 package-lock.json / *.min.js 等衍生文件，超出 60,000 字符智能截断',
        pr: '#136',
      },
      {
        type: 'security',
        text: 'POST /api/webhooks/github 支持 X-Hub-Signature-256 HMAC-SHA256 校验并过滤 PR 生命周期事件',
        pr: '#131',
      },
      {
        type: 'fix',
        text: '支持幂等键 (Idempotency-Key) 防重提交，重复提交直接返回已有审查报告',
        pr: '#127',
      },
    ],
  },
  {
    version: 'v0.5.0',
    title: '双视角权限隔离、4 步审查过程矩阵与全局命令面板',
    date: '2026-10-30',
    isMajor: true,
    summary:
      '首个企业级可用里程碑发布：引入用户/管理双视角 RBAC 隔离、实时 4 步审查矩阵、问题清零庆祝与 Ctrl+K 命令面板。',
    items: [
      {
        type: 'feat',
        text: '全新控制台外壳：支持用户视角与管理视角即时切换，非管理员越权请求自动拦截并返回 403',
        pr: '#120',
      },
      {
        type: 'feat',
        text: '上线 4 步实时审查过程矩阵与顶部状态呼吸胶囊（AI 代码审查 · 休眠 / 运行中）',
        pr: '#115',
      },
      {
        type: 'feat',
        text: '新增 Ctrl+K / ⌘K 全局快捷命令面板、统一问题中心与问题清零庆祝激励卡片',
        pr: '#108',
      },
    ],
  },
];

export const SIMULATED_RELEASES: Record<'v0.5.3' | 'v0.6.0', SimulatedRelease> = {
  'v0.5.3': {
    version: 'v0.5.3',
    isMajor: false,
    title: '增量 Diff 上下文增强与回归评测提速',
    summary: '优化多文件 Diff 片段行号定位精度，缩短 LLM 超时退避等待时间并新增批量问题解决操作。',
    date: '2026-12-02',
    items: [
      {
        type: 'perf',
        text: '优化大仓库 Diff 分片解析速度，解析阶段耗时降低 35%',
        pr: '#154',
      },
      {
        type: 'fix',
        text: '修复行号跨越多个 hunk 时代码证据片段截断偏移问题',
        pr: '#152',
      },
    ],
  },
  'v0.6.0': {
    version: 'v0.6.0',
    isMajor: true,
    title: '多模型策略路由与团队质量门禁工作流',
    summary: '重磅大版本预览：引入按仓库自定义审查规则集、PR 质量评分门禁阻断与团队级趋势周报导出。',
    date: '2026-12-02',
    items: [
      {
        type: 'feat',
        text: '新增多模型路由策略：支持按安全/性能维度自动路由专用审查模型',
        pr: '#168',
      },
      {
        type: 'feat',
        text: '支持 GitHub Branch Protection 质量门禁状态回传与自定义最低评分阈值',
        pr: '#163',
      },
      {
        type: 'security',
        text: '内置敏感凭据熵值检测与 CI/CD 审计日志导出',
        pr: '#159',
      },
    ],
  },
};
