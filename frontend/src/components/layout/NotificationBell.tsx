import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, CheckCheck, Eraser, X, XCircle } from 'lucide-react';
import { notificationsApi } from '../../lib/api';
import { useView } from '../../contexts/ViewContext';
import type { NotificationItem } from '../../types';

const POLL_INTERVAL_MS = 30_000;

const TYPE_META: Record<string, { dot: string; text: string; label: string }> = {
  critical: {
    dot: 'bg-rose-500',
    text: 'text-rose-600 dark:text-rose-400',
    label: '严重',
  },
  warning: {
    dot: 'bg-amber-500',
    text: 'text-amber-600 dark:text-amber-400',
    label: '预警',
  },
  success: {
    dot: 'bg-emerald-500',
    text: 'text-emerald-600 dark:text-emerald-400',
    label: '成功',
  },
  info: {
    dot: 'bg-sky-500',
    text: 'text-sky-600 dark:text-sky-400',
    label: '通知',
  },
};

// v0.26.0 提醒来源分类（source 前缀 → 小标签）
const SOURCE_META: Record<string, string> = {
  handoff: '交付验收',
  project: '项目空间',
  task_due: '到期提醒',
  req_milestone: '里程碑',
  stage: '管道',
};

function sourceTag(source: string): string | null {
  const prefix = source.split(':')[0];
  return SOURCE_META[prefix] ?? null;
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export const NotificationBell: React.FC = () => {
  const { view } = useView();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await notificationsApi.list(view);
      setItems(res.items);
      setUnread(res.unread);
    } catch {
      // Silent: the bell is a passive poller.
    }
  }, [view]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const handleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next) void refresh();
  };

  const markRead = async (id: string) => {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
    setUnread((prev) => Math.max(0, prev - 1));
    try {
      await notificationsApi.markRead(view, id);
    } catch {
      void refresh();
    }
  };

  const markAll = async () => {
    try {
      await notificationsApi.markAllRead(view);
      setItems((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnread(0);
    } catch {
      void refresh();
    }
  };

  const removeOne = async (id: string) => {
    const target = items.find((n) => n.id === id);
    try {
      await notificationsApi.remove(view, id);
      setItems((prev) => prev.filter((n) => n.id !== id));
      if (target && !target.is_read) {
        setUnread((prev) => Math.max(0, prev - 1));
      }
    } catch {
      void refresh();
    }
  };

  const clearRead = async () => {
    try {
      await notificationsApi.clearRead(view);
      setItems((prev) => prev.filter((n) => !n.is_read));
    } catch {
      void refresh();
    }
  };

  const readCount = items.length - unread;

  const hasCritical = items.some((n) => !n.is_read && (n.type === 'critical' || n.type === 'warning'));

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleOpen}
        data-testid="notification-bell"
        aria-label="消息提醒与预警"
        title={unread > 0 ? `${unread} 条未读提醒` : '暂无未读提醒'}
        className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        <Bell className={`h-4 w-4 ${hasCritical ? 'animate-pulse text-rose-500' : ''}`} />
        {unread > 0 && (
          <span
            data-testid="notification-badge"
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[10px] font-semibold text-white"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          data-testid="notification-panel"
          className="absolute top-10 right-0 z-50 w-80 rounded-xl border border-slate-200 bg-white shadow-xl sm:w-96 dark:border-zinc-700 dark:bg-zinc-900"
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-zinc-700">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-zinc-50">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              消息提醒（{unread} 未读）
            </span>
            <div className="flex items-center gap-1.5">
              {readCount > 0 && (
                <button
                  type="button"
                  onClick={() => void clearRead()}
                  data-testid="notification-clear-read"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Eraser className="h-3 w-3" />
                  清空已读
                </button>
              )}
              <button
                type="button"
                onClick={() => void markAll()}
                disabled={unread === 0}
                data-testid="notification-read-all"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <CheckCheck className="h-3 w-3" />
                全部已读
              </button>
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto">
            {items.length === 0 && (
              <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                暂无消息。审查结论、部署结果会在这里预警。
              </div>
            )}
            {items.map((n) => {
                const meta = TYPE_META[n.type] ?? TYPE_META.info;
                return (
                  <div
                    key={n.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void markRead(n.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void markRead(n.id);
                      }
                    }}
                    className={`block w-full cursor-pointer border-b border-slate-100 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-slate-50 dark:border-zinc-800 dark:hover:bg-zinc-800/60 ${
                      n.is_read ? 'opacity-60' : ''
                    }`}
                    data-testid={`notification-item-${n.id}`}
                  >
                    <div className="flex items-start gap-2">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`truncate text-xs font-medium ${meta.text}`}
                          >
                            {n.type === 'critical' && <XCircle className="mr-1 inline h-3 w-3" />}
                            {n.title}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {sourceTag(n.source) && (
                              <span
                                data-testid={`notification-source-${n.source.split(':')[0]}`}
                                className="rounded border border-slate-200 bg-slate-50 px-1 text-[9px] font-medium text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400"
                              >
                                {sourceTag(n.source)}
                              </span>
                            )}
                            <span className="text-[10px] text-slate-400">
                              {timeAgo(n.created_at)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void removeOne(n.id);
                              }}
                              aria-label="删除该消息"
                              title="删除该消息"
                              data-testid={`notification-delete-${n.id}`}
                              className="rounded p-0.5 text-slate-300 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-zinc-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        </div>
                        {n.body && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                            {n.body}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
};
