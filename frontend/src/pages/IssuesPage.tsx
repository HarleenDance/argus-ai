import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckSquare, ExternalLink, Search, Square } from 'lucide-react';
import { FixPromptDrawer } from '../components/issues/FixPromptDrawer';
import { AutoFixDrawer } from '../components/issues/AutoFixDrawer';
import { IssueCard } from '../components/issues/IssueCard';
import { ZeroIssueCelebration } from '../components/issues/ZeroIssueCelebration';
import { useView } from '../contexts/ViewContext';
import { ApiError, issuesApi } from '../lib/api';
import { IssueSeverity, IssueStatus, ReviewIssue } from '../types';

type StatusTab = 'open' | 'resolved' | 'all';

export const IssuesPage: React.FC = () => {
  const { view } = useView();

  const [items, setItems] = useState<ReviewIssue[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [openCount, setOpenCount] = useState(0);
  const [resolvedCount, setResolvedCount] = useState(0);

  const [statusTab, setStatusTab] = useState<StatusTab>('open');
  const [severityFilter, setSeverityFilter] = useState<IssueSeverity | ''>('');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerIssue, setDrawerIssue] = useState<ReviewIssue | null>(null);
  const [autoFixIssue, setAutoFixIssue] = useState<ReviewIssue | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const requestIdRef = useRef(0);

  const loadIssues = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await issuesApi.list(view, {
        status: statusTab,
        severity: severityFilter,
        q: searchQuery.trim() || undefined,
      });
      if (requestId !== requestIdRef.current) return;
      setItems(res.items);
      setTotalCount(res.total);
      setOpenCount(res.open_count);
      setResolvedCount(res.resolved_count);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(err instanceof ApiError ? err.message : '加载问题列表失败');
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [searchQuery, severityFilter, statusTab, view]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadIssues();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loadIssues]);

  const handleToggleStatus = async (issue: ReviewIssue, nextStatus: IssueStatus) => {
    setError(null);
    try {
      const res = await issuesApi.updateStatus(view, issue.id, nextStatus);
      const nextOpen = res.scope_open_count;
      setOpenCount(nextOpen);

      if (issue.status !== nextStatus) {
        if (nextStatus === 'resolved') {
          setResolvedCount((prev) => prev + 1);
        } else {
          setResolvedCount((prev) => Math.max(0, prev - 1));
        }
      }

      setItems((prev) => {
        if (statusTab !== 'all' && statusTab !== nextStatus) {
          return prev.filter((item) => item.id !== issue.id);
        }
        return prev.map((item) => (item.id === issue.id ? res.issue : item));
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新问题状态失败');
    }
  };

  const handleAutoFixResolved = (updated: ReviewIssue) => {
    setAutoFixIssue((prev) => (prev && prev.id === updated.id ? updated : prev));
    if (updated.status !== 'resolved') {
      setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      return;
    }
    const wasOpen = items.some((item) => item.id === updated.id && item.status !== 'resolved');
    if (wasOpen) {
      setOpenCount((prev) => Math.max(0, prev - 1));
      setResolvedCount((prev) => prev + 1);
    }
    setItems((prev) => {
      if (statusTab !== 'all' && statusTab !== updated.status) {
        return prev.filter((item) => item.id !== updated.id);
      }
      return prev.map((item) => (item.id === updated.id ? updated : item));
    });
  };

  const toggleIssueSelection = (issueId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(issueId)) {
        next.delete(issueId);
      } else {
        next.add(issueId);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const allVisibleSelected = items.length > 0 && items.every((item) => prev.has(item.id));
      if (allVisibleSelected) {
        return new Set();
      }
      return new Set(items.map((item) => item.id));
    });
  };

  const handleBulkUpdate = async (nextStatus: IssueStatus) => {
    if (selectedIds.size === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const res = await issuesApi.bulkUpdate(view, [...selectedIds], nextStatus);
      setSelectedIds(new Set());
      await loadIssues();
      if (res.missing > 0) {
        setError(`已更新 ${res.updated} 项，其中 ${res.missing} 项无权限或不存在被跳过`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '批量更新失败');
    } finally {
      setBulkBusy(false);
    }
  };

  const showZeroCelebration =
    !loading &&
    openCount === 0 &&
    searchQuery.trim() === '' &&
    severityFilter === '' &&
    (statusTab === 'open' || statusTab === 'all');

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
          问题中心
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
          统一管理跨仓库代码审查发现的问题，跟踪处理状态并一键生成 AI 修复提示词
        </p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        {/* Status Tabs */}
        <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
          <button
            type="button"
            data-testid="issues-filter-open"
            onClick={() => setStatusTab('open')}
            className={[
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all',
              statusTab === 'open'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            <span>未处理</span>
            <span className="rounded-full bg-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] dark:bg-zinc-700">
              {openCount}
            </span>
          </button>

          <button
            type="button"
            data-testid="issues-filter-resolved"
            onClick={() => setStatusTab('resolved')}
            className={[
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all',
              statusTab === 'resolved'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            <span>已处理</span>
            <span className="rounded-full bg-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] dark:bg-zinc-700">
              {resolvedCount}
            </span>
          </button>

          <button
            type="button"
            data-testid="issues-filter-all"
            onClick={() => setStatusTab('all')}
            className={[
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all',
              statusTab === 'all'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            <span>全部</span>
            <span className="rounded-full bg-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] dark:bg-zinc-700">
              {openCount + resolvedCount || totalCount}
            </span>
          </button>
        </div>

        {/* Severity + Search */}
        <div className="flex flex-1 flex-wrap items-center justify-end gap-2.5">
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as IssueSeverity | '')}
            data-testid="issues-severity-select"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="" className="bg-white dark:bg-zinc-900">
              全部级别
            </option>
            <option value="critical" className="bg-white dark:bg-zinc-900">
              Critical (严重)
            </option>
            <option value="high" className="bg-white dark:bg-zinc-900">
              High (高危)
            </option>
            <option value="medium" className="bg-white dark:bg-zinc-900">
              Medium (中等)
            </option>
            <option value="low" className="bg-white dark:bg-zinc-900">
              Low (低危)
            </option>
            <option value="info" className="bg-white dark:bg-zinc-900">
              Info (提示)
            </option>
          </select>

          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="issues-search-input"
              placeholder="搜索问题标题、文件路径..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Bulk Selection Bar */}
      {!loading && items.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
          data-testid="issues-bulk-bar"
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-indigo-600 dark:text-zinc-300 dark:hover:text-indigo-400"
              data-testid="issues-select-all-btn"
            >
              {items.length > 0 && items.every((item) => selectedIds.has(item.id)) ? (
                <CheckSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              ) : (
                <Square className="h-4 w-4" />
              )}
              <span>
                {selectedIds.size > 0 ? `已选 ${selectedIds.size} 项` : `全选本页 ${items.length} 项`}
              </span>
            </button>
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-xs text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200"
              >
                取消选择
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleBulkUpdate('resolved')}
              disabled={bulkBusy || selectedIds.size === 0}
              data-testid="issues-bulk-resolve-btn"
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-500 dark:hover:bg-emerald-400"
            >
              批量解决
            </button>
            <button
              type="button"
              onClick={() => handleBulkUpdate('open')}
              disabled={bulkBusy || selectedIds.size === 0}
              data-testid="issues-bulk-reopen-btn"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              批量重开
            </button>
          </div>
        </div>
      )}

      {showZeroCelebration && <ZeroIssueCelebration />}

      {/* Issues List */}
      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white py-12 text-center text-sm text-slate-500 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-400">
          正在加载问题列表...
        </div>
      ) : items.length === 0 ? (
        !showZeroCelebration && (
          <div className="rounded-xl border border-dashed border-slate-200 bg-white py-12 text-center text-sm text-slate-500 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-400">
            未找到匹配筛选条件的问题
          </div>
        )
      ) : (
        <div className="space-y-3">
          {items.map((issue) => {
            const isSelected = selectedIds.has(issue.id);
            return (
              <div
                key={issue.id}
                className={`space-y-1 rounded-xl transition-colors ${
                  isSelected
                    ? 'bg-indigo-50/60 ring-1 ring-indigo-200 dark:bg-indigo-500/10 dark:ring-indigo-500/30'
                    : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 px-1 pt-1">
                  <button
                    type="button"
                    onClick={() => toggleIssueSelection(issue.id)}
                    aria-label={isSelected ? '取消选中该问题' : '选中该问题'}
                    className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
                    data-testid={`issue-select-${issue.id}`}
                  >
                    {isSelected ? (
                      <CheckSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                    <span className="hidden sm:inline">{isSelected ? '已选中' : '选择'}</span>
                  </button>
                  <Link
                    to={`/reports/${issue.review_id}`}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
                  >
                    <span>所属报告</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>
                <IssueCard
                  issue={issue}
                  onToggleStatus={handleToggleStatus}
                  onOpenFixPrompt={setDrawerIssue}
                  onOpenAutoFix={setAutoFixIssue}
                />
              </div>
            );
          })}
        </div>
      )}

      <FixPromptDrawer issue={drawerIssue} onClose={() => setDrawerIssue(null)} />

      <AutoFixDrawer
        issue={autoFixIssue}
        onIssueResolved={handleAutoFixResolved}
        onClose={() => setAutoFixIssue(null)}
      />
    </div>
  );
};
