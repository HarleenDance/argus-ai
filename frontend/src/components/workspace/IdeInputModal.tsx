import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export interface IdePromptDialogState {
  mode: 'input' | 'confirm';
  title: string;
  description?: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  danger?: boolean;
  allowEmpty?: boolean;
  inputType?: 'text' | 'password';
  onConfirm: (value: string) => void | Promise<void>;
}

interface IdeInputModalProps {
  dialog: IdePromptDialogState | null;
  onClose: () => void;
}

export const IdeInputModal: React.FC<IdeInputModalProps> = ({ dialog, onClose }) => {
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (dialog) {
      setValue(dialog.initialValue ?? '');
      setSubmitting(false);
    }
  }, [dialog]);

  if (!dialog) return null;

  const submit = async () => {
    if (dialog.mode === 'input' && !dialog.allowEmpty && !value.trim()) return;
    setSubmitting(true);
    try {
      await dialog.onConfirm(value.trim());
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-24 backdrop-blur-[1px]"
      onClick={onClose}
      data-testid="ide-input-modal"
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#14151a]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            {dialog.danger && <AlertTriangle className="h-4 w-4 text-rose-500" />}
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">{dialog.title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-3 p-4">
          {dialog.description && (
            <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">{dialog.description}</p>
          )}
          {dialog.mode === 'input' && (
            <input
              autoFocus
              type={dialog.inputType || 'text'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onClose();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={dialog.placeholder}
              data-testid="ide-input-modal-field"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || (dialog.mode === 'input' && !dialog.allowEmpty && !value.trim())}
              onClick={() => void submit()}
              data-testid="ide-input-modal-confirm"
              className={[
                'rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50',
                dialog.danger
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : 'bg-indigo-600 hover:bg-indigo-500',
              ].join(' ')}
            >
              {dialog.confirmLabel || '确定'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
