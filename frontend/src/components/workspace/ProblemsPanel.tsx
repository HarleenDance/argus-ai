import React, { useCallback, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { execCommand } from '../../lib/localAgent';
import AgentGate, { loadSavedProjectPath } from './AgentGate';

export interface WorkspaceProblemItem {
  id: string;
  filePath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  code?: string;
  message: string;
}

interface ProblemsPanelProps {
  projectName: string;
  localRootPath?: string;
  onJumpToProblem: (filePath: string, line: number, column?: number) => void;
  onAskAiFix: (problem: WorkspaceProblemItem) => void;
  onCountChange?: (count: number) => void;
}

const PRESET_CHECKS = [
  { id: 'tsc', label: 'TypeScript (tsc)', cmd: 'npx tsc --noEmit' },
  { id: 'ruff', label: 'Python (ruff)', cmd: 'ruff check .' },
  { id: 'pytest', label: 'Pytest', cmd: 'pytest -q --tb=short' },
  { id: 'eslint', label: 'ESLint', cmd: 'npx eslint . --format unix' },
];

function normalizePath(rawPath: string, rootPath: string): string {
  const cleaned = rawPath.replace(/^["']|["']$/g, '').replace(/\\/g, '/').trim();
  const normRoot = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normRoot && cleaned.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return cleaned.slice(normRoot.length + 1);
  }
  return cleaned.replace(/^\.\//, '');
}

export function parseDiagnosticOutput(output: string, rootPath: string): WorkspaceProblemItem[] {
  const results: WorkspaceProblemItem[] = [];
  const seen = new Set<string>();
  const lines = (output || '').split(/\r?\n/);

  const pushItem = (item: Omit<WorkspaceProblemItem, 'id'>) => {
    const filePath = normalizePath(item.filePath, rootPath);
    if (!filePath || filePath.startsWith('node_modules/')) return;
    const key = `${filePath}:${item.line}:${item.column}:${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({
      id: `prob-${results.length + 1}-${item.line}`,
      ...item,
      filePath,
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    // 1. TypeScript format: path/file.ts(12,5): error TS2345: message
    const tsMatch = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+([A-Z]+\d+)?:\s*(.+)$/i.exec(line);
    if (tsMatch) {
      pushItem({
        filePath: tsMatch[1],
        line: Number(tsMatch[2]),
        column: Number(tsMatch[3]),
        severity: tsMatch[4].toLowerCase() === 'warning' ? 'warning' : 'error',
        code: tsMatch[5] || undefined,
        message: tsMatch[6].trim(),
      });
      continue;
    }

    // 2. Ruff / ESLint / GCC / Rust / Go format: path/file.py:12:5: F401 message
    const unixMatch = /^([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+):(\d+)(?::(\d+))?:\s*(.+)$/.exec(line);
    if (unixMatch) {
      const msg = unixMatch[4].trim();
      const isWarn = /\bwarn(?:ing)?\b/i.test(msg);
      const codeMatch = /^([A-Z]{1,4}\d{2,5})\b/.exec(msg);
      pushItem({
        filePath: unixMatch[1],
        line: Number(unixMatch[2]),
        column: unixMatch[3] ? Number(unixMatch[3]) : 1,
        severity: isWarn ? 'warning' : 'error',
        code: codeMatch?.[1],
        message: msg,
      });
      continue;
    }

    // 3. Python Traceback format: File "app/main.py", line 42, in foo
    const pyMatch = /^File\s+"([^"]+)",\s+line\s+(\d+)/.exec(line);
    if (pyMatch) {
      const nextMsg = (lines[i + 2] || lines[i + 1] || '').trim();
      pushItem({
        filePath: pyMatch[1],
        line: Number(pyMatch[2]),
        column: 1,
        severity: 'error',
        message: nextMsg || line,
      });
    }
  }
  return results;
}

export const ProblemsPanel: React.FC<ProblemsPanelProps> = ({
  projectName,
  localRootPath,
  onJumpToProblem,
  onAskAiFix,
  onCountChange,
}) => {
  const [cwd, setCwd] = useState(() => localRootPath || loadSavedProjectPath(projectName));
  const [customCmd, setCustomCmd] = useState('npx tsc --noEmit');
  const [running, setRunning] = useState(false);
  const [lastCmd, setLastCmd] = useState<string | null>(null);
  const [lastExitCode, setLastExitCode] = useState<number | null>(null);
  const [problems, setProblems] = useState<WorkspaceProblemItem[]>([]);
  const [rawSnippet, setRawSnippet] = useState<string>('');

  const effectiveCwd = localRootPath || cwd;

  const runCheck = useCallback(
    async (cmd: string) => {
      const trimmed = cmd.trim();
      if (!trimmed || !effectiveCwd || running) return;
      setRunning(true);
      setLastCmd(trimmed);
      setCustomCmd(trimmed);
      try {
        const res = await execCommand(trimmed, effectiveCwd);
        setLastExitCode(res.returncode);
        const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
        const parsed = parseDiagnosticOutput(combined, effectiveCwd);
        setProblems(parsed);
        onCountChange?.(parsed.length);
        setRawSnippet(parsed.length === 0 && !res.ok ? combined.slice(0, 1200) : '');
      } catch (err) {
        const msg = err instanceof Error ? err.message : '诊断执行失败';
        setLastExitCode(-1);
        setProblems([]);
        onCountChange?.(0);
        setRawSnippet(msg);
      } finally {
        setRunning(false);
      }
    },
    [effectiveCwd, running, onCountChange],
  );

  if (!effectiveCwd) {
    return <AgentGate projectName={projectName} onReady={setCwd} title="问题诊断面板" />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950 text-slate-100" data-testid="ide-problems-panel">
      {/* Preset Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 px-3 py-1.5 text-[11px]">
        {PRESET_CHECKS.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={running}
            onClick={() => void runCheck(p.cmd)}
            data-testid={`problems-preset-${p.id}`}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-300 transition-colors hover:border-indigo-500 hover:text-white disabled:opacity-40"
          >
            {p.label}
          </button>
        ))}
        <div className="ml-auto flex min-w-[200px] flex-1 items-center gap-1 sm:max-w-xs">
          <input
            value={customCmd}
            onChange={(e) => setCustomCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runCheck(customCmd);
            }}
            placeholder="自定义检查命令..."
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-200 outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            disabled={running || !customCmd.trim()}
            onClick={() => void runCheck(customCmd)}
            data-testid="problems-run-btn"
            className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            扫描
          </button>
          {problems.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setProblems([]);
                setRawSnippet('');
                onCountChange?.(0);
              }}
              className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              title="清空诊断列表"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Diagnostic List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5 font-mono text-[11px]">
        {running ? (
          <div className="flex items-center justify-center gap-2 py-8 text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
            <span>正在运行 {lastCmd} ...</span>
          </div>
        ) : problems.length > 0 ? (
          <div className="space-y-1">
            {problems.map((p) => (
              <div
                key={p.id}
                className="group flex items-start justify-between gap-2 rounded-md border border-transparent px-2 py-1.5 transition-colors hover:border-slate-800 hover:bg-slate-900/90"
              >
                <button
                  type="button"
                  onClick={() => onJumpToProblem(p.filePath, p.line, p.column)}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left"
                >
                  {p.severity === 'warning' ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-indigo-300">{p.filePath}</span>
                      <span className="rounded bg-slate-800 px-1 text-[10px] text-slate-400">
                        :{p.line}:{p.column}
                      </span>
                      {p.code && (
                        <span className="rounded bg-rose-500/15 px-1 text-[10px] text-rose-300">
                          {p.code}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 break-words text-slate-300">{p.message}</div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onAskAiFix(p)}
                  data-testid={`problems-ai-fix-${p.id}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/25"
                  title="将该错误定位与行号交给右侧 AI 助手一键生成修复补丁"
                >
                  <Sparkles className="h-3 w-3" />
                  AI 修复
                </button>
              </div>
            ))}
          </div>
        ) : rawSnippet ? (
          <div className="space-y-1.5 p-2">
            <div className="text-amber-400">命令返回非零退出码（{lastExitCode}），未能按标准 file:line 格式解析，原始输出：</div>
            <pre className="whitespace-pre-wrap break-all rounded bg-slate-900 p-2 text-[10px] text-slate-300">
              {rawSnippet}
            </pre>
          </div>
        ) : lastCmd && lastExitCode === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-emerald-400">
            <CheckCircle2 className="h-4 w-4" />
            <span>{lastCmd} 检查通过，0 个错误！</span>
          </div>
        ) : (
          <div className="py-6 text-center text-slate-500">
            点击上方编译器/Linter 预设（TypeScript / Ruff / Pytest / ESLint），自动提取报错行并支持一键「AI 修复」
          </div>
        )}
      </div>
    </div>
  );
};
