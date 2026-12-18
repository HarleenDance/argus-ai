/**
 * Offline drawio board (WaLiCode Apache-2.0 asset bundle under
 * frontend/public/drawio) embedded via the JSON postMessage protocol.
 * The page layer owns persistence of the XML (local disk / cloud workspace).
 */

import { Download, Loader2, Save, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

export const DRAWIO_FILE_PATH = 'diagrams/board.drawio';

const BLANK_XML =
  '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';

interface DrawioBoardProps {
  initialXml: string;
  dark: boolean;
  saving?: boolean;
  onSave: (xml: string) => void;
  onAiGenerate: () => void;
}

export default function DrawioBoard({
  initialXml,
  dark,
  saving,
  onSave,
  onAiGenerate,
}: DrawioBoardProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const [exporting, setExporting] = useState(false);

  const embedSrc = `/drawio/index.html?embed=1&proto=json&splash=0&saveAndExit=0&chrome=1&dark=${dark ? 1 : 0}`;

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.event === 'init') {
        frame.contentWindow?.postMessage(
          JSON.stringify({
            action: 'load',
            xml: initialXml.trim() ? initialXml : BLANK_XML,
            autosave: 0,
          }),
          '*',
        );
        setReady(true);
      } else if (msg.event === 'save') {
        onSave(String(msg.xml ?? ''));
      } else if (msg.event === 'export') {
        const data = String(msg.data ?? '');
        if (data) {
          const a = document.createElement('a');
          a.href = `data:image/png;base64,${data}`;
          a.download = 'diagram.png';
          a.click();
        }
        setExporting(false);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [initialXml, onSave]);

  const postAction = useCallback(
    (action: string, extra: Record<string, unknown> = {}) => {
      iframeRef.current?.contentWindow?.postMessage(
        JSON.stringify({ action, ...extra }),
        '*',
      );
    },
    [],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-50 dark:bg-zinc-900">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-100 px-2.5 py-1.5 dark:border-zinc-800">
        <span className="flex-1 truncate text-[10px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
          draw.io 离线画板 · 保存至 {DRAWIO_FILE_PATH}
        </span>
        <button
          type="button"
          data-testid="drawio-ai-generate"
          onClick={onAiGenerate}
          title="让 AI 根据当前项目结构生成架构图（Agent 写入画板文件）"
          className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
        >
          <Sparkles className="h-3 w-3" />
          AI 架构图
        </button>
        <button
          type="button"
          data-testid="drawio-export"
          disabled={!ready || exporting}
          onClick={() => {
            setExporting(true);
            postAction('export', { format: 'png' });
            window.setTimeout(() => setExporting(false), 5000);
          }}
          className="inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {exporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
          导出 PNG
        </button>
        <button
          type="button"
          data-testid="drawio-save"
          disabled={!ready || saving}
          onClick={() => postAction('save')}
          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-40"
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
          保存
        </button>
      </div>
      <iframe
        ref={iframeRef}
        title="drawio-board"
        src={embedSrc}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}
