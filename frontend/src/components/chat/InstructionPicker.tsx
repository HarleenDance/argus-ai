import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookMarked, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useView } from '../../contexts/ViewContext';
import { instructionsApi } from '../../lib/api';
import { InstructionItem } from '../../types';

interface InstructionPickerProps {
  /** 插入回调：把指令内容追加到宿主输入框 */
  onInsert: (content: string) => void;
  /** 触发按钮附加样式（与宿主工具栏按钮风格对齐） */
  buttonClassName?: string;
}

/**
 * v0.26.0 指令库快捷插入（Trae 平替）：聊天输入框旁的「指令」下拉，
 * 点选即把保存的提示词插入输入框并上报一次使用。
 */
const InstructionPicker: React.FC<InstructionPickerProps> = ({ onInsert, buttonClassName }) => {
  const { view } = useView();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<InstructionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await instructionsApi.list(view, 50);
      setItems(res.items);
      loadedRef.current = true;
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    if (open && !loadedRef.current) {
      void load();
    }
  }, [open, load]);

  const handlePick = (item: InstructionItem) => {
    onInsert(item.content);
    setOpen(false);
    // 上报使用次数（尽力而为，失败不影响插入）
    void instructionsApi.use(view, item.id).catch(() => undefined);
  };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid="instruction-picker-btn"
        onClick={() => setOpen((prev) => !prev)}
        title="指令库：插入保存的可复用提示词"
        className={
          buttonClassName ??
          'inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-violet-300 hover:text-violet-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-violet-500/50'
        }
      >
        <BookMarked className="h-4 w-4" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            data-testid="instruction-picker-panel"
            className="absolute bottom-full right-0 z-50 mb-2 w-72 overflow-hidden rounded-xl border border-violet-200 bg-white shadow-xl dark:border-violet-500/30 dark:bg-zinc-900"
          >
            <div className="border-b border-violet-100 px-3 py-2 text-[11px] font-semibold tracking-wider text-violet-500 uppercase dark:border-violet-500/20 dark:text-violet-400">
              指令库（点击插入）
            </div>
            <div className="max-h-64 overflow-y-auto">
              {loading ? (
                <div className="flex items-center justify-center gap-1.5 py-6 text-xs text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  加载指令...
                </div>
              ) : items.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-slate-400 dark:text-zinc-500">
                  <span>还没有保存的指令</span>
                  <Link
                    to="/instructions"
                    onClick={() => setOpen(false)}
                    className="rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-medium text-violet-700 hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300"
                  >
                    前往指令库新建
                  </Link>
                </div>
              ) : (
                items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`instruction-pick-${item.name}`}
                    onClick={() => handlePick(item)}
                    className="flex w-full flex-col items-start gap-0.5 border-b border-slate-100 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-violet-50/60 dark:border-zinc-800 dark:hover:bg-violet-500/10"
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-slate-800 dark:text-zinc-200">
                        {item.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400 dark:text-zinc-500">
                        {item.usage_count} 次
                      </span>
                    </span>
                    {item.description && (
                      <span className="line-clamp-1 text-[11px] text-slate-500 dark:text-zinc-400">
                        {item.description}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
            <Link
              to="/instructions"
              onClick={() => setOpen(false)}
              className="block border-t border-violet-100 px-3 py-2 text-center text-[11px] font-medium text-violet-600 hover:bg-violet-50 dark:border-violet-500/20 dark:text-violet-400 dark:hover:bg-violet-500/10"
            >
              管理指令库 →
            </Link>
          </div>
        </>
      )}
    </div>
  );
};

export default InstructionPicker;
