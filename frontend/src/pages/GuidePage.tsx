import React from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Command,
  Cpu,
  FileCode2,
  GitBranch,
  Radio,
  Shield,
} from 'lucide-react';
import { useModelStatus } from '../contexts/ModelStatusContext';
import teamGuideUrl from '../handbook/team-guide.html?url';

export const GuidePage: React.FC = () => {
  const { modelStatus, loading, unconfigured, refreshModelStatus } = useModelStatus();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
          使用指南
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
          团队上手、模型配置、代码审查与 GitHub 接入
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#18181b]">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
          研发团队使用与推广手册
        </h2>
        <p className="mt-2 text-xs leading-6 text-slate-600 dark:text-zinc-300">
          新成员可先用内置示例做一次审查。已有仓库可直接使用 PR 模板，新需求可跟着双账号示例分派任务。手册支持打印和保存为 PDF。
        </p>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-indigo-700 dark:text-indigo-300">
          {[
            ['start', '打开完整手册'],
            ['faq', '常见问题与求助模板'],
            ['first', '首次登录'],
            ['diff', 'PR 审查模板'],
            ['tasks', '跨账号协作'],
            ['projects', '项目空间与晨会'],
            ['automation', '测试设计与知识检索'],
            ['connect', 'CI 与 IDE 插件'],
            ['install', '部署与配置'],
            ['plan', '推广计划'],
          ].map(([id, label]) => (
            <a key={id} href={`${teamGuideUrl}#${id}`} target="_blank" rel="noopener noreferrer" className="hover:underline">
              {label} ↗
            </a>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* 0. Configure AI model first (BYOK) */}
        <section
          data-testid="guide-model-setup"
          className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 shadow-sm lg:col-span-2 dark:border-amber-500/30 dark:bg-amber-500/5 dark:shadow-none"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                查看生效模型或配置个人模型（BYOK）
              </h2>
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                  !modelStatus
                    ? 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'
                    : unconfigured
                    ? 'border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-400'
                    : 'border-emerald-300 bg-emerald-100 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-400'
                }`}
              >
                {loading ? '正在核对' : !modelStatus ? '状态未知' : unconfigured ? '未配置 · 降级模式' : '已配置'}
              </span>
            </div>
            <Link
              to="/models"
              className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
            >
              前往「模型配置」
              <span aria-hidden="true">→</span>
            </Link>
          </div>
          {!loading && !modelStatus && <p role="status" className="mt-3 text-xs text-amber-800 dark:text-amber-300">
            暂时无法读取模型配置。请检查连接后
            <button onClick={() => void refreshModelStatus()} className="ml-1 font-medium underline">重新核对</button>。
          </p>}
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
            <li>
              • 团队已配置平台默认模型时，无需另填个人密钥。使用个人模型前，先确认团队允许该服务处理当前项目的数据。
            </li>
            <li>
              • 没有可用模型时，部分功能会进入<span className="font-medium text-amber-700 dark:text-amber-400">降级模式</span>。规则审查和占位代码可用于流程演练，真实变更仍需验证和人工复核。
            </li>
            <li>
              • 添加个人模型后，测试连接并核对「当前生效模型」。首次添加可能自动激活，请再从报告中确认实际使用的模型。
            </li>
          </ul>
        </section>

        {/* 1. Diff Preprocessing */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-3 flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              1. 手动 Diff 审查与智能预处理
            </h2>
          </div>
          <ul className="space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
            <li>
              • 在「工作台」「我的提交」或「审查报告」点击 <strong className="text-slate-900 dark:text-zinc-100">新建审查</strong> 粘贴 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">git diff</code>，也可使用内置示例快速体验。
            </li>
            <li>
              • 系统自动忽略 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">package-lock.json</code>、<code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">yarn.lock</code>、<code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">*.min.js</code> 等衍生或压缩文件。
            </li>
            <li>
              • 超出 <span className="font-mono font-medium">60,000</span> 字符的 Diff 将自动截断并在报告顶部展示预处理提示。
            </li>
            <li>
              • 支持通过 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">Idempotency-Key</code> 幂等键防重，重复提交直接打开已有审查报告。
            </li>
          </ul>
        </section>

        {/* 2. SSE Process Matrix */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-3 flex items-center gap-2">
            <Radio className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              2. 4 步 SSE 实时过程矩阵
            </h2>
          </div>
          <ul className="space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
            <li>
              • 提交审查后，后端异步状态机依次执行 <span className="font-mono">parsing → llm_review → persisting → completed</span>。
            </li>
            <li>
              • 前端通过 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">GET /api/reviews/{'{id}'}/stream</code> 实时接收 SSE 阶段事件，顶部状态胶囊同步变为绿色呼吸态 <strong className="text-emerald-600 dark:text-emerald-400">AI 代码审查 · 运行中</strong>。
            </li>
            <li>
              • 上下文不足的疑似问题会自动标注 <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.2 text-[11px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400">待人工确认</span> 徽章。
            </li>
          </ul>
        </section>

        {/* 3. Issue Center & Fix Prompt */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-3 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              3. 问题清零与 AI 修复提示词
            </h2>
          </div>
          <ul className="space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
            <li>
              • 在「问题中心」或报告详情页可按状态、严重级别筛选问题，并一键切换「标记已处理 / 重新打开」。
            </li>
            <li>
              • 当当前范围所有未处理问题归零时，触发绿色 <strong className="text-emerald-600 dark:text-emerald-400">问题清零庆祝</strong> 横幅与工作台绿对号状态。
            </li>
            <li>
              • 点击 <strong className="text-slate-900 dark:text-zinc-100">生成 AI 修复提示词</strong>，系统调用 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">POST /api/issues/{'{id}'}/fix-prompt</code>（未配置 LLM 时自动降级为确定性规则模板），在右侧抽屉展示结构化 Markdown 与验证清单。
            </li>
          </ul>
        </section>

        {/* 4. GitHub Webhook */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-3 flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              4. GitHub PR Webhook 双向集成
            </h2>
          </div>
          <div className="space-y-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
            <p>
              管理员先配置后端 GITHUB_TOKEN 并确认有权读取差异和写评论，再为测试仓库设置以下 Webhook 参数。用测试 PR 核对报告和评论。
            </p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] dark:border-zinc-800 dark:bg-[#0d0d10]">
              <div>Payload URL: https://&lt;your-host&gt;/api/webhooks/github</div>
              <div>Content type: application/json</div>
              <div>Secret: 与 .env 中 GITHUB_WEBHOOK_SECRET 一致 (X-Hub-Signature-256)</div>
              <div>Events: Pull requests (opened, synchronize, reopened)</div>
            </div>
          </div>
        </section>

        {/* 5. Dual View & Shortcuts */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2 dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <div className="mb-2 flex items-center gap-2">
                <Shield className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                  双视角权限隔离 (RBAC)
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
                首个注册账号自动获得 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono dark:bg-zinc-800">admin</code> 权限，可自由在「用户视角」与「管理视角」之间切换；普通用户仅可查看本人提交的审查与问题，越权请求管理视角将被后端拒绝并返回 <span className="font-mono">403</span>。
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2">
                <Command className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                  全局快捷键
                </h2>
              </div>
              <div className="space-y-1.5 text-xs text-slate-600 dark:text-zinc-300">
                <div className="flex items-center justify-between">
                  <span>打开全局快捷搜索与命令面板</span>
                  <kbd className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] dark:border-zinc-700 dark:bg-zinc-800">
                    Ctrl + K / ⌘ + K
                  </kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>关闭弹窗、命令面板或右侧抽屉</span>
                  <kbd className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] dark:border-zinc-700 dark:bg-zinc-800">
                    ESC
                  </kbd>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
