import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Code2,
  Download,
  ExternalLink,
  FolderArchive,
  FolderOpen,
  FolderPlus,
  Layers,
  Loader2,
  Play,
  Plug,
  Plus,
  Power,
  Puzzle,
  RefreshCw,
  Settings2,
  Shield,
  ShieldAlert,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  getDesktopBridge,
  openPluginPanelOverlay,
  type DesktopDiagnosticsResult,
  type DesktopMcpServerItem,
  type DesktopPluginItem,
  type DesktopPluginTogglePreview,
  type DesktopProfileSummary,
  type DesktopSandboxState,
  type DesktopUpdaterStatus,
  type SandboxPresetId,
} from '../lib/desktopBridge';

type CenterTab = 'plugins' | 'mcp' | 'profiles' | 'sandbox' | 'diagnostics' | 'updates';

const STATUS_BADGE: Record<DesktopPluginItem['status'], { label: string; cls: string }> = {
  active: { label: '运行中', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' },
  disabled: { label: '已禁用', cls: 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400' },
  error: { label: '加载异常（已隔离）', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' },
  'compat-degraded': { label: 'DSH 兼容降级', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
  'safe-mode-skipped': { label: '安全模式跳过', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' },
};

export const DesktopPluginsPage: React.FC = () => {
  const desktop = getDesktopBridge();
  const [tab, setTab] = useState<CenterTab>('plugins');
  const [plugins, setPlugins] = useState<DesktopPluginItem[]>([]);
  const [profiles, setProfiles] = useState<DesktopProfileSummary | null>(null);
  const [sandbox, setSandbox] = useState<DesktopSandboxState | null>(null);
  const [updater, setUpdater] = useState<DesktopUpdaterStatus | null>(null);
  const [logs, setLogs] = useState<{ main: string[]; backend: string[] }>({ main: [], backend: [] });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Two-phase toggle modal state
  const [togglePreview, setTogglePreview] = useState<DesktopPluginTogglePreview | null>(null);

  // Settings drawer state
  const [editingPlugin, setEditingPlugin] = useState<DesktopPluginItem | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<Record<string, unknown>>({});

  // Tool runner state
  const [toolTarget, setToolTarget] = useState<string>('');
  const [toolArgsText, setToolArgsText] = useState<string>('{}');
  const [toolOutput, setToolOutput] = useState<string>('');

  // Profile creation state
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDesc, setNewProfileDesc] = useState('');
  const [cloneFrom, setCloneFrom] = useState('');

  // Diagnostics export result
  const [lastArchive, setLastArchive] = useState<DesktopDiagnosticsResult | null>(null);

  // Standard MCP Client state
  const [mcpServers, setMcpServers] = useState<DesktopMcpServerItem[]>([]);
  const [mcpConfigPath, setMcpConfigPath] = useState<string>('');
  const [mcpShowRaw, setMcpShowRaw] = useState(false);
  const [mcpRawJson, setMcpRawJson] = useState('');
  const [mcpFormName, setMcpFormName] = useState('');
  const [mcpFormTransport, setMcpFormTransport] = useState<'stdio' | 'http'>('stdio');
  const [mcpFormCommand, setMcpFormCommand] = useState('npx');
  const [mcpFormArgs, setMcpFormArgs] = useState('');
  const [mcpFormUrl, setMcpFormUrl] = useState('');
  const [mcpBusyName, setMcpBusyName] = useState<string | null>(null);
  const [mcpTestTarget, setMcpTestTarget] = useState<{ server: string; tool: string } | null>(null);
  const [mcpTestArgs, setMcpTestArgs] = useState('{}');
  const [mcpTestOut, setMcpTestOut] = useState('');

  const flash = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setNotice({ kind, text });
  }, []);

  const loadAll = useCallback(async () => {
    if (!desktop) return;
    setBusy(true);
    try {
      const [pList, prof, sb, upd, recentLogs, mcpList, mcpPath] = await Promise.all([
        desktop.plugins.list(),
        desktop.profiles.list(),
        desktop.sandbox.get(),
        desktop.updater.getStatus(),
        desktop.getRecentLogs(),
        desktop.mcp ? desktop.mcp.list() : Promise.resolve([]),
        desktop.mcp ? desktop.mcp.getConfigPath() : Promise.resolve(''),
      ]);
      setPlugins(pList);
      setProfiles(prof);
      setSandbox(sb);
      setUpdater(upd);
      setLogs(recentLogs);
      setMcpServers(mcpList);
      setMcpConfigPath(mcpPath);
    } catch (err) {
      flash(err instanceof Error ? err.message : '加载桌面运行状态失败', 'err');
    } finally {
      setBusy(false);
    }
  }, [desktop, flash]);

  useEffect(() => {
    void loadAll();
    if (!desktop) return;
    const unsub = desktop.plugins.onChanged((list) => setPlugins(list));
    return unsub;
  }, [desktop, loadAll]);

  if (!desktop) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-[#111114]">
        <Puzzle className="mx-auto h-10 w-10 text-indigo-500" />
        <h1 className="mt-3 text-lg font-semibold">桌面插件与运行环境中心仅在 Electron 桌面客户端中可用</h1>
        <p className="mt-2 text-xs text-slate-500 dark:text-zinc-400">
          当前运行在普通 Web 浏览器中。请通过 Argus AI Desktop 打开本页，即可使用本地插件热加载、DSH 插件兼容、多 Profile 环境隔离、安全沙箱审批与脱敏诊断包导出。
        </p>
      </div>
    );
  }

  const handleRequestToggle = async (plugin: DesktopPluginItem) => {
    const action = plugin.status === 'disabled' ? 'enable' : 'disable';
    try {
      const preview = await desktop.plugins.previewToggle(plugin.id, action);
      setTogglePreview(preview);
    } catch (err) {
      flash(err instanceof Error ? err.message : '生成确认令牌失败', 'err');
    }
  };

  const handleConfirmToggle = async () => {
    if (!togglePreview) return;
    setBusy(true);
    try {
      const res = await desktop.plugins.executeToggle(togglePreview.previewId);
      setPlugins(res.plugins);
      flash(`已${togglePreview.action === 'disable' ? '禁用' : '启用'}插件「${togglePreview.pluginName}」（热生效）`);
      setTogglePreview(null);
    } catch (err) {
      flash(err instanceof Error ? err.message : '插件状态切换失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleInstallDir = async (link: boolean) => {
    setBusy(true);
    try {
      const res = await desktop.plugins.pickAndInstallDirectory({ link });
      if (!res.canceled && res.plugins) {
        setPlugins(res.plugins);
        flash(`已通过${link ? '目录 Link' : '本地复制'}方式安装插件：${res.pluginId}`);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '安装目录插件失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleInstallZip = async () => {
    setBusy(true);
    try {
      const res = await desktop.plugins.pickAndInstallZip();
      if (!res.canceled && res.plugins) {
        setPlugins(res.plugins);
        flash(`已从 ZIP 安装插件：${res.pluginId}`);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '安装 ZIP 插件失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleUninstall = async (plugin: DesktopPluginItem) => {
    if (!window.confirm(`确认卸载外部插件「${plugin.name}」？（Link 模式下不会删除你的原始代码目录）`)) return;
    setBusy(true);
    try {
      const res = await desktop.plugins.uninstall(plugin.id);
      setPlugins(res.plugins);
      flash(`已卸载插件：${plugin.name}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '卸载失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePluginSettings = async () => {
    if (!editingPlugin) return;
    setBusy(true);
    try {
      const res = await desktop.plugins.updateSettings(editingPlugin.id, settingsDraft);
      setPlugins(res.plugins);
      setEditingPlugin(null);
      flash(`已保存并热重载插件「${editingPlugin.name}」配置`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '保存配置失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleInvokeTool = async (explicitToolName?: string) => {
    const targetName = explicitToolName || toolTarget || allTools[0]?.name || '';
    if (!targetName) return;
    if (targetName !== toolTarget) setToolTarget(targetName);
    setBusy(true);
    try {
      const parsedArgs = toolArgsText.trim() ? JSON.parse(toolArgsText) : {};
      const res = await desktop.plugins.invokeTool(targetName, parsedArgs);
      setToolOutput(JSON.stringify(res.result, null, 2));
      flash(`工具 ${targetName} 执行成功`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '工具调用失败';
      setToolOutput(`ERROR: ${msg}`);
      flash(msg, 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProfile = async () => {
    const name = newProfileName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const summary = await desktop.profiles.create(name, {
        description: newProfileDesc.trim(),
        cloneFrom: cloneFrom || undefined,
      });
      setProfiles(summary);
      setNewProfileName('');
      setNewProfileDesc('');
      flash(`已创建隔离环境 Profile「${name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '创建 Profile 失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleSelectProfile = async (name: string) => {
    if (!window.confirm(`切换到 Profile「${name}」将重载本地数据库与插件集，确认继续？`)) return;
    setBusy(true);
    try {
      const summary = await desktop.profiles.select(name);
      setProfiles(summary);
      flash(`正在切换到 Profile「${name}」...`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '切换 Profile 失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProfile = async (name: string) => {
    if (!window.confirm(`确认删除 Profile「${name}」及其独立数据库与插件数据？此操作不可恢复。`)) return;
    setBusy(true);
    try {
      const summary = await desktop.profiles.delete(name);
      setProfiles(summary);
      flash(`已删除 Profile「${name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除 Profile 失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleSandboxChange = async (patch: { presetId?: SandboxPresetId; requireCommandApproval?: boolean }) => {
    setBusy(true);
    try {
      const next = await desktop.sandbox.set(patch);
      setSandbox(next);
      flash(`沙箱策略已更新：${next.preset.label}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '更新沙箱策略失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleExportDiagnostics = async () => {
    setBusy(true);
    try {
      const res = await desktop.diagnostics.export();
      setLastArchive(res);
      flash(`已导出脱敏诊断包：${res.filename}（${Math.round(res.sizeBytes / 1024)} KB）`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '导出诊断包失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckUpdate = async () => {
    setBusy(true);
    try {
      const st = await desktop.updater.checkNow();
      setUpdater(st);
      if (st.lastResult?.status === 'update-available') {
        flash(`发现新版本 v${st.lastResult.latestVersion}`);
      } else if (st.lastResult?.status === 'up-to-date') {
        flash(`当前已是最新版本 v${st.currentVersion}`);
      } else {
        flash(st.lastResult?.error || '检查更新失败', 'err');
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '检查更新失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleMcpAddServer = async () => {
    if (!desktop.mcp) return;
    const name = mcpFormName.trim();
    if (!name) {
      flash('请输入 MCP 服务器名称（如 filesystem / github）', 'err');
      return;
    }
    setBusy(true);
    try {
      const list = await desktop.mcp.saveServer(name, {
        transport: mcpFormTransport,
        command: mcpFormTransport === 'stdio' ? mcpFormCommand.trim() : undefined,
        args:
          mcpFormTransport === 'stdio'
            ? mcpFormArgs
                .trim()
                .split(/\s+/)
                .filter(Boolean)
            : undefined,
        url: mcpFormTransport === 'http' ? mcpFormUrl.trim() : undefined,
        enabled: true,
      });
      setMcpServers(list);
      setMcpFormName('');
      setMcpFormArgs('');
      setMcpFormUrl('');
      flash(`已保存 MCP 服务器「${name}」，点击「连接」即可发现其工具`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '保存 MCP 服务器失败', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleMcpToggleConnect = async (srv: DesktopMcpServerItem) => {
    if (!desktop.mcp) return;
    setMcpBusyName(srv.name);
    try {
      const list =
        srv.status === 'connected'
          ? await desktop.mcp.disconnect(srv.name)
          : await desktop.mcp.connect(srv.name);
      setMcpServers(list);
      const updated = list.find((s) => s.name === srv.name);
      if (srv.status === 'connected') {
        flash(`已断开 MCP 服务器「${srv.name}」`);
      } else if (updated?.status === 'connected') {
        flash(`MCP 服务器「${srv.name}」已连接，发现 ${updated.tools.length} 个工具（已自动注入 AI Agent）`);
      } else {
        flash(updated?.error || `连接 MCP 服务器「${srv.name}」失败`, 'err');
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : 'MCP 连接操作失败', 'err');
    } finally {
      setMcpBusyName(null);
    }
  };

  const handleMcpRemove = async (name: string) => {
    if (!desktop.mcp) return;
    if (!window.confirm(`确认移除 MCP 服务器「${name}」？`)) return;
    setMcpBusyName(name);
    try {
      const list = await desktop.mcp.removeServer(name);
      setMcpServers(list);
      flash(`已移除 MCP 服务器「${name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '移除 MCP 失败', 'err');
    } finally {
      setMcpBusyName(null);
    }
  };

  const handleMcpToggleRaw = async () => {
    if (!desktop.mcp) return;
    if (!mcpShowRaw) {
      const raw = await desktop.mcp.getRawJson();
      setMcpRawJson(raw);
    }
    setMcpShowRaw((v) => !v);
  };

  const handleMcpImportRaw = async () => {
    if (!desktop.mcp) return;
    setBusy(true);
    try {
      const list = await desktop.mcp.importRawJson(mcpRawJson);
      setMcpServers(list);
      setMcpShowRaw(false);
      flash(`已保存并重载 mcp.json（共 ${list.length} 个 MCP 服务器）`);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'mcp.json 格式无效', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleMcpCallTool = async () => {
    if (!desktop.mcp || !mcpTestTarget) return;
    setBusy(true);
    try {
      const parsed = mcpTestArgs.trim() ? (JSON.parse(mcpTestArgs) as Record<string, unknown>) : {};
      const res = await desktop.mcp.callTool(mcpTestTarget.server, mcpTestTarget.tool, parsed);
      setMcpTestOut(JSON.stringify(res.result, null, 2));
      flash(`MCP 工具 ${mcpTestTarget.server}/${mcpTestTarget.tool} 调用成功`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MCP 工具调用失败';
      setMcpTestOut(`ERROR: ${msg}`);
      flash(msg, 'err');
    } finally {
      setBusy(false);
    }
  };

  const allTools = plugins.flatMap((p) =>
    p.status === 'active' ? p.toolNames.map((t) => ({ ...t, pluginName: p.name })) : [],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900 dark:text-zinc-50">
            <Puzzle className="h-5 w-5 text-indigo-500" />
            桌面插件与运行环境中心
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
            DSH 同款桌面插件引擎（支持 Argus 原生与 DSH Cordis 兼容插件 · 两阶段安全启停 · 多 Profile 隔离 · 沙箱审批 · 脱敏诊断包）
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          刷新状态
        </button>
      </div>

      {notice && (
        <div
          className={[
            'flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs',
            notice.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300',
          ].join(' ')}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 dark:border-zinc-800">
        {(
          [
            { key: 'plugins', label: `本地插件 (${plugins.length})`, icon: Puzzle },
            {
              key: 'mcp',
              label: `MCP 工具协议 (${mcpServers.filter((s) => s.status === 'connected').length}/${mcpServers.length})`,
              icon: Plug,
            },
            { key: 'profiles', label: `多 Profile (${profiles?.active || 'desktop'})`, icon: Layers },
            { key: 'sandbox', label: '安全沙箱与审批', icon: Shield },
            { key: 'diagnostics', label: '诊断包与脱敏日志', icon: Archive },
            { key: 'updates', label: '版本更新', icon: Download },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              data-testid={`desktop-center-tab-${item.key}`}
              className={[
                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PLUGINS */}
      {tab === 'plugins' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="text-xs text-slate-600 dark:text-zinc-400">
              支持导入 <strong>Argus 原生插件</strong>（含 <code className="font-mono">argus-plugin.json</code>）与{' '}
              <strong>DSH Cordis 插件</strong>（如 <code className="font-mono">dsh-skill-evolution</code> 目录），故障插件自动隔离不拖垮主进程。
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleInstallDir(true)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Link 安装本地插件目录
              </button>
              <button
                type="button"
                onClick={() => void handleInstallZip()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <FolderArchive className="h-3.5 w-3.5" />
                从 .zip 安装
              </button>
              <button
                type="button"
                onClick={() => void desktop.plugins.reload().then(setPlugins)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                热重载全部
              </button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {plugins.map((plugin) => {
              const badge = STATUS_BADGE[plugin.status] || STATUS_BADGE.active;
              return (
                <div
                  key={plugin.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">{plugin.name}</h3>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                            v{plugin.version}
                          </span>
                          {plugin.immutable && (
                            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                              核心不可变
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                          {plugin.packageName} · {plugin.protocol}
                        </div>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>

                    <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                      {plugin.description || '无说明'}
                    </p>

                    {plugin.error && (
                      <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                        {plugin.error}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] text-slate-500 dark:text-zinc-400">
                      <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-zinc-800/80">
                        工具：{plugin.toolNames.length}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-zinc-800/80">
                        动态路由：{plugin.routePaths.length}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 dark:bg-zinc-800/80">
                        提示词段：{plugin.promptCount}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-zinc-800">
                    {plugin.sidebar && (plugin.status === 'active' || plugin.status === 'compat-degraded') && (
                      <button
                        type="button"
                        onClick={() => openPluginPanelOverlay(plugin.sidebar!)}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                      >
                        <ExternalLink className="h-3 w-3" />
                        打开面板
                      </button>
                    )}
                    {plugin.settingsSchema.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPlugin(plugin);
                          setSettingsDraft({ ...plugin.settings });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <Settings2 className="h-3 w-3" />
                        配置
                      </button>
                    )}
                    {plugin.mutable && (
                      <button
                        type="button"
                        onClick={() => void handleRequestToggle(plugin)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <Power className="h-3 w-3" />
                        {plugin.status === 'disabled' ? '启用' : '禁用'}
                      </button>
                    )}
                    {plugin.source === 'external' && (
                      <button
                        type="button"
                        onClick={() => void handleUninstall(plugin)}
                        className="ml-auto inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3 w-3" />
                        卸载
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Plugin Tool Inspector / Runner */}
          {allTools.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                <Wrench className="h-4 w-4 text-indigo-500" />
                插件工具实时调试器（已注册 {allTools.length} 个可执行工具）
              </h3>
              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-500">选择工具</label>
                  <select
                    value={toolTarget || allTools[0]?.name || ''}
                    onChange={(e) => setToolTarget(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    {allTools.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} ({t.pluginName})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-[11px] text-slate-500">JSON 参数</label>
                  <div className="flex gap-2">
                    <input
                      value={toolArgsText}
                      onChange={(e) => setToolArgsText(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      placeholder='{"query": "review"}'
                    />
                    <button
                      type="button"
                      onClick={() => void handleInvokeTool(toolTarget || allTools[0]?.name)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      <Play className="h-3.5 w-3.5" />
                      调用
                    </button>
                  </div>
                </div>
              </div>
              {toolOutput && (
                <pre className="mt-3 max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
                  {toolOutput}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PROFILES */}
      {tab === 'profiles' && profiles && (
        <div className="space-y-4">
          {profiles.lastRollbackReason && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{profiles.lastRollbackReason}</span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <h3 className="text-sm font-semibold">新建隔离工作环境（Profile）</h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
              每个 Profile 拥有独立的 SQLite 数据库、插件列表与禁用状态；切换失败时自动回滚至 lastKnownGood（{profiles.lastKnownGood}）。
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              <input
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                placeholder="名称（如 work / sandbox）"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              />
              <input
                value={newProfileDesc}
                onChange={(e) => setNewProfileDesc(e.target.value)}
                placeholder="用途备注（可选）"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              />
              <select
                value={cloneFrom}
                onChange={(e) => setCloneFrom(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="">空白插件集</option>
                {profiles.profiles.map((p) => (
                  <option key={p.name} value={p.name}>
                    克隆插件配置自：{p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleCreateProfile()}
                disabled={busy || !newProfileName.trim()}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                创建 Profile
              </button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {profiles.profiles.map((p) => (
              <div
                key={p.name}
                className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-zinc-100">{p.name}</span>
                    {p.isActive && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        当前使用
                      </span>
                    )}
                    {p.isLastKnownGood && (
                      <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                        稳定基准
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                    {p.description || '独立桌面 Profile'} · DB {(p.dbSizeBytes / 1024).toFixed(1)} KB
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!p.isActive && (
                    <button
                      type="button"
                      onClick={() => void handleSelectProfile(p.name)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      切换
                    </button>
                  )}
                  {!p.isDefault && !p.isActive && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteProfile(p.name)}
                      className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400"
                      title="删除 Profile"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: SANDBOX */}
      {tab === 'sandbox' && sandbox && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            {sandbox.presets.map((preset) => {
              const active = sandbox.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => void handleSandboxChange({ presetId: preset.id })}
                  className={[
                    'rounded-xl border p-4 text-left transition-colors',
                    active
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/10'
                      : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-zinc-800 dark:bg-[#111114] dark:hover:bg-zinc-900',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100">{preset.label}</span>
                    {active && <CheckCircle2 className="h-4 w-4 text-indigo-500" />}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                    {preset.description}
                  </p>
                </button>
              );
            })}
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs dark:border-zinc-800 dark:bg-[#111114]">
            <div>
              <div className="font-medium text-slate-900 dark:text-zinc-100">高危命令弹窗人工二次审批（推荐开启）</div>
              <div className="mt-0.5 text-slate-500 dark:text-zinc-400">
                拦截递归强删（rm -rf / Remove-Item -Force）、强制推送（git push --force）、管道执行远程脚本等操作并弹出系统确认窗。
              </div>
            </div>
            <input
              type="checkbox"
              checked={sandbox.requireCommandApproval}
              onChange={(e) => void handleSandboxChange({ requireCommandApproval: e.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <ShieldAlert className="h-4 w-4 text-amber-500" />
              最近沙箱判定与审批审计
            </h3>
            {sandbox.auditLog.length === 0 ? (
              <p className="mt-2 text-xs text-slate-400">暂无拦截或命令执行记录。</p>
            ) : (
              <div className="mt-2 max-h-60 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                {sandbox.auditLog.map((row, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 dark:bg-zinc-900"
                  >
                    <span className="text-slate-400">{row.ts.slice(11, 19)}</span>
                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">{row.decision}</span>
                    <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-zinc-300">
                      {row.command || row.target || row.action}
                    </span>
                    <span className="text-slate-500">{row.reason}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: DIAGNOSTICS */}
      {tab === 'diagnostics' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div>
              <h3 className="text-sm font-semibold">一键导出脱敏诊断包 (.zip)</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                自动对所有 API Key（sk-...）、Bearer Token、Cookie、密码与 URL 凭据进行脱敏，打包环境清单、插件状态与最近日志（自动保留最新 3 份）。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleExportDiagnostics()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <Archive className="h-3.5 w-3.5" />
                导出诊断包
              </button>
              <button
                type="button"
                onClick={() => void desktop.openLogsDir()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                日志目录
              </button>
              <button
                type="button"
                onClick={() => void desktop.openDataDir()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-200"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Profile 数据目录
              </button>
            </div>
          </div>

          {lastArchive && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 font-mono text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              最近导出：{lastArchive.archivePath}（{lastArchive.entryCount} 个文件，{(lastArchive.sizeBytes / 1024).toFixed(1)} KB）
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
              <h4 className="mb-2 text-xs font-semibold text-slate-700 dark:text-zinc-300">桌面主进程日志（已脱敏）</h4>
              <pre className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[10px] text-slate-300">
                {logs.main.join('\n') || '暂无日志'}
              </pre>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
              <h4 className="mb-2 text-xs font-semibold text-slate-700 dark:text-zinc-300">本地后端 Sidecar 日志</h4>
              <pre className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[10px] text-slate-300">
                {logs.backend.join('\n') || '暂无后端日志'}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: UPDATES */}
      {tab === 'updates' && updater && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Argus AI Desktop v{updater.currentVersion}</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                更新源：github.com/{updater.repo}
                {updater.lastCheckedAt ? ` · 上次检查：${updater.lastCheckedAt}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCheckUpdate()}
              disabled={busy || updater.checking}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {updater.checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              立即检查更新
            </button>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 text-xs dark:border-zinc-800">
            <span>启动后自动静默检查新版本</span>
            <input
              type="checkbox"
              checked={updater.autoCheck}
              onChange={(e) => void desktop.updater.setAutoCheck(e.target.checked).then(setUpdater)}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          {updater.lastResult && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900">
              {updater.lastResult.status === 'update-available' ? (
                <div className="space-y-2">
                  <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                    发现新版本：v{updater.lastResult.latestVersion}
                  </div>
                  {updater.lastResult.notes && (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-slate-600 dark:text-zinc-300">
                      {updater.lastResult.notes}
                    </pre>
                  )}
                  {updater.lastResult.releaseUrl && (
                    <button
                      type="button"
                      onClick={() => void desktop.updater.openRelease(updater.lastResult!.releaseUrl!)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      打开下载页面
                    </button>
                  )}
                </div>
              ) : updater.lastResult.status === 'up-to-date' ? (
                <div className="text-slate-600 dark:text-zinc-300">当前已是最新正式版本。</div>
              ) : (
                <div className="text-rose-600 dark:text-rose-400">检查失败：{updater.lastResult.error}</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: STANDARD MCP CLIENT */}
      {tab === 'mcp' && (
        <div className="space-y-4" data-testid="desktop-mcp-panel">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="space-y-1 text-xs text-slate-600 dark:text-zinc-400">
              <div>
                兼容 <strong>Model Context Protocol (MCP)</strong> 标准（JSON-RPC 2.0，支持{' '}
                <code className="font-mono">stdio</code> 本地命令与 <code className="font-mono">http</code>{' '}
                远程端点）。已连接 MCP 的工具会自动以{' '}
                <code className="font-mono">mcp__&lt;server&gt;__&lt;tool&gt;</code> 注入 AI 工作区与 Agent。
              </div>
              {mcpConfigPath && (
                <div className="font-mono text-[11px] text-slate-400 dark:text-zinc-500">
                  配置文件：{mcpConfigPath}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleMcpToggleRaw()}
              data-testid="mcp-toggle-raw-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Code2 className="h-3.5 w-3.5" />
              {mcpShowRaw ? '收起 mcp.json' : '编辑 mcp.json'}
            </button>
          </div>

          {mcpShowRaw && (
            <div className="space-y-2 rounded-xl border border-indigo-200 bg-white p-4 dark:border-indigo-500/30 dark:bg-[#111114]">
              <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                直接编辑标准 mcp.json（与 Cursor / Claude Desktop 格式通用）
              </div>
              <textarea
                value={mcpRawJson}
                onChange={(e) => setMcpRawJson(e.target.value)}
                rows={10}
                spellCheck={false}
                data-testid="mcp-raw-json-textarea"
                className="w-full rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-xs text-emerald-300 outline-none focus:border-indigo-500 dark:border-zinc-700"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMcpShowRaw(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-700"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleMcpImportRaw()}
                  data-testid="mcp-save-raw-btn"
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  保存并应用 mcp.json
                </button>
              </div>
            </div>
          )}

          {/* Add MCP Server Form */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-zinc-200">添加 MCP 服务器</h3>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMcpFormName('filesystem');
                    setMcpFormTransport('stdio');
                    setMcpFormCommand('npx');
                    setMcpFormArgs('-y @modelcontextprotocol/server-filesystem .');
                  }}
                  className="rounded border border-slate-200 px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  示例：Filesystem
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMcpFormName('fetch');
                    setMcpFormTransport('stdio');
                    setMcpFormCommand('uvx');
                    setMcpFormArgs('mcp-server-fetch');
                  }}
                  className="rounded border border-slate-200 px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  示例：Fetch
                </button>
              </div>
            </div>
            <div className="grid gap-2 md:grid-cols-12">
              <input
                value={mcpFormName}
                onChange={(e) => setMcpFormName(e.target.value)}
                placeholder="服务器名称（如 postgres）"
                data-testid="mcp-form-name"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 md:col-span-3 dark:border-zinc-700 dark:bg-zinc-900"
              />
              <select
                value={mcpFormTransport}
                onChange={(e) => setMcpFormTransport(e.target.value as 'stdio' | 'http')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 md:col-span-2 dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="stdio">stdio（本地进程）</option>
                <option value="http">http（远程端点）</option>
              </select>
              {mcpFormTransport === 'stdio' ? (
                <>
                  <input
                    value={mcpFormCommand}
                    onChange={(e) => setMcpFormCommand(e.target.value)}
                    placeholder="命令（npx / node / python）"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 md:col-span-2 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                  <input
                    value={mcpFormArgs}
                    onChange={(e) => setMcpFormArgs(e.target.value)}
                    placeholder="参数（空格分隔，如 -y @modelcontextprotocol/server-memory）"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 md:col-span-3 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </>
              ) : (
                <input
                  value={mcpFormUrl}
                  onChange={(e) => setMcpFormUrl(e.target.value)}
                  placeholder="https://example.com/mcp"
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 md:col-span-5 dark:border-zinc-700 dark:bg-zinc-900"
                />
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleMcpAddServer()}
                data-testid="mcp-add-btn"
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 md:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" />
                添加服务器
              </button>
            </div>
          </div>

          {/* Configured MCP Servers */}
          {mcpServers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white py-10 text-center text-xs text-slate-400 dark:border-zinc-700 dark:bg-[#111114] dark:text-zinc-500">
              尚未配置外部 MCP 服务器。可在上方添加或点击「编辑 mcp.json」直接粘贴现有配置。
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {mcpServers.map((srv) => {
                const isBusy = mcpBusyName === srv.name;
                return (
                  <div
                    key={srv.name}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Terminal className="h-4 w-4 text-indigo-500" />
                          <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100">{srv.name}</span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
                            {srv.transport}
                          </span>
                        </div>
                        <span
                          className={[
                            'rounded-full px-2 py-0.5 text-[10px] font-medium',
                            srv.status === 'connected'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : srv.status === 'error'
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                                : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400',
                          ].join(' ')}
                        >
                          {srv.status === 'connected'
                            ? `已连接 · ${srv.tools.length} 工具`
                            : srv.status === 'error'
                              ? '连接异常'
                              : '未连接'}
                        </span>
                      </div>
                      <div className="mt-1.5 truncate font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                        {srv.transport === 'stdio'
                          ? `${srv.command} ${srv.args.join(' ')}`
                          : srv.url}
                      </div>
                      {srv.error && (
                        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                          {srv.error}
                        </div>
                      )}
                      {srv.tools.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1">
                          {srv.tools.map((t) => (
                            <button
                              key={t.name}
                              type="button"
                              onClick={() => {
                                setMcpTestTarget({ server: srv.name, tool: t.name });
                                setMcpTestArgs('{}');
                                setMcpTestOut('');
                              }}
                              title={t.description || t.qualifiedName}
                              className="rounded border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 font-mono text-[10px] text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
                            >
                              {t.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-2.5 dark:border-zinc-800">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleMcpToggleConnect(srv)}
                        className={[
                          'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50',
                          srv.status === 'connected'
                            ? 'border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                            : 'bg-emerald-600 text-white hover:bg-emerald-500',
                        ].join(' ')}
                      >
                        {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Power className="h-3 w-3" />}
                        {srv.status === 'connected' ? '断开' : '连接并发现工具'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleMcpRemove(srv.name)}
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:border-rose-200 hover:text-rose-600 dark:border-zinc-700 dark:hover:text-rose-400"
                        title="移除 MCP 服务器"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick MCP Tool Tester */}
          {mcpTestTarget && (
            <div className="space-y-2 rounded-xl border border-indigo-200 bg-white p-4 dark:border-indigo-500/30 dark:bg-[#111114]">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                  调试 MCP 工具：
                  <code className="ml-1 font-mono text-indigo-600 dark:text-indigo-400">
                    {mcpTestTarget.server} / {mcpTestTarget.tool}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => setMcpTestTarget(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  value={mcpTestArgs}
                  onChange={(e) => setMcpTestArgs(e.target.value)}
                  placeholder='{"key": "value"}'
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleMcpCallTool()}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  测试调用
                </button>
              </div>
              {mcpTestOut && (
                <pre className="max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-emerald-300">
                  {mcpTestOut}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Two-phase Toggle Confirm Modal */}
      {togglePreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setTogglePreview(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#111114]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              两阶段确认：{togglePreview.action === 'disable' ? '禁用' : '启用'}插件「{togglePreview.pluginName}」
            </h3>
            <p className="mt-2 text-xs text-slate-600 dark:text-zinc-400">
              目标 Profile：<code className="font-mono">{togglePreview.profileName}</code>
              <br />
              一次性确认令牌：<code className="font-mono text-[10px]">{togglePreview.previewId}</code>
              <br />
              生效方式：原子写盘并立即热重载该插件（不影响正在运行的其他模块）。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTogglePreview(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmToggle()}
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                确认执行
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dynamic Schema Settings Modal */}
      {editingPlugin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setEditingPlugin(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#111114]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-semibold">插件配置 · {editingPlugin.name}</h3>
            <div className="mt-4 space-y-3 text-xs">
              {editingPlugin.settingsSchema.map((field) => (
                <div key={field.key}>
                  <label className="mb-1 block font-medium text-slate-700 dark:text-zinc-300">
                    {field.label}
                  </label>
                  {field.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      checked={Boolean(settingsDraft[field.key])}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, [field.key]: e.target.checked }))}
                      className="h-4 w-4 accent-indigo-600"
                    />
                  ) : field.type === 'number' ? (
                    <input
                      type="number"
                      value={Number(settingsDraft[field.key] ?? field.default ?? 0)}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, [field.key]: Number(e.target.value) }))}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-zinc-700 dark:bg-zinc-900"
                    />
                  ) : (
                    <input
                      type="text"
                      value={String(settingsDraft[field.key] ?? field.default ?? '')}
                      onChange={(e) => setSettingsDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPlugin(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-zinc-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSavePluginSettings()}
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                保存并热重载
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
