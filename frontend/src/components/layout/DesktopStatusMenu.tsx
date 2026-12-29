import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Archive,
  Cloud,
  Database,
  FolderOpen,
  HardDrive,
  Monitor,
  Puzzle,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import {
  getDesktopBridge,
  type DesktopBackendStatus,
  type DesktopInfo,
  type DesktopRunMode,
} from '../../lib/desktopBridge';

const MODE_LABELS: Record<DesktopRunMode, string> = {
  local: '本机单机',
  remote: '团队服务',
  docker: '本地 Docker',
};

export const DesktopStatusMenu: React.FC = () => {
  const navigate = useNavigate();
  const desktop = getDesktopBridge();
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [backend, setBackend] = useState<DesktopBackendStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<DesktopRunMode>('local');
  const [draftRemoteUrl, setDraftRemoteUrl] = useState('http://127.0.0.1:8080');
  const [minimizeToTray, setMinimizeToTray] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let mounted = true;
    void desktop.getInfo().then((res) => {
      if (!mounted) return;
      setInfo(res);
      setBackend(res.backend);
      setDraftMode(res.config.mode);
      setDraftRemoteUrl(res.config.remoteUrl || 'http://127.0.0.1:8080');
      setMinimizeToTray(res.config.minimizeToTray);
    });
    const unsub = desktop.onBackendState((status) => {
      if (!mounted) return;
      setBackend(status);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [desktop]);

  if (!desktop) return null;

  const state = backend?.state ?? 'running';
  const dotClass =
    state === 'running'
      ? 'bg-emerald-500'
      : state === 'degraded' || state === 'starting'
        ? 'bg-amber-500'
        : 'bg-rose-500';
  const currentMode = backend?.mode ?? info?.config.mode ?? 'local';

  const handleApply = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await desktop.updateConfigAndReconnect({
        mode: draftMode,
        remoteUrl: draftMode === 'remote' ? draftRemoteUrl.trim() : undefined,
        minimizeToTray,
      });
      setOpen(false);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRestart = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await desktop.restartBackend();
      setBackend(res.status);
      setNotice(res.ok ? '后端服务已重启并就绪' : res.error || '重启失败');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '重启失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="desktop-status-trigger"
        title={`桌面端状态（${MODE_LABELS[currentMode]} · ${state}）`}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        <span className={`h-2 w-2 rounded-full ${dotClass}`} />
        <Monitor className="h-3.5 w-3.5 text-indigo-500" />
        <span className="hidden xl:inline">{MODE_LABELS[currentMode]}</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#111114]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Monitor className="h-4 w-4 text-indigo-500" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Argus AI 桌面端运行环境
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭"
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/70">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-zinc-400">当前后端状态</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-zinc-200">
                  <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                  {state === 'running' ? '运行正常' : state === 'degraded' ? '连接波动' : state}
                </span>
              </div>
              {backend?.backendUrl && (
                <div className="mt-1.5 truncate font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                  后端地址：{backend.backendUrl}
                </div>
              )}
              {backend?.lastError && (
                <div className="mt-2 rounded-md bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                  {backend.lastError}
                </div>
              )}
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="mb-1.5 font-medium text-slate-700 dark:text-zinc-300">运行模式</div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { key: 'local', label: '本机单机', icon: HardDrive },
                      { key: 'remote', label: '团队服务', icon: Cloud },
                      { key: 'docker', label: 'Docker', icon: Server },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = draftMode === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setDraftMode(item.key)}
                        className={[
                          'flex flex-col items-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors',
                          active
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                        ].join(' ')}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {draftMode === 'remote' && (
                <div>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-zinc-300">
                    团队服务器地址
                  </label>
                  <input
                    type="text"
                    value={draftRemoteUrl}
                    onChange={(e) => setDraftRemoteUrl(e.target.value)}
                    placeholder="http://192.168.1.10:8080"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-800 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </div>
              )}

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-zinc-800">
                <span className="text-slate-700 dark:text-zinc-300">关闭主窗口时最小化到系统托盘</span>
                <input
                  type="checkbox"
                  checked={minimizeToTray}
                  onChange={(e) => setMinimizeToTray(e.target.checked)}
                  className="h-4 w-4 accent-indigo-600"
                />
              </label>

              {notice && (
                <div className="rounded-lg bg-slate-100 px-3 py-2 text-[11px] text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
                  {notice}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate('/desktop-plugins');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
                  >
                    <Puzzle className="h-3.5 w-3.5" />
                    插件与环境
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void desktop.diagnostics.export().then((r) => setNotice(`已导出诊断包：${r.filename}`));
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    诊断包
                  </button>
                  <button
                    type="button"
                    onClick={() => void desktop.openDataDir()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Database className="h-3.5 w-3.5" />
                    数据目录
                  </button>
                  <button
                    type="button"
                    onClick={() => void desktop.openLogsDir()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    日志目录
                  </button>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRestart()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                    重启服务
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApply()}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    保存并应用
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
