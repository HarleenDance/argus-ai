import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  Pencil,
  Trash2,
} from 'lucide-react';

export interface IdeTreeFile {
  key: string;
  /** POSIX relative directory path ("" for root). */
  path: string;
  filename: string;
  language: string;
  dirty?: boolean;
  badge?: string;
}

interface TreeDirNode {
  kind: 'dir';
  name: string;
  fullPath: string;
  dirs: TreeDirNode[];
  files: IdeTreeFile[];
}

interface IdeFileTreeProps {
  files: IdeTreeFile[];
  activeKey: string | null;
  filterQuery: string;
  canMutateLocal?: boolean;
  onOpenFile: (file: IdeTreeFile) => void;
  onCreateFileInDir?: (dirPath: string) => void;
  onCreateFolderInDir?: (dirPath: string) => void;
  onDeleteEntry?: (relPath: string, isDir: boolean) => void;
  onRenameEntry?: (relPath: string, currentName: string) => void;
  onCopyRelPath?: (relPath: string) => void;
  onMentionInChat?: (relPath: string) => void;
  expandedDirs: Set<string>;
  onToggleDir: (dirPath: string) => void;
  contextFileIds?: Set<string>;
  onToggleContextFile?: (fileKey: string) => void;
}

function buildNestedTree(files: IdeTreeFile[]): TreeDirNode {
  const root: TreeDirNode = { kind: 'dir', name: '', fullPath: '', dirs: [], files: [] };
  const dirMap = new Map<string, TreeDirNode>([['', root]]);

  const ensureDir = (dirPath: string): TreeDirNode => {
    if (dirMap.has(dirPath)) return dirMap.get(dirPath)!;
    const parts = dirPath.split('/').filter(Boolean);
    let curPath = '';
    let parent = root;
    for (const part of parts) {
      curPath = curPath ? `${curPath}/${part}` : part;
      let node = dirMap.get(curPath);
      if (!node) {
        node = { kind: 'dir', name: part, fullPath: curPath, dirs: [], files: [] };
        dirMap.set(curPath, node);
        parent.dirs.push(node);
      }
      parent = node;
    }
    return parent;
  };

  for (const file of files) {
    const parent = ensureDir(file.path || '');
    parent.files.push(file);
  }

  const sortTree = (node: TreeDirNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.filename.localeCompare(b.filename));
    for (const d of node.dirs) sortTree(d);
  };
  sortTree(root);
  return root;
}

function fileIcon(language: string, filename: string) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-500/90" />;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500/90" />;
  }
  const clsMap: Record<string, string> = {
    typescript: 'text-sky-500',
    javascript: 'text-amber-400',
    python: 'text-emerald-500',
    go: 'text-cyan-500',
    rust: 'text-orange-500',
    html: 'text-rose-500',
    css: 'text-indigo-400',
    sql: 'text-violet-400',
  };
  return <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${clsMap[language] || 'text-slate-400 dark:text-zinc-500'}`} />;
}

export const IdeFileTree: React.FC<IdeFileTreeProps> = ({
  files,
  activeKey,
  filterQuery,
  canMutateLocal,
  onOpenFile,
  onCreateFileInDir,
  onCreateFolderInDir,
  onDeleteEntry,
  onRenameEntry,
  onCopyRelPath,
  onMentionInChat,
  expandedDirs,
  onToggleDir,
  contextFileIds,
  onToggleContextFile,
}) => {
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    kind: 'dir' | 'file';
    relPath: string;
    name: string;
    file?: IdeTreeFile;
  } | null>(null);
  const query = filterQuery.trim().toLowerCase();

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const filtered = useMemo(() => {
    if (!query) return files;
    return files.filter((f) => {
      const full = f.path ? `${f.path}/${f.filename}` : f.filename;
      return full.toLowerCase().includes(query);
    });
  }, [files, query]);

  const tree = useMemo(() => buildNestedTree(filtered), [filtered]);
  const forceExpand = query.length > 0;

  const renderDir = (node: TreeDirNode, depth: number): React.ReactNode => {
    const isExpanded = forceExpand || expandedDirs.has(node.fullPath);
    const padLeft = 8 + depth * 12;

    return (
      <div key={node.fullPath || '__root__'}>
        {node.fullPath !== '' && (
          <div
            onMouseEnter={() => setHoveredPath(`dir:${node.fullPath}`)}
            onMouseLeave={() => setHoveredPath(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu({ x: e.clientX, y: e.clientY, kind: 'dir', relPath: node.fullPath, name: node.name });
            }}
            style={{ paddingLeft: `${padLeft}px` }}
            className="group flex h-7 items-center gap-1 pr-1.5 text-[12px] text-slate-600 transition-colors hover:bg-slate-100/80 dark:text-zinc-300 dark:hover:bg-zinc-800/70"
          >
            <button
              type="button"
              onClick={() => onToggleDir(node.fullPath)}
              data-testid={`workspace-dir-${node.fullPath}`}
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-500" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-500" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
              )}
              <span className="truncate font-mono text-[12px]">{node.name}</span>
            </button>
            {canMutateLocal && hoveredPath === `dir:${node.fullPath}` && (
              <div className="flex shrink-0 items-center gap-0.5">
                {onCreateFileInDir && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCreateFileInDir(node.fullPath);
                    }}
                    title="在此目录新建文件"
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                  >
                    <FilePlus2 className="h-3 w-3" />
                  </button>
                )}
                {onCreateFolderInDir && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCreateFolderInDir(node.fullPath);
                    }}
                    title="在此目录新建文件夹"
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                  >
                    <FolderPlus className="h-3 w-3" />
                  </button>
                )}
                {onDeleteEntry && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteEntry(node.fullPath, true);
                    }}
                    title="删除文件夹"
                    className="rounded p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {(node.fullPath === '' || isExpanded) && (
          <div>
            {node.dirs.map((sub) => renderDir(sub, node.fullPath === '' ? depth : depth + 1))}
            {node.files.map((file) => {
              const isActive = file.key === activeKey;
              const relPath = file.path ? `${file.path}/${file.filename}` : file.filename;
              const filePad = 8 + (node.fullPath === '' ? depth : depth + 1) * 12 + 14;
              return (
                <div
                  key={file.key}
                  onMouseEnter={() => setHoveredPath(`file:${file.key}`)}
                  onMouseLeave={() => setHoveredPath(null)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      kind: 'file',
                      relPath,
                      name: file.filename,
                      file,
                    });
                  }}
                  style={{ paddingLeft: `${filePad}px` }}
                  className={[
                    'group flex h-7 items-center gap-1.5 pr-1.5 transition-colors',
                    isActive
                      ? 'bg-indigo-500/12 font-medium text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200'
                      : 'text-slate-600 hover:bg-slate-100/80 dark:text-zinc-300 dark:hover:bg-zinc-800/70',
                  ].join(' ')}
                >
                  <button
                    type="button"
                    onClick={() => onOpenFile(file)}
                    data-testid={`workspace-file-${file.filename}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={relPath}
                  >
                    {fileIcon(file.language, file.filename)}
                    <span className="truncate font-mono text-[12px]">{file.filename}</span>
                    {file.dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title="未保存" />}
                  </button>
                  {onToggleContextFile && contextFileIds && (
                    <label
                      title="加入 AI 对话上下文"
                      data-testid={`chat-context-file-${file.filename}`}
                      className={[
                        'inline-flex shrink-0 cursor-pointer items-center rounded p-0.5 transition-opacity',
                        contextFileIds.has(file.key) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                      ].join(' ')}
                    >
                      <input
                        type="checkbox"
                        checked={contextFileIds.has(file.key)}
                        onChange={() => onToggleContextFile(file.key)}
                        className="h-3 w-3 accent-indigo-500"
                      />
                    </label>
                  )}
                  {canMutateLocal && hoveredPath === `file:${file.key}` && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      {onRenameEntry && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRenameEntry(relPath, file.filename);
                          }}
                          title="重命名"
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      {onDeleteEntry && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteEntry(relPath, false);
                          }}
                          title="删除文件"
                          className="rounded p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  if (filtered.length === 0) {
    return (
      <div className="px-3 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
        {query ? '没有匹配的文件' : '目录为空'}
      </div>
    );
  }

  return (
    <div className="relative select-none py-1">
      {renderDir(tree, 0)}

      {ctxMenu && (
        <div
          style={{
            left: `${Math.min(ctxMenu.x, window.innerWidth - 200)}px`,
            top: `${Math.min(ctxMenu.y, window.innerHeight - 220)}px`,
          }}
          data-testid="ide-tree-context-menu"
          className="fixed z-50 w-48 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-xl dark:border-zinc-700 dark:bg-[#1a1b22]"
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.kind === 'file' && ctxMenu.file && (
            <button
              type="button"
              onClick={() => {
                onOpenFile(ctxMenu.file!);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <FileCode2 className="h-3.5 w-3.5 text-indigo-500" />
              打开文件
            </button>
          )}
          {ctxMenu.kind === 'dir' && canMutateLocal && onCreateFileInDir && (
            <button
              type="button"
              onClick={() => {
                onCreateFileInDir(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <FilePlus2 className="h-3.5 w-3.5 text-indigo-500" />
              新建文件...
            </button>
          )}
          {ctxMenu.kind === 'dir' && canMutateLocal && onCreateFolderInDir && (
            <button
              type="button"
              onClick={() => {
                onCreateFolderInDir(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <FolderPlus className="h-3.5 w-3.5 text-amber-500" />
              新建文件夹...
            </button>
          )}
          {ctxMenu.kind === 'file' && onMentionInChat && (
            <button
              type="button"
              onClick={() => {
                onMentionInChat(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 text-indigo-500" />
              在 AI 对话中引用
            </button>
          )}
          {onCopyRelPath && (
            <button
              type="button"
              onClick={() => {
                onCopyRelPath(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Copy className="h-3.5 w-3.5 text-slate-400" />
              复制相对路径
            </button>
          )}
          {ctxMenu.kind === 'file' && canMutateLocal && onRenameEntry && (
            <button
              type="button"
              onClick={() => {
                onRenameEntry(ctxMenu.relPath, ctxMenu.name);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Pencil className="h-3.5 w-3.5 text-slate-400" />
              重命名...
            </button>
          )}
          {canMutateLocal && onDeleteEntry && (
            <>
              <div className="my-1 border-t border-slate-100 dark:border-zinc-800" />
              <button
                type="button"
                onClick={() => {
                  onDeleteEntry(ctxMenu.relPath, ctxMenu.kind === 'dir');
                  setCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {ctxMenu.kind === 'dir' ? '删除文件夹' : '删除文件'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
