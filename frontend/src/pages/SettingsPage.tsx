import React, { useEffect, useRef, useState } from 'react';
import { Check, Cpu, Github, KeyRound, Moon, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Sun, Upload, User as UserIcon } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import {
  AI_AVATAR_PRESETS,
  DEFAULT_AI_IDENTITY,
  compressAvatarFile,
  getAiAvatarPreset,
  loadAiIdentity,
  saveAiIdentity,
  type AiAvatarPresetId,
} from '../lib/aiIdentity';
import { ApiError, authApi } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import type { LoginAuditItem } from '../types';

export const SettingsPage: React.FC = () => {
  const { user, refreshUser, updateProfile } = useAuth();
  const { theme, setTheme } = useTheme();

  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMessage, setPwMessage] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);

  const [logins, setLogins] = useState<LoginAuditItem[]>([]);

  // Customizable AI assistant identity (name + avatar)
  const initialAi = loadAiIdentity();
  const [aiName, setAiName] = useState(initialAi.name);
  const [aiAvatarPreset, setAiAvatarPreset] = useState<AiAvatarPresetId>(initialAi.avatarPreset);
  const [aiCustomAvatar, setAiCustomAvatar] = useState<string | null>(initialAi.customAvatarDataUrl);
  const [aiSavedMsg, setAiSavedMsg] = useState<string | null>(null);
  const [aiErrMsg, setAiErrMsg] = useState<string | null>(null);
  const aiAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const handleSaveAiIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    setAiErrMsg(null);
    const saved = saveAiIdentity({
      name: aiName,
      avatarPreset: aiAvatarPreset,
      customAvatarDataUrl: aiCustomAvatar,
    });
    setAiName(saved.name);
    setAiSavedMsg(`AI 助手已更新为「${saved.name}」，AI 工作区与对话页即刻生效`);
    window.setTimeout(() => setAiSavedMsg(null), 3500);
  };

  const handleUploadAiAvatar = async (file: File | undefined) => {
    if (!file) return;
    setAiErrMsg(null);
    if (!file.type.startsWith('image/')) {
      setAiErrMsg('请选择 PNG / JPG / WebP 等图片文件');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setAiErrMsg('头像图片需小于 4 MB');
      return;
    }
    try {
      const dataUrl = await compressAvatarFile(file);
      setAiCustomAvatar(dataUrl);
    } catch (err) {
      setAiErrMsg(err instanceof Error ? err.message : '头像处理失败');
    }
  };

  const handleResetAiIdentity = () => {
    const saved = saveAiIdentity(DEFAULT_AI_IDENTITY);
    setAiName(saved.name);
    setAiAvatarPreset(saved.avatarPreset);
    setAiCustomAvatar(null);
    setAiSavedMsg('已恢复默认 AI 名称与星云头像');
    window.setTimeout(() => setAiSavedMsg(null), 3000);
  };

  useEffect(() => {
    void refreshUser().catch(() => {
      // Handled centrally if 401
    });
  }, [refreshUser]);

  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name || '');
      setEmail(user.email || '');
    }
  }, [user]);

  useEffect(() => {
    authApi
      .loginHistory(10)
      .then((data) => setLogins(data.items))
      .catch(() => {
        // Non-critical panel; ignore load failures
      });
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    try {
      await updateProfile({
        display_name: displayName.trim(),
        email: email.trim(),
      });
      setSaveMessage('个人资料已保存');
      window.setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新个人资料失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshIntegrations = async () => {
    setRefreshing(true);
    try {
      await refreshUser();
    } finally {
      setRefreshing(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwMessage(null);
    if (newPassword.length < 6) {
      setPwError('新密码至少 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('两次输入的新密码不一致');
      return;
    }
    setPwSaving(true);
    try {
      await authApi.changePassword({ old_password: oldPassword, new_password: newPassword });
      setPwMessage('密码已更新，下次登录请使用新密码');
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      window.setTimeout(() => setPwMessage(null), 5000);
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : '修改密码失败');
    } finally {
      setPwSaving(false);
    }
  };

  const integrations = user?.integrations;
  const llmConfigured = Boolean(integrations?.llm_configured);
  const githubTokenConfigured = Boolean(
    integrations?.github_token_configured ?? integrations?.github_configured,
  );
  const githubWebhookConfigured = Boolean(
    integrations?.github_webhook_configured ?? integrations?.github_configured,
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
          个人设置
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
          管理账号资料、控制台外观偏好，并查看后端 AI 模型与 GitHub 集成状态
        </p>
      </div>

      {user?.using_default_password && (
        <div
          data-testid="default-password-warning"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <span>
            <strong>安全提醒：</strong>当前账号仍在使用初始默认密码{' '}
            <code className="rounded bg-amber-200/60 px-1 font-mono dark:bg-amber-500/20">123456</code>
            。本地单机使用无碍；如部署到局域网或公网服务器，请立即在下方「修改密码」中更换高强度密码。
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Profile + Password */}
        <div className="space-y-6 lg:col-span-7">
        {/* Profile Form */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-4 flex items-center gap-2">
            <UserIcon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              账号资料
            </h2>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          {saveMessage && (
            <div className="mb-4 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5" />
              <span>{saveMessage}</span>
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  用户名
                </label>
                <input
                  type="text"
                  disabled
                  value={user?.username ?? ''}
                  className="w-full cursor-not-allowed rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 font-mono text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  账号角色
                </label>
                <input
                  type="text"
                  disabled
                  value={user?.role === 'admin' ? 'admin (管理员)' : 'user (普通用户)'}
                  className="w-full cursor-not-allowed rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 font-mono text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                显示名称
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                电子邮箱
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 pt-4 dark:border-zinc-800">
              <span className="text-xs text-slate-400 dark:text-zinc-500">
                注册时间：{formatDateTime(user?.created_at)}
              </span>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                {saving ? '保存中...' : '保存更改'}
              </button>
            </div>
          </form>
        </section>

        {/* Change Password */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
          <div className="mb-4 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
              修改密码
            </h2>
          </div>

          {pwError && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {pwError}
            </div>
          )}
          {pwMessage && (
            <div className="mb-4 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5" />
              <span>{pwMessage}</span>
            </div>
          )}

          <form onSubmit={handleChangePassword} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                当前密码
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  新密码（至少 6 位）
                </label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  确认新密码
                </label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-slate-100 pt-4 dark:border-zinc-800">
              <span className="text-xs text-slate-400 dark:text-zinc-500">
                连续 5 次登录失败将锁定 10 分钟
              </span>
              <button
                type="submit"
                disabled={pwSaving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                {pwSaving ? '提交中...' : '更新密码'}
              </button>
            </div>
          </form>
        </section>
        </div>

        {/* Right Column: Theme & Integrations */}
        <div className="space-y-6 lg:col-span-5">
          {/* AI Assistant Identity Customization */}
          <section
            data-testid="settings-ai-identity-card"
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                  AI 助手形象与名称
                </h2>
              </div>
              <button
                type="button"
                onClick={handleResetAiIdentity}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-indigo-600 dark:text-zinc-500 dark:hover:text-indigo-400"
              >
                <RotateCcw className="h-3 w-3" />
                恢复默认
              </button>
            </div>
            <p className="mb-3 text-[11px] text-slate-500 dark:text-zinc-400">
              自定义「AI 工作区」与「智能对话」左侧 AI 气泡显示的头像与称呼
            </p>

            {/* Live bubble preview */}
            <div className="mb-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="flex items-start gap-2.5">
                {aiCustomAvatar ? (
                  <img
                    src={aiCustomAvatar}
                    alt={aiName || 'AI'}
                    className="h-8 w-8 shrink-0 rounded-full object-cover ring-2 ring-indigo-500/30"
                  />
                ) : (
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${getAiAvatarPreset(aiAvatarPreset).gradient} text-white shadow-sm ring-2 ${getAiAvatarPreset(aiAvatarPreset).ring}`}
                  >
                    <Sparkles className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-slate-800 dark:text-zinc-100">
                      {aiName.trim() || DEFAULT_AI_IDENTITY.name}
                    </span>
                    <span className="rounded-full bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[9px] text-indigo-600 dark:text-indigo-300">
                      AI 助手
                    </span>
                  </div>
                  <div className="mt-1 rounded-2xl rounded-tl-sm border border-slate-200/80 bg-white px-3 py-2 text-[11px] text-slate-600 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-300">
                    你好！我会实时展示解析过程与代码变更高亮，随时为你效劳。
                  </div>
                </div>
              </div>
            </div>

            {aiErrMsg && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                {aiErrMsg}
              </div>
            )}
            {aiSavedMsg && (
              <div className="mb-3 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span>{aiSavedMsg}</span>
              </div>
            )}

            <form onSubmit={handleSaveAiIdentity} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  AI 助手名称
                </label>
                <input
                  type="text"
                  maxLength={32}
                  data-testid="settings-ai-name-input"
                  value={aiName}
                  onChange={(e) => setAiName(e.target.value)}
                  placeholder="例如：Argus AI / 贾维斯 / 代码搭档"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                    AI 头像风格
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      ref={aiAvatarInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        void handleUploadAiAvatar(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => aiAvatarInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                    >
                      <Upload className="h-3 w-3" />
                      上传图片
                    </button>
                    {aiCustomAvatar && (
                      <button
                        type="button"
                        onClick={() => setAiCustomAvatar(null)}
                        className="text-[11px] text-rose-500 hover:underline"
                      >
                        移除图片
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {AI_AVATAR_PRESETS.map((preset) => {
                    const selected = !aiCustomAvatar && aiAvatarPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setAiCustomAvatar(null);
                          setAiAvatarPreset(preset.id);
                        }}
                        className={[
                          'flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[11px] transition-all',
                          selected
                            ? 'border-indigo-500 bg-indigo-50/70 font-medium text-indigo-700 ring-1 ring-indigo-500/30 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                        ].join(' ')}
                      >
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${preset.gradient} text-white`}
                        >
                          <Sparkles className="h-2.5 w-2.5" />
                        </span>
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  data-testid="settings-ai-identity-save"
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  保存 AI 形象
                </button>
              </div>
            </form>
          </section>

          {/* Theme Selector */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
            <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-zinc-50">
              界面主题
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={[
                  'flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors',
                  theme === 'light'
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
                ].join(' ')}
              >
                <Sun className="h-4 w-4" />
                <span>极简亮色</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={[
                  'flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors',
                  theme === 'dark'
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
                ].join(' ')}
              >
                <Moon className="h-4 w-4" />
                <span>极简暗色</span>
              </button>
            </div>
          </section>

          {/* Integrations Status */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                平台集成状态
              </h2>
              <button
                type="button"
                onClick={() => void handleRefreshIntegrations()}
                disabled={refreshing}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400"
              >
                <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
                  <div>
                    <div className="font-medium text-slate-900 dark:text-zinc-100">
                      LLM 代码审查引擎
                    </div>
                    {integrations?.llm_model && (
                      <div className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                        {String(integrations.llm_model)}
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className={
                    llmConfigured
                      ? 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                      : 'rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400'
                  }
                >
                  {llmConfigured ? '已配置 LLM' : '规则降级模式'}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center gap-2">
                  <Github className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
                  <span className="font-medium text-slate-900 dark:text-zinc-100">
                    GitHub Token (PR 拉取/评论)
                  </span>
                </div>
                <span
                  className={
                    githubTokenConfigured
                      ? 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                      : 'rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'
                  }
                >
                  {githubTokenConfigured ? '已配置' : '未配置'}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center gap-2">
                  <Github className="h-4 w-4 text-slate-500 dark:text-zinc-400" />
                  <span className="font-medium text-slate-900 dark:text-zinc-100">
                    GitHub Webhook 验签密钥
                  </span>
                </div>
                <span
                  className={
                    githubWebhookConfigured
                      ? 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                      : 'rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'
                  }
                >
                  {githubWebhookConfigured ? '已配置' : '未配置'}
                </span>
              </div>
            </div>
          </section>

          {/* Recent Logins */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
            <div className="mb-4 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">
                最近登录记录
              </h2>
            </div>
            {user?.last_login_at && (
              <p className="mb-3 text-xs text-slate-400 dark:text-zinc-500">
                上次成功登录：{formatDateTime(user.last_login_at)}
              </p>
            )}
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {logins.length === 0 && (
                <p className="text-xs text-slate-400 dark:text-zinc-500">暂无登录记录</p>
              )}
              {logins.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/60"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] text-slate-700 dark:text-zinc-300">
                      {formatDateTime(item.created_at)}
                    </div>
                    <div className="truncate text-[11px] text-slate-400 dark:text-zinc-500">
                      IP {item.ip || '-'}
                    </div>
                  </div>
                  <span
                    className={
                      item.ok
                        ? 'rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                        : 'rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400'
                    }
                  >
                    {item.ok ? '成功' : item.reason}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
