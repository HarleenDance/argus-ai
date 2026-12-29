import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Code2,
  GitPullRequest,
  Loader2,
  ShieldAlert,
  Sparkles,
  Stethoscope,
  Terminal,
} from 'lucide-react';
import { useView } from '../../contexts/ViewContext';
import { ApiError, opsApi, type OpsDiagnoseResponse } from '../../lib/api';
import type { OpsOverviewData } from '../../types';

export const PENDING_WORKSPACE_PROMPT_KEY = 'argus_pending_workspace_prompt_v1';

interface AiOpsDiagnosePanelProps {
  recentDeployments?: OpsOverviewData['recent_deployments'];
}

export const AiOpsDiagnosePanel: React.FC<AiOpsDiagnosePanelProps> = ({ recentDeployments = [] }) => {
  const { view } = useView();
  const navigate = useNavigate();
  const [alertText, setAlertText] = useState('');
  const [hostName, setHostName] = useState('');
  const [selectedDepId, setSelectedDepId] = useState<string>('');
  const [diagnosing, setDiagnosing] = useState(false);
  const [result, setResult] = useState<OpsDiagnoseResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const failedDeps = recentDeployments.filter((d) => d.status === 'failed');

  const runDiagnose = async (overrideText?: string, depId?: string) => {
    const text = (overrideText ?? alertText).trim();
    if (!text || diagnosing) return;
    setDiagnosing(true);
    setError(null);
    try {
      const res = await opsApi.diagnose(view, {
        alert_text: text,
        host_name: hostName.trim() || undefined,
        deployment_id: (depId ?? selectedDepId) || undefined,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'AIOps 根因诊断失败');
    } finally {
      setDiagnosing(false);
    }
  };

  const handleOpenInWorkspace = () => {
    if (!result) return;
    try {
      window.sessionStorage.setItem(PENDING_WORKSPACE_PROMPT_KEY, result.suggested_fix_prompt);
    } catch {
      // ignore
    }
    navigate('/workspace');
  };

  return (
    <section
      data-testid="aiops-diagnose-panel"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
            <Stethoscope className="h-4 w-4 text-rose-500" />
            AIOps 告警根因诊断 → 变更关联 → 修复闭环
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
            粘贴线上报错 / 健康检查异常，自动关联最近部署记录、代码审查 Diff 与未决缺陷，给出需人工核验的根因推测与工作区修复入口
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            setAlertText(
              '500 Internal Server Error on POST /api/orders: sqlalchemy.exc.OperationalError timeout waiting for connection pool (checkout_service.py:142)',
            )
          }
          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          填入示例告警
        </button>
      </div>

      {/* Quick-pick chips for failed deployments */}
      {failedDeps.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-slate-400">快速诊断失败部署：</span>
          {failedDeps.slice(0, 4).map((dep) => (
            <button
              key={dep.id}
              type="button"
              onClick={() => {
                const msg = `部署失败 [${dep.environment}] ${dep.title} (${dep.version || 'latest'}): ${dep.error_message || dep.summary || 'pipeline failed'}`;
                setAlertText(msg);
                setSelectedDepId(dep.id);
                void runDiagnose(msg, dep.id);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
            >
              <AlertTriangle className="h-3 w-3" />
              {dep.title}
            </button>
          ))}
        </div>
      )}

      {/* Input form */}
      <div className="mt-3 space-y-2.5">
        <textarea
          value={alertText}
          onChange={(e) => setAlertText(e.target.value)}
          rows={3}
          data-testid="aiops-alert-input"
          placeholder="粘贴告警内容、错误堆栈、HTTP 5xx 日志或健康检查失败输出..."
          className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={hostName}
            onChange={(e) => setHostName(e.target.value)}
            placeholder="可选：告警主机名 / 环境（如 prod-api-01）"
            className="min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="button"
            disabled={diagnosing || alertText.trim().length < 3}
            onClick={() => void runDiagnose()}
            data-testid="aiops-diagnose-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {diagnosing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            {diagnosing ? '正在关联变更与分析根因...' : '一键 AI 根因诊断'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Diagnostic Result */}
      {result && (
        <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 dark:border-zinc-800" data-testid="aiops-diagnose-result">
          {/* Mandatory human-confirmation disclaimer */}
          <div className="flex items-start gap-2 rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <strong>人工确认红线：</strong>
              {result.disclaimer}
              <span className="ml-2 font-mono text-[10px] opacity-80">
                [{result.model}{result.is_fallback ? ' · 规则降级' : ''}]
              </span>
            </div>
          </div>

          {/* Summary & Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-700 uppercase dark:bg-rose-500/20 dark:text-rose-300">
                  {result.severity}
                </span>
                <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">诊断摘要</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-zinc-300">{result.summary}</p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <button
                type="button"
                onClick={handleOpenInWorkspace}
                data-testid="aiops-send-workspace-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Code2 className="h-3.5 w-3.5" />
                转入 AI 工作区修复
              </button>
              <Link
                to="/reports"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <GitPullRequest className="h-3.5 w-3.5" />
                去代码审查
              </Link>
            </div>
          </div>

          {/* Correlated Suspected Changes */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                关联的可疑变更 / 缺陷（{result.suspected_changes.length}）
              </h3>
              {result.suspected_changes.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-4 text-xs text-slate-400 dark:border-zinc-800">
                  时间窗口内未匹配到直接相关的部署、审查或未决缺陷。
                </div>
              ) : (
                <div className="space-y-2">
                  {result.suspected_changes.map((c) => (
                    <div
                      key={`${c.kind}-${c.id}`}
                      className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            {c.kind}
                          </span>
                          <span className="truncate font-medium text-slate-800 dark:text-zinc-100">{c.title}</span>
                        </div>
                        <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{c.match_reason}</div>
                        {c.detail && (
                          <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">{c.detail}</div>
                        )}
                      </div>
                      <Link
                        to={c.route}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-zinc-700 dark:text-indigo-400"
                      >
                        查看
                        <ArrowUpRight className="h-3 w-3" />
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Root Cause Hypotheses */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                根因推测与排查命令（AI 推测）
              </h3>
              <div className="space-y-2">
                {result.root_cause_hypotheses.map((h, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-zinc-100">{h.title}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                        置信度: {h.confidence}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-zinc-400">
                      {h.reasoning}
                    </p>
                    {h.verify_cmd && (
                      <div className="mt-1.5 flex items-center gap-1.5 rounded bg-slate-950 px-2 py-1 font-mono text-[10px] text-emerald-300">
                        <Terminal className="h-3 w-3 shrink-0" />
                        <span className="truncate">{h.verify_cmd}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {result.suggested_patch && (
                <pre className="max-h-44 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] text-emerald-300">
                  {result.suggested_patch}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
