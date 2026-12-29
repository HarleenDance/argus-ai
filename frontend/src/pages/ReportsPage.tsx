import { Replay } from '../components/reviews/Replay';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  GitPullRequest,
  Info,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { FixPromptDrawer } from '../components/issues/FixPromptDrawer';
import { AutoFixDrawer } from '../components/issues/AutoFixDrawer';
import { IssueCard } from '../components/issues/IssueCard';
import { ZeroIssueCelebration } from '../components/issues/ZeroIssueCelebration';
import { ManualReviewModal } from '../components/reviews/ManualReviewModal';
import { NewReviewModal } from '../components/reviews/NewReviewModal';
import { MissedIssueControl, VerificationPanel } from '../components/reviews/VerificationPanel';
import { ReviewConclusionCard } from '../components/reviews/ReviewConclusionCard';
import { ReviewProcessMatrix } from '../components/reviews/ReviewProcessMatrix';
import { useView } from '../contexts/ViewContext';
import { ApiError, issuesApi, reviewsApi } from '../lib/api';
import {
  formatDateTime,
  formatScore,
  getReviewStatusMeta,
  getSourceLabel,
  getVerdictMeta,
} from '../lib/utils';
import {
  IssueStatus,
  ReviewDetail,
  ReviewIssue,
  ReviewStatus,
  ReviewSummary,
  ReviewVerdict,
  SseCompletedPayload,
  ViewMode,
} from '../types';

export const ReportsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { view } = useView();

  const [modalOpen, setModalOpen] = useState(false);

  // List State
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ReviewStatus | ''>('');
  const [verdictFilter, setVerdictFilter] = useState<ReviewVerdict | ''>('');
  const [mineOnly, setMineOnly] = useState(searchParams.get('mine') === '1');

  // Detail State
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [detailScope, setDetailScope] = useState<{ id: string; view: ViewMode } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [dedupNotice, setDedupNotice] = useState<string | null>(null);
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [fullDiffShown, setFullDiffShown] = useState(false);
  const [drawerIssue, setDrawerIssue] = useState<ReviewIssue | null>(null);
  const [autoFixIssue, setAutoFixIssue] = useState<ReviewIssue | null>(null);
  const [manualReviewOpen, setManualReviewOpen] = useState(false);
  const listRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);

  // Open modal automatically when navigated via ?new=1
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setModalOpen(true);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('new');
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Sync "mine only" scope from URL (?mine=1, e.g. legacy /submissions redirect)
  useEffect(() => {
    setMineOnly(searchParams.get('mine') === '1');
  }, [searchParams]);

  const requirementFilter = searchParams.get('requirement_id') || '';

  const clearRequirementFilter = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('requirement_id');
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const toggleMineScope = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams);
    if (mineOnly) {
      nextParams.delete('mine');
    } else {
      nextParams.set('mine', '1');
    }
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, mineOnly, setSearchParams]);

  // Capture deduplication notice from route state
  useEffect(() => {
    const state = location.state as { deduplicatedNotice?: string } | null;
    if (state?.deduplicatedNotice) {
      setDedupNotice(state.deduplicatedNotice);
    } else {
      setDedupNotice(null);
    }
  }, [id, location.state]);

  const loadList = useCallback(async () => {
    if (id) return;
    const requestId = ++listRequestIdRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const res = await reviewsApi.list(view, {
        q: query.trim() || undefined,
        status: statusFilter,
        verdict: verdictFilter,
        mine_only: mineOnly,
        requirement_id: requirementFilter || undefined,
        limit: 100,
      });
      if (requestId !== listRequestIdRef.current) return;
      setReviews(res.items);
    } catch (err) {
      if (requestId !== listRequestIdRef.current) return;
      setListError(err instanceof ApiError ? err.message : '加载审查报告列表失败');
    } finally {
      if (requestId === listRequestIdRef.current) {
        setListLoading(false);
      }
    }
  }, [id, query, statusFilter, verdictFilter, mineOnly, requirementFilter, view]);

  useEffect(() => {
    if (id) {
      listRequestIdRef.current += 1;
      return;
    }
    const timer = window.setTimeout(() => {
      void loadList();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [id, loadList]);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    const targetId = id;
    const targetView = view;
    const requestId = ++detailRequestIdRef.current;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await reviewsApi.get(targetView, targetId);
      if (requestId !== detailRequestIdRef.current) return;
      setDetail(res);
      setDetailScope({ id: targetId, view: targetView });
    } catch (err) {
      if (requestId !== detailRequestIdRef.current) return;
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        setDetail(null);
        setDetailScope(null);
        setDrawerIssue(null);
      }
      setDetailError(err instanceof ApiError ? err.message : '加载审查报告详情失败');
    } finally {
      if (requestId === detailRequestIdRef.current) {
        setDetailLoading(false);
      }
    }
  }, [id, view]);

  useEffect(() => {
    if (!id) {
      detailRequestIdRef.current += 1;
      setDetail(null);
      setDetailScope(null);
      setDetailError(null);
      setDrawerIssue(null);
      return;
    }
    setDetail(null);
    setDetailScope(null);
    setDetailError(null);
    setDrawerIssue(null);
    setDiffExpanded(false);
    setFullDiffShown(false);
    void loadDetail();
  }, [id, loadDetail]);

  const handleSseMetaUpdate = useCallback((meta: SseCompletedPayload['meta']) => {
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        verdict: meta.verdict ?? prev.verdict,
        score: meta.score ?? prev.score,
        total_tokens: meta.total_tokens ?? prev.total_tokens,
        estimated_cost_usd: meta.estimated_cost_usd ?? prev.estimated_cost_usd,
        duration_ms: meta.duration_ms ?? prev.duration_ms,
        diff_truncated: meta.diff_truncated ?? prev.diff_truncated,
        ignored_files: meta.ignored_files ?? prev.ignored_files,
        preprocessing_notes: meta.preprocessing_notes ?? prev.preprocessing_notes,
      };
    });
  }, []);

  const handleToggleIssueStatus = async (issue: ReviewIssue, nextStatus: IssueStatus) => {
    const requestId = detailRequestIdRef.current;
    setDetailError(null);
    try {
      const res = await issuesApi.updateStatus(view, issue.id, nextStatus);
      if (requestId !== detailRequestIdRef.current) return;
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          issues: prev.issues.map((item) => (item.id === issue.id ? res.issue : item)),
        };
      });
    } catch (err) {
      if (requestId !== detailRequestIdRef.current) return;
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        setDetail(null);
        setDetailScope(null);
        setDrawerIssue(null);
      }
      setDetailError(err instanceof ApiError ? err.message : '更新问题状态失败');
    }
  };

  const handleAutoFixResolved = (updated: ReviewIssue) => {
    const requestId = detailRequestIdRef.current;
    if (requestId !== detailRequestIdRef.current) return;
    setAutoFixIssue((prev) => (prev && prev.id === updated.id ? updated : prev));
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        issues: prev.issues.map((item) => (item.id === updated.id ? updated : item)),
      };
    });
  };

  const activeDetail =
    id && detail && detailScope?.id === id && detailScope?.view === view ? detail : null;

  const isRunningReview = (reviewStatus: ReviewStatus | undefined): boolean =>
    reviewStatus === 'pending' ||
    reviewStatus === 'parsing' ||
    reviewStatus === 'llm_review' ||
    reviewStatus === 'persisting';

  const [actionBusy, setActionBusy] = useState<'rerun' | 'delete' | 'export' | null>(null);

  const handleRerunReview = async () => {
    if (!activeDetail) return;
    setActionBusy('rerun');
    setDetailError(null);
    try {
      await reviewsApi.rerun(view, activeDetail.id);
      await loadDetail();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '重跑审查失败');
    } finally {
      setActionBusy(null);
    }
  };

  const handleExportReview = async () => {
    if (!activeDetail) return;
    setActionBusy('export');
    setDetailError(null);
    try {
      await reviewsApi.exportMarkdown(view, activeDetail.id);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '导出报告失败');
    } finally {
      setActionBusy(null);
    }
  };

  const handleDeleteReview = async () => {
    if (!activeDetail) return;
    if (!window.confirm(`确定删除审查「${activeDetail.title}」？其问题记录将一并删除。`)) return;
    setActionBusy('delete');
    setDetailError(null);
    try {
      await reviewsApi.remove(view, activeDetail.id);
      navigate('/reports');
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : '删除审查失败');
    } finally {
      setActionBusy(null);
    }
  };

  const openIssueCountInReview = useMemo(() => {
    if (!activeDetail) return 0;
    return activeDetail.issues.filter((i) => i.status === 'open').length;
  }, [activeDetail]);

  // Detail View
  if (id) {
    const diffText = activeDetail?.processed_diff || activeDetail?.raw_diff || '';
    const isLongDiff = diffText.length > 20000;
    const shownDiff = isLongDiff && !fullDiffShown ? `${diffText.slice(0, 20000)}\n... [已折叠超长内容]` : diffText;

    const hasPreprocessingNotices = Boolean(
      activeDetail &&
        (activeDetail.diff_truncated ||
          (activeDetail.ignored_files && activeDetail.ignored_files.length > 0) ||
          (activeDetail.preprocessing_notes && activeDetail.preprocessing_notes.length > 0)),
    );

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to="/reports"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回审查列表</span>
            </Link>
          </div>

          <div className="flex items-center gap-2">
            {activeDetail && (
              <>
                <button
                  type="button"
                  onClick={handleRerunReview}
                  disabled={actionBusy !== null || isRunningReview(activeDetail.status)}
                  data-testid="review-rerun-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${actionBusy === 'rerun' ? 'animate-spin' : ''}`} />
                  <span>重跑审查</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportReview}
                  disabled={actionBusy !== null}
                  data-testid="review-export-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>导出报告</span>
                </button>
                <button
                  type="button"
                  onClick={handleDeleteReview}
                  disabled={actionBusy !== null || isRunningReview(activeDetail.status)}
                  data-testid="review-delete-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>删除</span>
                </button>
                <Link
                  to={`/chat?context=review&reviewId=${activeDetail.id}`}
                  data-testid="discuss-review-btn"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400 dark:hover:bg-indigo-500/20"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>AI 讨论此审查</span>
                </Link>
                <button
                  type="button"
                  onClick={() => setManualReviewOpen(true)}
                  disabled={actionBusy !== null || activeDetail.status !== 'completed'}
                  data-testid="manual-review-open-btn"
                  title={
                    activeDetail.status === 'completed'
                      ? '对 AI 审查结论进行人工复核'
                      : '仅已完成状态的报告可人工复核'
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3.5 py-2 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-400 dark:hover:bg-violet-500/20"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>人工复核</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              data-testid="new-review-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建审查</span>
            </button>
          </div>
        </div>

        {dedupNotice && (
          <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
            <Info className="h-4 w-4 shrink-0" />
            <span>{dedupNotice}</span>
          </div>
        )}

        {detailError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {detailError}
          </div>
        )}

        {detailLoading && !activeDetail ? (
          <div className="rounded-xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-500 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-400">
            正在加载审查报告详情...
          </div>
        ) : activeDetail ? (
          <>
            {/* Report Header */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-lg font-semibold text-slate-900 dark:text-zinc-50">
                      {activeDetail.title}
                    </h1>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-xs font-medium ${getReviewStatusMeta(activeDetail.status).className}`}
                    >
                      {getReviewStatusMeta(activeDetail.status).label}
                    </span>
                    {activeDetail.manual_review_status && (
                      <span
                        data-testid="manual-review-status-badge"
                        title={
                          activeDetail.manual_reviewed_at
                            ? `复核时间：${formatDateTime(activeDetail.manual_reviewed_at)}`
                            : undefined
                        }
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium ${
                          activeDetail.manual_review_status === 'approved'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                            : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400'
                        }`}
                      >
                        <ShieldCheck className="h-3 w-3" />
                        {activeDetail.manual_review_status === 'approved' ? '人工复核通过' : '人工复核驳回'}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-zinc-400">
                    <span className="font-mono">
                      {activeDetail.repo_name || '默认仓库'} / {activeDetail.branch || 'main'}
                    </span>
                    {activeDetail.pr_number && (
                      <span className="font-mono">PR #{activeDetail.pr_number}</span>
                    )}
                    {activeDetail.commit_sha && (
                      <span className="font-mono">{activeDetail.commit_sha.slice(0, 8)}</span>
                    )}
                    <span>来源：{getSourceLabel(activeDetail.source)}</span>
                    {activeDetail.requirement_id && (
                      <Link
                        to={`/requirements/${activeDetail.requirement_id}`}
                        className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        <ClipboardList className="h-3 w-3" />
                        返回需求流水线
                      </Link>
                    )}
                    <span>创建时间：{formatDateTime(activeDetail.created_at)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* 4-Step Process Matrix */}
            <ReviewProcessMatrix
              key={`${activeDetail.id}-${view}`}
              review={activeDetail}
              onReviewRefresh={loadDetail}
              onSseMetaUpdate={handleSseMetaUpdate}
            />

            {/* Preprocessing Notices */}
            {hasPreprocessingNotices && (
              <section
                data-testid="preprocessing-notices"
                className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>Diff 预处理提示</span>
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {activeDetail.diff_truncated && (
                    <li>
                      原始 Diff 字符数 ({activeDetail.original_diff_chars.toLocaleString()}) 超过上限，已自动截断至{' '}
                      {activeDetail.processed_diff_chars.toLocaleString()} 字符。
                    </li>
                  )}
                  {activeDetail.ignored_files && activeDetail.ignored_files.length > 0 && (
                    <li className="break-words">
                      已自动忽略非业务源码文件：
                      <span className="ml-1 break-all font-mono">{activeDetail.ignored_files.join(', ')}</span>
                    </li>
                  )}
                  {activeDetail.preprocessing_notes?.map((note, idx) => (
                    <li key={`${idx}-${note}`}>{note}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* Conclusion Card or Failure Alert */}
            {activeDetail.status === 'completed' && <ReviewConclusionCard review={activeDetail} />}

            {view==='user' && activeDetail.repo_name && activeDetail.status==='completed'&&<button className="rounded-lg border border-indigo-300 px-3 py-2 text-sm text-indigo-600" onClick={()=>navigate('/studio?review='+activeDetail.id+'&repo='+encodeURIComponent(activeDetail.repo_name||''))}>带入验证中心</button>}
            {activeDetail.status==='completed'&&<Replay key={activeDetail.id} report={activeDetail} personal={view==='user'}/>}
            {activeDetail.engineering?.route&&<div className="rounded-lg bg-indigo-50 p-3 text-sm dark:bg-indigo-950">
              <b>主审选择 · {activeDetail.engineering.route.model}</b>　{activeDetail.engineering.route.reasons.join('、')}
              {activeDetail.engineering.route.input_estimate&&<p className="text-xs">按约 {activeDetail.engineering.route.input_estimate} 输入和 1000 输出 token 估算主审费用（美元） · 轻量 {activeDetail.engineering.route.economy_usd??'未知'} · 复杂 {activeDetail.engineering.route.complex_usd??'未知'} · 不含额外上下文和复核</p>}
            </div>}
            {activeDetail.engineering?.pr_policy&&<p>PR 复核 · {activeDetail.commit_sha?.slice(0,12)} · 回评 {activeDetail.engineering.comment}</p>}
            {activeDetail.engineering?.use_memory&&<p className="text-sm">历史线索 · {activeDetail.engineering.matches?.map(m=>m.path+' ('+m.reason+')').join(' · ')||'无匹配'}</p>}
            {activeDetail.verification_trace && <VerificationPanel trace={activeDetail.verification_trace} />}
            {view === 'user' && activeDetail.status === 'completed' && activeDetail.repo_name &&
              <MissedIssueControl key={activeDetail.id} review={activeDetail} reload={loadDetail}/>}

            {activeDetail.status === 'failed' && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                <div className="font-semibold">代码审查任务执行失败</div>
                <p className="mt-1">
                  {activeDetail.error_message || '未知错误，请检查后端日志或重试。'}
                </p>
              </div>
            )}

            {/* Issues Section */}
            {activeDetail.status === 'completed' && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                    发现的问题 ({activeDetail.issues.length})
                  </h2>
                  <span className="text-xs text-slate-500 dark:text-zinc-400">
                    未处理 {openIssueCountInReview} / 已处理{' '}
                    {activeDetail.issues.length - openIssueCountInReview}
                  </span>
                </div>

                {activeDetail.issues.length === 0 ? (
                  <p className="rounded-lg border border-slate-200 p-3 text-xs leading-5 text-slate-600 dark:border-zinc-700 dark:text-zinc-300">
                    {activeDetail.verdict !== 'approve' || activeDetail.verification_trace?.audit?.needs_manual
                      ? '暂无具体问题条目，仍需人工复核。请查看上方结论和证据。'
                      : '本次未保留具体告警。请结合测试结果和业务规则判断是否可以合并。'}
                  </p>
                ) : openIssueCountInReview === 0 && (
                  <ZeroIssueCelebration message="本次报告中列出的已知问题均已处理。" />
                )}

                <div className="space-y-3">
                  {activeDetail.issues.map((issue) => (
                    <IssueCard
                      key={issue.id}
                      issue={issue}
                      onToggleStatus={handleToggleIssueStatus}
                      onOpenFixPrompt={setDrawerIssue}
                      onOpenAutoFix={setAutoFixIssue}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Collapsible Diff Preview */}
            {diffText && (
              <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
                <button
                  type="button"
                  onClick={() => setDiffExpanded((prev) => !prev)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:text-zinc-200 dark:hover:bg-zinc-800/40"
                >
                  <span>
                    Diff 预览 ({diffText.length.toLocaleString()} 字符)
                  </span>
                  {diffExpanded ? (
                    <ChevronUp className="h-4 w-4" />
                  ) : (
                    <ChevronDown className="h-4 w-4" />
                  )}
                </button>
                {diffExpanded && (
                  <div className="border-t border-slate-200 p-4 dark:border-zinc-800">
                    <pre className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800 dark:border-zinc-800 dark:bg-[#0d0d10] dark:text-zinc-200">
                      <code>{shownDiff}</code>
                    </pre>
                    {isLongDiff && !fullDiffShown && (
                      <button
                        type="button"
                        onClick={() => setFullDiffShown(true)}
                        className="mt-2 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        展开完整 Diff 内容
                      </button>
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        ) : null}

        <FixPromptDrawer
          issue={activeDetail ? drawerIssue : null}
          onClose={() => setDrawerIssue(null)}
        />
        <AutoFixDrawer
          issue={activeDetail ? autoFixIssue : null}
          onIssueResolved={handleAutoFixResolved}
          onClose={() => setAutoFixIssue(null)}
        />
        <ManualReviewModal
          review={manualReviewOpen ? activeDetail : null}
          onReviewed={setDetail}
          onClose={() => setManualReviewOpen(false)}
        />
        <NewReviewModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          onCreated={(review, notice) => {
            navigate(`/reports/${review.id}`, {
              state: notice ? { deduplicatedNotice: notice } : undefined,
            });
          }}
        />
      </div>
    );
  }

  // List View (/reports)
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            审查报告
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            查看全部 AI 代码审查报告、实时 SSE 执行进度与结论详情
          </p>
        </div>

        <button
          type="button"
          onClick={() => setModalOpen(true)}
          data-testid="new-review-btn"
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新建审查</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索审查报告标题、仓库或分支..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ReviewStatus | '')}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        >
          <option value="" className="bg-white dark:bg-zinc-900">
            全部状态
          </option>
          <option value="completed" className="bg-white dark:bg-zinc-900">
            已完成
          </option>
          <option value="llm_review" className="bg-white dark:bg-zinc-900">
            AI 审查中
          </option>
          <option value="parsing" className="bg-white dark:bg-zinc-900">
            Diff 解析中
          </option>
          <option value="failed" className="bg-white dark:bg-zinc-900">
            失败
          </option>
        </select>

        <select
          value={verdictFilter}
          onChange={(e) => setVerdictFilter(e.target.value as ReviewVerdict | '')}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        >
          <option value="" className="bg-white dark:bg-zinc-900">
            全部结论
          </option>
          <option value="approve" className="bg-white dark:bg-zinc-900">
            建议通过
          </option>
          <option value="comment" className="bg-white dark:bg-zinc-900">
            建议关注
          </option>
          <option value="request_changes" className="bg-white dark:bg-zinc-900">
            建议修改
          </option>
        </select>

        <button
          type="button"
          onClick={toggleMineScope}
          data-testid="mine-scope-toggle"
          title={mineOnly ? '当前仅显示我提交的审查，点击查看全部' : '当前显示全部审查，点击筛选我提交的'}
          className={
            mineOnly
              ? 'inline-flex items-center gap-1.5 rounded-lg border border-indigo-500 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/60 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25'
              : 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
          }
        >
          <GitPullRequest className="h-3.5 w-3.5" />
          <span>{mineOnly ? '我的提交' : '全部提交'}</span>
        </button>
        {requirementFilter && !id && (
          <button
            type="button"
            onClick={clearRequirementFilter}
            data-testid="requirement-filter-chip"
            title="当前仅显示该需求流水线送审的记录，点击取消过滤"
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500 bg-violet-50 px-3 py-1.5 text-sm font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/60 dark:bg-violet-500/15 dark:text-violet-300 dark:hover:bg-violet-500/25"
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>需求关联审查</span>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {listError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {listError}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        {listLoading ? (
          <div className="py-12 text-center text-sm text-slate-500 dark:text-zinc-400">
            正在加载审查报告...
          </div>
        ) : reviews.length === 0 ? (
          <div className="py-12 text-center">
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              {mineOnly ? '暂无我提交的审查记录' : '暂无审查报告'}
            </p>
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="mt-2 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              点击新建代码审查 →
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
                  <th className="px-4 py-3">审查标题 / 仓库</th>
                  <th className="px-4 py-3">来源</th>
                  <th className="px-4 py-3">状态</th>
                  <th className="px-4 py-3">结论</th>
                  <th className="px-4 py-3 text-right">评分</th>
                  <th className="px-4 py-3">提交时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                {reviews.map((rev) => {
                  const statusMeta = getReviewStatusMeta(rev.status);
                  const verdictMeta = getVerdictMeta(rev.verdict);
                  return (
                    <tr
                      key={rev.id}
                      onClick={() => navigate(`/reports/${rev.id}`)}
                      className="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-zinc-800/40"
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900 dark:text-zinc-100">
                          {rev.title}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-slate-500 dark:text-zinc-400">
                          <span>
                            {rev.repo_name || '默认仓库'} · {rev.branch || 'main'}
                          </span>
                          {rev.requirement_id && (
                            <Link
                              to={`/requirements/${rev.requirement_id}`}
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-0.5 font-sans text-[11px] font-medium text-indigo-500 hover:underline"
                            >
                              <ClipboardList className="h-3 w-3" />
                              关联需求
                            </Link>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-zinc-300">
                        {getSourceLabel(rev.source)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-xs font-medium ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-xs font-medium ${verdictMeta.className}`}
                        >
                          {verdictMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-zinc-100">
                        {formatScore(rev.score)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-zinc-400">
                        {formatDateTime(rev.created_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <NewReviewModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(review, notice) => {
          navigate(`/reports/${review.id}`, {
            state: notice ? { deduplicatedNotice: notice } : undefined,
          });
        }}
      />
    </div>
  );
};
