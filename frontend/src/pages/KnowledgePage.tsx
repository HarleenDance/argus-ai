import React, { useCallback, useEffect, useState } from 'react';
import {
  BookMarked,
  CheckCircle2,
  Lightbulb,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, knowledgeApi } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/utils';
import {
  KnowledgeItem,
  KnowledgeSource,
  KnowledgeType,
} from '../types';

const TYPE_META: Record<KnowledgeType, { label: string; icon: React.FC<{ className?: string }>; className: string }> = {
  standard: {
    label: '团队规范',
    icon: ShieldCheck,
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
  },
  lesson: {
    label: '历史教训',
    icon: Lightbulb,
    className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
  },
  pattern: {
    label: '最佳模式',
    icon: BookMarked,
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
};

const SOURCE_META: Record<KnowledgeSource, string> = {
  human: '人工录入',
  manual_review: '人工驳回沉淀',
  review_issue: '审查问题沉淀',
  tdd_failure: '测试失败沉淀',
};

interface KnowledgeFormState {
  k_type: KnowledgeType;
  title: string;
  content: string;
}

const EMPTY_FORM: KnowledgeFormState = { k_type: 'lesson', title: '', content: '' };

export const KnowledgePage: React.FC = () => {
  const { view } = useView();
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<KnowledgeType | ''>('');
  const [query, setQuery] = useState('');
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<KnowledgeFormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<KnowledgeFormState>(EMPTY_FORM);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await knowledgeApi.list(view, {
        type: typeFilter,
        include_disabled: includeDisabled,
        q: query.trim() || undefined,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载知识库失败');
    } finally {
      setLoading(false);
    }
  }, [view, typeFilter, includeDisabled, query]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const handleCreate = async () => {
    if (!form.title.trim() || !form.content.trim()) {
      setError('标题和内容均不能为空');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await knowledgeApi.create(view, {
        k_type: form.k_type,
        title: form.title.trim(),
        content: form.content,
      });
      setForm(EMPTY_FORM);
      setShowCreate(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建知识条目失败');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleEnabled = async (item: KnowledgeItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      await knowledgeApi.update(view, item.id, { enabled: !item.enabled });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新知识条目失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: KnowledgeItem) => {
    if (!window.confirm(`确认删除知识条目「${item.title}」？`)) return;
    setBusyId(item.id);
    setError(null);
    try {
      await knowledgeApi.remove(view, item.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除知识条目失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingId) return;
    if (!editForm.title.trim() || !editForm.content.trim()) {
      setError('标题和内容均不能为空');
      return;
    }
    setSavingEdit(true);
    setError(null);
    try {
      await knowledgeApi.update(view, editingId, {
        k_type: editForm.k_type,
        title: editForm.title.trim(),
        content: editForm.content,
      });
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存知识条目失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const openEdit = (item: KnowledgeItem) => {
    setEditingId(item.id);
    setEditForm({ k_type: item.k_type, title: item.title, content: item.content });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            团队知识库
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            规范 / 教训 / 模式自动注入 SDD 拆解、TDD 生成与 AI 审查提示词 —— 越用越强
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            data-testid="create-knowledge-btn"
            onClick={() => setShowCreate((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增知识</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {showCreate && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">新增知识条目</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                条目类型
              </label>
              <select
                value={form.k_type}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, k_type: e.target.value as KnowledgeType }))
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value="standard">团队规范</option>
                <option value="lesson">历史教训</option>
                <option value="pattern">最佳模式</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                标题 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                maxLength={255}
                placeholder="例如：所有对外接口必须先写单元测试"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
              内容（生成任务 / 测试 / 审查时自动注入提示词）<span className="text-rose-500">*</span>
            </label>
            <textarea
              value={form.content}
              onChange={(e) => setForm((prev) => ({ ...prev, content: e.target.value }))}
              rows={5}
              maxLength={8000}
              placeholder="描述团队必须遵守的规范、历史踩坑教训或推荐实现模式"
              className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>保存条目</span>
            </button>
          </div>
        </section>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-700 dark:bg-zinc-800/80">
          {([['', '全部'], ['standard', '规范'], ['lesson', '教训'], ['pattern', '模式']] as const).map(
            ([value, label]) => (
              <button
                key={value || 'all'}
                type="button"
                onClick={() => setTypeFilter(value)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-all ${
                  typeFilter === value
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ),
          )}
        </div>
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={255}
            placeholder="搜索标题或内容..."
            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          />
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={includeDisabled}
            onChange={(e) => setIncludeDisabled(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 dark:border-zinc-600"
          />
          显示已停用
        </label>
      </div>

      {/* Knowledge list */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载知识库...
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-14 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
          <BookMarked className="h-6 w-6" />
          <span>
            还没有知识条目 —— 人工驳回审查时会自动沉淀教训，也可以手动录入团队规范
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const typeMeta = TYPE_META[item.k_type] ?? TYPE_META.lesson;
            const TypeIcon = typeMeta.icon;
            const isBusy = busyId === item.id;
            return (
              <div
                key={item.id}
                data-testid={`knowledge-card-${item.id}`}
                className={`rounded-xl border bg-white p-4 shadow-sm dark:shadow-none ${
                  item.enabled
                    ? 'border-slate-200 dark:border-zinc-800 dark:bg-[#18181b]'
                    : 'border-dashed border-slate-200 opacity-60 dark:border-zinc-700 dark:bg-[#18181b]'
                }`}
              >
                {editingId === item.id ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          条目类型
                        </label>
                        <select
                          value={editForm.k_type}
                          onChange={(e) =>
                            setEditForm((prev) => ({ ...prev, k_type: e.target.value as KnowledgeType }))
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          <option value="standard">团队规范</option>
                          <option value="lesson">历史教训</option>
                          <option value="pattern">最佳模式</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          标题
                        </label>
                        <input
                          type="text"
                          value={editForm.title}
                          onChange={(e) => setEditForm((prev) => ({ ...prev, title: e.target.value }))}
                          maxLength={255}
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                        内容
                      </label>
                      <textarea
                        value={editForm.content}
                        onChange={(e) => setEditForm((prev) => ({ ...prev, content: e.target.value }))}
                        rows={5}
                        maxLength={8000}
                        className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        <X className="h-3.5 w-3.5" />
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleSaveEdit()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 dark:bg-indigo-500"
                      >
                        {savingEdit ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        保存修改
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <TypeIcon className="h-4 w-4 text-slate-400 dark:text-zinc-500" />
                      <span className="text-sm font-medium text-slate-900 dark:text-zinc-50">
                        {item.title}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${typeMeta.className}`}
                      >
                        {typeMeta.label}
                      </span>
                      <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                        {SOURCE_META[item.source] ?? item.source}
                      </span>
                      {!item.enabled && (
                        <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-500">
                          已停用
                        </span>
                      )}
                      {item.usage_count > 0 && (
                        <span className="text-[11px] text-slate-400 dark:text-zinc-500" title="被注入提示词的次数">
                          注入 {item.usage_count} 次
                        </span>
                      )}
                    </div>
                    <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-slate-50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
                      {item.content}
                    </pre>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                        创建于 {formatDateTime(item.created_at)} · 更新 {formatRelativeTime(item.updated_at)}
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEdit(item)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline disabled:opacity-50 dark:text-indigo-400"
                        >
                          <Pencil className="h-3 w-3" />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleEnabled(item)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 hover:underline disabled:opacity-50 dark:text-amber-400"
                        >
                          {isBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          {item.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-500 hover:underline disabled:opacity-50 dark:text-rose-400"
                        >
                          {isBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                          删除
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
