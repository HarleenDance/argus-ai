import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { execCommand } from '../../lib/localAgent';
import AgentGate, { loadSavedProjectPath } from './AgentGate';

interface TerminalLine {
  command: string;
  stdout: string;
  stderr: string;
  code: number;
}

interface TerminalPanelProps {
  projectName: string;
}

export default function TerminalPanel({ projectName }: TerminalPanelProps) {
  const [cwd, setCwd] = useState(() => loadSavedProjectPath(projectName));
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [lines, running]);

  const run = useCallback(
    async (raw: string) => {
      const command = raw.trim();
      if (!command || !cwd) return;
      setDraft('');
      setCommandHistory((prev) => [...prev, command]);
      setHistoryIndex(-1);

      // Minimal `cd` support so navigation feels like a real terminal.
      if (command === 'cd' || command === 'cd ~') {
        setCwd(loadSavedProjectPath(projectName));
        return;
      }
      if (command.startsWith('cd ')) {
        const target = command.slice(3).trim().replace(/["']/g, '');
        const sep = cwd.includes('\\') ? '\\' : '/';
        let next: string;
        if (target === '..') {
          const parts = cwd.split(sep).filter(Boolean);
          parts.pop();
          next = parts.join(sep) + (parts.length ? sep : '');
          if (/^[a-zA-Z]:$/.test(next)) next += sep;
        } else if (/^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/') || target.startsWith('~')) {
          next = target.replace(/^[\\/]/, '').length === target.length ? target : target;
          if (target.startsWith('~')) {
            next = loadSavedProjectPath(projectName);
          }
        } else {
          next = cwd.endsWith(sep) ? cwd + target : cwd + sep + target;
        }
        setCwd(next);
        return;
      }

      setRunning(true);
      try {
        const res = await execCommand(command, cwd);
        setLines((prev) => [
          ...prev,
          { command, stdout: res.stdout, stderr: res.stderr, code: res.returncode },
        ]);
      } catch (err) {
        setLines((prev) => [
          ...prev,
          { command, stdout: '', stderr: err instanceof Error ? err.message : '执行失败', code: -1 },
        ]);
      } finally {
        setRunning(false);
      }
    },
    [cwd, projectName],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void run(draft);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commandHistory.length === 0) return;
      const nextIndex = historyIndex === -1 ? commandHistory.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIndex);
      setDraft(commandHistory[nextIndex] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex === -1) return;
      const nextIndex = historyIndex + 1;
      if (nextIndex >= commandHistory.length) {
        setHistoryIndex(-1);
        setDraft('');
      } else {
        setHistoryIndex(nextIndex);
        setDraft(commandHistory[nextIndex] ?? '');
      }
    }
  };

  if (!cwd) {
    return <AgentGate projectName={projectName} onReady={setCwd} title="内嵌终端" />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950 text-slate-100">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
        {lines.length === 0 && (
          <div className="py-4 text-slate-500">
            内嵌终端 · 在你的机器上真实执行（cwd: {cwd}）
            <br />
            支持 cd / 上下方向键翻历史 / 任意 shell 命令
          </div>
        )}
        {lines.map((line, idx) => (
          <div key={idx} className="mb-2">
            <div className="flex items-center gap-1 text-emerald-400">
              <ChevronRight className="h-3 w-3 shrink-0" />
              <span className="break-all">{line.command}</span>
            </div>
            {line.stdout && (
              <pre className="whitespace-pre-wrap break-all text-slate-200">{line.stdout}</pre>
            )}
            {line.stderr && (
              <pre className="whitespace-pre-wrap break-all text-rose-400">{line.stderr}</pre>
            )}
            {line.code !== 0 && (
              <div className="text-[10px] text-slate-500">exit code: {line.code}</div>
            )}
          </div>
        ))}
        {running && (
          <div className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-3 w-3 animate-spin" />
            执行中...
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-slate-800 px-3 py-2">
        <span className="max-w-40 truncate font-mono text-[10px] text-emerald-400" title={cwd}>
          {cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd}
        </span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={running}
          data-testid="terminal-input"
          placeholder="输入命令，Enter 执行..."
          className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-600"
          spellCheck={false}
          autoComplete="off"
        />
      </div>
    </div>
  );
}
