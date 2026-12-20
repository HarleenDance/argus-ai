import React from 'react';
import { CheckCircle2 } from 'lucide-react';

interface ZeroIssueCelebrationProps {
  message?: string;
}

export const ZeroIssueCelebration: React.FC<ZeroIssueCelebrationProps> = ({
  message = '当前范围没有待处理记录，仍可继续检查测试覆盖与业务约束。',
}) => {
  return (
    <div
      data-testid="zero-issue-celebration"
      className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-200"
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400">
        <CheckCircle2 className="h-5 w-5" />
      </div>
      <div>
        <h4 className="text-sm font-semibold">当前没有待处理记录</h4>
        <p className="mt-0.5 text-xs text-emerald-800/90 dark:text-emerald-300/90">{message}</p>
      </div>
    </div>
  );
};
