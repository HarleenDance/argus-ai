import React, { useCallback, useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import {
  ArrowUp,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiError, terminalsApi } from '../../lib/api';
import { extensionLanguage, monacoLanguage } from '../../lib/monacoSetup';
import { useView } from '../../contexts/ViewContext';
import type { SftpEntryItem } from '../../types';
import { IdeInputModal, type IdePromptDialogState } from '../workspace/IdeInputModal';

interface SftpDrawerProps {
  hostId: string;
  hostLabel: string;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SftpDrawer: React.FC<SftpDrawerProps> = ({ hostId, hostLabel, onClose }) => {
  const { view } = useView();
  const [cwd, setCwd] = useState('.');
  const [pathInput, setPathInput] = useState('.');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [items, setItems] = useState<SftpEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<IdePromptDialogState | null>(null);
  const [editingFile, setEditingFile] = useState<{
    path: string;
    filename: string;
    content: string;
    dirty: boolean;
  } | null>(null);
  const [savingRemote, setSavingRemote] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDir = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await terminalsApi.sftpList(view, hostId, targetPath);
        setCwd(res.cwd);
        setPathInput(res.cwd);
        setParentPath(res.parent);
        setItems(res.items);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'SFTP 连接或列目录失败');
      } finally {
        setLoading(false);
      }
    },
    [view, hostId],
  );

  useEffect(() => {
    void loadDir('.');
  }, [loadDir]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setUploading(true);
      setError(null);
      setNotice(null);
      let okCount = 0;
      try {
        for (const f of Array.from(fileList)) {
          await terminalsApi.sftpUpload(view, hostId, cwd, f);
          okCount += 1;
        }
        setNotice(`已上传 ${okCount} 个文件到 ${cwd}`);
        await loadDir(cwd);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '文件上传失败');
      } finally {
        setUploading(false);
      }
    },
    [view, hostId, cwd, loadDir],
  );

  const handleDownload = async (entry: SftpEntryItem) => {
    setError(null);
    try {
      await terminalsApi.sftpDownload(view, hostId, entry.path, entry.name);
      setNotice(`开始下载：${entry.name}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '文件下载失败');
    }
  };

  const handleOpenRemoteEditor = async (entry: SftpEntryItem) => {
    setError(null);
    setLoading(true);
    try {
      const res = await terminalsApi.sftpReadText(view, hostId, entry.path);
      setEditingFile({
        path: res.path,
        filename: res.filename,
        content: res.content,
        dirty: false,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '无法打开远端文件编辑');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveRemoteFile = useCallback(async () => {
    if (!editingFile || savingRemote) return;
    setSavingRemote(true);
    setError(null);
    try {
      const res = await terminalsApi.sftpWriteText(view, hostId, editingFile.path, editingFile.content);
      setEditingFile((prev) => (prev ? { ...prev, dirty: false } : null));
      setNotice(`已保存回远端服务器：${res.path} (${res.size} B)`);
      await loadDir(cwd);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '写回远端文件失败');
    } finally {
      setSavingRemote(false);
    }
  }, [editingFile, savingRemote, view, hostId, loadDir, cwd]);

  const handleMkdir = () => {
    setDialog({
      mode: 'input',
      title: '远端新建文件夹 (SFTP)',
      description: `目标路径：${cwd}`,
      placeholder: '输入新目录名',
      confirmLabel: '创建',
      onConfirm: async (name) => {
        try {
          await terminalsApi.sftpMkdir(view, hostId, cwd, name);
          setNotice(`已创建目录：${name}`);
          await loadDir(cwd);
        } catch (err) {
          setError(err instanceof ApiError ? err.message : '创建目录失败');
        }
      },
    });
  };

  const handleDelete = (entry: SftpEntryItem) => {
    setDialog({
      mode: 'confirm',
      title: `删除远端${entry.is_dir ? '空目录' : '文件'}`,
      description: `确认从 ${hostLabel} 删除「${entry.path}」？此操作不可撤销。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        try {
          await terminalsApi.sftpDelete(view, hostId, entry.path);
          setNotice(`已删除：${entry.name}`);
          await loadDir(cwd);
        } catch (err) {
          setError(err instanceof ApiError ? err.message : '删除失败');
        }
      },
    });
  };

  return (
    <div
      data-testid="sftp-drawer"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void handleUploadFiles(e.dataTransfer.files);
      }}
      className={[
        'flex h-56 shrink-0 flex-col border-t border-zinc-800 bg-[#111218] text-zinc-200 transition-colors',
        dragOver ? 'ring-2 ring-inset ring-indigo-500 bg-indigo-950/30' : '',
      ].join(' ')}
    >
      {/* SFTP toolbar */}
      <div className="flex items-center gap-1.5 border-b border-zinc-800/80 px-2.5 py-1.5 text-[11px]">
        <span className="shrink-0 font-semibold text-indigo-300">SFTP 文件</span>
        <button
          type="button"
          onClick={() => parentPath && void loadDir(parentPath)}
          disabled={!parentPath || loading}
          title="返回上级目录"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <input
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void loadDir(pathInput);
          }}
          data-testid="sftp-path-input"
          className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-indigo-500"
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          data-testid="sftp-upload-btn"
          className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          title="上传文件（也可直接拖拽文件到下方列表）"
        >
          {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
          上传
        </button>
        <button
          type="button"
          onClick={handleMkdir}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title="新建远端文件夹"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void loadDir(cwd)}
          disabled={loading}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title="刷新目录"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          title="关闭 SFTP 面板"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1 text-[11px] text-rose-300">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="border-b border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-[11px] text-emerald-300">
          {notice}
        </div>
      )}

      {/* Remote directory table */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1 font-mono text-[11px]">
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在读取远端目录...
          </div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-zinc-500">
            目录为空 · 可直接将本机文件拖拽到此处上传到 {cwd}
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.path}
              className="group flex items-center gap-2 rounded px-2 py-1 hover:bg-zinc-800/70"
            >
              <button
                type="button"
                onClick={() => {
                  if (item.is_dir) void loadDir(item.path);
                  else void handleDownload(item);
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {item.is_dir ? (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <FileIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                )}
                <span className="truncate text-zinc-200">{item.name}</span>
              </button>
              <span className="hidden w-20 shrink-0 text-right text-[10px] text-zinc-500 sm:inline">
                {item.is_dir ? '<DIR>' : formatBytes(item.size)}
              </span>
              <span className="hidden w-20 shrink-0 text-[10px] text-zinc-600 md:inline">
                {item.permissions}
              </span>
              <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100">
                {!item.is_dir && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleOpenRemoteEditor(item)}
                      className="rounded p-0.5 text-emerald-400 hover:bg-zinc-700"
                      title="使用 Monaco 在线编辑并直接存回服务器"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownload(item)}
                      className="rounded p-0.5 text-sky-400 hover:bg-zinc-700"
                      title="下载到本地"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => handleDelete(item)}
                  className="rounded p-0.5 text-rose-400 hover:bg-zinc-700"
                  title="删除"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <IdeInputModal dialog={dialog} onClose={() => setDialog(null)} />

      {/* Online Remote Config/File Monaco Editor Modal */}
      {editingFile && (
        <div
          data-testid="sftp-remote-editor-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[1px]"
        >
          <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-[#14151c] shadow-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  SFTP 在线编辑
                </span>
                <span className="truncate font-mono text-zinc-200" title={editingFile.path}>
                  {hostLabel}:{editingFile.path}
                </span>
                {editingFile.dirty && <span className="text-[10px] text-amber-400">● 未保存</span>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={savingRemote || !editingFile.dirty}
                  onClick={() => void handleSaveRemoteFile()}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  {savingRemote ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                  存回服务器 (Ctrl+S)
                </button>
                <button
                  type="button"
                  onClick={() => setEditingFile(null)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div
              className="min-h-0 flex-1"
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void handleSaveRemoteFile();
                }
              }}
            >
              <Editor
                height="100%"
                theme="vs-dark"
                language={monacoLanguage(extensionLanguage(editingFile.filename))}
                value={editingFile.content}
                onChange={(val) =>
                  setEditingFile((prev) => (prev ? { ...prev, content: val ?? '', dirty: true } : null))
                }
                options={{
                  fontSize: 13,
                  minimap: { enabled: false },
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  tabSize: 2,
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
