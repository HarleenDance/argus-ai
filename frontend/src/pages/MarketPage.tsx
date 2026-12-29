import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Download,
  Loader2,
  MessageSquare,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useView } from '../contexts/ViewContext';
import { ApiError, marketApi } from '../lib/api';
import { getDesktopBridge } from '../lib/desktopBridge';
import { formatDateTime } from '../lib/utils';
import type {
  MarketCategoryItem,
  MarketInstallItem,
  MarketPluginDetail,
  MarketPluginItem,
  MarketSearchResponse,
  MarketSort,
} from '../types';

type MarketTab = 'discover' | 'installed';

interface InstallDialogState {
  plugin: MarketPluginDetail;
  installing: boolean;
}

export const MarketPage: React.FC = () => {
  const { view } = useView();
  const navigate = useNavigate();

  const [tab, setTab] = useState<MarketTab>('discover');
  const [items, setItems] = useState<MarketPluginItem[]>([]);
  const [categories, setCategories] = useState<MarketCategoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState<MarketSort>('popular');
  const [searching, setSearching] = useState(false);
  const [aiBadge, setAiBadge] = useState<string | null>(null);

  const [installs, setInstalls] = useState<MarketInstallItem[]>([]);
  const [installsLoading, setInstallsLoading] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);
  const [installDialog, setInstallDialog] = useState<InstallDialogState | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const flash = (msg: string) => {
    setMessage(msg);
    window.setTimeout(() => setMessage(null), 4000);
  };

  const loadCatalog = useCallback(
    async (opts?: { q?: string }) => {
      setLoading(true);
      try {
        const res = await marketApi.list(view, {
          q: opts?.q,
          category: category === 'all' ? undefined : category,
          sort,
        });
        setItems(res.items);
        setCategories(res.categories);
        setAiBadge(null);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载插件目录失败');
      } finally {
        setLoading(false);
      }
    },
    [view, category, sort]
  );

  const loadInstalls = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setInstallsLoading(true);
    try {
      const res = await marketApi.listInstalls(view);
      setInstalls(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载已安装插件失败');
    } finally {
      if (!opts?.silent) setInstallsLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    void loadInstalls();
  }, [loadInstalls]);

  const handleKeywordSearch = () => {
    void loadCatalog({ q: searchInput.trim() || undefined });
  };

  const handleAiSearch = async () => {
    const query = searchInput.trim();
    if (!query || searching) return;
    setSearching(true);
    try {
      const res: MarketSearchResponse = await marketApi.search(view, query);
      setItems(res.items);
      setAiBadge(res.message);
      flash(
        res.used_ai
          ? `AI 挑选了 ${res.items.length} 个插件`
          : `关键词匹配到 ${res.items.length} 个插件`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'AI 搜索失败');
    } finally {
      setSearching(false);
    }
  };

  const openInstallDialog = async (plugin: MarketPluginItem) => {
    try {
      const detail = await marketApi.detail(view, plugin.slug);
      setInstallDialog({ plugin: detail, installing: false });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载插件详情失败');
    }
  };

  const confirmInstall = async () => {
    if (!installDialog) return;
    setInstallDialog({ ...installDialog, installing: true });
    try {
      const res = await marketApi.install(view, installDialog.plugin.slug);
      if (res.created_agent) {
        flash(
          res.replaced
            ? `「${res.install.plugin_name}」已更新到 v${res.install.plugin_version}，智能体已刷新`
            : `「${res.install.plugin_name}」安装成功，智能体已加入对话下拉框`
        );
      } else {
        flash(
          res.replaced
            ? `「${res.install.plugin_name}」已更新到 v${res.install.plugin_version}，${res.created_skills.length} 个技能已刷新`
            : `「${res.install.plugin_name}」安装成功，${res.created_skills.length} 个技能已注入 AI 对话`
        );
      }
      setInstallDialog(null);
      await Promise.all([loadCatalog({ q: searchInput.trim() || undefined }), loadInstalls({ silent: true })]);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '安装失败';
      setInstallDialog(null);
      setError(msg);
      await loadInstalls();
    }
  };

  const handleToggle = async (install: MarketInstallItem) => {
    if (togglingId) return;
    setTogglingId(install.id);
    try {
      await marketApi.toggleInstall(view, install.id, !install.is_enabled);
      if (install.type === 'agent') {
        flash(
          install.is_enabled
            ? `「${install.plugin_name}」已停用，智能体已从对话下拉框移除`
            : `「${install.plugin_name}」已启用，智能体回到对话下拉框`
        );
      } else {
        flash(
          install.is_enabled
            ? `「${install.plugin_name}」已停用，其技能不再注入 AI`
            : `「${install.plugin_name}」已启用`
        );
      }
      await loadInstalls();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换状态失败');
    } finally {
      setTogglingId(null);
    }
  };

  const handleUninstall = async (install: MarketInstallItem) => {
    try {
      const res = await marketApi.uninstall(view, install.id);
      setInstalls((prev) => prev.filter((row) => row.id !== install.id));
      flash(
        install.type === 'agent'
          ? `「${install.plugin_name}」已卸载，智能体已从对话下拉框移除`
          : `「${install.plugin_name}」已卸载，移除 ${res.removed_skills} 个技能`
      );
      setConfirmUninstall(null);
      await Promise.all([loadCatalog({ q: searchInput.trim() || undefined }), loadInstalls({ silent: true })]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '卸载失败');
    }
  };

  const installIndex = useMemo(() => {
    const map = new Map<string, MarketInstallItem>();
    for (const row of installs) map.set(row.plugin_slug, row);
    return map;
  }, [installs]);

  const renderPluginCard = (plugin: MarketPluginItem) => {
    const installed = plugin.installed || installIndex.has(plugin.slug);
    const isAgentPlugin = plugin.type === 'agent';
    return (
      <div
        key={plugin.slug}
        data-testid={`market-plugin-card-${plugin.slug}`}
        className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-indigo-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-indigo-500/40"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xl dark:bg-zinc-800">
            {plugin.icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-50">
                {plugin.name}
              </h3>
              {plugin.featured && (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                  精选
                </span>
              )}
              {isAgentPlugin && (
                <span className="inline-flex items-center gap-0.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
                  <Bot className="h-2.5 w-2.5" />
                  智能体
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
              {plugin.author} · v{plugin.version} · {plugin.install_count} 次安装
            </p>
          </div>
        </div>

        <p className="mt-3 line-clamp-3 text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
          {plugin.description}
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            {plugin.category_label}
          </span>
          {plugin.tags.map((tag) => (
            <span
              key={tag}
              className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400"
            >
              {tag}
            </span>
          ))}
          <span className="text-[10px] text-slate-400 dark:text-zinc-500">
            {isAgentPlugin ? '1 个智能体' : `${plugin.skill_count} 个技能`}
          </span>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setTab('installed')}
            className="text-xs text-slate-400 transition-colors hover:text-indigo-500 dark:text-zinc-500"
            title={isAgentPlugin ? '智能体安装后进入对话下拉框' : '插件把技能装进技能中心，可单独微调'}
          >
            {isAgentPlugin ? '对话下拉框使用 →' : '技能中心微调 →'}
          </button>
          {installed ? (
            <div className="flex items-center gap-2">
              {plugin.update_available && (
                <button
                  type="button"
                  onClick={() => void openInstallDialog(plugin)}
                  className="rounded-md bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                >
                  更新
                </button>
              )}
              {isAgentPlugin && plugin.agent_id && (
                <button
                  type="button"
                  data-testid={`market-goto-chat-${plugin.slug}`}
                  onClick={() => navigate(`/chat?agent=${encodeURIComponent(plugin.agent_id ?? '')}`)}
                  className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
                  title="跳转到智能对话，并在下拉框选中该智能体"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  去对话
                </button>
              )}
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {plugin.enabled === false ? '已停用' : '已安装'}
              </span>
            </div>
          ) : (
            <button
              type="button"
              data-testid={`market-install-btn-${plugin.slug}`}
              onClick={() => void openInstallDialog(plugin)}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
            >
              <Download className="h-3.5 w-3.5" />
              安装
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6" data-testid="market-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900 dark:text-zinc-50">
            <Store className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            插件市场
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">
            浏览精选插件、一键安装：技能插件注入 AI 对话与智能终端，智能体插件进入对话下拉框，停用即生效。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {getDesktopBridge() && (
            <Link
              to="/desktop-plugins"
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
            >
              管理本地桌面插件 (DSH 兼容)
            </Link>
          )}
          <Link
            to="/skills"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50"
          >
            前往技能中心
          </Link>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-zinc-700 dark:bg-zinc-800/80">
        {(
          [
            { key: 'discover', label: '发现', testId: 'market-tab-discover' },
            { key: 'installed', label: `已安装 (${installs.length})`, testId: 'market-tab-installed' },
          ] as { key: MarketTab; label: string; testId: string }[]
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            data-testid={t.testId}
            onClick={() => setTab(t.key)}
            className={[
              'flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-all',
              tab === t.key
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            {t.label}
          </button>
        ))}
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-500">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {tab === 'discover' && (
        <>
          {/* Search + filters */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleKeywordSearch();
                  }}
                  data-testid="market-search-input"
                  placeholder="搜索插件：名称 / 描述 / 标签，或用 AI 描述你的需求"
                  className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
                />
              </div>
              <button
                type="button"
                onClick={handleKeywordSearch}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 transition-colors hover:border-indigo-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                搜索
              </button>
              <button
                type="button"
                data-testid="market-ai-search-btn"
                onClick={() => void handleAiSearch()}
                disabled={searching || !searchInput.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                title="由你配置的模型从目录中挑选（消耗少量 token）；未配置模型时自动降级为关键词匹配"
              >
                {searching ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                AI 搜索
              </button>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as MarketSort)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                <option value="popular">热门</option>
                <option value="newest">最新</option>
                <option value="name">名称</option>
              </select>
            </div>

            {aiBadge && (
              <p className="text-xs text-indigo-500 dark:text-indigo-400">{aiBadge}</p>
            )}

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="market-category-all"
                onClick={() => setCategory('all')}
                className={[
                  'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  category === 'all'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-400',
                ].join(' ')}
              >
                全部
              </button>
              {categories.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  data-testid={`market-category-${c.key}`}
                  onClick={() => setCategory(c.key)}
                  className={[
                    'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    category === c.key
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-400',
                  ].join(' ')}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Catalog grid */}
          {loading ? (
            <div className="flex items-center justify-center py-16 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 py-16 text-center text-sm text-slate-400 dark:border-zinc-700">
              没有匹配的插件，换个关键词或试试 AI 搜索
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map(renderPluginCard)}
            </div>
          )}
        </>
      )}

      {tab === 'installed' && (
        <div className="space-y-3">
          {installsLoading ? (
            <div className="flex items-center justify-center py-16 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : installs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 py-16 text-center text-sm text-slate-400 dark:border-zinc-700">
              还没有安装任何插件——去「发现」页挑一个，一键安装即生效
            </div>
          ) : (
            installs.map((install) => {
              const detail = items.find((i) => i.slug === install.plugin_slug);
              return (
                <div
                  key={install.id}
                  data-testid={`market-install-row-${install.plugin_slug}`}
                  className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-xl dark:bg-zinc-800">
                    {detail?.icon ?? '🧩'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                        {install.plugin_name}
                      </h3>
                      <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                        v{install.plugin_version}
                      </span>
                      {install.type === 'agent' && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
                          <Bot className="h-2.5 w-2.5" />
                          智能体
                        </span>
                      )}
                      {install.update_available && (
                        <button
                          type="button"
                          onClick={() =>
                            detail && void openInstallDialog(detail)
                          }
                          className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-200 dark:bg-amber-500/15 dark:text-amber-300"
                        >
                          有新版本，点击更新
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                      {install.type === 'agent' ? '1 个智能体' : `${install.skill_count} 个技能`} ·
                      安装于 {formatDateTime(install.created_at)}
                      {install.is_enabled
                        ? install.type === 'agent'
                          ? ' · 已加入对话下拉框'
                          : ' · 技能注入中'
                        : ' · 已停用'}
                    </p>
                  </div>

                  {install.type === 'agent' && install.agent_id && (
                    <button
                      type="button"
                      data-testid={`market-install-goto-chat-${install.plugin_slug}`}
                      onClick={() => navigate(`/chat?agent=${encodeURIComponent(install.agent_id ?? '')}`)}
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
                      title="跳转到智能对话，并在下拉框选中该智能体"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      去对话
                    </button>
                  )}

                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                    <Power className="h-4 w-4" />
                    <button
                      type="button"
                      data-testid={`market-install-toggle-${install.plugin_slug}`}
                      disabled={togglingId === install.id}
                      onClick={() => void handleToggle(install)}
                      className={[
                        'relative h-5 w-9 rounded-full transition-colors disabled:opacity-50',
                        install.is_enabled
                          ? 'bg-emerald-500'
                          : 'bg-slate-300 dark:bg-zinc-600',
                      ].join(' ')}
                      aria-label={install.is_enabled ? '停用插件' : '启用插件'}
                    >
                      <span
                        className={[
                          'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all',
                          install.is_enabled ? 'left-[18px]' : 'left-0.5',
                        ].join(' ')}
                      />
                    </button>
                  </label>

                  {confirmUninstall === install.id ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-rose-600 dark:text-rose-400">
                        将移除 {install.skill_count} 个技能，确认？
                      </span>
                      <button
                        type="button"
                        data-testid="market-uninstall-confirm"
                        onClick={() => void handleUninstall(install)}
                        className="rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
                      >
                        确认卸载
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmUninstall(null)}
                        className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 dark:border-zinc-700 dark:text-zinc-300"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid={`market-uninstall-btn-${install.plugin_slug}`}
                      onClick={() => setConfirmUninstall(install.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      卸载
                    </button>
                  )}
                </div>
              );
            })
          )}
          <p className="text-xs text-slate-400 dark:text-zinc-500">
            技能插件可在 <Link to="/skills" className="text-indigo-500 hover:underline">技能中心</Link>{' '}
            单独编辑启停；智能体插件在对话页下拉框选用，点击「去对话」即可直达；目录更新后此页会出现「更新」入口，重新安装即可刷新。
          </p>
        </div>
      )}

      {/* Install confirmation dialog (DSH-style: see what it does before installing) */}
      {installDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div
            data-testid="market-install-dialog"
            className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-xl dark:bg-zinc-800">
                  {installDialog.plugin.icon}
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-50">
                    安装「{installDialog.plugin.name}」
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                    v{installDialog.plugin.version} · {installDialog.plugin.author} ·{' '}
                    {installDialog.plugin.category_label}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInstallDialog(null)}
                className="rounded-md p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-sm text-slate-600 dark:text-zinc-300">
              {installDialog.plugin.description}
            </p>

            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              {installDialog.plugin.type === 'agent'
                ? '安装前请查看该智能体的人设与工具集（无代码执行，提示词注入对话）：'
                : '安装前请查看插件将注入的技能与完整提示词（透明无代码执行，仅注入提示词）：'}
            </div>

            {installDialog.plugin.type === 'agent' && installDialog.plugin.agent ? (
              <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-500/30 dark:bg-violet-500/10">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-zinc-200">
                  <Bot className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  {installDialog.plugin.name}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {installDialog.plugin.agent.tools.map((tool) => (
                    <span
                      key={tool}
                      className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300"
                    >
                      工具：{tool}
                    </span>
                  ))}
                  <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                    安装后出现在对话下拉框
                  </span>
                </div>
                <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap rounded bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-600 dark:bg-zinc-900 dark:text-zinc-300">
                  {installDialog.plugin.agent.system_prompt}
                </pre>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                {installDialog.plugin.skills.map((skill) => (
                  <details
                    key={skill.name}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-zinc-700 dark:bg-zinc-800/60"
                  >
                    <summary className="cursor-pointer text-sm font-medium text-slate-800 dark:text-zinc-200">
                      {skill.name}
                      <span className="ml-2 text-xs font-normal text-slate-400">
                        {skill.category === 'terminal'
                          ? '注入智能终端'
                          : skill.category === 'chat'
                            ? '注入 AI 对话'
                            : '注入全部 AI 能力'}
                      </span>
                    </summary>
                    <p className="mt-2 text-xs text-slate-500 dark:text-zinc-400">
                      {skill.description}
                    </p>
                    <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-600 dark:bg-zinc-900 dark:text-zinc-300">
                      {skill.prompt}
                    </pre>
                  </details>
                ))}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setInstallDialog(null)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="market-install-confirm"
                onClick={() => void confirmInstall()}
                disabled={installDialog.installing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
              >
                {installDialog.installing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {installDialog.plugin.installed ? '确认更新' : '确认安装'}
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          void loadCatalog({ q: searchInput.trim() || undefined });
          void loadInstalls();
        }}
        className="inline-flex items-center gap-1 text-xs text-slate-400 transition-colors hover:text-indigo-500 dark:text-zinc-500"
      >
        <RefreshCw className="h-3 w-3" />
        刷新市场
      </button>
    </div>
  );
};
