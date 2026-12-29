import React from 'react';
import { AlertTriangle, FolderOpen, Home, RefreshCw } from 'lucide-react';
import { getDesktopBridge } from '../../lib/desktopBridge';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || '发生未知界面渲染错误',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Argus ErrorBoundary]', error, info.componentStack);
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleGoHome = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    window.location.assign('/');
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const desktop = getDesktopBridge();

    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900 dark:bg-[#09090b] dark:text-zinc-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-[#111114]">
          <div className="mb-3 flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <h1 className="text-base font-semibold">页面遇到异常，已自动隔离防闪退</h1>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
            后端服务和你的本地数据未受影响。你可以直接刷新当前页面或返回工作台首页继续使用。
          </p>
          {this.state.errorMessage && (
            <pre className="mt-3 max-h-32 overflow-auto rounded-lg border border-rose-200/70 bg-rose-50/70 p-2.5 font-mono text-[11px] text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Home className="h-3.5 w-3.5" />
              返回首页
            </button>
            {desktop && (
              <button
                type="button"
                onClick={() => void desktop.openLogsDir()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                打开日志
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
