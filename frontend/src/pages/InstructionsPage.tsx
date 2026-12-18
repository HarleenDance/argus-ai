import React, { useCallback, useEffect, useState } from 'react';
import {
  BookMarked,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, instructionsApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { InstructionItem } from '../types';

interface FormState {
  name: string;
  description: string;
  content: string;
}

const EMPTY_FORM: FormState = { name: '', description: '', content: '' };

const InstructionsPage: React.FC = () => {
  const { view } = useView();
  const [items, setItems] = useState<InstructionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 表单：创建模式（editingId 为 null）或编辑模式
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await instructionsApi.list(view);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载指令库失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
    setNotice(null);
  };

  const openEdit = (item: InstructionItem) => {
    setEditingId(item.id);
    setForm({ name: item.name, description: item.description, content: item.content });
    setFormOpen(true);
    setNotice(null);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const handleSave = async () => {
    if (saving) return;
    if (!form.name.trim() || !form.content.trim()) {
      setError('名称与指令内容不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (editingId) {
        await instructionsApi.update(view, editingId, {
          name: form.name.trim(),
          description: form.description.trim(),
          content: form.content,
        });
        setNotice('指令已更新');
      } else {
        await instructionsApi.create(view, {
          name: form.name.trim(),
          description: form.description.trim(),
          content: form.content,
        });
        setNotice('指令已保存到指令库');
      }
      closeForm();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存指令失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: InstructionItem) => {
    if (loading) return;
    setError(null);
    try {
      await instructionsApi.remove(view, item.id);
      if (editingId === item.id) closeForm();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除指令失败');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            <BookMarked className="h-5 w-5 text-violet-500" />
            指令库
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            v0.26.0 Trae 平替：把常用提示词沉淀为可复用指令，聊天输入框一键插入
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
            data-testid="instructions-create-btn"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-violet-500"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建指令</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* 创建 / 编辑表单 */}
      {formOpen && (
        <section
          data-testid="instructions-form"
          className="rounded-xl border border-violet-200 bg-white p-4 shadow-sm dark:border-violet-500/30 dark:bg-[#18181b] dark:shadow-none"
        >
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-50">
              <Pencil className="h-4 w-4 text-violet-500" />
              {editingId ? '编辑指令' : '新建指令'}
            </h2>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                指令名称（唯一）
              </span>
              <input
                data-testid="instructions-form-name"
                value={form.name}
                onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="如：深度代码审查"
                maxLength={128}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:border-violet-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                描述（可选）
              </span>
              <input
                data-testid="instructions-form-description"
                value={form.description}
                onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                placeholder="一句话说明这条指令做什么"
                maxLength={500}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:border-violet-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              />
            </label>
          </div>
          <label className="mt-3 block">
            <span className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-zinc-400">
              指令内容（插入聊天输入框的完整提示词）
            </span>
            <textarea
              data-testid="instructions-form-content"
              value={form.content}
              onChange={(e) => setForm((prev) => ({ ...prev, content: e.target.value }))}
              rows={6}
              maxLength={8000}
              placeholder="如：请按照 PEP8 与团队规范审查当前代码，列出问题与修复建议。"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs leading-relaxed text-slate-700 placeholder:text-slate-400 focus:border-violet-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            />
          </label>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              data-testid="instructions-form-save"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-violet-500 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>{editingId ? '保存修改' : '保存指令'}</span>
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
              <span>取消</span>
            </button>
          </div>
        </section>
      )}

      {/* 指令列表 */}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-xs text-slate-400">
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          加载指令库...
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="instructions-empty"
          className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-200 py-12 text-xs text-slate-400 dark:border-zinc-700 dark:text-zinc-500"
        >
          <BookMarked className="h-5 w-5" />
          <span>指令库还是空的，点击「新建指令」沉淀第一条可复用提示词</span>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="instructions-list">
          {items.map((item) => (
            <article
              key={item.id}
              data-testid={`instruction-item-${item.name}`}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                      {item.name}
                    </h3>
                    <span className="rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-400">
                      使用 {item.usage_count} 次
                    </span>
                  </div>
                  {item.description && (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                      {item.description}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid={`instruction-edit-${item.name}`}
                    onClick={() => openEdit(item)}
                    title="编辑指令"
                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-zinc-800 dark:hover:text-indigo-400"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid={`instruction-delete-${item.name}`}
                    onClick={() => void handleDelete(item)}
                    title="删除指令"
                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <details className="mt-2">
                <summary className="cursor-pointer text-[11px] font-medium text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400">
                  展开指令内容
                </summary>
                <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-700 dark:bg-zinc-900 dark:text-zinc-300">
                  {item.content}
                </pre>
              </details>
              <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-400 dark:text-zinc-500">
                <MessageSquarePlus className="h-3 w-3" />
                在聊天输入框的「指令」菜单中一键插入 · 更新于 {formatRelativeTime(item.updated_at)}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};

export default InstructionsPage;
