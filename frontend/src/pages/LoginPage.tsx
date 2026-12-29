import {Link} from 'react-router-dom';
import {tr,Language} from '../lab/locale';
import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Info, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { CURRENT_VERSION } from '../data/changelogData';
import { ApiError, getLastLoginUsername } from '../lib/api';
import { getStandaloneBridge } from '../lib/desktopBridge';

type AuthTab = 'login' | 'register';

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, login, register } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [tab, setTab] = useState<AuthTab>('login');
  const [loginIdentifier, setLoginIdentifier] = useState(() => getLastLoginUsername());
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);

  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fromPath =
    (location.state as { from?: { pathname?: string } } | null)?.from?.pathname || '/';

  useEffect(() => {
    if (isAuthenticated) {
      navigate(fromPath, { replace: true });
    }
  }, [fromPath, isAuthenticated, navigate]);

  useEffect(() => {
    if (loginIdentifier) return;
    const standaloneAuth = getStandaloneBridge()?.auth;
    if (!standaloneAuth) return;
    void standaloneAuth.getCachedSession().then((cached) => {
      if (cached?.username) setLoginIdentifier((prev) => prev || cached.username);
      if (typeof cached?.remember === 'boolean') setRememberMe(cached.remember);
    }).catch(() => {});
  }, [loginIdentifier]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginIdentifier.trim() || !loginPassword) {
      setError(tr("请输入用户名/邮箱和密码","Enter username or email and password"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await login(
        {
          username_or_email: loginIdentifier.trim(),
          password: loginPassword,
        },
        rememberMe,
      );
      navigate(fromPath, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(tr("登录失败，请检查网络连接","Sign in failed. Check your connection."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regUsername.trim().length < 2) {
      setError(tr("用户名至少需要 2 个字符","Use at least two characters"));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim())) {
      setError(tr("请输入有效的电子邮箱地址","Enter a valid email"));
      return;
    }
    if (regPassword.length < 6) {
      setError(tr("密码长度至少需要 6 位","Use at least six characters"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await register({
        username: regUsername.trim(),
        email: regEmail.trim(),
        password: regPassword,
        display_name: regDisplayName.trim() || undefined,
      });
      navigate(fromPath, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(tr("注册失败，请稍后重试","Registration failed. Try again later."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10 text-slate-900 dark:bg-[#09090b] dark:text-zinc-50">
      {/* Top-Right Theme Toggle */}
      <div className="absolute top-4 right-4">
        <button
          type="button"
          onClick={toggleTheme}
          data-testid="theme-toggle"
          aria-label={tr("切换亮暗主题","Switch theme")}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 shadow-sm transition-colors hover:bg-slate-100 dark:border-zinc-800 dark:bg-[#18181b] dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>

      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 dark:border-zinc-800 dark:bg-[#18181b] dark:shadow-none">
        {/* Brand Header */}
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-indigo-500 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
                {tr("Argus AI 代码审查平台","Argus AI Code Review")}
              </h1>
              <span className="rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {CURRENT_VERSION}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {tr("企业级实时代码审查、问题清零与 AI 修复工作台","Review changes, investigate findings and test fixes")}
            </p>
          </div>
        </div>

        <div className="mb-5 flex items-center justify-between gap-2">
        <Link to="/try" className="font-semibold text-sm text-indigo-600 dark:text-indigo-300">{tr('免登录体验审查 →','Explore the review demo →')}</Link>
        <Language/></div>
        {/* Auth Tabs */}
        <div className="mb-5 grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-zinc-800 dark:bg-zinc-900">
          <button
            type="button"
            data-testid="tab-login"
            onClick={() => {
              setTab('login');
              setError(null);
            }}
            className={[
              'rounded-md py-1.5 text-sm font-medium transition-all',
              tab === 'login'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            {tr("登录","Sign in")}
          </button>
          <button
            type="button"
            data-testid="tab-register"
            onClick={() => {
              setTab('register');
              setError(null);
            }}
            className={[
              'rounded-md py-1.5 text-sm font-medium transition-all',
              tab === 'register'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            ].join(' ')}
          >
            {tr("注册","Register")}
          </button>
        </div>

        {error && (
          <div
            data-testid="auth-error-alert"
            className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            {error}
          </div>
        )}

        {tab === 'login' ? (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div
              data-testid="default-admin-hint"
              className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
            >
              <span>
                默认管理员：<code className="font-mono font-semibold">admin</code> /{' '}
                <code className="font-mono font-semibold">123456</code>
              </span>
              <button
                type="button"
                data-testid="fill-default-admin-btn"
                onClick={() => {
                  setLoginIdentifier('admin');
                  setLoginPassword('123456');
                  setError(null);
                }}
                className="shrink-0 rounded-md bg-indigo-600/10 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-600/20 dark:bg-indigo-400/15 dark:text-indigo-200 dark:hover:bg-indigo-400/25"
              >
                一键填入
              </button>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("用户名或邮箱","Username or email")}
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={loginIdentifier}
                onChange={(e) => setLoginIdentifier(e.target.value)}
                data-testid="login-username-input"
                placeholder={tr("请输入用户名或邮箱","Enter username or email")}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("密码","Password")}
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                data-testid="login-password-input"
                placeholder={tr("请输入密码","Enter password")}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div className="flex items-center justify-between text-xs">
              <label className="inline-flex cursor-pointer items-center gap-2 text-slate-600 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  data-testid="login-remember-checkbox"
                  className="h-3.5 w-3.5 rounded accent-indigo-600"
                />
                <span>{tr("记住登录状态（30天免重登）", "Stay signed in (30 days)")}</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              data-testid="login-submit-btn"
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {submitting ? tr("登录中...","Signing in…") : tr("登录控制台","Sign in to Argus")}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
            <div
              data-testid="first-admin-notice"
              className="flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {tr("提示：首个注册用户将自动成为管理员（admin），后续注册用户默认为普通用户（user）。","The first registered account is the administrator. Subsequent accounts are regular users.")}
              </span>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("用户名","Username")} <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                minLength={2}
                autoComplete="username"
                value={regUsername}
                onChange={(e) => setRegUsername(e.target.value)}
                data-testid="register-username-input"
                placeholder={tr("至少 2 个字符","At least 2 characters")}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("电子邮箱","Email")} <span className="text-rose-500">*</span>
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                data-testid="register-email-input"
                placeholder="name@company.com"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("显示名称（可选）","Display name (optional)")}
              </label>
              <input
                type="text"
                value={regDisplayName}
                onChange={(e) => setRegDisplayName(e.target.value)}
                data-testid="register-displayname-input"
                placeholder={tr("例如：Alex Chen","e.g. Alex Chen")}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                {tr("密码","Password")} <span className="text-rose-500">*</span>
              </label>
              <input
                type="password"
                required
                minLength={6}
                autoComplete="new-password"
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                data-testid="register-password-input"
                placeholder={tr("至少 6 位密码","At least 6 characters")}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              data-testid="register-submit-btn"
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {submitting ? tr("注册中...","Registering…") : tr("创建账号并登录","Create account and sign in")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
