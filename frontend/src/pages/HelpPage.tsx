import React from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpenCheck,
  Brain,
  ClipboardList,
  Cpu,
  Database,
  FileSearch,
  Gauge,
  GitBranch,
  KeyRound,
  LifeBuoy,
  ListChecks,
  Rocket,
  Trophy,
  Wand2,
} from 'lucide-react';

interface Concept {
  icon: React.FC<{ className?: string }>;
  tone: string;
  title: string;
  body: string;
  link?: { to: string; label: string };
}

const CONCEPTS: Concept[] = [
  {
    icon: Wand2,
    tone: 'text-violet-600 dark:text-violet-400',
    title: 'SDD 文档工厂',
    body:
      '从模板库（3 套预置：轻量/标准/完整）或关键字一键 AI 生成软件设计文档，章节可在线编辑，满意后一键「转为需求」，全文自动进入 RAG 索引。',
    link: { to: '/sdd', label: 'SDD 文档工厂' },
  },
  {
    icon: ClipboardList,
    tone: 'text-indigo-600 dark:text-indigo-400',
    title: '需求工厂与任务拆解',
    body:
      '需求经 SDD 拆解为带依赖关系（DAG）的任务链：每个任务有验收标准、测试与实现代码、行覆盖率徽标；「一键流水线」自动完成拆解 → 逐任务 TDD → 沙盒跑测 → 自动送审。',
    link: { to: '/requirements', label: '需求工厂' },
  },
  {
    icon: ListChecks,
    tone: 'text-emerald-600 dark:text-emerald-400',
    title: 'TDD 闭环与自愈修复',
    body:
      '测试先行：沙盒 runner 真实执行测试并实测行覆盖率；失败输出自动沉淀为教训，任务级「自愈修复」基于失败感知重新生成并重测，修复成功自动重送审。',
  },
  {
    icon: FileSearch,
    tone: 'text-indigo-600 dark:text-indigo-400',
    title: 'AI 代码审查',
    body:
      '4 步 SSE 实时过程（parsing → llm_review → persisting → completed）；上下文不足的疑似问题标注「待人工确认」；GitHub PR Webhook 双向集成自动回写评论。',
    link: { to: '/reports', label: '审查报告' },
  },
  {
    icon: Trophy,
    tone: 'text-amber-600 dark:text-amber-400',
    title: '黄金评估集与模型竞技场',
    body:
      '人工确认的黄金样本沉淀为 EvalCase；竞技场对同一需求跨 Provider（不同模型/配置）对打，产出 Elo 式排行与逐项对比；黄金样本可一键导出 OpenAI 微调 JSONL。',
    link: { to: '/arena', label: '模型竞技场' },
  },
  {
    icon: Brain,
    tone: 'text-sky-600 dark:text-sky-400',
    title: '团队知识库（RAG 自进化）',
    body:
      '规范、教训、模式统一入库并自动向量化索引（pgvector / JSON 双模式，无 embedding 模型时降级关键词检索）；SDD 拆解与 TDD 生成自动检索注入最相关的知识上下文，平台越用越聪明。',
    link: { to: '/knowledge', label: '团队知识库' },
  },
  {
    icon: LifeBuoy,
    tone: 'text-rose-600 dark:text-rose-400',
    title: 'Prompt 自进化建议',
    body:
      '失败遥测（降级/报错/配额拦截）按操作聚合，LLM 诊断失败模式并给出 Prompt 改进建议；采纳后自动写入知识库并进入 RAG 注入，后续所有生成面受益。',
    link: { to: '/ops', label: '运维洞察' },
  },
  {
    icon: Gauge,
    tone: 'text-violet-600 dark:text-violet-400',
    title: '用量配额与看板',
    body:
      '管理员可为用户设置月度 Token 配额（留空即不限量）；超限时按配置降级（走 fallback 模型）或直接拦截，配额拦截的记录不重复计费；用量看板按月/自定义窗口、模型、操作、日分布多维透视。',
    link: { to: '/stats', label: '用量看板' },
  },
  {
    icon: Database,
    tone: 'text-cyan-600 dark:text-cyan-400',
    title: '数据备份与导出',
    body:
      '13 张业务表一键导出全量 JSON（密码哈希与所有密钥凭据永不导出）；后台调度器按间隔自动落盘快照并按保留份数裁剪，管理员可在「用户与安全」页手动备份与下载。',
  },
  {
    icon: Rocket,
    tone: 'text-orange-600 dark:text-orange-400',
    title: '发布门禁与版本回滚',
    body:
      '发布前五项质量门禁（任务全完成 / 单测全绿 / AI 审查通过 / 人工批准 / 无严重未决问题）；发布自动生成版本号并携带门禁快照，出问题可一键回滚到上一成功版本。',
    link: { to: '/deployments', label: '部署管道' },
  },
];

const FAQ_ITEMS: Array<{ q: string; a: React.ReactNode }> = [
  {
    q: '未配置 AI 模型时会怎样？',
    a: (
      <span>
        系统不会报错，而是以<span className="font-medium text-amber-700 dark:text-amber-400">降级模式</span>
        运行：需求拆解、TDD 生成、AI 审查、AI 对话都会产出确定性占位脚手架与规则化结果，无法体现真实能力。前往「模型配置 (BYOK)」填入任一 OpenAI 兼容服务的 Key 即可立即生效，无需重启。
      </span>
    ),
  },
  {
    q: '第一个注册的账号有什么特权？',
    a: (
      <span>
        首个注册账号自动获得 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] dark:bg-zinc-800">admin</code>
        角色，可在用户视角与管理视角之间切换、管理用户配额、查看全平台聚合统计、执行备份。后续注册的账号均为普通用户，只能访问自己的数据。
      </span>
    ),
  },
  {
    q: 'Token 配额超限后我的功能还能用吗？',
    a: (
      <span>
        取决于降级配置：开启降级时走 fallback 规则/占位模型并记录 quota_exceeded 日志（不重复计费）；关闭降级时该次调用直接抛出配额超限错误。管理员把配额改回留空（不限量）即可立即恢复。
      </span>
    ),
  },
  {
    q: '导出的备份 JSON 里包含 API Key 或密码吗？',
    a: (
      <span>
        永不包含。导出会剥离用户密码哈希，并且完全排除模型 Provider 凭据、终端主机、聊天会话等敏感表；导出文件头部 meta 会注明排除清单与「密钥与凭据永不导出」。
      </span>
    ),
  },
  {
    q: '竞技场的排行是怎么算的？',
    a: (
      <span>
        每场对决由同一份需求/黄金样本分别投给两个 Provider 配置，按任务完成度、测试通过率、审查结论与耗时综合判定胜负并累计积分。注意：未配置真实 LLM 时降级环境的对决仅作演示，不计入有效排行。
      </span>
    ),
  },
  {
    q: '没有向量（embedding）模型时 RAG 还能用吗？',
    a: (
      <span>
        可以。pgvector 不可用时自动降级为 JSON 存储 + 关键词检索，命中率略低但功能完整；配置任一支持 embedding 的 Provider 后自动切换向量检索，无需迁移数据。
      </span>
    ),
  },
  {
    q: 'Prompt 自进化建议从哪里来？会被自动采纳吗？',
    a: (
      <span>
        「运维洞察 → Prompt 进化」面板按 7/14/30 天窗口聚合失败遥测，由 LLM 生成诊断与建议，默认
        <span className="font-medium"> pending</span> 状态，必须人工点「采纳」才会写入知识库进入 RAG 注入——平台不会未经确认自动修改任何提示词。
      </span>
    ),
  },
  {
    q: '黄金评估集的样本是怎么沉淀的？',
    a: (
      <span>
        竞技场对决产出「自动沉淀」的候选样本（含双方模型输出与胜负），进入「模型竞技场 → 黄金样本」后人工确认才转为正式黄金集；只有黄金级样本可导出为微调数据集，保证数据质量。
      </span>
    ),
  },
];

const PRACTICES: string[] = [
  '先完成 BYOK 模型配置再评估平台能力：降级模式的产出不代表真实质量，所有 AI 功能在保存 Key 后立即生效。',
  '从 SDD 文档工厂起步：先用模板或关键字生成设计文档并人工修订，再转需求——设计质量直接决定后续拆解与 TDD 的上限。',
  '长需求交给「一键流水线」：拆解 → 逐任务 TDD → 沙盒跑测 → 自动送审一气呵成，再在需求详情用任务依赖图逐节点核查状态与覆盖率。',
  '把团队规范与踩坑教训持续写入知识库（来源标记清楚），RAG 会在下次 SDD/TDD 生成时自动检索注入，这是平台「越用越聪明」的主要来源。',
  '黄金样本坚持人工确认：只有确认过的样本才进微调导出，保证训练数据没有降级模式污染。',
  '管理员为新用户设置合理的月度配额（建议按角色阶梯设置），并在用量看板关注降级列——降级次数升高往往意味着该换模型或修配置。',
  '定期在「用户与安全」页执行手动备份并下载全量 JSON 存异地；调整 BACKUP_INTERVAL_HOURS / BACKUP_KEEP_COUNT 以匹配团队的变更频率。',
  '发布依赖五项门禁，不要绕过：若被阻塞，按门禁报告的阻塞项逐条处理（补测试、清问题、人工批准），门禁快照会随版本留档。',
];

export const HelpPage: React.FC = () => {
  return (
    <div className="space-y-6" data-testid="help-page">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
          帮助中心
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
          从 0 到 1 的完整使用路径：快速上手、平台核心概念速查、团队最佳实践与常见问题
        </p>
      </div>

      {/* 快速上手 */}
      <section
        data-testid="help-quickstart"
        className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-5 shadow-sm dark:border-indigo-500/30 dark:bg-indigo-500/5 dark:shadow-none"
      >
        <div className="mb-3 flex items-center gap-2">
          <BookOpenCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
            快速上手（五步）
          </h2>
        </div>
        <ol className="ml-1 space-y-2.5 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
          {[
            <>
              <strong className="text-slate-900 dark:text-zinc-100">配置模型（BYOK）</strong>：在{' '}
              <Link to="/models" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                模型配置
              </Link>{' '}
              填入任一 OpenAI 兼容服务的 API Key 与 Base URL（OpenAI / DeepSeek / 通义千问 / Ollama 本地模型均可）。
            </>,
            <>
              <strong className="text-slate-900 dark:text-zinc-100">生成设计文档</strong>：到{' '}
              <Link to="/sdd" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                SDD 文档工厂
              </Link>{' '}
              选模板或输入关键字，AI 生成章节草稿后人工修订，一键「转为需求」。
            </>,
            <>
              <strong className="text-slate-900 dark:text-zinc-100">跑一键流水线</strong>：在需求详情点击「一键流水线」，系统自动完成
              拆解 → 逐任务 TDD 生成 → 沙盒真实跑测 → 组装 diff 送 AI 审查。
            </>,
            <>
              <strong className="text-slate-900 dark:text-zinc-100">问题清零</strong>：在{' '}
              <Link to="/issues" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                问题中心
              </Link>{' '}
              处理审查发现的问题（可一键生成 AI 修复提示词），当前范围问题归零触发庆祝横幅。
            </>,
            <>
              <strong className="text-slate-900 dark:text-zinc-100">门禁发布</strong>：五项质量门禁全过后在{' '}
              <Link to="/deployments" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                部署管道
              </Link>{' '}
              发布版本，或一键推送 TDD 产物到 GitHub 分支并开 PR。
            </>,
          ].map((step, idx) => (
            <li key={idx} className="flex gap-2">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600/10 font-mono text-[11px] font-semibold text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-400">
                {idx + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* 核心概念 */}
      <section data-testid="help-concepts">
        <div className="mb-3 flex items-center gap-2">
          <Cpu className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">核心概念速查</h2>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {CONCEPTS.map((concept) => {
            const Icon = concept.icon;
            return (
              <div
                key={concept.title}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
              >
                <div className="mb-2 flex items-center gap-2">
                  <Icon className={`h-4 w-4 ${concept.tone}`} />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                    {concept.title}
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-300">{concept.body}</p>
                {concept.link && (
                  <Link
                    to={concept.link.to}
                    className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    {concept.link.label}
                    <span aria-hidden="true">→</span>
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 最佳实践 */}
      <section
        data-testid="help-practices"
        className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-5 shadow-sm dark:border-emerald-500/30 dark:bg-emerald-500/5 dark:shadow-none"
      >
        <div className="mb-3 flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">最佳实践</h2>
        </div>
        <ul className="ml-1 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
          {PRACTICES.map((practice, idx) => (
            <li key={idx} className="flex gap-2">
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/60" />
              <span>{practice}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* FAQ */}
      <section data-testid="help-faq">
        <div className="mb-3 flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">常见问题（FAQ）</h2>
        </div>
        <div className="space-y-2.5">
          {FAQ_ITEMS.map((item, idx) => (
            <details
              key={idx}
              data-testid={`help-faq-item-${idx}`}
              className="group rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-medium text-slate-900 dark:text-zinc-100 [&::-webkit-details-marker]:hidden">
                <span>{item.q}</span>
                <span
                  aria-hidden="true"
                  className="text-slate-400 transition-transform group-open:rotate-180 dark:text-zinc-500"
                >
                  ⌄
                </span>
              </summary>
              <p className="mt-2.5 border-t border-slate-100 pt-2.5 text-xs leading-relaxed text-slate-600 dark:border-zinc-800 dark:pt-2.5 dark:text-zinc-300">
                {item.a}
              </p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
};
