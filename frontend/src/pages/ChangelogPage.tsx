import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Hash, Search, Sparkles } from 'lucide-react';
import { DemoControlPanel } from '../components/changelog/DemoControlPanel';
import { useStatus } from '../contexts/StatusContext';
import {
  CHANGELOG_RELEASES,
  ChangelogRelease,
  CURRENT_VERSION,
} from '../data/changelogData';

const ITEM_TYPE_LABEL: Record<string, { label: string; className: string }> = {
  feat: {
    label: '新特性',
    className:
      'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  fix: {
    label: '修复',
    className:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
  perf: {
    label: '性能',
    className:
      'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  security: {
    label: '安全',
    className:
      'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
  },
};

export const ChangelogPage: React.FC = () => {
  const { simulatedRelease } = useStatus();
  const [searchQuery, setSearchQuery] = useState('');
  const [majorOnly, setMajorOnly] = useState(false);
  const [expandedVersions, setExpandedVersions] = useState<Record<string, boolean>>({
    'v0.5.2': true,
    'v0.5.1': true,
    'v0.5.0': true,
    'v0.5.3': true,
    'v0.6.0': true,
  });

  const combinedReleases = useMemo<ChangelogRelease[]>(() => {
    const base = [...CHANGELOG_RELEASES];
    if (simulatedRelease) {
      base.unshift({
        version: simulatedRelease.version,
        title: simulatedRelease.title,
        date: simulatedRelease.date,
        isMajor: simulatedRelease.isMajor,
        isSimulated: true,
        summary: simulatedRelease.summary,
        items: simulatedRelease.items,
      });
    }
    return base;
  }, [simulatedRelease]);

  const filteredReleases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return combinedReleases.filter((rel) => {
      if (majorOnly && !rel.isMajor) {
        return false;
      }
      if (!q) return true;
      return (
        rel.version.toLowerCase().includes(q) ||
        rel.title.toLowerCase().includes(q) ||
        rel.summary.toLowerCase().includes(q) ||
        rel.items.some(
          (item) =>
            item.text.toLowerCase().includes(q) || item.pr.toLowerCase().includes(q),
        )
      );
    });
  }, [combinedReleases, majorOnly, searchQuery]);

  const toggleExpand = (version: string) => {
    setExpandedVersions((prev) => ({
      ...prev,
      [version]: !(prev[version] ?? true),
    }));
  };

  return (
    <div className="space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
              更新日志
            </h1>
            <span
              data-testid="changelog-live-version"
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>当前版本 {CURRENT_VERSION}</span>
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            查看每次迭代的功能与修复。历史条目编号仅供检索，演示版本单独标记。
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="changelog-search"
            placeholder="搜索版本号、特性关键词或条目编号 (#148)..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
          />
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 select-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={majorOnly}
            onChange={(e) => setMajorOnly(e.target.checked)}
            data-testid="changelog-major-only"
            className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-zinc-600 dark:bg-zinc-800"
          />
          <span>仅看大版本</span>
        </label>
      </div>

      {/* Timeline */}
      {filteredReleases.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white py-12 text-center text-sm text-slate-500 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-400">
          未找到符合当前筛选条件的版本记录
        </div>
      ) : (
        <div className="relative space-y-5 pl-6 before:absolute before:top-3 before:bottom-3 before:left-2 before:w-px before:bg-slate-200 dark:before:bg-zinc-800">
          {filteredReleases.map((rel) => {
            const isExpanded = expandedVersions[rel.version] ?? true;
            return (
              <div key={rel.version} className="relative">
                {/* Timeline Dot */}
                <span
                  aria-hidden="true"
                  className={[
                    'absolute top-5 -left-6 flex h-4 w-4 items-center justify-center rounded-full border-2 bg-white dark:bg-[#09090b]',
                    rel.isSimulated
                      ? 'border-indigo-500'
                      : rel.isMajor
                        ? 'border-emerald-500'
                        : 'border-slate-400 dark:border-zinc-600',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'h-1.5 w-1.5 rounded-full',
                      rel.isSimulated
                        ? 'bg-indigo-500'
                        : rel.isMajor
                          ? 'bg-emerald-500'
                          : 'bg-slate-400 dark:bg-zinc-500',
                    ].join(' ')}
                  />
                </span>

                <article
                  data-testid={`changelog-card-${rel.version}`}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
                >
                  {/* Card Header */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(rel.version)}
                    className="flex w-full items-start justify-between gap-4 p-5 text-left transition-colors hover:bg-slate-50/70 dark:hover:bg-zinc-800/30"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-base font-bold text-slate-900 dark:text-zinc-50">
                          {rel.version}
                        </span>
                        {rel.version === CURRENT_VERSION && !rel.isSimulated && (
                          <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                            当前版本
                          </span>
                        )}
                        {rel.isSimulated && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-400">
                            <Sparkles className="h-3 w-3" />
                            <span>预览发版</span>
                          </span>
                        )}
                        <span
                          className={
                            rel.isMajor
                              ? 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                              : 'rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                          }
                        >
                          {rel.isMajor ? '大版本' : '小版本'}
                        </span>
                        <span className="font-mono text-xs text-slate-400 dark:text-zinc-500">
                          {rel.date}
                        </span>
                      </div>

                      <h2 className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        {rel.title}
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                        {rel.summary}
                      </p>
                    </div>

                    <span className="mt-1 shrink-0 text-slate-400 dark:text-zinc-500">
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </span>
                  </button>

                  {/* Expanded Items */}
                  {isExpanded && (
                    <div className="border-t border-slate-100 bg-slate-50/50 px-5 py-4 dark:border-zinc-800 dark:bg-zinc-900/30">
                      <ul className="space-y-2.5">
                        {rel.items.map((item, idx) => {
                          const meta = ITEM_TYPE_LABEL[item.type] ?? ITEM_TYPE_LABEL.feat;
                          return (
                            <li
                              key={`${rel.version}-${item.pr}-${idx}`}
                              className="flex flex-wrap items-start justify-between gap-2 text-xs"
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <span
                                  className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-medium ${meta.className}`}
                                >
                                  {meta.label}
                                </span>
                                <span className="leading-relaxed text-slate-700 dark:text-zinc-300">
                                  {item.text}
                                </span>
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                                <Hash className="h-3 w-3 text-slate-400" />
                                <span>{item.pr.replace(/^#/, '')}</span>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </article>
              </div>
            );
          })}
        </div>
      )}

      <DemoControlPanel />
    </div>
  );
};
