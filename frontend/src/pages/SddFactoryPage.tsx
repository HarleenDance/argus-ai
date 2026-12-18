import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useView } from '../contexts/ViewContext';
import { ApiError, sddApi } from '../lib/api';
import { formatRelativeTime } from '../lib/utils';
import { SddDocument, SddTemplate, SddTemplateSection } from '../types';

const STATUS_META: Record<string, { label: string; className: string }> = {
  draft: {
    label: '草稿',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
  },
  generated: {
    label: 'AI 已生成',
    className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
  },
  converted: {
    label: '已转需求',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
  },
};

interface TemplateFormState {
  name: string;
  description: string;
  sections: SddTemplateSection[];
}

const EMPTY_TEMPLATE_FORM: TemplateFormState = {
  name: '',
  description: '',
  sections: [
    { key: 'background', title: '背景与目标', hint: '业务背景与量化目标' },
    { key: 'acceptance', title: '验收标准', hint: '可执行的验收清单' },
  ],
};

const _slugKey = (title: string): string =>
  title
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^\w\u4e00-\u9fa5]/g, '')
    .slice(0, 32) || 'section';

export const SddFactoryPage: React.FC = () => {
  const { view } = useView();
  const navigate = useNavigate();

  const [templates, setTemplates] = useState<SddTemplate[]>([]);
  const [docs, setDocs] = useState<SddDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [keywords, setKeywords] = useState('');
  const [generating, setGenerating] = useState(false);

  const [currentDoc, setCurrentDoc] = useState<SddDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [converting, setConverting] = useState(false);

  const [showTemplateForm, setShowTemplateForm] = useState(false);
  const [templateForm, setTemplateForm] = useState<TemplateFormState>(EMPTY_TEMPLATE_FORM);
  const [creatingTemplate, setCreatingTemplate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tplRes, docRes] = await Promise.all([
        sddApi.listTemplates(view),
        sddApi.listDocuments(view),
      ]);
      setTemplates(tplRes.items);
      setDocs(docRes.items);
      setSelectedTemplateId((prev) => prev || tplRes.items.find((t) => t.is_system)?.id || '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载 SDD 模板失败');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerate = async () => {
    if (generating) return;
    const kw = keywords.trim();
    if (!kw || kw.length < 2) {
      setError('请输入至少 2 个字符的关键字或一句话描述');
      return;
    }
    if (!selectedTemplateId) {
      setError('请先选择一个 SDD 模板');
      return;
    }
    setGenerating(true);
    setError(null);
    setCurrentDoc(null);
    try {
      const doc = await sddApi.generateDocument(view, {
        template_id: selectedTemplateId,
        keywords: kw,
      });
      setCurrentDoc(doc);
      setDocs((prev) => [doc, ...prev.filter((d) => d.id !== doc.id)]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成 SDD 文档失败');
    } finally {
      setGenerating(false);
    }
  };

  const handleSave = async () => {
    if (!currentDoc || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await sddApi.updateDocument(view, currentDoc.id, {
        title: currentDoc.title,
        sections: currentDoc.sections,
      });
      setCurrentDoc({ ...currentDoc, ...saved, sections: currentDoc.sections });
      setDocs((prev) => prev.map((d) => (d.id === saved.id ? { ...d, ...saved } : d)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存文档失败');
    } finally {
      setSaving(false);
    }
  };

  const handleConvert = async () => {
    if (!currentDoc || converting) return;
    setConverting(true);
    setError(null);
    try {
      const res = await sddApi.convertDocument(view, currentDoc.id, {});
      navigate(`/requirements/${res.requirement_id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '转换为需求失败');
    } finally {
      setConverting(false);
    }
  };

  const handleCreateTemplate = async () => {
    if (creatingTemplate) return;
    if (!templateForm.name.trim() || templateForm.sections.length === 0) {
      setError('自定义模板需要名称和至少一个章节');
      return;
    }
    setCreatingTemplate(true);
    setError(null);
    try {
      const created = await sddApi.createTemplate(view, {
        name: templateForm.name.trim(),
        description: templateForm.description.trim(),
        sections: templateForm.sections.filter((s) => s.title.trim()),
      });
      setTemplates((prev) => [...prev, created]);
      setShowTemplateForm(false);
      setTemplateForm(EMPTY_TEMPLATE_FORM);
      setSelectedTemplateId(created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建模板失败');
    } finally {
      setCreatingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      await sddApi.deleteTemplate(view, id);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      if (selectedTemplateId === id) {
        setSelectedTemplateId(templates.find((t) => t.is_system)?.id || '');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除模板失败');
    }
  };

  const updateSection = (index: number, content: string) => {
    setCurrentDoc((prev) => {
      if (!prev) return prev;
      const sections = prev.sections.map((s, i) => (i === index ? { ...s, content } : s));
      return { ...prev, sections };
    });
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-800 dark:text-zinc-100">
            <Wand2 className="h-5 w-5 text-violet-500" />
            SDD 文档工厂
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">
            选择模板 + 输入关键字 → AI 生成完整规格文档（验收 / 数据 / 测评 / 设计 / 架构）→ 一键转入需求流水线
          </p>
        </div>
        <button
          type="button"
          data-testid="sdd-refresh-btn"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
      </header>

      {error && (
        <div
          data-testid="sdd-error"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16 text-sm text-slate-400 dark:text-zinc-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          正在加载模板...
        </div>
      ) : (
        <>
          {/* Step 1: template + keywords */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-zinc-200">
              <Sparkles className="h-4 w-4 text-violet-500" />
              第一步：选模板、给关键字
            </h2>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`sdd-template-${tpl.id}`}
                  onClick={() => setSelectedTemplateId(tpl.id)}
                  className={[
                    'rounded-lg border p-3 text-left transition-colors',
                    selectedTemplateId === tpl.id
                      ? 'border-violet-400 bg-violet-50/60 ring-1 ring-violet-300 dark:border-violet-500/50 dark:bg-violet-500/10 dark:ring-violet-500/30'
                      : 'border-slate-200 bg-white hover:border-slate-300 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-zinc-600',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-slate-800 dark:text-zinc-200">
                      {tpl.name}
                    </span>
                    {tpl.is_system ? (
                      <Lock className="h-3 w-3 shrink-0 text-slate-400" aria-label="系统模板" />
                    ) : (
                      <button
                        type="button"
                        aria-label="删除模板"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteTemplate(tpl.id);
                        }}
                        className="ml-auto shrink-0 text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500 dark:text-zinc-400">
                    {tpl.description}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {tpl.sections.slice(0, 4).map((s) => (
                      <span
                        key={s.key}
                        className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                      >
                        {s.title}
                      </span>
                    ))}
                    {tpl.sections.length > 4 && (
                      <span className="text-[10px] text-slate-400">+{tpl.sections.length - 4}</span>
                    )}
                  </div>
                </button>
              ))}
              <button
                type="button"
                data-testid="sdd-new-template-btn"
                onClick={() => setShowTemplateForm((v) => !v)}
                className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 p-3 text-xs text-slate-500 hover:border-violet-400 hover:text-violet-500 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-violet-500"
              >
                <Plus className="h-4 w-4" />
                自定义模板
              </button>
            </div>

            {showTemplateForm && (
              <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-zinc-700 dark:bg-zinc-800/40">
                <div className="flex gap-2">
                  <input
                    value={templateForm.name}
                    onChange={(e) =>
                      setTemplateForm((f) => ({ ...f, name: e.target.value }))
                    }
                    placeholder="模板名称（如：移动端功能模板）"
                    className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  />
                </div>
                <div className="space-y-1.5">
                  {templateForm.sections.map((s, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <input
                        value={s.title}
                        onChange={(e) =>
                          setTemplateForm((f) => ({
                            ...f,
                            sections: f.sections.map((x, j) =>
                              j === i
                                ? { ...x, title: e.target.value, key: _slugKey(e.target.value) }
                                : x,
                            ),
                          }))
                        }
                        placeholder="章节标题"
                        className="w-32 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      />
                      <input
                        value={s.hint}
                        onChange={(e) =>
                          setTemplateForm((f) => ({
                            ...f,
                            sections: f.sections.map((x, j) =>
                              j === i ? { ...x, hint: e.target.value } : x,
                            ),
                          }))
                        }
                        placeholder="生成提示（这一章写什么）"
                        className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      />
                      <button
                        type="button"
                        aria-label="删除章节"
                        onClick={() =>
                          setTemplateForm((f) => ({
                            ...f,
                            sections: f.sections.filter((_, j) => j !== i),
                          }))
                        }
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setTemplateForm((f) => ({
                        ...f,
                        sections: [...f.sections, { key: '', title: '', hint: '' }],
                      }))
                    }
                    className="text-[11px] font-medium text-violet-600 hover:underline dark:text-violet-400"
                  >
                    + 添加章节
                  </button>
                  <button
                    type="button"
                    data-testid="sdd-create-template-btn"
                    disabled={creatingTemplate}
                    onClick={() => void handleCreateTemplate()}
                    className="ml-auto inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    {creatingTemplate ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    保存模板
                  </button>
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <input
                data-testid="sdd-keywords-input"
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleGenerate();
                }}
                placeholder="关键字或一句话，如：给中小学校做一个学生成绩管理系统，支持班级排名"
                className="min-w-[240px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-violet-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
              />
              <button
                type="button"
                data-testid="sdd-generate-btn"
                disabled={generating}
                onClick={() => void handleGenerate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:from-violet-500 hover:to-fuchsia-500 disabled:opacity-50"
              >
                {generating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Wand2 className="h-4 w-4" />
                )}
                {generating ? 'AI 生成中...' : '生成 SDD 文档'}
              </button>
            </div>
          </section>

          {/* Step 2: generated document editor */}
          {currentDoc && (
            <section
              data-testid="sdd-document-editor"
              className="space-y-3 rounded-xl border border-violet-200 bg-white p-4 dark:border-violet-500/30 dark:bg-zinc-900"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  data-testid="sdd-doc-title"
                  value={currentDoc.title}
                  onChange={(e) => setCurrentDoc((d) => (d ? { ...d, title: e.target.value } : d))}
                  disabled={currentDoc.status === 'converted'}
                  className="min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <button
                  type="button"
                  data-testid="sdd-save-btn"
                  disabled={saving || currentDoc.status === 'converted'}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  保存修改
                </button>
                <button
                  type="button"
                  data-testid="sdd-convert-btn"
                  disabled={converting || currentDoc.status === 'converted'}
                  onClick={() => void handleConvert()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {converting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowRight className="h-3.5 w-3.5" />
                  )}
                  转入需求流水线
                </button>
              </div>
              {currentDoc.summary && (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-zinc-800/60 dark:text-zinc-400">
                  {currentDoc.summary}
                </p>
              )}
              <div className="space-y-3">
                {currentDoc.sections.map((section, index) => (
                  <div key={`${section.key}-${index}`} className="rounded-lg border border-slate-200 dark:border-zinc-700">
                    <div className="flex items-center gap-1.5 border-b border-slate-200 px-3 py-1.5 dark:border-zinc-700">
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                      <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                        {section.title}
                      </span>
                    </div>
                    <textarea
                      data-testid={`sdd-section-${section.key}`}
                      value={section.content}
                      onChange={(e) => updateSection(index, e.target.value)}
                      disabled={currentDoc.status === 'converted'}
                      rows={Math.min(12, Math.max(3, Math.ceil(section.content.length / 60)))}
                      className="w-full resize-y rounded-b-lg bg-transparent px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-700 focus:outline-none dark:text-zinc-300"
                    />
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Document history */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">我的 SDD 文档</h2>
            {docs.length === 0 ? (
              <p className="mt-2 text-xs text-slate-400 dark:text-zinc-500">
                还没有文档——选个模板、输入关键字，生成第一份规格文档吧。
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100 dark:divide-zinc-800">
                {docs.map((doc) => {
                  const meta = STATUS_META[doc.status] ?? STATUS_META.draft;
                  return (
                    <li key={doc.id} className="flex items-center gap-2 py-2">
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.className}`}
                      >
                        {meta.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => setCurrentDoc(doc)}
                        className="min-w-0 flex-1 truncate text-left text-xs text-slate-700 hover:text-violet-600 hover:underline dark:text-zinc-300"
                      >
                        {doc.title}
                      </button>
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {doc.template_name ? `${doc.template_name} · ` : ''}
                        {formatRelativeTime(doc.created_at)}
                      </span>
                      {doc.requirement_id && (
                        <button
                          type="button"
                          onClick={() => navigate(`/requirements/${doc.requirement_id}`)}
                          className="shrink-0 text-[10px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                        >
                          查看需求
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
};
