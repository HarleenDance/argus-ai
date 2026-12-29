import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Download,
  History,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Terminal as TerminalIcon,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { useView } from '../contexts/ViewContext';
import { ApiError, skillsApi } from '../lib/api';
import { getDesktopBridge, openPluginPanelOverlay } from '../lib/desktopBridge';
import { formatDateTime } from '../lib/utils';
import type {
  Skill,
  SkillCategory,
  SkillEvolutionLogItem,
  SkillEvolutionSummary,
  SkillExportBundle,
} from '../types';

const CATEGORY_META: Record<
  SkillCategory,
  { label: string; icon: React.FC<{ className?: string }>; badge: string; desc: string }
> = {
  chat: {
    label: '对话助手',
    icon: MessageSquare,
    badge: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
    desc: '注入 AI 对话（侧边栏助手 / 审查讨论）',
  },
  terminal: {
    label: '终端 Agent',
    icon: TerminalIcon,
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    desc: '注入智能终端 AI Agent 计划生成',
  },
  universal: {
    label: '通用',
    icon: Cpu,
    badge: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
    desc: '注入平台全部 AI 能力',
  },
};

const SOURCE_LABEL: Record<string, string> = {
  preset: '预置',
  manual: '自定义',
  evolution: '自进化',
};

const EVENT_META: Record<string, { label: string; badge: string }> = {
  auto_created: { label: '自动创建', badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' },
  auto_disabled: { label: '自动停用', badge: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' },
  suggestion: { label: '建议', badge: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
};

interface SkillForm {
  id: string | null;
  name: string;
  description: string;
  category: SkillCategory;
  prompt: string;
}

const emptyForm: SkillForm = { id: null, name: '', description: '', category: 'universal', prompt: '' };

export const SkillCenterPage: React.FC = () => {
  const { view } = useView();

  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<SkillForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [evolving, setEvolving] = useState(false);
  const [evolutionSummary, setEvolutionSummary] = useState<SkillEvolutionSummary | null>(null);
  const [logs, setLogs] = useState<SkillEvolutionLogItem[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | SkillCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const flash = (msg: string) => {
    setMessage(msg);
    window.setTimeout(() => setMessage(null), 4000);
  };

  const loadSkills = useCallback(async () => {
    setLoading(true);
    try {
      const res = await skillsApi.list(view, undefined, searchQuery.trim() || undefined);
      setSkills(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载技能列表失败');
    } finally {
      setLoading(false);
    }
  }, [view, searchQuery]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await skillsApi.listEvolutionLogs(view);
      setLogs(res.items);
    } catch {
      // auxiliary panel
    } finally {
      setLogsLoading(false);
    }
  }, [view]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadSkills();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loadSkills]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleToggle = async (skill: Skill) => {
    setError(null);
    try {
      const updated = await skillsApi.update(view, skill.id, { is_enabled: !skill.is_enabled });
      setSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      flash(updated.is_enabled ? `已启用「${updated.name}」` : `已停用「${updated.name}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换失败');
    }
  };

  const handleSave = async () => {
    if (!form) return;
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    if (!name || !prompt) {
      setError('技能名称与提示内容不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (form.id) {
        const updated = await skillsApi.update(view, form.id, {
          name,
          description: form.description.trim(),
          category: form.category,
          prompt,
        });
        setSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        flash(`已更新「${updated.name}」（v${updated.version}）`);
      } else {
        const created = await skillsApi.create(view, {
          name,
          description: form.description.trim(),
          category: form.category,
          prompt,
        });
        setSkills((prev) => [...prev, created]);
        flash(`已创建「${created.name}」，即刻对所有 AI 生效`);
      }
      setForm(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (skill: Skill) => {
    if (!window.confirm(`确定删除技能「${skill.name}」？删除后 AI 不再应用该技能。`)) return;
    setError(null);
    try {
      await skillsApi.remove(view, skill.id);
      setSkills((prev) => prev.filter((s) => s.id !== skill.id));
      if (form?.id === skill.id) setForm(null);
      flash(`已删除「${skill.name}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  const handleFeedback = async (skill: Skill, useful: boolean) => {
    setError(null);
    try {
      const updated = await skillsApi.feedback(view, skill.id, useful);
      setSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '反馈失败');
    }
  };

  const handleEvolve = async () => {
    setEvolving(true);
    setError(null);
    try {
      const summary = await skillsApi.evolve(view);
      setEvolutionSummary(summary);
      flash(summary.message);
      await Promise.all([loadSkills(), loadLogs()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '进化执行失败');
    } finally {
      setEvolving(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const bundle = await skillsApi.exportBundle(view);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `argus-skills-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      flash(`已导出 ${bundle.total} 个技能`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async () => {
    const text = importText.trim();
    if (!text) {
      setError('请粘贴导出的 JSON 内容');
      return;
    }
    let bundle: SkillExportBundle;
    try {
      bundle = JSON.parse(text) as SkillExportBundle;
    } catch {
      setError('JSON 解析失败，请检查内容');
      return;
    }
    if (!Array.isArray(bundle.skills) || bundle.skills.length === 0) {
      setError('JSON 中没有可导入的技能（skills 为空）');
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const res = await skillsApi.importBundle(view, bundle.skills);
      setImportOpen(false);
      setImportText('');
      flash(`导入 ${res.imported} 个技能${res.skipped ? `，跳过同名 ${res.skipped} 个` : ''}`);
      await loadSkills();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const visible = filter === 'all' ? skills : skills.filter((s) => s.category === filter);
  const enabledCount = skills.filter((s) => s.is_enabled).length;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6" data-testid="skill-center-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900 dark:text-zinc-50">
            <Sparkles className="h-5 w-5 text-violet-500" />
            Skill 技能中心
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-zinc-400">
            技能是一段注入平台 AI 的专业指令：启用后自动作用于 AI 对话与终端 AI Agent
            计划生成。自进化引擎会从你的高频命令中提炼新技能，并自动停用持续负反馈的技能。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {getDesktopBridge() && (
            <button
              type="button"
              onClick={() =>
                openPluginPanelOverlay({
                  title: '自进化 Skill 中心（贝叶斯评分 · SKILL.md 发布与回滚）',
                  panelPath: '/skill-evolution',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Sparkles className="h-3.5 w-3.5" />
              本地自进化面板 (DSH)
            </button>
          )}
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            data-testid="skill-import-open"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="从导出的 JSON 导入技能（同名跳过）"
          >
            <Upload className="h-3.5 w-3.5" />
            导入
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting}
            data-testid="skill-export"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="把全部技能导出为可移植 JSON"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            导出
          </button>
          <button
            type="button"
            onClick={() => setForm({ ...emptyForm })}
            data-testid="skill-new"
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400"
          >
            <Plus className="h-3.5 w-3.5" />
            新建技能
          </button>
          <button
            type="button"
            onClick={() => void handleEvolve()}
            disabled={evolving}
            data-testid="skill-evolve"
            title="分析高频命令与反馈，自动创建/停用技能"
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-600 px-3 py-2 text-xs font-medium text-white hover:from-violet-500 hover:to-indigo-500 disabled:opacity-60"
          >
            {evolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
            立即进化
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {message}
        </div>
      )}
      {evolutionSummary && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 dark:border-emerald-500/30 dark:bg-emerald-500/5">
            <p className="text-lg font-semibold text-emerald-700 dark:text-emerald-300">
              +{evolutionSummary.created}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">自动创建技能</p>
          </div>
          <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-3 dark:border-rose-500/30 dark:bg-rose-500/5">
            <p className="text-lg font-semibold text-rose-700 dark:text-rose-300">
              -{evolutionSummary.disabled}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">自动停用技能</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-zinc-700 dark:bg-zinc-800/50">
            <p className="text-lg font-semibold text-slate-700 dark:text-zinc-200">
              {evolutionSummary.scanned_commands}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">扫描高频命令</p>
          </div>
        </div>
      )}

      {/* 技能列表 */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-violet-500" />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              技能库（{skills.length}，已启用 {enabledCount}）
            </span>
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
            <div className="relative w-44">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索技能名称/描述..."
                data-testid="skill-search-input"
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-2.5 pl-7 text-xs text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            {(['all', 'chat', 'terminal', 'universal'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                data-testid={`skill-filter-${key}`}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  filter === key
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300'
                    : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
                }`}
              >
                {key === 'all' ? '全部' : CATEGORY_META[key].label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadSkills()}
              className="ml-1 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="p-4">
          {form && (
            <div
              className="mb-4 rounded-xl border border-violet-200 bg-violet-50/50 p-3.5 dark:border-violet-500/30 dark:bg-violet-500/5"
              data-testid="skill-form"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                  {form.id ? '编辑技能' : '新建技能'}
                </span>
                <button
                  type="button"
                  onClick={() => setForm(null)}
                  className="rounded p-1 text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="技能名称（例如：数据库排查专家）"
                  data-testid="skill-form-name"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value as SkillCategory })}
                  data-testid="skill-form-category"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  {(Object.keys(CATEGORY_META) as SkillCategory[]).map((key) => (
                    <option key={key} value={key}>
                      {CATEGORY_META[key].label} — {CATEGORY_META[key].desc}
                    </option>
                  ))}
                </select>
              </div>
              <input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="一句话说明技能用途（可选）"
                className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <textarea
                value={form.prompt}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                rows={4}
                placeholder="注入 AI 的指令内容。例如：排查数据库问题时先查看连接数（show processlist），再检查慢查询日志，最后给出索引建议。"
                data-testid="skill-form-prompt"
                className="mt-2.5 w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  data-testid="skill-form-save"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-60 dark:bg-violet-500"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  {form.id ? '保存修改' : '创建技能'}
                </button>
                <button
                  type="button"
                  onClick={() => setForm(null)}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {loading && skills.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400 dark:text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              加载技能...
            </div>
          )}
          {!loading && visible.length === 0 && (
            <p className="py-10 text-center text-sm text-slate-400 dark:text-zinc-500">
              {filter === 'all' ? '暂无技能' : '该分类下暂无技能'}
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            {visible.map((skill) => {
              const meta = CATEGORY_META[skill.category];
              return (
                <div
                  key={skill.id}
                  data-testid="skill-card"
                  className={`rounded-xl border p-3.5 transition ${
                    skill.is_enabled
                      ? 'border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/60'
                      : 'border-slate-200 bg-slate-50/60 opacity-70 dark:border-zinc-800 dark:bg-zinc-900/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-50">
                          {skill.name}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${meta.badge}`}
                        >
                          <meta.icon className="h-3 w-3" />
                          {meta.label}
                        </span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                          {SOURCE_LABEL[skill.source] || skill.source}
                        </span>
                        {!skill.is_enabled && (
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-zinc-700 dark:text-zinc-300">
                            已停用
                          </span>
                        )}
                      </div>
                      {skill.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-zinc-400">
                          {skill.description}
                        </p>
                      )}
                    </div>
                    {/* 启用开关 */}
                    <button
                      type="button"
                      onClick={() => void handleToggle(skill)}
                      title={skill.is_enabled ? '停用该技能' : '启用该技能'}
                      data-testid="skill-toggle"
                      className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                        skill.is_enabled ? 'bg-violet-600' : 'bg-slate-300 dark:bg-zinc-700'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                          skill.is_enabled ? 'left-[22px]' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  <p className="mt-2 line-clamp-3 rounded-lg bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-zinc-800/60 dark:text-zinc-300">
                    {skill.prompt}
                  </p>

                  <div className="mt-2.5 flex items-center justify-between">
                    <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-zinc-400">
                      <span title="被 AI 调用次数">调用 {skill.usage_count}</span>
                      <span title="正/负反馈数" className="inline-flex items-center gap-1">
                        <ThumbsUp className="h-3 w-3 text-emerald-500" />
                        {skill.feedback_useful}
                        <ThumbsDown className="ml-1 h-3 w-3 text-rose-400" />
                        {skill.feedback_not_useful}
                      </span>
                      {skill.version > 1 && <span>v{skill.version}</span>}
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void handleFeedback(skill, true)}
                        title="这个技能有用"
                        className="rounded p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-500/10"
                      >
                        <ThumbsUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleFeedback(skill, false)}
                        title="这个技能没帮助（连续 3 次负反馈将被自动停用）"
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-500/10"
                      >
                        <ThumbsDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setForm({
                            id: skill.id,
                            name: skill.name,
                            description: skill.description,
                            category: skill.category,
                            prompt: skill.prompt,
                          })
                        }
                        title="编辑"
                        className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(skill)}
                        title="删除"
                        className="rounded p-1.5 text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 进化日志 */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-violet-500" />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              自进化记录（{logs.length}）
            </span>
          </div>
          <span className="text-[11px] text-slate-400 dark:text-zinc-500">
            高频命令提炼 · 低效技能自动停用
          </span>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-zinc-800/70">
          {logsLoading && logs.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400 dark:text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              加载进化记录...
            </div>
          )}
          {!logsLoading && logs.length === 0 && (
            <p className="py-8 text-center text-sm text-slate-400 dark:text-zinc-500">
              暂无进化记录。在智能终端高频执行命令后，点击「立即进化」即可自动提炼技能。
            </p>
          )}
          {logs.map((log) => {
            const eventMeta = EVENT_META[log.event] || {
              label: log.event,
              badge: 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300',
            };
            return (
              <div key={log.id} className="flex items-start justify-between gap-4 px-4 py-2.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${eventMeta.badge}`}
                    >
                      {eventMeta.label}
                    </span>
                    <span className="truncate text-xs font-medium text-slate-800 dark:text-zinc-200">
                      {log.skill_name || '(技能已删除)'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">{log.reason}</p>
                </div>
                <span className="shrink-0 text-[11px] text-slate-400 dark:text-zinc-500">
                  {formatDateTime(log.created_at)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 导入技能弹窗 */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                导入技能
              </span>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                data-testid="skill-import-cancel"
                className="rounded p-1 text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              粘贴「导出」得到的 JSON 内容；同名技能会自动跳过。
            </p>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={8}
              data-testid="skill-import-text"
              placeholder='{"version":1,"skills":[{"name":"...","prompt":"...","category":"universal",...}]}'
              className="mt-2 w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-violet-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleImport()}
                disabled={importing}
                data-testid="skill-import-submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-60 dark:bg-violet-500"
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                导入
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
