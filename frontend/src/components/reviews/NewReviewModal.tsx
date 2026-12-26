import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileCode2, RefreshCw, Sparkles, X } from 'lucide-react';
import { useStatus } from '../../contexts/StatusContext';
import { useView } from '../../contexts/ViewContext';
import { ApiError, reviewsApi, llmProvidersApi } from '../../lib/api';
import { generateIdempotencyKey } from '../../lib/utils';
import { ReviewSummary, VerificationOptions, LLMProvider, CreateReviewPayload } from '../../types';
import { VerificationSetup } from './VerificationPanel';

interface NewReviewModalProps {
  initial?: { repo: string; diff: string; title: string };
  open: boolean;
  onClose: () => void;
  onCreated: (review: ReviewSummary, deduplicatedNotice?: string) => void;
}

const PRESET_SQL_INJECTION = {
  title: 'Fix user query filter in repository',
  repo_name: 'acme/argus-demo-api',
  branch: 'fix/user-query',
  raw_diff: `diff --git a/app/db/users.py b/app/db/users.py
index 3a91c12..8b44e09 100644
--- a/app/db/users.py
+++ b/app/db/users.py
@@ -14,7 +14,9 @@ def get_user_by_name(cursor, username: str):
-    cursor.execute("SELECT id, username, role FROM users WHERE username = %s", (username,))
+    # Quick lookup for admin search
+    query = f"SELECT id, username, role FROM users WHERE username = '{username}'"
+    cursor.execute(query)
     return cursor.fetchone()
`,
};

const PRESET_CLEAN_CODE = {
  title: 'Add safe pagination helper for audit logs',
  repo_name: 'acme/argus-demo-api',
  branch: 'feat/pagination-helper',
  raw_diff: `diff --git a/app/utils/pagination.py b/app/utils/pagination.py
new file mode 100644
index 0000000..c12f890
--- /dev/null
+++ b/app/utils/pagination.py
@@ -0,0 +1,16 @@
+from typing import Tuple
+
+
+def normalize_pagination(limit: int = 20, offset: int = 0, max_limit: int = 100) -> Tuple[int, int]:
+    """Clamp limit and offset to safe bounds."""
+    safe_limit = max(1, min(int(limit), max_limit))
+    safe_offset = max(0, int(offset))
+    return safe_limit, safe_offset
`,
};

const PRESET_LOCKFILE_MINIFIED = {
  title: 'Upgrade UI dependencies and update service handler',
  repo_name: 'acme/argus-web',
  branch: 'chore/deps-update',
  raw_diff: `diff --git a/package-lock.json b/package-lock.json
index 1111111..2222222 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,4 +1,4 @@
 {
-  "version": "1.0.0"
+  "version": "1.0.1"
 }
diff --git a/dist/app.min.js b/dist/app.min.js
index 3333333..4444444 100644
--- a/dist/app.min.js
+++ b/dist/app.min.js
@@ -1 +1 @@
-console.log("old");
+console.log("new");
diff --git a/app/service.py b/app/service.py
index 5555555..6666666 100644
--- a/app/service.py
+++ b/app/service.py
@@ -8,4 +8,2 @@
 def divide_ratio(total: int, count: int) -> float:
-    if count == 0:
-        return 0.0
     return total / count
`,
};

export const NewReviewModal: React.FC<NewReviewModalProps> = ({ open, onClose, onCreated, initial }) => {
  const { view } = useView();
  const { markStreamActive } = useStatus();

  const [title, setTitle] = useState(initial?.title ?? '');
  const [repoName, setRepoName] = useState(initial?.repo ?? 'acme/service-backend');
  const [branch, setBranch] = useState('main');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [routing,route]=useState<CreateReviewPayload['routing']>();
  const [providers,setProviders]=useState<LLMProvider[]>([]);
  const [memory,enableMemory]=useState(false);
  const [verification, setVerification] = useState<VerificationOptions>();
  const [rawDiff, setRawDiff] = useState(initial?.diff ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rawDiffRef = useRef(rawDiff);
  rawDiffRef.current = rawDiff;

  useEffect(() => {
    if (open) {
      setVerification(undefined);enableMemory(false);route(undefined);
      setError(null);
      if (rawDiffRef.current === '') {
        setIdempotencyKey(generateIdempotencyKey());
      }
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const charCount = rawDiff.length;
  const exceedsLimit = charCount > 60000;

  const applyPreset = (preset: typeof PRESET_SQL_INJECTION) => {
    setTitle(preset.title);
    setRepoName(preset.repo_name);
    setBranch(preset.branch);
    setRawDiff(preset.raw_diff);
    setError(null);
  };

  const handleRegenerateKey = () => {
    setIdempotencyKey(generateIdempotencyKey());
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawDiff.trim()) {
      setError('请粘贴有效的 Git Diff 内容后再提交审查');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const created = await reviewsApi.create(view, {
        title: title.trim() || undefined,
        repo_name: repoName.trim() || undefined,
        branch: branch.trim() || undefined,
        idempotency_key: idempotencyKey.trim() || undefined,
        raw_diff: rawDiff,
        routing,use_memory:memory,
        verification,
      });

      if (created.deduplicated) {
        onCreated(created, '检测到重复幂等键，已打开已有审查报告');
      } else {
        markStreamActive(created.id);
        onCreated(created);
      }
      setTitle('');
      setRepoName('acme/service-backend');
      setBranch('main');
      setRawDiff('');
      setError(null);
      setIdempotencyKey(generateIdempotencyKey());
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('创建代码审查失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="新建 AI 代码审查"
        data-testid="new-review-modal"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#18181b]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-50">
              新建代码审查
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Sample Presets */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              <span>快速填入示例 Diff</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="preset-sql-injection"
                onClick={() => applyPreset(PRESET_SQL_INJECTION)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-indigo-500/50 dark:hover:text-indigo-400"
              >
                SQL 注入示例
              </button>
              <button
                type="button"
                data-testid="preset-clean"
                onClick={() => applyPreset(PRESET_CLEAN_CODE)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:text-emerald-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-emerald-500/50 dark:hover:text-emerald-400"
              >
                干净代码示例
              </button>
              <button
                type="button"
                data-testid="preset-lockfile"
                onClick={() => applyPreset(PRESET_LOCKFILE_MINIFIED)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-amber-300 hover:text-amber-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-amber-500/50 dark:hover:text-amber-400"
              >
                含 Lockfile/Minified 示例
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                审查标题
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                data-testid="review-title-input"
                placeholder="例如：Fix SQL query parameterization"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                幂等键 (Idempotency Key)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  data-testid="review-idempotency-input"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <button
                  type="button"
                  onClick={handleRegenerateKey}
                  title="重新生成幂等键"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>生成</span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                仓库名称
              </label>
              <input
                type="text"
                value={repoName}
                onChange={(e) => setRepoName(e.target.value)}
                placeholder="owner/repo"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                分支名称
              </label>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                Git Diff 内容 <span className="text-rose-500">*</span>
              </label>
              <span
                className={
                  exceedsLimit
                    ? 'font-mono text-xs font-medium text-amber-600 dark:text-amber-400'
                    : 'font-mono text-xs text-slate-500 dark:text-zinc-400'
                }
              >
                {charCount.toLocaleString()} / 60,000 字符
              </span>
            </div>
            <textarea
              rows={10}
              required
              value={rawDiff}
              onChange={(e) => setRawDiff(e.target.value)}
              data-testid="review-diff-textarea"
              placeholder="在此粘贴 git diff 输出..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-[#0d0d10] dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:bg-[#0d0d10]"
            />
            {exceedsLimit && (
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  当前 Diff 超过 60,000 字符上限，后端预处理将自动忽略 lock / *.min.js 文件并按规则截断。
                </span>
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={memory} onChange={e=>enableMemory(e.target.checked)}/>匹配本仓库已确认的缺陷记忆，最多发送三条给主审模型</label>
          <div className="space-y-2 rounded-xl border border-indigo-200 p-3 text-sm">
            <label><input type="checkbox" checked={!!routing} onChange={e=>{
              route(e.target.checked?{economy:'',complex:''}:undefined);
              if(e.target.checked)llmProvidersApi.list('user').then(r=>setProviders(r.items)).catch(e=>setError(e.message));
            }}/> 按变更规模、关键词和单价选择主审模型</label>
            {routing&&<><p className="text-xs">小范围改动且估价更低时选轻量模型。任一单价未知时选复杂任务模型。会向选中的服务发送本次审查输入。</p>
              {(['economy','complex'] as const).map(k=><select required key={k} className="block w-full rounded border bg-transparent p-2" value={routing[k]} onChange={e=>route({...routing,[k]:e.target.value})}>
                <option value="">{k==='economy'?'轻量候选':'复杂任务模型'}</option>
                {providers.map(p=><option value={p.id} key={p.id}>{p.name} · {p.model} · 每百万 token 的输入/输出美元单价 {p.input_cost_per_1m||'未知'} / {p.output_cost_per_1m||'未知'}</option>)}
              </select>)}</>}
          </div>
          <VerificationSetup value={verification} onChange={setVerification} />

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-testid="review-submit-btn"
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {submitting ? '提交中...' : '开始 AI 审查'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
