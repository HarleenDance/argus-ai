import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Gauge,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCog,
  Users,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { adminApi, ApiError, backupApi, exportLoginAuditCsv } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/utils';
import type { BackupListResponse, LoginAuditItem, User } from '../types';
import { IdeInputModal, type IdePromptDialogState } from '../components/workspace/IdeInputModal';

const reasonLabel = (reason: string): string => {
  switch (reason) {
    case 'ok':
      return '成功';
    case 'bad_password':
      return '密码错误';
    case 'account_locked':
      return '账户锁定';
    case 'account_disabled':
      return '账户已禁用';
    case 'unknown_user':
      return '用户不存在';
    default:
      return reason || '-';
  }
};

export const AdminUserPage: React.FC = () => {
  const { user: me } = useAuth();

  const [users, setUsers] = useState<User[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [userQuery, setUserQuery] = useState('');
  const [promptDialog, setPromptDialog] = useState<IdePromptDialogState | null>(null);

  const [logins, setLogins] = useState<LoginAuditItem[]>([]);
  const [loginsLoading, setLoginsLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [filterUsername, setFilterUsername] = useState('');
  const [onlyFailed, setOnlyFailed] = useState(false);

  // v0.25.0 backup state
  const [backup, setBackup] = useState<BackupListResponse | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupRunning, setBackupRunning] = useState(false);
  const [backupExporting, setBackupExporting] = useState(false);

  const loadBackup = useCallback(async () => {
    setBackupLoading(true);
    try {
      const res = await backupApi.list();
      setBackup(res);
    } catch {
      // auxiliary panel; keep silent
    } finally {
      setBackupLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBackup();
  }, [loadBackup]);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const res = await adminApi.listUsers(userQuery.trim() || undefined);
      setUsers(res.items);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '加载用户列表失败');
    } finally {
      setUsersLoading(false);
    }
  }, [userQuery]);

  const loadLogins = useCallback(async () => {
    setLoginsLoading(true);
    try {
      const res = await adminApi.loginHistory({
        username: filterUsername.trim() || undefined,
        only_failed: onlyFailed || undefined,
        limit: 100,
      });
      setLogins(res.items);
    } catch {
      // auxiliary panel
    } finally {
      setLoginsLoading(false);
    }
  }, [filterUsername, onlyFailed]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadUsers();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loadUsers]);

  useEffect(() => {
    void loadLogins();
  }, [loadLogins]);

  const flash = (message: string) => {
    setActionMessage(message);
    window.setTimeout(() => setActionMessage(null), 3000);
  };

  const handleToggleActive = async (target: User) => {
    if (target.id === me?.id) {
      setActionError('不能禁用自己的账户');
      return;
    }
    const next = !target.is_active;
    if (!next && !window.confirm(`确定禁用用户「${target.username}」？禁用后其会话立即失效。`)) {
      return;
    }
    setActionError(null);
    try {
      const updated = await adminApi.updateUser(target.id, { is_active: next });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      flash(next ? `已启用 ${target.username}` : `已禁用 ${target.username}`);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '更新用户失败');
    }
  };

  const handleToggleRole = async (target: User) => {
    if (target.id === me?.id) {
      setActionError('不能修改自己的角色');
      return;
    }
    const next = target.role === 'admin' ? 'user' : 'admin';
    if (!window.confirm(`确定将「${target.username}」的角色改为 ${next}？`)) {
      return;
    }
    setActionError(null);
    try {
      const updated = await adminApi.updateUser(target.id, { role: next });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      flash(`已将 ${target.username} 设为 ${next === 'admin' ? '管理员' : '普通用户'}`);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '更新角色失败');
    }
  };

  const handleResetPassword = (target: User) => {
    setPromptDialog({
      mode: 'input',
      title: `重置「${target.username}」的密码`,
      description: '输入新密码（至少 6 位），重置后将自动解除登录锁定。',
      placeholder: '至少 6 位新密码',
      inputType: 'password',
      confirmLabel: '确认重置',
      onConfirm: async (newPassword) => {
        if (newPassword.length < 6) {
          setActionError('新密码至少需要 6 位');
          return;
        }
        setActionError(null);
        try {
          await adminApi.resetUserPassword(target.id, newPassword);
          flash(`已重置 ${target.username} 的密码（登录锁定状态已清除）`);
        } catch (err) {
          setActionError(err instanceof ApiError ? err.message : '重置密码失败');
        }
      },
    });
  };

  const handleEditQuota = (target: User) => {
    const current = target.monthly_token_quota;
    setPromptDialog({
      mode: 'input',
      title: `设置「${target.username}」本月 Token 配额`,
      description: '输入非负整数作为每月 Token 上限；留空并确定表示不限量。',
      placeholder: '留空 = 不限量（如 500000）',
      initialValue: current === null || current === undefined ? '' : String(current),
      allowEmpty: true,
      confirmLabel: '保存配额',
      onConfirm: async (trimmed) => {
        let quota: number | null = null;
        if (trimmed !== '') {
          quota = Number(trimmed);
          if (!Number.isInteger(quota) || quota < 0) {
            setActionError('配额必须是不小于 0 的整数');
            return;
          }
        }
        setActionError(null);
        try {
          const updated = await adminApi.updateUser(target.id, { monthly_token_quota: quota });
          setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
          flash(
            quota === null
              ? `已清除 ${target.username} 的配额（不限量）`
              : `已将 ${target.username} 的月度配额设为 ${quota.toLocaleString()}`,
          );
        } catch (err) {
          setActionError(err instanceof ApiError ? err.message : '更新配额失败');
        }
      },
    });
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setActionError(null);
    try {
      await exportLoginAuditCsv();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const handleBackupRun = async () => {
    if (backupRunning) return;
    setBackupRunning(true);
    setActionError(null);
    try {
      const res = await backupApi.run();
      flash(`已写入备份快照：${res.filename}（${(res.size_bytes / 1024).toFixed(1)} KB）`);
      await loadBackup();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '备份失败');
    } finally {
      setBackupRunning(false);
    }
  };

  const handleBackupExport = async () => {
    if (backupExporting) return;
    setBackupExporting(true);
    setActionError(null);
    try {
      await backupApi.exportJson();
      flash('已下载全量 JSON 备份（不含任何密钥与凭据）');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '导出备份失败');
    } finally {
      setBackupExporting(false);
    }
  };

  const adminCount = users.filter((u) => u.role === 'admin' && u.is_active !== false).length;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6" data-testid="admin-users-page">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900 dark:text-zinc-50">
          <UserCog className="h-5 w-5 text-indigo-500" />
          用户与安全管理
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-zinc-400">
          管理平台账户、角色与登录审计（仅管理员可见）。
        </p>
      </div>

      {actionError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {actionError}
        </div>
      )}
      {actionMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {actionMessage}
        </div>
      )}

      {/* 用户列表 */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-500" />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              用户列表（{users.length}）
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
              管理员 {adminCount}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder="搜索用户名/邮箱/昵称..."
                data-testid="admin-user-search-input"
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-2.5 pl-7 text-xs text-slate-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadUsers()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${usersLoading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wider text-slate-400 dark:border-zinc-800 dark:text-zinc-500">
                <th className="px-4 py-2.5 font-medium">用户</th>
                <th className="px-4 py-2.5 font-medium">角色</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">月度配额</th>
                <th className="px-4 py-2.5 font-medium">最后登录</th>
                <th className="px-4 py-2.5 font-medium">注册时间</th>
                <th className="px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
              {usersLoading && users.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                    <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" />
                    加载用户列表...
                  </td>
                </tr>
              )}
              {users.map((u) => {
                const isSelf = u.id === me?.id;
                const active = u.is_active !== false;
                return (
                  <tr key={u.id} data-testid="admin-user-row" className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/30">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-zinc-100">{u.username}</span>
                        {isSelf && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            当前登录
                          </span>
                        )}
                      </div>
                      {(u.display_name || u.email) && (
                        <p className="mt-0.5 text-[11px] text-slate-400 dark:text-zinc-500">
                          {[u.display_name, u.email].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          u.role === 'admin'
                            ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-400'
                        }`}
                      >
                        {u.role === 'admin' && <ShieldCheck className="h-3 w-3" />}
                        {u.role === 'admin' ? '管理员' : '用户'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      {active ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          正常
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          <Ban className="h-3.5 w-3.5" />
                          已禁用
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5" data-testid="admin-user-quota-cell">
                      <button
                        type="button"
                        onClick={() => void handleEditQuota(u)}
                        title="设置本月 Token 配额（留空确定=不限量）"
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] tabular-nums transition ${
                          u.monthly_token_quota === null || u.monthly_token_quota === undefined
                            ? 'border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                            : 'border-violet-200 text-violet-600 hover:bg-violet-50 dark:border-violet-500/30 dark:text-violet-300 dark:hover:bg-violet-500/10'
                        }`}
                      >
                        <Gauge className="h-3 w-3" />
                        {u.monthly_token_quota === null || u.monthly_token_quota === undefined
                          ? '不限量'
                          : u.monthly_token_quota.toLocaleString()}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-zinc-400">
                      {u.last_login_at ? formatDateTime(u.last_login_at) : '从未登录'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-zinc-400">
                      {formatDateTime(u.created_at)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleRole(u)}
                          disabled={isSelf}
                          title={isSelf ? '不能修改自己的角色' : '切换角色'}
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          {u.role === 'admin' ? '降为用户' : '设为管理员'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(u)}
                          disabled={isSelf}
                          title={isSelf ? '不能禁用自己的账户' : active ? '禁用账户' : '启用账户'}
                          className={`rounded-lg border px-2 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${
                            active
                              ? 'border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10'
                              : 'border-emerald-200 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-500/30 dark:text-emerald-300 dark:hover:bg-emerald-500/10'
                          }`}
                        >
                          {active ? '禁用' : '启用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResetPassword(u)}
                          title="强制重置密码（同时清除登录锁定）"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-200 px-2 py-1 text-[11px] text-amber-600 hover:bg-amber-50 dark:border-amber-500/30 dark:text-amber-300 dark:hover:bg-amber-500/10"
                        >
                          <KeyRound className="h-3 w-3" />
                          重置密码
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!usersLoading && users.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                    暂无用户
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 登录历史 */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
            登录历史（{logins.length}）
          </span>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={filterUsername}
                onChange={(e) => setFilterUsername(e.target.value)}
                placeholder="按用户名过滤"
                data-testid="admin-login-filter-username"
                className="w-40 rounded-lg border border-slate-200 bg-white py-1.5 pl-7 pr-2 text-xs text-slate-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={onlyFailed}
                onChange={(e) => setOnlyFailed(e.target.checked)}
                data-testid="admin-login-filter-failed"
                className="h-3.5 w-3.5 rounded border-slate-300 dark:border-zinc-600"
              />
              仅失败
            </label>
            <button
              type="button"
              onClick={() => void loadLogins()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loginsLoading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting}
              data-testid="admin-login-export"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              导出 CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wider text-slate-400 dark:border-zinc-800 dark:text-zinc-500">
                <th className="px-4 py-2.5 font-medium">时间</th>
                <th className="px-4 py-2.5 font-medium">用户名</th>
                <th className="px-4 py-2.5 font-medium">结果</th>
                <th className="px-4 py-2.5 font-medium">IP</th>
                <th className="px-4 py-2.5 font-medium">User-Agent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
              {loginsLoading && logins.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                    <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" />
                    加载登录历史...
                  </td>
                </tr>
              )}
              {logins.map((item) => (
                <tr key={item.id}>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 dark:text-zinc-400">
                    {formatDateTime(item.created_at)}
                  </td>
                  <td className="px-4 py-2.5 text-xs font-medium text-slate-800 dark:text-zinc-200">
                    {item.username || '(未知)'}
                  </td>
                  <td className="px-4 py-2.5">
                    {item.ok ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        成功
                      </span>
                    ) : (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                        {reasonLabel(item.reason)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-zinc-400">
                    {item.ip || '-'}
                  </td>
                  <td className="max-w-64 truncate px-4 py-2.5 text-[11px] text-slate-400 dark:text-zinc-500">
                    {item.user_agent || '-'}
                  </td>
                </tr>
              ))}
              {!loginsLoading && logins.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                    暂无登录记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {/* v0.25.0 数据备份与导出 */}
      <div
        data-testid="admin-backup-panel"
        className="rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <DatabaseBackup className="h-4 w-4 text-cyan-500" />
            <span className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              数据备份与导出
            </span>
            {backup && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  backup.enabled
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                {backup.enabled ? `自动备份每 ${backup.interval_hours}h` : '自动备份已关闭'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleBackupRun()}
              disabled={backupRunning}
              data-testid="admin-backup-run"
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-60"
            >
              {backupRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <DatabaseBackup className="h-3.5 w-3.5" />
              )}
              立即备份
            </button>
            <button
              type="button"
              onClick={() => void handleBackupExport()}
              disabled={backupExporting}
              data-testid="admin-backup-export"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {backupExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              导出全量 JSON
            </button>
            <button
              type="button"
              onClick={() => void loadBackup()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${backupLoading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="px-4 py-3">
          <p className="text-[11px] text-slate-400 dark:text-zinc-500">
            备份仅包含业务数据（用户/需求/审查/知识库/SDD/评估/部署/用量遥测），密码哈希与 API
            密钥永不导出，可放心分享给朋友或迁移部署。
            {backup && ` 快照目录：${backup.dir}（保留最近 ${backup.keep_count} 份）`}
          </p>
          {backup && backup.items.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-zinc-800/70">
              {backup.items.map((entry) => (
                <li
                  key={entry.filename}
                  className="flex items-center justify-between gap-3 py-2 text-xs"
                >
                  <span className="truncate font-mono text-slate-700 dark:text-zinc-300">
                    {entry.filename}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                    {(entry.size_bytes / 1024).toFixed(1)} KB · {formatRelativeTime(entry.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {backup && backup.items.length === 0 && (
            <p className="mt-3 py-2 text-center text-xs text-slate-400 dark:text-zinc-500">
              暂无备份快照，点击「立即备份」生成第一份
            </p>
          )}
        </div>
      </div>

      <IdeInputModal dialog={promptDialog} onClose={() => setPromptDialog(null)} />
    </div>
  );
};
