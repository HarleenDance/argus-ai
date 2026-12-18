import React, { useState } from 'react';
import { Loader2, Pencil, Plus, Plug, Server, Trash2, X } from 'lucide-react';
import { ApiError, terminalsApi } from '../../lib/api';
import { TerminalAuthType, TerminalHost, TerminalHostPayload, TerminalHostTestResponse } from '../../types';
import { useView } from '../../contexts/ViewContext';

interface HostPanelProps {
  hosts: TerminalHost[];
  loading: boolean;
  activeHostId: string | null;
  onReload: () => void;
  onOpenTerminal: (host: TerminalHost) => void;
}

interface FormState {
  id: string | null;
  name: string;
  host: string;
  port: string;
  username: string;
  authType: TerminalAuthType;
  password: string;
  privateKey: string;
  label: string;
}

const EMPTY_FORM: FormState = {
  id: null,
  name: '',
  host: '',
  port: '22',
  username: 'root',
  authType: 'password',
  password: '',
  privateKey: '',
  label: 'dev',
};

const statusBadgeClass = (status: string): string => {
  switch (status) {
    case 'online':
      return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300';
    case 'offline':
      return 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300';
    default:
      return 'bg-slate-100 text-slate-500 dark:bg-zinc-700/60 dark:text-zinc-400';
  }
};

const statusLabel = (status: string): string => {
  switch (status) {
    case 'online':
      return '在线';
    case 'offline':
      return '离线';
    default:
      return '未检测';
  }
};

export const HostPanel: React.FC<HostPanelProps> = ({
  hosts,
  loading,
  activeHostId,
  onReload,
  onOpenTerminal,
}) => {
  const { view } = useView();
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, TerminalHostTestResponse>>({});
  const [error, setError] = useState<string | null>(null);

  const openCreate = () => {
    setError(null);
    setForm({ ...EMPTY_FORM });
  };

  const openEdit = (host: TerminalHost) => {
    setError(null);
    setForm({
      id: host.id,
      name: host.name,
      host: host.host,
      port: String(host.port),
      username: host.username,
      authType: host.auth_type ?? 'password',
      password: '',
      privateKey: '',
      label: host.label,
    });
  };

  const handleSave = async () => {
    if (!form || saving) return;
    const port = Number(form.port);
    if (!form.name.trim() || !form.host.trim() || !form.username.trim()) {
      setError('名称、主机地址与用户名不能为空');
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError('端口必须是 1-65535 的整数');
      return;
    }
    if (!form.id && form.authType === 'password' && !form.password) {
      setError('新增主机必须填写密码');
      return;
    }
    if (!form.id && form.authType === 'key' && !form.privateKey.trim()) {
      setError('新增主机必须粘贴 SSH 私钥');
      return;
    }
    if (form.authType === 'key' && form.privateKey.trim() && !form.privateKey.includes('PRIVATE KEY')) {
      setError('私钥格式不正确，请粘贴包含 "PRIVATE KEY" 头的完整私钥文本');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (form.id) {
        const payload: Parameters<typeof terminalsApi.updateHost>[2] = {
          name: form.name.trim(),
          port,
          username: form.username.trim(),
          auth_type: form.authType,
          label: form.label.trim() || 'dev',
        };
        if (form.authType === 'password' && form.password) {
          payload.password = form.password;
        }
        if (form.authType === 'key' && form.privateKey.trim()) {
          payload.private_key = form.privateKey.trim();
        }
        await terminalsApi.updateHost(view, form.id, payload);
      } else {
        const payload: TerminalHostPayload = {
          name: form.name.trim(),
          host: form.host.trim(),
          port,
          username: form.username.trim(),
          auth_type: form.authType,
          label: form.label.trim() || 'dev',
        };
        if (form.authType === 'password') {
          payload.password = form.password;
        } else {
          payload.private_key = form.privateKey.trim();
        }
        await terminalsApi.createHost(view, payload);
      }
      setForm(null);
      onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存主机失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (host: TerminalHost) => {
    if (testingId) return;
    setTestingId(host.id);
    setError(null);
    try {
      const res = await terminalsApi.testHost(view, host.id);
      setTestResult((prev) => ({ ...prev, [host.id]: res }));
      onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '测试连接失败');
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (host: TerminalHost) => {
    if (!window.confirm(`确定删除主机「${host.name}」？其审计日志仍会保留。`)) return;
    try {
      await terminalsApi.removeHost(view, host.id);
      onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除主机失败');
    }
  };

  const renderForm = () => {
    if (!form) return null;
    const isEdit = Boolean(form.id);
    const inputClass =
      'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-indigo-500';
    return (
      <div
        data-testid="terminal-host-form"
        className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-500/30 dark:bg-indigo-500/10"
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
            {isEdit ? '编辑主机' : '新增 SSH 主机'}
          </span>
          <button
            type="button"
            onClick={() => setForm(null)}
            className="rounded p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
            aria-label="关闭表单"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">名称</span>
            <input
              className={inputClass}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="生产服务器-01"
              data-testid="terminal-host-name"
            />
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">主机地址</span>
            <input
              className={inputClass}
              value={form.host}
              onChange={(e) => setForm({ ...form, host: e.target.value })}
              placeholder="8.130.118.128"
              disabled={isEdit}
              data-testid="terminal-host-host"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">端口</span>
            <input
              className={inputClass}
              value={form.port}
              onChange={(e) => setForm({ ...form, port: e.target.value })}
              inputMode="numeric"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">用户名</span>
            <input
              className={inputClass}
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              placeholder="root"
            />
          </label>
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">认证方式</span>
            <div className="grid grid-cols-2 gap-2">
              {(['password', 'key'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setForm({ ...form, authType: t })}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                    form.authType === t
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/15 dark:text-indigo-300'
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  {t === 'password' ? '密码' : 'SSH 私钥'}
                </button>
              ))}
            </div>
          </label>
          {form.authType === 'password' ? (
            <label className="col-span-2 flex flex-col gap-1">
              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                密码{isEdit ? '（留空则不修改）' : ''}
              </span>
              <input
                type="password"
                className={inputClass}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="••••••••"
                autoComplete="new-password"
              />
            </label>
          ) : (
            <label className="col-span-2 flex flex-col gap-1">
              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                SSH 私钥{isEdit ? '（留空则沿用原密钥）' : ''}
              </span>
              <textarea
                className={`${inputClass} h-28 font-mono text-[10px] leading-relaxed`}
                value={form.privateKey}
                onChange={(e) => setForm({ ...form, privateKey: e.target.value })}
                placeholder={'-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----'}
                spellCheck={false}
              />
            </label>
          )}
          <label className="col-span-2 flex flex-col gap-1">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400">标签</span>
            <input
              className={inputClass}
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              placeholder="dev / staging / prod"
            />
          </label>
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          data-testid="terminal-host-save"
          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{isEdit ? '保存修改' : '添加主机'}</span>
        </button>
        <p className="mt-2 text-[10px] leading-relaxed text-slate-400 dark:text-zinc-500">
          {form.authType === 'password'
            ? '密码经 Fernet 加密落库，接口永不回传；测试连接会执行 uname 探测系统信息。'
            : '私钥经 Fernet 加密落库，接口永不回传；支持 OpenSSH / PEM 格式（ed25519 / RSA）。'}
        </p>
      </div>
    );
  };

  return (
    <aside
      data-testid="terminal-host-panel"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 dark:border-zinc-800 dark:bg-[#18181b] lg:w-64"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Server className="h-4 w-4 text-indigo-500" />
          <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">SSH 主机</span>
        </div>
        <button
          type="button"
          onClick={openCreate}
          data-testid="terminal-host-add"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          <Plus className="h-3 w-3" />
          <span>新增</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      {renderForm()}

      <div className="flex flex-col gap-2">
        {loading && hosts.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400 dark:text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>加载主机列表...</span>
          </div>
        )}
        {!loading && hosts.length === 0 && !form && (
          <p className="py-6 text-center text-xs text-slate-400 dark:text-zinc-500">
            暂无主机，点击「新增」注册第一台 SSH 服务器
          </p>
        )}
        {hosts.map((host) => {
          const test = testResult[host.id];
          return (
            <div
              key={host.id}
              data-testid={`terminal-host-card-${host.id}`}
              className={`rounded-xl border p-2.5 transition-colors ${
                host.id === activeHostId
                  ? 'border-indigo-300 bg-indigo-50/70 dark:border-indigo-500/50 dark:bg-indigo-500/10'
                  : 'border-slate-200 bg-white hover:border-slate-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">
                      {host.name}
                    </span>
                    <span className="shrink-0 rounded px-1 py-0.5 text-[10px] font-medium text-slate-500 dark:text-zinc-400">
                      {host.label}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                    {host.username}@{host.host}:{host.port}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${statusBadgeClass(host.status)}`}
                >
                  {statusLabel(host.status)}
                </span>
              </div>

              {test && (
                <p
                  className={`mt-1.5 line-clamp-2 rounded px-1.5 py-1 text-[10px] leading-relaxed ${
                    test.ok
                      ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-300'
                  }`}
                >
                  {test.ok && test.kernel ? `${test.kernel} · ${test.latency_ms}ms` : test.detail}
                </p>
              )}

              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenTerminal(host)}
                  className="flex-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  打开终端
                </button>
                <button
                  type="button"
                  onClick={() => void handleTest(host)}
                  disabled={testingId === host.id}
                  title="测试连接"
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  {testingId === host.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plug className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => openEdit(host)}
                  title="编辑"
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(host)}
                  title="删除"
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
