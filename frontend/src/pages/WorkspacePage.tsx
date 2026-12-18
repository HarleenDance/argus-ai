import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Editor, { DiffEditor } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Database,
  FileCode2,
  FilePlus2,
  FlaskConical,
  Folder,
  FolderOpen,
  FolderUp,
  GitBranch,
  HardDrive,
  Layers,
  Loader2,
  Play,
  Save,
  ScrollText,
  Send,
  Shapes,
  Sparkles,
  TerminalSquare,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { ApiError, chatApi, llmProvidersApi, requirementsApi, reviewsApi, terminalsApi, workspaceApi } from '../lib/api';
import { extensionLanguage, IMPORTABLE_EXTENSIONS, monacoLanguage, setupMonaco } from '../lib/monacoSetup';
import {
  isFsApiSupported,
  loadSavedProjectHandle,
  hasProjectPermission,
  type LocalFileEntry,
  type LocalProjectHandle,
  pickProjectDirectory,
  requestProjectPermission,
  saveProjectHandle,
  walkDirectory,
  readFileText,
  writeFileText,
} from '../lib/localFs';
import TerminalPanel from '../components/workspace/TerminalPanel';
import GitPanel from '../components/workspace/GitPanel';
import DrawioBoard, { DRAWIO_FILE_PATH } from '../components/workspace/DrawioBoard';
import { loadSavedProjectPath } from '../components/workspace/AgentGate';
import ChatAssistantPanel from '../components/workspace/ChatAssistantPanel';
import { execCommand } from '../lib/localAgent';
import {
  AGENT_TOOL_COMMAND,
  AGENT_TOOL_READ,
  AGENT_TOOL_WRITE,
  MAX_AGENT_STEPS,
  normalizeToolPath,
  truncateForModel,
  type PendingFileChange,
  type ToolExecution,
} from '../lib/agentTools';
import { useTheme } from '../contexts/ThemeContext';
import { useView } from '../contexts/ViewContext';
import {
  ChatMessage,
  ChatSessionDetail,
  ChatToolCall,
  ComposeFileItem,
  RequirementSummary,
  RequirementTask,
  TerminalHost,
  WorkspaceActionType,
  WorkspaceAnalyzeResult,
  WorkspaceAssistResult,
  WorkspaceFile,
  WorkspaceFileReviewResponse,
  WorkspaceImportSlot,
  WorkspaceSourceType,
} from '../types';

setupMonaco();

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LANGUAGE_OPTIONS = [
  'python',
  'javascript',
  'typescript',
  'json',
  'html',
  'css',
  'markdown',
  'sql',
  'shell',
  'yaml',
  'text',
];

const SOURCE_META: Record<WorkspaceSourceType, { label: string; className: string }> = {
  general: { label: '普通', className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700' },
  tdd_impl: { label: 'TDD 实现', className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25' },
  tdd_test: { label: 'TDD 测试', className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25' },
};

interface EditorSelectionInfo {
  text: string;
  startLine: number;
  endLine: number;
}

interface EditorTab {
  fileId: string;
  buffer: string;
  dirty: boolean;
}

/** One TDD task row: the impl + test files generated for the same task. */
interface TddTaskPair {
  taskId: string | null;
  order: number | null;
  impl: WorkspaceFile | null;
  test: WorkspaceFile | null;
}

/** Strip the verbose "taskN_" / "test_taskN_" prefix for compact display. */
function tddDisplayName(filename: string): string {
  return filename.replace(/^(test_)?task\d+_/, (_m, testPrefix: string | undefined) =>
    testPrefix ? 'test_' : '',
  );
}

/** Client-side echo of the tool result that the backend persists. */
function makeToolMessage(
  assistantId: string,
  sessionId: string,
  ok: boolean,
  output: string,
): ChatMessage {
  return {
    id: `tool-${assistantId}`,
    session_id: sessionId,
    role: 'tool',
    content: `${ok ? '成功' : '失败'}：${output}`,
    created_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export const WorkspacePage: React.FC = () => {
  const { view } = useView();
  const { theme } = useTheme();
  const [searchParams] = useSearchParams();

  // Files
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [fileQuery, setFileQuery] = useState('');
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [saving, setSaving] = useState(false);

  // Folder import
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Local project mode (File System Access API - real disk read/write)
  const [localProject, setLocalProject] = useState<LocalProjectHandle | null>(null);
  const [localEntries, setLocalEntries] = useState<LocalFileEntry[]>([]);
  const [localScanning, setLocalScanning] = useState(false);
  const [localTabs, setLocalTabs] = useState<EditorTab[]>([]);
  const [activeLocalKey, setActiveLocalKey] = useState<string | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<LocalProjectHandle | null>(null);
  const [attachProjectContext, setAttachProjectContext] = useState(true);
  const navigate = useNavigate();
  // Right panel tabs: assistant is always available; terminal & git need the
  // local project (and optionally the local agent); the drawio board works in
  // both modes (persisted to a workspace file).
  const [rightTab, setRightTab] = useState<'assistant' | 'terminal' | 'git' | 'drawio'>('assistant');

  const isLocalMode = localProject !== null;

  /** Stable per-entry key used by local tabs (path/filename). */
  const localKeyOf = useCallback(
    (entry: { path: string; filename: string }) =>
      entry.path ? `${entry.path}/${entry.filename}` : entry.filename,
    [],
  );

  // Editor
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const saveRef = useRef<(() => void) | null>(null);
  const [selection, setSelection] = useState<EditorSelectionInfo | null>(null);

  // v0.26.0 Cursor-style Tab inline completion (ghost text)
  const [tabCompleteOn, setTabCompleteOn] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('argus-tab-complete') !== 'off';
    } catch {
      return true;
    }
  });
  const tabCompleteRef = useRef(tabCompleteOn);
  const activeFileRef = useRef<WorkspaceFile | null>(null);
  const inlineAbortRef = useRef<AbortController | null>(null);

  // AI assist
  const [assistLoading, setAssistLoading] = useState<WorkspaceActionType | null>(null);
  const [assistResult, setAssistResult] = useState<WorkspaceAssistResult | null>(null);
  const [assistError, setAssistError] = useState<string | null>(null);
  const [customInstruction, setCustomInstruction] = useState('');

  // v0.26.0 @codebase 全库检索索引（重建后供 Chat @codebase 检索）
  const [reindexing, setReindexing] = useState(false);
  const [reindexNote, setReindexNote] = useState<string | null>(null);

  // v0.26.0 项目规则 AGENTS.md（Cursor 平替）：根规则文件自动注入全部生成面
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState('');
  const [rulesFileId, setRulesFileId] = useState<string | null>(null);
  const [rulesActive, setRulesActive] = useState(false);
  const [rulesChars, setRulesChars] = useState<number | null>(null);
  const [rulesSaving, setRulesSaving] = useState(false);

  // v0.26.0 Composer 多文件编辑（Cursor 平替）：一次指令 → 多文件提案 → 逐个落盘
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerInstruction, setComposerInstruction] = useState('');
  const [composerRunning, setComposerRunning] = useState(false);
  const [composerFiles, setComposerFiles] = useState<ComposeFileItem[]>([]);
  const [composerModel, setComposerModel] = useState<string | null>(null);
  const [composerFallback, setComposerFallback] = useState(false);
  const [composerApplying, setComposerApplying] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);

  // Cmd+K inline AI edit
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [cmdkInstruction, setCmdkInstruction] = useState('');
  const [cmdkRunning, setCmdkRunning] = useState(false);

  // Effective model (BYOK)
  const [activeModel, setActiveModel] = useState<string | null>(null);

  // Chat
  const [chatSession, setChatSession] = useState<ChatSessionDetail | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatSending, setChatSending] = useState(false);
  // @-mention file reference suggestions
  const [atSuggestions, setAtSuggestions] = useState<string[]>([]);
  const [atActiveIndex, setAtActiveIndex] = useState(0);

  // Agent mode (v0.13): the model may request read/write/command tools that
  // execute here in the browser and loop until the final answer.
  const [agentMode, setAgentMode] = useState(true);
  const [agentBusy, setAgentBusy] = useState(false);
  const [pendingChanges, setPendingChanges] = useState<Record<string, PendingFileChange>>({});
  const [applyingChange, setApplyingChange] = useState<string | null>(null);

  // Drawio board (v0.14): XML persisted to diagrams/board.drawio, loaded
  // lazily the first time the board tab is opened.
  const [drawioXml, setDrawioXml] = useState('');
  const [drawioLoaded, setDrawioLoaded] = useState(false);
  const [drawioSaving, setDrawioSaving] = useState(false);

  // Review
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewResult, setReviewResult] = useState<WorkspaceFileReviewResponse | null>(null);

  // WaLiCode-style fused workspace (v0.20.0): file tree + Monaco editor + AI
  // chat panel coexist in one screen, sharing files / chat session / agent
  // state.
  // Cloud-mode files explicitly added to the chat context (file tree checkboxes).
  const [contextFileIds, setContextFileIds] = useState<Set<string>>(new Set());
  // SSH command channel for cloud-mode agent run_command.
  const [sshHosts, setSshHosts] = useState<TerminalHost[]>([]);
  const [sshHostId, setSshHostId] = useState<string | null>(null);
  // Project-level analysis report (quick action in chat mode).
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeReport, setAnalyzeReport] = useState<WorkspaceAnalyzeResult | null>(null);
  // Requirement id -> title map so the TDD file section can show which
  // requirement (pipeline) each task file belongs to.
  const [reqTitleMap, setReqTitleMap] = useState<Map<string, string>>(new Map());

  // Modals
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilename, setNewFilename] = useState('');
  const [newLanguage, setNewLanguage] = useState('python');
  const [importOpen, setImportOpen] = useState(false);
  const [importRequirements, setImportRequirements] = useState<RequirementSummary[]>([]);
  const [importReqId, setImportReqId] = useState<string | null>(null);
  const [importTasks, setImportTasks] = useState<RequirementTask[]>([]);
  const [importTaskId, setImportTaskId] = useState<string | null>(null);
  const [importSlot, setImportSlot] = useState<WorkspaceImportSlot>('both');
  const [importLoading, setImportLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Toast
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  const cloudActiveFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? null,
    [files, activeFileId],
  );
  const cloudActiveTab = useMemo(
    () => tabs.find((t) => t.fileId === activeFileId) ?? null,
    [tabs, activeFileId],
  );

  // In local mode, project a WorkspaceFile-shaped view over the opened local
  // entry so the editor/Cmd+K/chat layers work unchanged. The `id` doubles as
  // the local tab key (path/filename).
  const localActiveEntry = useMemo(
    () =>
      isLocalMode && activeLocalKey
        ? localEntries.find((e) => localKeyOf(e) === activeLocalKey) ?? null
        : null,
    [isLocalMode, activeLocalKey, localEntries, localKeyOf],
  );
  const localActiveTab = useMemo(
    () => (isLocalMode ? localTabs.find((t) => t.fileId === activeLocalKey) ?? null : null),
    [isLocalMode, localTabs, activeLocalKey],
  );
  const localActiveFile = useMemo<WorkspaceFile | null>(() => {
    if (!localActiveEntry) return null;
    return {
      id: localKeyOf(localActiveEntry),
      path: localActiveEntry.path,
      filename: localActiveEntry.filename,
      language: localActiveEntry.language,
      content: localActiveTab?.buffer ?? '',
      source_type: 'general',
      created_at: '',
      updated_at: '',
    };
  }, [localActiveEntry, localActiveTab, localKeyOf]);

  const activeFile = isLocalMode ? localActiveFile : cloudActiveFile;
  const activeTab = isLocalMode ? localActiveTab : cloudActiveTab;
  const buffer = activeTab?.buffer ?? '';
  const dirty = activeTab?.dirty ?? false;

  // Keep the latest tab-completion toggle / active file reachable from the
  // Monaco inline-completions provider (registered once on editor mount).
  useEffect(() => {
    tabCompleteRef.current = tabCompleteOn;
  }, [tabCompleteOn]);
  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

  const handleToggleTabComplete = useCallback(() => {
    setTabCompleteOn((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('argus-tab-complete', next ? 'on' : 'off');
      } catch {
        // Non-critical persistence
      }
      if (!next) {
        inlineAbortRef.current?.abort();
      }
      return next;
    });
  }, []);

  const notify = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  // v0.26.0：重建 @codebase 索引（配置 embedding 模型后为存量文件补语义向量）
  const handleReindexCodebase = useCallback(async () => {
    if (reindexing) return;
    setReindexing(true);
    setReindexNote(null);
    try {
      const res = await workspaceApi.reindexCodebase(view);
      const note = `代码库索引已重建：${res.files} 个文件 / ${res.chunks} 个片段，Chat 中开启 @codebase 即可检索`;
      setReindexNote(note);
      notify(note, 'ok');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '重建代码库索引失败';
      setReindexNote(msg);
      notify(msg, 'err');
    } finally {
      setReindexing(false);
    }
  }, [notify, reindexing, view]);

  const loadFiles = useCallback(async (): Promise<WorkspaceFile[]> => {
    try {
      const res = await workspaceApi.list(view);
      setFiles(res.items);
      return res.items;
    } catch (err) {
      setToast({ text: err instanceof ApiError ? err.message : '加载工作区文件失败', kind: 'err' });
      return [];
    }
  }, [view]);

  // v0.26.0：保存根 AGENTS.md 项目规则（存在则 PUT，否则创建根文件）
  const handleSaveProjectRules = useCallback(async () => {
    if (rulesSaving) return;
    if (!rulesFileId && !rulesDraft.trim()) {
      notify('规则内容为空：填写约定后再保存', 'err');
      return;
    }
    setRulesSaving(true);
    try {
      if (rulesFileId) {
        await workspaceApi.save(view, rulesFileId, { content: rulesDraft });
      } else {
        const created = await workspaceApi.create(view, {
          filename: 'AGENTS.md',
          language: 'markdown',
          path: '',
          content: rulesDraft,
        });
        setRulesFileId(created.id);
      }
      const res = await workspaceApi.getProjectRules(view);
      setRulesFileId(res.file_id);
      setRulesActive(res.content != null);
      setRulesChars(res.injected_chars);
      await loadFiles();
      notify(
        res.content != null
          ? `项目规则已生效（注入 ${res.injected_chars} 字符）`
          : '规则内容为空，规则注入已关闭',
        'ok',
      );
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '保存项目规则失败', 'err');
    } finally {
      setRulesSaving(false);
    }
  }, [loadFiles, notify, rulesDraft, rulesFileId, rulesSaving, view]);

  // v0.26.0 Composer：一条指令生成多文件提案（不落盘）
  const handleCompose = useCallback(async () => {
    if (composerRunning) return;
    if (!composerInstruction.trim()) {
      notify('请先填写编辑指令（例如：给 utils.py 加日志，并新增 api/routes.py）', 'err');
      return;
    }
    setComposerRunning(true);
    setPreviewKey(null);
    try {
      const res = await workspaceApi.compose(view, {
        instruction: composerInstruction,
        context_file_ids: contextFileIds.size > 0 ? [...contextFileIds] : undefined,
      });
      setComposerFiles(res.files);
      setComposerModel(res.model);
      setComposerFallback(res.is_fallback);
      if (res.is_fallback) {
        notify('Composer 降级：模型未配置或调用失败，未生成提案', 'err');
      } else if (res.files.length === 0) {
        notify('AI 未提出任何文件修改（指令可能无需变更文件）', 'err');
      } else {
        notify(`Composer 提出 ${res.files.length} 个文件修改，逐个确认后写入`, 'ok');
      }
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Composer 生成失败', 'err');
    } finally {
      setComposerRunning(false);
    }
  }, [composerInstruction, composerRunning, contextFileIds, notify, view]);

  // v0.26.0 Composer：逐文件 accept（写入云端工作区）/ reject（丢弃）
  const handleComposerDecision = useCallback(
    async (file: ComposeFileItem, accept: boolean) => {
      if (composerApplying) return;
      const key = `${file.path}/${file.filename}`;
      if (accept) setComposerApplying(key);
      try {
        if (accept) {
          if (file.file_id) {
            if (tabs.some(t => t.fileId === file.file_id && t.dirty) || !file.original_updated_at) {
              notify('请先保存未提交的编辑，再重新生成提案', 'err');
              return;
            }
            const updated = await workspaceApi.save(view, file.file_id, {
              content: file.content, expected_updated_at: file.original_updated_at,
            });
            setTabs(prev => prev.map(t => t.fileId === updated.id && !t.dirty ? { ...t, buffer: updated.content } : t));
          } else {
            await workspaceApi.create(view, {
              require_new: true,
              filename: file.filename,
              language: file.language,
              path: file.path,
              content: file.content,
            });
          }
          notify(`已写入 ${file.path ? `${file.path}/` : ''}${file.filename}`, 'ok');
          await loadFiles();
        }
        setComposerFiles((prev) =>
          prev.filter((f) => `${f.path}/${f.filename}` !== key),
        );
      } catch (err) {
        notify(
          err instanceof ApiError ? err.message : `写入 ${file.filename} 失败`,
          'err',
        );
      } finally {
        setComposerApplying(null);
      }
    },
    [composerApplying, loadFiles, notify, tabs, view],
  );

  const openFile = useCallback((file: WorkspaceFile) => {
    setActiveFileId(file.id);
    setTabs((prev) => {
      if (prev.some((t) => t.fileId === file.id)) return prev;
      return [...prev, { fileId: file.id, buffer: file.content, dirty: false }];
    });
    setSelection(null);
    setAssistResult(null);
    setAssistError(null);
    setChatSession(null);
    setChatMessages([]);
    setReviewResult(null);
  }, []);

  // -------------------------------------------------------------------------
  // Whole-folder import (webkitdirectory picker -> batched upsert API)
  // -------------------------------------------------------------------------

  const handleImportFolder = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setImporting(true);
      try {
        const skippedDirs = [
          'node_modules/',
          '.git/',
          'dist/',
          'build/',
          '__pycache__/',
          '.venv/',
          'venv/',
          'env/',
          '.next/',
          'target/',
          '.idea/',
          '.vscode/',
          '.pytest_cache/',
          'coverage/',
        ];
        const MAX_FILES = 400;
        const MAX_FILE_BYTES = 200 * 1024;

        const picked: { path: string; filename: string; file: File }[] = [];
        let skipped = 0;
        for (const file of Array.from(fileList)) {
          const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const normalized = rel.replace(/\\/g, '/').split('/').filter(Boolean);
          if (normalized.length === 0) continue;
          // Strip the picked root folder name so the tree starts at its children.
          const segments = normalized.slice(1).length > 0 ? normalized.slice(1) : normalized;
          if (segments.some((seg) => skippedDirs.some((d) => seg === d.slice(0, -1)))) {
            skipped += 1;
            continue;
          }
          const filename = segments[segments.length - 1];
          const dirSegments = segments.slice(0, -1);
          const path = dirSegments.join('/');
          const lower = filename.toLowerCase();
          const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
          if (
            (filename.startsWith('.') && filename !== '.env') ||
            filename.endsWith('.lock') ||
            (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext)) ||
            file.size > MAX_FILE_BYTES
          ) {
            skipped += 1;
            continue;
          }
          if (picked.length >= MAX_FILES) {
            skipped += 1;
            continue;
          }
          picked.push({ path, filename, file });
        }

        if (picked.length === 0) {
          notify(`没有可导入的文本文件（跳过 ${skipped} 个二进制/依赖/超大文件）`, 'err');
          return;
        }

        let createdTotal = 0;
        let updatedTotal = 0;
        const CHUNK = 50;
        for (let i = 0; i < picked.length; i += CHUNK) {
          const chunk = picked.slice(i, i + CHUNK);
          setImportProgress(`导入中 ${Math.min(i + CHUNK, picked.length)}/${picked.length} 个文件...`);
          const payload = {
            files: await Promise.all(
              chunk.map(async ({ path, filename, file }) => ({
                path,
                filename,
                language: extensionLanguage(filename),
                content: await file.text(),
              })),
            ),
          };
          const res = await workspaceApi.batchImport(view, payload);
          createdTotal += res.created;
          updatedTotal += res.updated;
        }

        await loadFiles();
        notify(
          `文件夹导入完成：新增 ${createdTotal} 个、更新 ${updatedTotal} 个文件` +
            (skipped > 0 ? `（跳过 ${skipped} 个）` : ''),
        );
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '文件夹导入失败', 'err');
      } finally {
        setImportProgress(null);
        setImporting(false);
      }
    },
    [view, loadFiles, notify],
  );

  // -------------------------------------------------------------------------
  // Local project mode (Cursor-style "Open Folder" with real disk access)
  // -------------------------------------------------------------------------

  const scanLocalProject = useCallback(
    async (project: LocalProjectHandle) => {
      setLocalScanning(true);
      try {
        const { entries, skipped } = await walkDirectory(project.dirHandle);
        setLocalEntries(entries);
        setLocalProject(project);
        notify(
          `已打开本地项目「${project.name}」：${entries.length} 个文件` +
            (skipped > 0 ? `（跳过 ${skipped} 个依赖/二进制文件）` : ''),
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : '扫描本地项目失败', 'err');
      } finally {
        setLocalScanning(false);
      }
    },
    [notify],
  );

  const handleOpenLocalProject = useCallback(async () => {
    try {
      const project = await pickProjectDirectory();
      await saveProjectHandle(project);
      setLocalTabs([]);
      setActiveLocalKey(null);
      await scanLocalProject(project);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return; // user cancelled
      notify(err instanceof Error ? err.message : '打开本地项目失败', 'err');
    }
  }, [scanLocalProject, notify]);

  const handleRestoreLocalProject = useCallback(
    async (project: LocalProjectHandle) => {
      const granted = await requestProjectPermission(project);
      if (!granted) {
        notify('未获得目录访问授权，请重新点击「恢复」并允许', 'err');
        return;
      }
      setLocalTabs([]);
      setActiveLocalKey(null);
      await scanLocalProject(project);
    },
    [scanLocalProject, notify],
  );

  const exitLocalMode = useCallback(() => {
    setLocalProject(null);
    setLocalEntries([]);
    setLocalTabs([]);
    setActiveLocalKey(null);
    setSelection(null);
    setAssistResult(null);
    setAssistError(null);
    setChatSession(null);
    setChatMessages([]);
    setReviewResult(null);
  }, []);

  // Offer to restore the last opened local project (permission survived reload).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!isFsApiSupported()) return;
      const saved = await loadSavedProjectHandle();
      if (cancelled || !saved) return;
      if (await hasProjectPermission(saved)) {
        setRestoreCandidate(null);
        await scanLocalProject(saved);
      } else {
        setRestoreCandidate(saved);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openLocalFile = useCallback(
    async (entry: LocalFileEntry) => {
      const key = localKeyOf(entry);
      setActiveLocalKey(key);
      try {
        const content = await readFileText(localProject!.dirHandle, entry);
        setLocalTabs((prev) => {
          if (prev.some((t) => t.fileId === key)) {
            return prev.map((t) => (t.fileId === key ? { ...t, buffer: content, dirty: false } : t));
          }
          return [...prev, { fileId: key, buffer: content, dirty: false }];
        });
        setSelection(null);
        setAssistResult(null);
        setAssistError(null);
        setChatSession(null);
        setChatMessages([]);
        setReviewResult(null);
      } catch (err) {
        notify(err instanceof Error ? err.message : '读取本地文件失败', 'err');
      }
    },
    [localProject, localKeyOf, notify],
  );

  const updateLocalTab = useCallback((key: string, updater: (tab: EditorTab) => EditorTab) => {
    setLocalTabs((prev) => prev.map((t) => (t.fileId === key ? updater(t) : t)));
  }, []);

  const closeLocalTab = useCallback(
    (key: string) => {
      setLocalTabs((prev) => {
        const idx = prev.findIndex((t) => t.fileId === key);
        if (idx === -1) return prev;
        const next = prev.filter((t) => t.fileId !== key);
        if (activeLocalKey === key) {
          const fallback = next[Math.min(idx, next.length - 1)];
          setActiveLocalKey(fallback?.fileId ?? null);
          if (!fallback) {
            setSelection(null);
            setAssistResult(null);
            setAssistError(null);
            setChatSession(null);
            setChatMessages([]);
            setReviewResult(null);
          }
        }
        return next;
      });
    },
    [activeLocalKey],
  );

  const closeTab = useCallback(
    (fileId: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.fileId === fileId);
        if (idx === -1) return prev;
        const next = prev.filter((t) => t.fileId !== fileId);
        if (activeFileId === fileId) {
          const fallback = next[Math.min(idx, next.length - 1)];
          setActiveFileId(fallback?.fileId ?? null);
          if (!fallback) {
            setSelection(null);
            setAssistResult(null);
            setAssistError(null);
            setChatSession(null);
            setChatMessages([]);
            setReviewResult(null);
          }
        }
        return next;
      });
    },
    [activeFileId],
  );

  const updateTab = useCallback((fileId: string, updater: (tab: EditorTab) => EditorTab) => {
    setTabs((prev) => prev.map((t) => (t.fileId === fileId ? updater(t) : t)));
  }, []);

  const handleImportTask = useCallback(
    async (taskId: string, slot: WorkspaceImportSlot) => {
      setImportLoading(true);
      setModalError(null);
      try {
        const res = await workspaceApi.importTask(view, taskId, slot);
        const items = await loadFiles();
        if (res.files.length > 0) {
          const preferred =
            items.find((f) => f.id === res.files[0].id) ??
            items.find((f) => f.source_type === 'tdd_impl') ??
            items[0];
          if (preferred) openFile(preferred);
        }
        notify(`已导入 ${res.files.length} 个 TDD 文件`);
        return true;
      } catch (err) {
        setModalError(err instanceof ApiError ? err.message : '导入任务失败');
        return false;
      } finally {
        setImportLoading(false);
      }
    },
    [view, loadFiles, openFile, notify],
  );

  // Initial load + auto import via ?task= from RequirementsPage
  const autoImportedRef = useRef(false);
  useEffect(() => {
    const taskId = searchParams.get('task');
    if (taskId && !autoImportedRef.current) {
      autoImportedRef.current = true;
      (async () => {
        setFilesLoading(true);
        await handleImportTask(taskId, 'both');
        setFilesLoading(false);
      })();
      return;
    }
    (async () => {
      setFilesLoading(true);
      const items = await loadFiles();
      if (items.length > 0) openFile(items[0]);
      setFilesLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // v0.26.0：加载根 AGENTS.md 项目规则状态（云端模式）
  useEffect(() => {
    if (isLocalMode) return;
    (async () => {
      try {
        const res = await workspaceApi.getProjectRules(view);
        setRulesFileId(res.file_id);
        setRulesActive(res.content != null);
        setRulesChars(res.injected_chars);
        setRulesDraft(res.content ?? '');
      } catch {
        // 非关键：面板按「未配置」展示
      }
    })();
  }, [view, isLocalMode]);

  // Keep the latest save handler reachable from the Monaco Ctrl+S command.
  const handleSave = useCallback(async () => {
    if (!activeFile || !activeTab || !dirty || saving) return;
    setSaving(true);
    try {
      if (isLocalMode && localProject && localActiveEntry) {
        // Cursor-style save: write straight back to the user's disk.
        await writeFileText(localProject.dirHandle, localActiveEntry, buffer);
        updateLocalTab(activeFile.id, (t) => ({ ...t, buffer, dirty: false }));
        notify(`已写入本地磁盘：${activeFile.filename}`);
      } else {
        const updated = await workspaceApi.save(view, activeFile.id, { content: buffer });
        setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
        updateTab(updated.id, (t) => ({ ...t, buffer: updated.content, dirty: false }));
        notify(
          updated.source_type === 'general'
            ? `已保存：${updated.filename}`
            : `已保存并同步回 TDD 任务：${updated.filename}`,
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'err');
    } finally {
      setSaving(false);
    }
  }, [
    activeFile,
    activeTab,
    dirty,
    saving,
    view,
    buffer,
    updateTab,
    updateLocalTab,
    isLocalMode,
    localProject,
    localActiveEntry,
    notify,
  ]);

  useEffect(() => {
    saveRef.current = handleSave;
  }, [handleSave]);

  const handleEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor, monacoInstance: typeof monaco) => {
      editorRef.current = editor;
      monacoInstance.editor.defineTheme('argus-dark', {
        base: 'vs-dark',
        inherit: true,
        rules: [],
        colors: {
          'editor.background': '#18181b',
          'editorGutter.background': '#18181b',
        },
      });
      editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS, () => {
        saveRef.current?.();
      });
      editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyK, () => {
        setCmdkInstruction('');
        setCmdkOpen(true);
      });
      editor.onDidChangeCursorSelection((event) => {
        setSelection({
          text: editor.getModel()?.getValueInRange(event.selection) ?? '',
          startLine: event.selection.startLineNumber,
          endLine: event.selection.endLineNumber,
        });
      });

      // v0.26.0: Cursor-style Tab ghost-text completion. Registered once on
      // editor mount; reads the toggle / active file via refs so the provider
      // never needs re-registration.
      const inlineProvider = monacoInstance.languages.registerInlineCompletionsProvider('*', {
        provideInlineCompletions: async (model, position, _context, token) => {
          if (!tabCompleteRef.current) return { items: [] };
          if (token.isCancellationRequested) return { items: [] };
          const offset = model.getOffsetAt(position);
          if (offset < 8) return { items: [] };
          const value = model.getValue();
          const prefix = value.slice(Math.max(0, offset - 4000), offset);
          if (!prefix.trim()) return { items: [] };
          const suffix = value.slice(offset, Math.min(value.length, offset + 1500));
          inlineAbortRef.current?.abort();
          const controller = new AbortController();
          inlineAbortRef.current = controller;
          try {
            const active = activeFileRef.current;
            const res = await workspaceApi.completeInline(
              {
                path: active?.path ?? '',
                filename: active?.filename ?? '',
                language: active?.language ?? 'python',
                prefix,
                suffix,
              },
              controller.signal,
            );
            if (controller.signal.aborted || token.isCancellationRequested) return { items: [] };
            const insertText = (res.completion || '').trimEnd();
            if (!insertText) return { items: [] };
            return {
              items: [
                {
                  insertText,
                  range: new monacoInstance.Range(
                    position.lineNumber,
                    position.column,
                    position.lineNumber,
                    position.column,
                  ),
                },
              ],
            };
          } catch {
            return { items: [] };
          }
        },
        freeInlineCompletions: () => undefined,
      });
      editor.onDidDispose(() => inlineProvider.dispose());
    },
    [],
  );

  // Load the effective BYOK model badge once.
  useEffect(() => {
    llmProvidersApi
      .active(view)
      .then((res) => setActiveModel(res.model))
      .catch(() => {
        // Non-critical badge
      });
  }, [view]);

  // -------------------------------------------------------------------------
  // AI assist actions
  // -------------------------------------------------------------------------

  const runAssist = useCallback(
    async (action: WorkspaceActionType) => {
      if (!activeFile) return;
      const hasSelection = !!selection && selection.text.trim().length > 0;
      const code = hasSelection ? selection!.text : buffer;
      if (!code.trim()) {
        setAssistError('文件或选区为空，无法执行 AI 操作');
        return;
      }
      if (action === 'custom' && !customInstruction.trim()) {
        setAssistError('自定义操作需要填写指令');
        return;
      }
      setAssistLoading(action);
      setAssistError(null);
      setAssistResult(null);
      try {
        const res = await workspaceApi.assist(view, {
          action,
          code: code.slice(0, 60000),
          language: activeFile.language,
          filename: activeFile.filename,
          instruction: action === 'custom' ? customInstruction.trim() : undefined,
          has_selection: hasSelection,
        });
        setAssistResult(res);
      } catch (err) {
        setAssistError(err instanceof ApiError ? err.message : 'AI 助手调用失败');
      } finally {
        setAssistLoading(null);
      }
    },
    [activeFile, selection, buffer, view, customInstruction],
  );

  const applyCodeBlock = useCallback((code: string, mode: 'replace' | 'insert') => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (mode === 'insert') {
      const pos = editor.getPosition();
      if (!pos) return;
      editor.executeEdits('ai-assist', [
        {
          range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
          text: code,
        },
      ]);
    } else {
      const sel = editor.getSelection();
      const range = sel && !sel.isEmpty() ? sel : model.getFullModelRange();
      editor.executeEdits('ai-assist', [{ range, text: code }]);
    }
    if (isLocalMode && activeLocalKey) {
      updateLocalTab(activeLocalKey, (t) => ({ ...t, dirty: true }));
    } else if (activeFileId) {
      updateTab(activeFileId, (t) => ({ ...t, dirty: true }));
    }
    editor.focus();
  }, [isLocalMode, activeLocalKey, updateLocalTab, activeFileId, updateTab]);

  // -------------------------------------------------------------------------
  // Cmd+K inline AI edit (Cursor-style)
  // -------------------------------------------------------------------------

  const runCmdk = useCallback(async () => {
    if (!activeFile || cmdkRunning || !cmdkInstruction.trim()) return;
    setCmdkRunning(true);
    setAssistError(null);
    const hasSelection = !!selection && selection.text.trim().length > 0;
    const code = hasSelection ? selection!.text : buffer;
    try {
      const res = await workspaceApi.assist(view, {
        action: 'custom',
        code: code.slice(0, 60000),
        language: activeFile.language,
        filename: activeFile.filename,
        instruction: `直接给出修改后的完整代码，不要解释：${cmdkInstruction.trim()}`,
        has_selection: hasSelection,
      });
      if (res.code_blocks.length > 0) {
        applyCodeBlock(res.code_blocks[0], hasSelection ? 'replace' : 'replace');
        notify('AI 内联编辑已应用（Ctrl+Z 可撤销）');
      } else {
        setAssistError('AI 未返回代码块，请尝试更具体的指令');
      }
      setCmdkOpen(false);
      setCmdkInstruction('');
    } catch (err) {
      setAssistError(err instanceof ApiError ? err.message : '内联编辑失败');
    } finally {
      setCmdkRunning(false);
    }
  }, [activeFile, cmdkRunning, cmdkInstruction, selection, buffer, view, applyCodeBlock, notify]);

  // -------------------------------------------------------------------------
  // Chat with file context
  // -------------------------------------------------------------------------

  // Resolve "@path/to/file.py" tokens in the user's message into actual file
  // contents (local mode reads from disk, cloud mode uses the API payload).
  const collectReferencedFiles = useCallback(
    async (text: string): Promise<{ name: string; content: string }[]> => {
      const tokens = [...text.matchAll(/@([A-Za-z0-9_.\-/\\]+)/g)].map((m) => m[1]);
      if (tokens.length === 0) return [];
      const refs: { name: string; content: string }[] = [];
      const resolved = new Set<string>();
      for (const token of tokens.slice(0, 8)) {
        if (resolved.has(token)) continue;
        resolved.add(token);
        if (isLocalMode && localProject) {
          const entry = localEntries.find(
            (e) =>
              localKeyOf(e) === token ||
              e.filename === token ||
              localKeyOf(e).endsWith('/' + token),
          );
          if (entry) {
            try {
              refs.push({ name: localKeyOf(entry), content: await readFileText(localProject.dirHandle, entry) });
            } catch {
              // unreadable file is skipped
            }
          }
        } else {
          const file = files.find(
            (f) =>
              (f.path ? `${f.path}/${f.filename}` : f.filename) === token ||
              f.filename === token ||
              (f.path ? `${f.path}/${f.filename}` : f.filename).endsWith('/' + token),
          );
          if (file) refs.push({ name: file.path ? `${file.path}/${file.filename}` : file.filename, content: file.content });
        }
      }
      return refs;
    },
    [isLocalMode, localProject, localEntries, localKeyOf, files],
  );

  // Build a compact project context block: directory tree outline plus the
  // currently open file, so the AI answers with whole-project awareness
  // (both for local projects and cloud workspaces).
  const buildProjectContext = useCallback(
    (question: string, refs: { name: string; content: string }[]): string => {
      if (!attachProjectContext && refs.length === 0) return question;
      const lines: string[] = [];
      if (attachProjectContext) {
        if (isLocalMode) {
          lines.push(`[项目] 本地项目 ${localProject?.name ?? ''}`);
          const paths = localEntries.slice(0, 120).map((e) => localKeyOf(e));
          lines.push('[项目结构]');
          lines.push(paths.join('\n'));
          if (localEntries.length > 120) lines.push(`...等共 ${localEntries.length} 个文件`);
          if (activeFile) {
            lines.push(
              `[当前文件] ${activeFile.path ? `${activeFile.path}/` : ''}${activeFile.filename}`,
            );
            lines.push('```');
            lines.push(buffer.slice(0, 50000));
            lines.push('```');
          }
        } else {
          lines.push('[项目] 云端 AI 工作区');
          const paths = files.slice(0, 120).map((f) => (f.path ? `${f.path}/${f.filename}` : f.filename));
          lines.push('[项目结构]');
          lines.push(paths.join('\n'));
          if (files.length > 120) lines.push(`...等共 ${files.length} 个文件`);
          if (activeFile) {
            lines.push(
              `[当前文件] ${activeFile.path ? `${activeFile.path}/` : ''}${activeFile.filename}`,
            );
            lines.push('```');
            lines.push(buffer.slice(0, 50000));
            lines.push('```');
          }
        }
      }
      for (const ref of refs) {
        lines.push(`[引用文件 @${ref.name}]`);
        lines.push('```');
        lines.push(ref.content.slice(0, 40000));
        lines.push('```');
      }
      return `${lines.join('\n')}\n\n[用户提问] ${question}`;
    },
    [
      attachProjectContext,
      activeFile,
      isLocalMode,
      localProject,
      localEntries,
      localKeyOf,
      files,
      buffer,
    ],
  );

  // Detect a trailing "@token" in the chat draft and refresh suggestions.
  useEffect(() => {
    const match = /(^|\s)@([A-Za-z0-9_.\-/\\]*)$/.exec(chatDraft);
    if (!match) {
      setAtSuggestions([]);
      return;
    }
    const query = match[2].toLowerCase();
    const pool = isLocalMode
      ? localEntries.map((e) => localKeyOf(e))
      : files.map((f) => (f.path ? `${f.path}/${f.filename}` : f.filename));
    const filtered = pool.filter((p) => p.toLowerCase().includes(query)).slice(0, 8);
    setAtSuggestions(filtered);
    setAtActiveIndex(0);
  }, [chatDraft, isLocalMode, localEntries, files, localKeyOf]);

  const applyAtSuggestion = (sug: string) => {
    setChatDraft((prev) =>
      prev.replace(/@([A-Za-z0-9_.\-/\\]*)$/, () => `@${sug} `),
    );
    setAtSuggestions([]);
  };

  // -------------------------------------------------------------------------
  // Agent tool execution (v0.13)
  // -------------------------------------------------------------------------

  // Tools offered to the model in agent mode. run_command works in local mode
  // (companion agent executes in the project dir) or in cloud mode when an SSH
  // host is selected (remote execution with risk classification + audit).
  const agentTools = useMemo(
    () =>
      isLocalMode || sshHostId
        ? [AGENT_TOOL_READ, AGENT_TOOL_WRITE, AGENT_TOOL_COMMAND]
        : [AGENT_TOOL_READ, AGENT_TOOL_WRITE],
    [isLocalMode, sshHostId],
  );

  const findLocalEntry = useCallback(
    (relPath: string) => {
      const norm = normalizeToolPath(relPath);
      return (
        localEntries.find(
          (e) =>
            localKeyOf(e) === norm ||
            e.filename === norm ||
            localKeyOf(e).endsWith('/' + norm),
        ) ?? null
      );
    },
    [localEntries, localKeyOf],
  );

  const findCloudFile = useCallback(
    (relPath: string) => {
      const norm = normalizeToolPath(relPath);
      return (
        files.find(
          (f) =>
            (f.path ? `${f.path}/${f.filename}` : f.filename) === norm ||
            f.filename === norm ||
            (f.path ? `${f.path}/${f.filename}` : f.filename).endsWith('/' + norm),
        ) ?? null
      );
    },
    [files],
  );

  /** Read a file by the model-provided relative path (local disk or cloud). */
  const readFileByPath = useCallback(
    async (relPath: string): Promise<ToolExecution> => {
      const norm = normalizeToolPath(relPath);
      if (isLocalMode && localProject) {
        const entry = findLocalEntry(norm);
        if (!entry) {
          return { ok: false, output: `文件不存在：${norm}（可用文件见会话中的项目结构）` };
        }
        try {
          return { ok: true, output: await readFileText(localProject.dirHandle, entry) };
        } catch (err) {
          return { ok: false, output: `读取失败：${err instanceof Error ? err.message : String(err)}` };
        }
      }
      const file = findCloudFile(norm);
      if (!file) return { ok: false, output: `文件不存在：${norm}` };
      return { ok: true, output: file.content };
    },
    [isLocalMode, localProject, findLocalEntry, findCloudFile],
  );

  /** Write a file by relative path (local disk or cloud workspace). */
  const writeFileByPath = useCallback(
    async (relPath: string, content: string): Promise<ToolExecution> => {
      const norm = normalizeToolPath(relPath);
      if (isLocalMode && localProject) {
        const entry = findLocalEntry(norm);
        const target = entry ?? {
          path: norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '',
          filename: norm.split('/').pop() ?? norm,
        };
        try {
          await writeFileText(localProject.dirHandle, target, content);
          return { ok: true, output: `已写入 ${norm}（${content.length} 字符）` };
        } catch (err) {
          return { ok: false, output: `写入失败：${err instanceof Error ? err.message : String(err)}` };
        }
      }
      try {
        const existing = findCloudFile(norm);
        if (existing) {
          await workspaceApi.save(view, existing.id, { content });
        } else {
          const filename = norm.split('/').pop() ?? norm;
          await workspaceApi.create(view, {
            filename,
            language: extensionLanguage(filename),
            content,
            path: norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : undefined,
          });
        }
        void loadFiles();
        return { ok: true, output: `已写入 ${norm}（${content.length} 字符）` };
      } catch (err) {
        return { ok: false, output: `写入失败：${err instanceof Error ? err.message : String(err)}` };
      }
    },
    [isLocalMode, localProject, findLocalEntry, findCloudFile, view, loadFiles],
  );

  const runCommandTool = useCallback(
    async (command: string): Promise<ToolExecution> => {
      if (!isLocalMode) {
        // Cloud mode: remote execution through the terminal module's SSH
        // channel (classify_command guards dangerous/confirm-level commands
        // and every run is audited). Commands needing explicit confirmation
        // are refused here — the model is told why so it can adjust.
        if (!sshHostId) {
          return {
            ok: false,
            output: '未选择 SSH 主机：请在对话模式左侧「命令执行通道」选择主机，或前往智能终端页配置。',
          };
        }
        try {
          const res = await terminalsApi.runCommand(view, sshHostId, { command });
          if (!res.executed) {
            return { ok: false, output: `命令未执行（${res.risk_level}）：${res.risk_reason}` };
          }
          const parts = [`exit ${res.exit_code ?? 'null'}`];
          if (res.output) parts.push(res.output);
          return { ok: res.exit_code === null || res.exit_code === 0, output: parts.join('\n') || '(无输出)' };
        } catch (err) {
          return {
            ok: false,
            output: `远程执行失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
      const cwd = loadSavedProjectPath(localProject?.name ?? '');
      if (!cwd) {
        return { ok: false, output: '未找到本地项目路径，请先在内嵌终端完成一次目录授权。' };
      }
      try {
        const res = await execCommand(command, cwd);
        const parts = [`exit ${res.returncode}`];
        if (res.stdout) parts.push(res.stdout);
        if (res.stderr) parts.push(res.stderr);
        return { ok: res.returncode === 0, output: parts.join('\n') || '(无输出)' };
      } catch (err) {
        return {
          ok: false,
          output: `执行失败：${err instanceof Error ? err.message : String(err)}（请确认已启动 python tools/local_agent.py）`,
        };
      }
    },
    [isLocalMode, localProject, view, sshHostId],
  );

  // Agent loop: execute the model's tool call in the browser, feed the result
  // back through the API, and continue until the model stops requesting tools.
  const runAgentLoop = useCallback(
    async (sessionId: string, assistantMsg: ChatMessage, step: number): Promise<void> => {
      const toolCall: ChatToolCall | null | undefined = assistantMsg.tool_call;
      if (!toolCall || step > MAX_AGENT_STEPS) return;
      // write_file never auto-applies: register a pending change and wait for
      // the user to accept or reject the diff.
      if (toolCall.tool === AGENT_TOOL_WRITE) {
        const path = normalizeToolPath(String(toolCall.args.path ?? ''));
        const existing = await readFileByPath(path);
        setPendingChanges((prev) => ({
          ...prev,
          [assistantMsg.id]: {
            path,
            content: String(toolCall.args.content ?? ''),
            oldContent: existing.ok ? existing.output : '',
            status: 'pending',
          },
        }));
        return;
      }
      setAgentBusy(true);
      try {
        const exec =
          toolCall.tool === AGENT_TOOL_COMMAND
            ? await runCommandTool(String(toolCall.args.command ?? ''))
            : await readFileByPath(String(toolCall.args.path ?? ''));
        const output = truncateForModel(exec.output);
        const res = await chatApi.sendToolResult(view, sessionId, {
          assistant_message_id: assistantMsg.id,
          tool: toolCall.tool,
          ok: exec.ok,
          output,
          tools: agentTools,
        });
        setChatMessages((prev) => [
          ...prev,
          makeToolMessage(assistantMsg.id, sessionId, exec.ok, output),
          res.assistant_message,
        ]);
        if (res.tool_call) {
          await runAgentLoop(sessionId, res.assistant_message, step + 1);
        }
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '工具执行结果回传失败', 'err');
      } finally {
        setAgentBusy(false);
      }
    },
    [view, agentTools, readFileByPath, runCommandTool, notify],
  );

  // User decision on a pending write_file change: apply to disk (or reject),
  // feed the outcome back to the model, and continue the agent loop.
  const handleWriteDecision = useCallback(
    async (messageId: string, accept: boolean) => {
      const message = chatMessages.find((m) => m.id === messageId);
      const toolCall = message?.tool_call;
      const sessionId = chatSession?.id;
      if (!message || !toolCall || !sessionId || agentBusy) return;
      const path = normalizeToolPath(String(toolCall.args.path ?? ''));
      const content = String(toolCall.args.content ?? '');
      if (accept) setApplyingChange(messageId);
      try {
        const exec = accept
          ? await writeFileByPath(path, content)
          : { ok: false, output: `用户拒绝了对 ${path} 的修改，未写入任何内容。` };
        const output = truncateForModel(exec.output);
        const res = await chatApi.sendToolResult(view, sessionId, {
          assistant_message_id: messageId,
          tool: toolCall.tool,
          ok: exec.ok,
          output,
          tools: agentTools,
        });
        setPendingChanges((prev) => ({
          ...prev,
          [messageId]: {
            path,
            content,
            oldContent: prev[messageId]?.oldContent ?? '',
            status: exec.ok && accept ? 'applied' : 'rejected',
          },
        }));
        setChatMessages((prev) => [
          ...prev,
          makeToolMessage(messageId, sessionId, exec.ok, output),
          res.assistant_message,
        ]);
        if (res.tool_call) {
          await runAgentLoop(sessionId, res.assistant_message, 1);
        }
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '回传修改结果失败', 'err');
      } finally {
        setApplyingChange(null);
      }
    },
    [chatMessages, chatSession, agentBusy, view, agentTools, writeFileByPath, runAgentLoop, notify],
  );

  // -------------------------------------------------------------------------
  // Drawio board (v0.14)
  // -------------------------------------------------------------------------

  const loadDrawioXml = useCallback(async (): Promise<void> => {
    try {
      const exec = await readFileByPath(DRAWIO_FILE_PATH);
      setDrawioXml(exec.ok ? exec.output : '');
    } catch {
      setDrawioXml('');
    }
    setDrawioLoaded(true);
  }, [readFileByPath]);

  // Load the board file the first time the tab is opened; afterwards the
  // board re-inits from the in-memory XML each time the tab is revisited
  // (Agent write_file applications refresh it via the message reload below).
  useEffect(() => {
    if (rightTab === 'drawio' && !drawioLoaded) void loadDrawioXml();
  }, [rightTab, drawioLoaded, loadDrawioXml]);

  const handleDrawioSave = useCallback(
    (xml: string) => {
      setDrawioXml(xml);
      setDrawioSaving(true);
      void (async () => {
        try {
          const exec = await writeFileByPath(DRAWIO_FILE_PATH, xml);
          notify(
            exec.ok ? `画板已保存：${DRAWIO_FILE_PATH}` : `画板保存失败：${exec.output}`,
            exec.ok ? 'ok' : 'err',
          );
        } finally {
          setDrawioSaving(false);
        }
      })();
    },
    [writeFileByPath, notify],
  );

  const handleDrawioAiGenerate = useCallback(() => {
    setChatDraft(
      '请根据当前项目结构生成一张 drawio 架构图：输出合法的 mxGraphModel XML（节点为项目模块/目录，边表示依赖关系），使用 write_file 工具写入 diagrams/board.drawio，写入后告诉我已完成。',
    );
    setRightTab('assistant');
  }, []);

  const handleChatSend = useCallback(async () => {
    if (!chatDraft.trim() || chatSending) return;
    const rawText = chatDraft.trim();
    setChatDraft('');
    setChatSending(true);
    try {
      let sessionId = chatSession?.id ?? null;
      if (!sessionId) {
        const created = await chatApi.createSession(view, {
          context_type: 'general',
          title: activeFile ? `AI 工作区：${activeFile.filename}` : 'AI 工作区对话',
        });
        setChatSession(created);
        sessionId = created.id;
      }
      // Local mode has no cloud file id; the project context travels in the
      // message body instead. Chat mode may send without an open file — the
      // context then comes from the @-references and the checked context
      // files in the chat sidebar.
      const fileId = !isLocalMode && activeFile ? activeFile.id : undefined;
      const refs = await collectReferencedFiles(rawText);
      if (!isLocalMode) {
        for (const file of files) {
          if (refs.length >= 8) break;
          const rel = file.path ? `${file.path}/${file.filename}` : file.filename;
          if (contextFileIds.has(file.id) && !refs.some((r) => r.name === rel)) {
            refs.push({ name: rel, content: file.content });
          }
        }
      }
      const text = isLocalMode || attachProjectContext || refs.length > 0
        ? buildProjectContext(rawText, refs)
        : rawText;
      const res = await chatApi.sendMessage(view, sessionId, text, fileId, agentMode, agentTools);
      setChatMessages((prev) => {
        const next = [...prev, res.user_message, res.assistant_message];
        return next;
      });
      if (agentMode && res.tool_call) {
        await runAgentLoop(sessionId, res.assistant_message, 1);
      }
    } catch (err) {
      setChatDraft(rawText);
      notify(err instanceof ApiError ? err.message : '发送消息失败', 'err');
    } finally {
      setChatSending(false);
    }
  }, [
    activeFile,
    chatDraft,
    chatSending,
    chatSession,
    view,
    notify,
    isLocalMode,
    attachProjectContext,
    buildProjectContext,
    collectReferencedFiles,
    files,
    contextFileIds,
    agentMode,
    agentTools,
    runAgentLoop,
  ]);

  // -------------------------------------------------------------------------
  // Submit file for AI review
  // -------------------------------------------------------------------------

  const handleSubmitReview = useCallback(async () => {
    if (!activeFile || reviewSubmitting) return;
    setReviewSubmitting(true);
    try {
      if (dirty) {
        await handleSave();
      }
      if (isLocalMode) {
        // Local mode: synthesize a diff and submit through the generic
        // review pipeline so the full review -> issues loop still applies.
        const rel = activeFile.path ? `${activeFile.path}/${activeFile.filename}` : activeFile.filename;
        const escaped = buffer.split('\n').join('\n+');
        const rawDiff = [
          '--- a/' + rel,
          '+++ b/' + rel,
          '@@ -0,0 +1,' + buffer.split('\n').length + ' @@',
          '+' + escaped,
          '',
        ].join('\n');
        const res = await reviewsApi.create(view, {
          title: `本地项目：${rel}`,
          raw_diff: rawDiff,
          repo_name: localProject?.name ?? 'local-project',
          branch: 'local',
        });
        notify(`已提交本地文件审查：${activeFile.filename}`);
        navigate(`/reports/${res.id}`);
      } else {
        const res = await workspaceApi.submitReview(view, activeFile.id);
        setReviewResult(res);
        notify(`已提交审查：${res.filename}`);
      }
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '提交审查失败', 'err');
    } finally {
      setReviewSubmitting(false);
    }
  }, [
    activeFile,
    reviewSubmitting,
    dirty,
    view,
    handleSave,
    notify,
    isLocalMode,
    buffer,
    localProject,
    navigate,
  ]);

  // -------------------------------------------------------------------------
  // Chat mode extras (v0.20.0): SSH hosts, context files, quick actions
  // -------------------------------------------------------------------------

  // SSH hosts for the cloud-mode agent command channel.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await terminalsApi.listHosts(view);
        if (cancelled) return;
        setSshHosts(res.items);
        setSshHostId((prev) => (prev && res.items.some((h) => h.id === prev) ? prev : res.items[0]?.id ?? null));
      } catch {
        // terminal module unavailable / unconfigured: no command channel
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view]);

  // Requirement titles for the TDD file section grouping (non-critical).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await requirementsApi.list(view, { limit: 100 });
        if (cancelled) return;
        setReqTitleMap(new Map(res.items.map((r) => [r.id, r.title])));
      } catch {
        // fall back to the raw id label
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view]);

  const toggleContextFile = useCallback((fileId: string) => {
    setContextFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  }, []);

  const handleAnalyze = useCallback(async () => {
    if (analyzing) return;
    setAnalyzing(true);
    try {
      const res = await workspaceApi.analyze(view, { save_to_workspace: true });
      setAnalyzeReport(res);
      if (res.saved_file_id) await loadFiles();
      notify(res.is_fallback ? '项目分析完成（降级引擎生成结构化报告）' : '项目分析报告已生成');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '项目分析失败', 'err');
    } finally {
      setAnalyzing(false);
    }
  }, [analyzing, view, loadFiles, notify]);

  const handleGenerateArchitecture = useCallback(() => {
    setChatDraft(
      '请根据当前项目结构生成一张 drawio 架构图：输出合法的 mxGraphModel XML（节点为项目模块/目录，边表示依赖关系），使用 write_file 工具写入 diagrams/board.drawio，写入后告诉我已完成。',
    );
    if (!agentMode) setAgentMode(true);
  }, [agentMode]);

  // -------------------------------------------------------------------------
  // File management
  // -------------------------------------------------------------------------

  const handleCreateFile = useCallback(async () => {
    const name = newFilename.trim();
    if (!name) {
      setModalError('请输入文件名');
      return;
    }
    setModalError(null);
    try {
      const created = await workspaceApi.create(view, {
        filename: name,
        language: newLanguage === 'text' ? 'text' : newLanguage,
        content: '',
      });
      await loadFiles();
      openFile(created);
      setNewFileOpen(false);
      setNewFilename('');
      notify(`已创建：${created.filename}`);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : '创建文件失败');
    }
  }, [view, newFilename, newLanguage, loadFiles, openFile, notify]);

  const handleDeleteFile = useCallback(async () => {
    if (!activeFile) return;
    if (!window.confirm(`确认删除文件「${activeFile.filename}」？此操作不可撤销。`)) return;
    try {
      await workspaceApi.remove(view, activeFile.id);
      const remaining = files.filter((f) => f.id !== activeFile.id);
      setFiles(remaining);
      closeTab(activeFile.id);
      if (remaining.length > 0 && activeFileId === activeFile.id) {
        openFile(remaining.find((f) => !tabs.some((t) => t.fileId === f.id && t.fileId !== activeFile.id)) ?? remaining[0]);
      }
      notify(`已删除：${activeFile.filename}`);
    } catch (err) {
      notify(err instanceof ApiError ? err.message : '删除失败', 'err');
    }
  }, [activeFile, activeFileId, files, tabs, view, closeTab, openFile, notify]);

  // Load tasks when import modal picks a requirement
  useEffect(() => {
    if (!importOpen) return;
    (async () => {
      try {
        const res = await requirementsApi.list(view, { limit: 100 });
        setImportRequirements(res.items);
      } catch {
        setModalError('加载需求列表失败');
      }
    })();
  }, [importOpen, view]);

  useEffect(() => {
    if (!importReqId) {
      setImportTasks([]);
      setImportTaskId(null);
      return;
    }
    (async () => {
      try {
        const detail = await requirementsApi.get(view, importReqId);
        setImportTasks(detail.tasks);
        setImportTaskId(null);
      } catch {
        setModalError('加载任务列表失败');
      }
    })();
  }, [importReqId, view]);

  // -------------------------------------------------------------------------
  // Derived lists
  // -------------------------------------------------------------------------

  const filteredFiles = useMemo(() => {
    const query = fileQuery.trim().toLowerCase();
    if (!query) return files;
    return files.filter(
      (f) => f.filename.toLowerCase().includes(query) || (f.path || '').toLowerCase().includes(query),
    );
  }, [files, fileQuery]);

  const generalFiles = filteredFiles.filter((f) => f.source_type === 'general');
  const tddFiles = filteredFiles.filter((f) => f.source_type !== 'general');
  const selectedCode = selection && selection.text.trim().length > 0 ? selection.text : null;

  // Group general files by directory so imported project folders render as a tree.
  const generalGroups = useMemo(() => {
    const groups = new Map<string, WorkspaceFile[]>();
    for (const f of generalFiles) {
      const key = f.path || '';
      const bucket = groups.get(key);
      if (bucket) bucket.push(f);
      else groups.set(key, [f]);
    }
    return [...groups.entries()]
      .map(([dir, list]) => ({
        dir,
        files: [...list].sort((a, b) => a.filename.localeCompare(b.filename)),
      }))
      .sort((a, b) => {
        if (a.dir === '') return -1;
        if (b.dir === '') return 1;
        return a.dir.localeCompare(b.dir);
      });
  }, [generalFiles]);

  const toggleDir = useCallback((dir: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  }, []);

  // TDD files grouped by their linked requirement and paired per task, so the
  // section reads like "requirement -> task #N (impl + test)" instead of a
  // flat list of long auto-generated filenames.
  const tddGroups = useMemo(() => {
    const buildPairs = (list: WorkspaceFile[]): TddTaskPair[] => {
      const byTask = new Map<string, TddTaskPair>();
      const pairs: TddTaskPair[] = [];
      for (const f of list) {
        const key = f.task_id ?? `file-${f.id}`;
        let pair = byTask.get(key);
        if (!pair) {
          const orderMatch = /^(?:test_)?task(\d+)_/.exec(f.filename);
          pair = {
            taskId: f.task_id ?? null,
            order: orderMatch ? Number(orderMatch[1]) : null,
            impl: null,
            test: null,
          };
          byTask.set(key, pair);
          pairs.push(pair);
        }
        if (f.source_type === 'tdd_impl') pair.impl = f;
        else if (f.source_type === 'tdd_test') pair.test = f;
      }
      return pairs.sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
    };

    const reqMap = new Map<string, WorkspaceFile[]>();
    const orphan: WorkspaceFile[] = [];
    for (const f of tddFiles) {
      if (f.requirement_id) {
        const bucket = reqMap.get(f.requirement_id);
        if (bucket) bucket.push(f);
        else reqMap.set(f.requirement_id, [f]);
      } else {
        orphan.push(f);
      }
    }
    return {
      groups: [...reqMap.entries()].map(([reqId, list]) => ({
        reqId,
        title: reqTitleMap.get(reqId) ?? null,
        pairs: buildPairs(list),
      })),
      orphanPairs: buildPairs(orphan),
    };
  }, [tddFiles, reqTitleMap]);

  // Local-mode tree: filter + group the on-disk entries by directory.
  const localFilteredEntries = useMemo(() => {
    const query = fileQuery.trim().toLowerCase();
    if (!query) return localEntries;
    return localEntries.filter(
      (e) => e.filename.toLowerCase().includes(query) || (e.path || '').toLowerCase().includes(query),
    );
  }, [localEntries, fileQuery]);

  const localGroups = useMemo(() => {
    const groups = new Map<string, LocalFileEntry[]>();
    for (const e of localFilteredEntries) {
      const key = e.path || '';
      const bucket = groups.get(key);
      if (bucket) bucket.push(e);
      else groups.set(key, [e]);
    }
    return [...groups.entries()]
      .map(([dir, list]) => ({
        dir,
        files: [...list].sort((a, b) => a.filename.localeCompare(b.filename)),
      }))
      .sort((a, b) => {
        if (a.dir === '') return -1;
        if (b.dir === '') return 1;
        return a.dir.localeCompare(b.dir);
      });
  }, [localFilteredEntries]);

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------

  const renderFileRow = (file: WorkspaceFile) => {
    const isActive = file.id === activeFileId;
    const meta = SOURCE_META[file.source_type] ?? SOURCE_META.general;
    const inContext = contextFileIds.has(file.id);
    return (
      <div
        key={file.id}
        className={[
          'group flex w-full items-center gap-1 rounded-lg transition-colors',
          isActive
            ? 'bg-indigo-50 dark:bg-indigo-500/15'
            : 'hover:bg-slate-100/70 dark:hover:bg-zinc-800/50',
        ].join(' ')}
      >
        <button
          type="button"
          onClick={() => openFile(file)}
          data-testid={`workspace-file-${file.filename}`}
          title={file.path ? `${file.path}/${file.filename}` : file.filename}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm"
        >
          <FileCode2
            className={[
              'h-4 w-4 shrink-0',
              isActive
                ? 'text-indigo-600 dark:text-indigo-400'
                : 'text-slate-400 group-hover:text-slate-600 dark:text-zinc-500 dark:group-hover:text-zinc-300',
            ].join(' ')}
          />
          <span
            className={[
              'min-w-0 flex-1 truncate font-mono text-[13px]',
              isActive
                ? 'font-medium text-indigo-900 dark:text-indigo-200'
                : 'text-slate-600 dark:text-zinc-400',
            ].join(' ')}
          >
            {file.filename}
          </span>
          <span className={`inline-flex shrink-0 rounded border px-1 py-0.5 text-[10px] ${meta.className}`}>
            {meta.label}
          </span>
        </button>
        {/* Add/remove this file from the AI chat context (v0.20.0). */}
        <label
          title="加入 AI 对话上下文（发送消息时附带该文件内容）"
          data-testid={`chat-context-file-${file.filename}`}
          className={[
            'inline-flex shrink-0 cursor-pointer items-center rounded-md p-1 transition-opacity',
            inContext ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          ].join(' ')}
        >
          <input
            type="checkbox"
            checked={inContext}
            onChange={() => toggleContextFile(file.id)}
            className="h-3 w-3 accent-indigo-500"
          />
        </label>
      </div>
    );
  };

  /** Compact chip for one TDD file (impl or test) inside a task pair row. */
  const renderTddFileChip = (file: WorkspaceFile, kind: 'impl' | 'test') => {
    const isActive = file.id === activeFileId;
    const displayName = tddDisplayName(file.filename);
    return (
      <button
        type="button"
        onClick={() => openFile(file)}
        data-testid={`workspace-file-${file.filename}`}
        title={`${file.filename}（${kind === 'impl' ? 'TDD 实现' : 'TDD 测试'}，点击打开）`}
        className={[
          'flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors',
          isActive
            ? 'bg-indigo-100 dark:bg-indigo-500/20'
            : 'hover:bg-slate-100/80 dark:hover:bg-zinc-800/60',
        ].join(' ')}
      >
        {kind === 'impl' ? (
          <FileCode2
            className={[
              'h-3.5 w-3.5 shrink-0',
              isActive
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-emerald-500/80 dark:text-emerald-500/70',
            ].join(' ')}
          />
        ) : (
          <FlaskConical
            className={[
              'h-3.5 w-3.5 shrink-0',
              isActive
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-rose-500/80 dark:text-rose-500/70',
            ].join(' ')}
          />
        )}
        <span
          className={[
            'min-w-0 flex-1 truncate font-mono text-[12px]',
            isActive
              ? 'font-medium text-indigo-900 dark:text-indigo-200'
              : 'text-slate-600 dark:text-zinc-400',
          ].join(' ')}
        >
          {displayName}
        </span>
      </button>
    );
  };

  /** One task pair row: "#N" badge + impl/test chips + context checkbox. */
  const renderTddPair = (pair: TddTaskPair) => {
    const pairKey = pair.taskId ?? `${pair.impl?.id ?? pair.test?.id}`;
    const files = [pair.impl, pair.test].filter(Boolean) as WorkspaceFile[];
    const inContext = files.some((f) => contextFileIds.has(f.id));
    return (
      <div
        key={pairKey}
        className={[
          'group flex items-start gap-1.5 rounded-lg px-1 py-1 transition-colors',
          files.some((f) => f.id === activeFileId)
            ? 'bg-indigo-50/80 dark:bg-indigo-500/10'
            : 'hover:bg-slate-50 dark:hover:bg-zinc-800/40',
        ].join(' ')}
      >
        <span className="mt-1 inline-flex h-4 w-6 shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-400/90">
          {pair.order !== null ? `#${pair.order}` : '—'}
        </span>
        <div className="min-w-0 flex-1 space-y-0.5">
          {pair.impl && renderTddFileChip(pair.impl, 'impl')}
          {pair.test && renderTddFileChip(pair.test, 'test')}
        </div>
        <label
          title="加入 AI 对话上下文（发送消息时附带该文件内容）"
          data-testid={`chat-context-tdd-${pairKey}`}
          className={[
            'mt-1 inline-flex shrink-0 cursor-pointer items-center rounded-md p-1 transition-opacity',
            inContext ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          ].join(' ')}
        >
          <input
            type="checkbox"
            checked={inContext}
            onChange={() => files.forEach((f) => toggleContextFile(f.id))}
            className="h-3 w-3 accent-indigo-500"
          />
        </label>
      </div>
    );
  };

  /** The whole TDD section: grouped by requirement, paired per task. */
  const renderTddSection = () => {
    const isSearching = fileQuery.trim().length > 0;
    return (
      <div className="mb-2">
        <div className="mb-1.5 flex items-center gap-1.5 px-2">
          <FlaskConical className="h-3.5 w-3.5 text-rose-500" />
          <span className="text-[10px] font-medium tracking-wider text-rose-500 uppercase dark:text-rose-400">
            TDD 任务文件
          </span>
          <span className="text-[10px] text-slate-400 dark:text-zinc-600">{tddFiles.length}</span>
        </div>
        <div className="space-y-1.5">
          {tddGroups.groups.map((group) => {
            const collapseKey = `__tdd_req__${group.reqId}`;
            const collapsed = !isSearching && collapsedDirs.has(collapseKey);
            const fileCount = group.pairs.reduce((acc, p) => acc + (p.impl ? 1 : 0) + (p.test ? 1 : 0), 0);
            return (
              <div
                key={group.reqId}
                className="rounded-lg border border-rose-100 bg-rose-50/40 p-1.5 dark:border-rose-500/15 dark:bg-rose-500/[0.06]"
              >
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => toggleDir(collapseKey)}
                    data-testid={`tdd-group-${group.reqId}`}
                    className="flex min-w-0 flex-1 items-center gap-1 rounded px-0.5 py-0.5 text-left transition-colors hover:bg-rose-100/50 dark:hover:bg-rose-500/10"
                  >
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <ClipboardList className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                      {group.title ?? `需求 ${group.reqId.slice(0, 8)}`}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-400 dark:text-zinc-500">
                      {group.pairs.length} 任务
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/requirements/${group.reqId}`)}
                    title="打开该需求的流水线详情"
                    className="shrink-0 rounded p-0.5 text-slate-400 transition-colors hover:bg-rose-100/60 hover:text-indigo-600 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-indigo-400"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                {!collapsed && (
                  <div className="mt-1 space-y-0.5">
                    {group.pairs.map(renderTddPair)}
                  </div>
                )}
                {collapsed && fileCount > 0 && (
                  <div className="px-1.5 pt-0.5 text-[10px] text-slate-400 dark:text-zinc-600">
                    已折叠 {fileCount} 个文件
                  </div>
                )}
              </div>
            );
          })}
          {tddGroups.orphanPairs.length > 0 && (
            <div className="rounded-lg border border-dashed border-slate-200 p-1.5 dark:border-zinc-700">
              <div className="px-0.5 py-0.5 text-[10px] text-slate-400 dark:text-zinc-500">
                未关联需求
              </div>
              <div className="mt-0.5 space-y-0.5">{tddGroups.orphanPairs.map(renderTddPair)}</div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderLocalFileRow = (entry: LocalFileEntry) => {
    const key = localKeyOf(entry);
    const isActive = key === activeLocalKey;
    return (
      <button
        key={key}
        type="button"
        onClick={() => void openLocalFile(entry)}
        data-testid={`workspace-local-file-${entry.filename}`}
        className={[
          'group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors',
          isActive
            ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-200'
            : 'text-slate-600 hover:bg-slate-100/70 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-200',
        ].join(' ')}
      >
        <FileCode2
          className={[
            'h-4 w-4 shrink-0',
            isActive
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-400 group-hover:text-slate-600 dark:text-zinc-500 dark:group-hover:text-zinc-300',
          ].join(' ')}
        />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{entry.filename}</span>
        <span className="inline-flex shrink-0 rounded border border-emerald-200 bg-emerald-50 px-1 py-0.5 text-[10px] text-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
          {entry.language}
        </span>
      </button>
    );
  };

  return (
    <div className="flex h-[calc(100vh-5.5rem)] flex-col gap-3">
      {/* Compact header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-zinc-50">
            <Sparkles className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            AI 工作区
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
            Monaco 编辑器 + 行内 AI 操作 + 选中代码感知对话，编辑后一键提交 AI 审查
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
          {isLocalMode ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              <HardDrive className="h-3.5 w-3.5" />
              {localProject?.name}
              <span className="font-normal text-emerald-600/80 dark:text-emerald-400/80">
                · 本地磁盘 · {localEntries.length} 文件
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-800">
              {files.length} 个文件
              {tddFiles.length > 0 && (
                <span className="rounded bg-rose-100 px-1 text-[10px] font-medium text-rose-600 dark:bg-rose-500/15 dark:text-rose-400">
                  TDD {tddFiles.length}
                </span>
              )}
            </span>
          )}
          {!isFsApiSupported() && !isLocalMode && (
            <span
              title="当前浏览器不支持本地目录直开（需要 Chrome / Edge）。可用「导入项目文件夹」的云端模式。"
              className="cursor-help rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400"
            >
              本地直开需 Chrome/Edge
            </span>
          )}
          {restoreCandidate && !isLocalMode && (
            <button
              type="button"
              onClick={() => void handleRestoreLocalProject(restoreCandidate)}
              data-testid="workspace-restore-local-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
            >
              <HardDrive className="h-3.5 w-3.5" />
              恢复本地项目「{restoreCandidate.name}」
            </button>
          )}
          {!isLocalMode && (
            <button
              type="button"
              onClick={() => void handleOpenLocalProject()}
              disabled={localScanning}
              data-testid="workspace-open-local-btn"
              title="像 Cursor 一样直接打开本地项目文件夹：真实读写磁盘文件，编辑即改本地代码（Chrome / Edge）"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-60"
            >
              {localScanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HardDrive className="h-3.5 w-3.5" />}
              打开本地项目
            </button>
          )}
          {isLocalMode && (
            <button
              type="button"
              onClick={exitLocalMode}
              data-testid="workspace-exit-local-btn"
              title="回到云端工作区模式（不删除本地授权，可随时恢复）"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
              退出本地模式
            </button>
          )}
          {!isLocalMode && (
            <>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                // @ts-expect-error non-standard but widely supported folder picker attributes
                webkitdirectory=""
                directory=""
                className="hidden"
                disabled={importing}
                onChange={(e) => {
                  void handleImportFolder(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                disabled={importing}
                data-testid="workspace-import-folder-btn"
                title="把整个本地项目文件夹导入云端工作区（保留目录结构，跳过依赖与二进制）"
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderUp className="h-3.5 w-3.5" />}
                {importProgress ?? '导入到云端'}
              </button>
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Upload className="h-3.5 w-3.5" />
                从 TDD 任务导入
              </button>
            </>
          )}
        </div>
      </div>

      {/* Local-mode banner explaining the real-disk semantics */}
      {isLocalMode && (
        <div className="flex shrink-0 items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-1.5 text-[11px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <HardDrive className="h-3.5 w-3.5 shrink-0" />
          本地项目模式：文件来自你的磁盘，Ctrl+S / AI 编辑会直接写回本地文件；提交审查会进入审查报告闭环。AI 对话自动附带项目结构上下文。
        </div>
      )}

      {/* Workspace fused layout (v0.20.0, WaLiCode-style): file tree +
          Monaco editor + AI chat panel in one screen. */}
      <div className="flex min-h-0 flex-1 gap-3">
        {/* Left: file tree */}
        <aside className="hidden w-60 shrink-0 flex-col rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b] md:flex">
          <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-3 py-2.5 dark:border-zinc-800">
            <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-zinc-500">
              {isLocalMode ? (
                <span className="inline-flex items-center gap-1.5 normal-case">
                  <HardDrive className="h-3.5 w-3.5 text-emerald-500" />
                  <span className="max-w-32 truncate font-mono">{localProject?.name}</span>
                </span>
              ) : (
                '文件'
              )}
            </span>
            {!isLocalMode && (
              <button
                type="button"
                onClick={() => setNewFileOpen(true)}
                title="新建文件"
                className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <FilePlus2 className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="shrink-0 px-2.5 py-2">
            <input
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
              placeholder="搜索文件名 / 目录..."
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {localScanning ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400 dark:text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在扫描本地项目...
              </div>
            ) : isLocalMode ? (
              localGroups.length === 0 ? (
                <div className="px-2 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                  没有匹配的文件（或目录为空）
                </div>
              ) : (
                localGroups.map((group) => {
                  const isSearching = fileQuery.trim().length > 0;
                  const collapsed = !isSearching && collapsedDirs.has(group.dir);
                  return (
                    <div key={group.dir || '__local_root__'} className={group.dir === '' ? '' : 'mb-1'}>
                      {group.dir !== '' && (
                        <button
                          type="button"
                          onClick={() => toggleDir(group.dir)}
                          data-testid={`workspace-dir-${group.dir}`}
                          className="group flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-[11px] text-slate-500 transition-colors hover:bg-slate-100/70 dark:text-zinc-400 dark:hover:bg-zinc-800/50"
                        >
                          {collapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          )}
                          {collapsed ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                          )}
                          <span className="min-w-0 flex-1 truncate font-mono">{group.dir}</span>
                          <span className="shrink-0 text-[10px] text-slate-400 dark:text-zinc-600">
                            {group.files.length}
                          </span>
                        </button>
                      )}
                      {!collapsed && (
                        <div
                          className={[
                            'space-y-0.5',
                            group.dir === '' ? '' : 'mt-0.5 pl-3',
                          ].join(' ')}
                        >
                          {group.files.map(renderLocalFileRow)}
                        </div>
                      )}
                    </div>
                  );
                })
              )
            ) : filesLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400 dark:text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                加载中...
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="px-2 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                暂无文件
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="mt-2 block w-full rounded-md border border-dashed border-indigo-300 px-2 py-2 text-indigo-600 transition-colors hover:border-indigo-400 hover:bg-indigo-50/50 dark:border-indigo-500/40 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
                >
                  导入项目文件夹
                </button>
                <button
                  type="button"
                  onClick={() => setNewFileOpen(true)}
                  className="mt-1.5 block w-full rounded-md border border-dashed border-slate-300 px-2 py-2 text-slate-500 transition-colors hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-indigo-500 dark:hover:text-indigo-400"
                >
                  新建文件
                </button>
              </div>
            ) : (
              <>
                {tddFiles.length > 0 && renderTddSection()}
                {generalGroups.map((group) => {
                  const isSearching = fileQuery.trim().length > 0;
                  const collapsed = !isSearching && collapsedDirs.has(group.dir);
                  return (
                    <div key={group.dir || '__root__'} className={group.dir === '' ? '' : 'mb-1'}>
                      {group.dir !== '' && (
                        <button
                          type="button"
                          onClick={() => toggleDir(group.dir)}
                          data-testid={`workspace-dir-${group.dir}`}
                          className="group flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left text-[11px] text-slate-500 transition-colors hover:bg-slate-100/70 dark:text-zinc-400 dark:hover:bg-zinc-800/50"
                        >
                          {collapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          )}
                          {collapsed ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                          )}
                          <span className="min-w-0 flex-1 truncate font-mono">{group.dir}</span>
                          <span className="shrink-0 text-[10px] text-slate-400 dark:text-zinc-600">
                            {group.files.length}
                          </span>
                        </button>
                      )}
                      {!collapsed && (
                        <div
                          className={[
                            'space-y-0.5',
                            group.dir === '' ? '' : 'mt-0.5 pl-3',
                          ].join(' ')}
                        >
                          {group.files.map(renderFileRow)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </aside>

        {/* Center: editor */}
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#18181b]">
          {activeFile ? (
            <>
              {/* Tab bar */}
              {(isLocalMode ? localTabs : tabs).length > 0 && (
                <div className="flex shrink-0 items-stretch gap-px overflow-x-auto border-b border-slate-100 bg-slate-50/60 dark:border-zinc-800 dark:bg-zinc-900/40">
                  {(isLocalMode ? localTabs : tabs).map((tab) => {
                    const file = isLocalMode
                      ? null
                      : files.find((f) => f.id === tab.fileId);
                    const localEntry = isLocalMode
                      ? localEntries.find((e) => localKeyOf(e) === tab.fileId)
                      : null;
                    const label = isLocalMode
                      ? localEntry?.filename ?? tab.fileId
                      : file?.filename;
                    if (!label) return null;
                    const isActive = isLocalMode
                      ? tab.fileId === activeLocalKey
                      : tab.fileId === activeFileId;
                    const handleActivate = () => {
                      if (isLocalMode && localEntry) void openLocalFile(localEntry);
                      else if (file) openFile(file);
                    };
                    const handleClose = () => {
                      if (isLocalMode) closeLocalTab(tab.fileId);
                      else closeTab(tab.fileId);
                    };
                    return (
                      <button
                        key={tab.fileId}
                        type="button"
                        onClick={handleActivate}
                        className={[
                          'group flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-1.5 text-xs transition-colors',
                          isActive
                            ? isLocalMode
                              ? 'border-emerald-500 bg-white font-medium text-slate-900 dark:bg-[#18181b] dark:text-zinc-100'
                              : 'border-indigo-500 bg-white font-medium text-slate-900 dark:bg-[#18181b] dark:text-zinc-100'
                            : 'border-transparent text-slate-500 hover:bg-slate-100/60 dark:text-zinc-400 dark:hover:bg-zinc-800/40',
                        ].join(' ')}
                      >
                        <span className="max-w-36 truncate font-mono text-[12px]">{label}</span>
                        {tab.dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleClose();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.stopPropagation();
                              handleClose();
                            }
                          }}
                          className="rounded p-0.5 text-slate-400 opacity-0 transition-opacity hover:bg-slate-200 hover:text-slate-600 group-hover:opacity-100 dark:hover:bg-zinc-700 dark:hover:text-zinc-300"
                        >
                          <X className="h-3 w-3" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Editor toolbar */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
                <div className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  <span className="truncate font-mono text-sm text-slate-900 dark:text-zinc-100">
                    {activeFile.path ? `${activeFile.path}/` : ''}
                    {activeFile.filename}
                  </span>
                  {dirty && <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" title="未保存" />}
                  {selectedCode && (
                    <span className="hidden shrink-0 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700 sm:inline dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
                      已选中 {selection!.startLine}-{selection!.endLine} 行
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleTabComplete}
                    title={tabCompleteOn ? 'Tab 行内 AI 补全已开启（Cursor 式 ghost text，Tab 采纳）' : 'Tab 行内 AI 补全已关闭，点击开启'}
                    data-testid="workspace-tab-complete-toggle"
                    className={[
                      'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                      tabCompleteOn
                        ? 'border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300 dark:hover:bg-sky-500/20'
                        : 'border-slate-200 bg-white text-slate-400 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800',
                    ].join(' ')}
                  >
                    <Zap className="h-3.5 w-3.5" />
                    Tab 补全
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleReindexCodebase()}
                    disabled={reindexing}
                    title={reindexNote ?? '重建 @codebase 全库检索索引：把工作区文件切片写入向量库，供智能对话 @codebase 检索（配置 embedding 模型后获得语义匹配，否则关键词匹配）'}
                    data-testid="workspace-reindex-btn"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-100 disabled:opacity-50 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300 dark:hover:bg-sky-500/20"
                  >
                    {reindexing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Database className="h-3.5 w-3.5" />
                    )}
                    重建索引
                  </button>
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={() => setRulesOpen((v) => !v)}
                      title="项目规则 AGENTS.md（Cursor 平替）：根目录规则文件的内容自动注入智能对话、需求分解、TDD 生成与 Tab 补全"
                      data-testid="workspace-project-rules-btn"
                      className={[
                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                        rulesActive
                          ? 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20'
                          : 'border-slate-200 bg-white text-slate-400 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800',
                      ].join(' ')}
                    >
                      <ScrollText className="h-3.5 w-3.5" />
                      项目规则
                    </button>
                  )}
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={() => setComposerOpen((v) => !v)}
                      title="Composer 多文件编辑（Cursor 平替）：一条指令产出多文件修改提案，逐文件确认后写入工作区"
                      data-testid="workspace-composer-btn"
                      className={[
                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                        composerFiles.length > 0
                          ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20'
                          : 'border-slate-200 bg-white text-slate-400 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800',
                      ].join(' ')}
                    >
                      <Layers className="h-3.5 w-3.5" />
                      Composer
                      {composerFiles.length > 0 && (
                        <span className="rounded bg-rose-500 px-1 font-mono text-[10px] text-white">
                          {composerFiles.length}
                        </span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCmdkInstruction('');
                      setCmdkOpen(true);
                    }}
                    title="AI 内联编辑 (Ctrl+K)"
                    data-testid="workspace-cmdk-btn"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    AI 编辑
                    <kbd className="hidden font-mono text-[10px] text-violet-400 sm:inline dark:text-violet-500">Ctrl+K</kbd>
                  </button>
                  <button
                    type="button"
                    disabled={!dirty || saving}
                    onClick={handleSave}
                    data-testid="workspace-save-btn"
                    title={isLocalMode ? '写入本地磁盘（Ctrl+S）' : '保存到云端（Ctrl+S）'}
                    className={[
                      'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-slate-50 disabled:opacity-50 dark:hover:bg-zinc-800',
                      isLocalMode
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                        : 'border-slate-200 bg-white text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200',
                    ].join(' ')}
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    {isLocalMode ? '写回本地' : '保存'}
                    <kbd className="hidden font-mono text-[10px] text-slate-400 sm:inline dark:text-zinc-500">Ctrl+S</kbd>
                  </button>
                  <button
                    type="button"
                    disabled={reviewSubmitting}
                    onClick={handleSubmitReview}
                    data-testid="workspace-review-btn"
                    title={isLocalMode ? '基于当前本地文件内容生成 diff 并提交 AI 审查（进入审查报告闭环）' : '提交当前文件进行 AI 审查'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20"
                  >
                    {reviewSubmitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    提交 AI 审查
                  </button>
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={handleDeleteFile}
                      title="删除文件"
                      className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* v0.26.0 项目规则 AGENTS.md 管理面板（Cursor 平替） */}
              {!isLocalMode && rulesOpen && (
                <div
                  className="shrink-0 border-b border-amber-100 bg-amber-50/70 px-3 py-3 dark:border-amber-500/20 dark:bg-amber-500/5"
                  data-testid="workspace-project-rules-panel"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                      <ScrollText className="h-3.5 w-3.5 shrink-0" />
                      <span className="font-mono">AGENTS.md</span>
                      {rulesActive ? (
                        <span className="rounded-md border border-amber-200 bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                          已生效 · 注入 {rulesChars ?? 0} 字符
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500">未配置</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setRulesOpen(false)}
                      title="收起面板"
                      className="rounded-md p-1 text-slate-400 transition-colors hover:bg-amber-100 hover:text-amber-700 dark:text-zinc-500 dark:hover:bg-amber-500/10 dark:hover:text-amber-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                    根目录 AGENTS.md 的内容将自动注入智能对话、需求分解（SDD）、TDD 测试/实现生成与 Tab 行内补全——所有 AI 产出遵循这里的约定（Cursor 项目规则平替）。清空内容保存即关闭注入。
                  </p>
                  <textarea
                    value={rulesDraft}
                    onChange={(e) => setRulesDraft(e.target.value)}
                    rows={7}
                    spellCheck={false}
                    data-testid="workspace-project-rules-input"
                    placeholder={'# 项目规则\n- 所有函数使用 snake_case 命名\n- 禁止 print，统一走 logger\n- 测试必须覆盖边界值'}
                    className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-2.5 py-2 font-mono text-xs leading-relaxed text-slate-800 outline-none transition-colors focus:border-amber-400 dark:border-amber-500/30 dark:bg-zinc-900 dark:text-zinc-200 dark:focus:border-amber-500/50"
                  />
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveProjectRules()}
                      disabled={rulesSaving}
                      data-testid="workspace-project-rules-save"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-200 disabled:opacity-50 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                    >
                      {rulesSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      保存并生效
                    </button>
                    <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                      Markdown 格式 · 注入上限 4000 字符
                    </span>
                  </div>
                </div>
              )}

              {/* v0.26.0 Composer 多文件编辑面板（Cursor 平替） */}
              {!isLocalMode && composerOpen && (
                <div
                  className="max-h-[65vh] shrink-0 overflow-y-auto border-b border-rose-100 bg-rose-50/70 px-3 py-3 dark:border-rose-500/20 dark:bg-rose-500/5"
                  data-testid="workspace-composer-panel"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-medium text-rose-800 dark:text-rose-300">
                      <Layers className="h-3.5 w-3.5 shrink-0" />
                      <span>Composer 多文件编辑</span>
                      {composerFallback ? (
                        <span className="rounded-md border border-amber-200 bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                          降级（未配置模型）
                        </span>
                      ) : composerModel ? (
                        <span className="max-w-40 truncate rounded-md border border-rose-200 bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                          {composerModel}
                        </span>
                      ) : null}
                      {composerFiles.length > 0 && (
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                          剩余 {composerFiles.length} 个待确认
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setComposerOpen(false)}
                      title="收起面板"
                      className="rounded-md p-1 text-slate-400 transition-colors hover:bg-rose-100 hover:text-rose-700 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                    选择上下文文件后生成提案。展开逐行差异，再逐个文件写入云端或放弃。若文件已变化，请重新生成。
                  </p>
                  <div className="mt-2 flex items-start gap-2">
                    <textarea
                      value={composerInstruction}
                      onChange={(e) => setComposerInstruction(e.target.value)}
                      rows={2}
                      spellCheck={false}
                      data-testid="workspace-composer-input"
                      placeholder="例如：给 utils.py 的函数加中文 docstring，并新增 api/routes.py 提供路由注册"
                      className="min-w-0 flex-1 rounded-lg border border-rose-200 bg-white px-2.5 py-2 text-xs leading-relaxed text-slate-800 outline-none transition-colors focus:border-rose-400 dark:border-rose-500/30 dark:bg-zinc-900 dark:text-zinc-200 dark:focus:border-rose-500/50"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCompose()}
                      disabled={composerRunning || !!composerApplying}
                      data-testid="workspace-composer-run"
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-100 px-3 py-2 text-xs font-medium text-rose-800 transition-colors hover:bg-rose-200 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
                    >
                      {composerRunning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      生成提案
                    </button>
                  </div>

                  {composerFiles.length > 0 && (
                    <div className="mt-2 space-y-2">
                      {composerFiles.map((file) => {
                        const key = `${file.path}/${file.filename}`;
                        const isBusy = composerApplying === key;
                        const unsaved = tabs.some(t => t.fileId === file.file_id && t.dirty);
                        const unchanged = !!file.file_id && file.original_content === file.content;
                        return (
                          <div
                            key={key}
                            data-testid={`workspace-composer-file-${file.filename}`}
                            className="rounded-lg border border-rose-200 bg-white p-2.5 dark:border-rose-500/25 dark:bg-zinc-900"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                                    file.action === 'update'
                                      ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25'
                                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                                  }`}
                                >
                                  {file.action === 'update' ? '更新' : '新建'}
                                </span>
                                <span className="truncate font-mono text-xs font-medium text-slate-800 dark:text-zinc-100">
                                  {file.path ? `${file.path}/` : ''}
                                  {file.filename}
                                </span>
                                <span className="rounded border border-slate-200 px-1 text-[10px] text-slate-400 dark:border-zinc-700 dark:text-zinc-500">
                                  {file.language}
                                </span>
                                {file.reason && (
                                  <span
                                    className="max-w-full truncate text-[11px] text-slate-400 dark:text-zinc-500"
                                    title={file.reason}
                                  >
                                    {file.reason}
                                  </span>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={!!composerApplying || composerRunning || unsaved || unchanged || saving}
                                  onClick={() => void handleComposerDecision(file, true)}
                                  data-testid={`workspace-composer-accept-${file.filename}`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-100 px-2.5 py-1 text-[11px] font-medium text-emerald-800 transition-colors hover:bg-emerald-200 disabled:opacity-50 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
                                >
                                  {isBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Save className="h-3 w-3" />
                                  )}
                                  写入
                                </button>
                                <button
                                  type="button"
                                  disabled={!!composerApplying || composerRunning}
                                  onClick={() => void handleComposerDecision(file, false)}
                                  data-testid={`workspace-composer-reject-${file.filename}`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                                >
                                  <X className="h-3 w-3" />
                                  放弃
                                </button>
                              </div>
                            </div>
                            {unsaved && <p className="mt-2 text-xs text-amber-600">有未保存编辑，请保存后重新生成提案。</p>}
                            <button type="button" aria-expanded={previewKey === key}
                              onClick={() => setPreviewKey(previewKey === key ? null : key)}
                              className="mt-2 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">
                              {previewKey === key ? '收起差异' : unchanged ? '内容一致' : '查看逐行差异'}
                              {' · '}{file.original_content.length} → {file.content.length} 字符
                            </button>
                            {previewKey === key && (
                              <DiffEditor height="240px" language={monacoLanguage(file.language)}
                                theme={theme === 'dark' ? 'argus-dark' : 'vs'}
                                original={file.original_content} modified={file.content}
                                options={{ readOnly: true, renderSideBySide: false, ignoreTrimWhitespace: false,
                                  automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
                                  wordWrap: 'on', fontSize: 12, renderIndicators: true }} />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Monaco + Cmd+K inline edit */}
              <div className="relative min-h-0 flex-1" data-testid="workspace-editor">
                <Editor
                  height="100%"
                  language={monacoLanguage(activeFile.language)}
                  theme={theme === 'dark' ? 'argus-dark' : 'vs'}
                  value={buffer}
                  onChange={(value) => {
                    const next = value ?? '';
                    if (isLocalMode) {
                      updateLocalTab(activeFile.id, (t) => ({
                        ...t,
                        buffer: next,
                        dirty: next !== activeFile.content,
                      }));
                    } else {
                      updateTab(activeFile.id, (t) => ({
                        ...t,
                        buffer: next,
                        dirty: next !== activeFile.content,
                      }));
                    }
                  }}
                  onMount={handleEditorMount}
                  options={{
                    fontSize: 13,
                    minimap: { enabled: true },
                    automaticLayout: true,
                    scrollBeyondLastLine: false,
                    tabSize: 4,
                    renderWhitespace: 'selection',
                    padding: { top: 10, bottom: 10 },
                  }}
                  loading={
                    <div className="flex items-center gap-2 text-sm text-slate-400 dark:text-zinc-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在加载编辑器...
                    </div>
                  }
                />
                {cmdkOpen && (
                  <div className="absolute top-3 left-1/2 z-20 w-[32rem] max-w-[90%] -translate-x-1/2 rounded-xl border border-indigo-300 bg-white/95 p-2 shadow-xl backdrop-blur dark:border-indigo-500/40 dark:bg-zinc-900/95">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 shrink-0 text-indigo-500" />
                      <input
                        autoFocus
                        value={cmdkInstruction}
                        onChange={(e) => setCmdkInstruction(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void runCmdk();
                          if (e.key === 'Escape') setCmdkOpen(false);
                        }}
                        disabled={cmdkRunning}
                        placeholder={
                          selection && selection.text.trim()
                            ? `AI 编辑选中 ${selection.startLine}-${selection.endLine} 行，输入指令...`
                            : 'AI 编辑整个文件，输入指令...（Esc 取消）'
                        }
                        data-testid="cmdk-input"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                      />
                      <button
                        type="button"
                        onClick={() => void runCmdk()}
                        disabled={cmdkRunning || !cmdkInstruction.trim()}
                        data-testid="cmdk-run-btn"
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-40 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                      >
                        {cmdkRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                        生成
                      </button>
                      <button
                        type="button"
                        onClick={() => setCmdkOpen(false)}
                        className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-1 px-8 text-[10px] text-slate-400 dark:text-zinc-500">
                      Ctrl/⌘+K 唤起 · 结果将替换{selection && selection.text.trim() ? '选中代码' : '全文'}，Ctrl+Z 可撤销
                    </div>
                  </div>
                )}
              </div>

              {/* Status bar */}
              <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500 dark:border-zinc-800 dark:text-zinc-400">
                <span className="font-mono">{activeFile.language}</span>
                <span className="font-mono">
                  {buffer.split('\n').length} 行 · {buffer.length} 字符
                  {dirty ? ' · 未保存' : isLocalMode ? ' · 本地磁盘' : ' · 已同步'}
                </span>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-slate-400 dark:text-zinc-500">
              <FileCode2 className="h-10 w-10" />
              <p className="text-sm">
                {isLocalMode
                  ? '在左侧目录树中选择一个文件开始编辑（改动将写入本地磁盘）'
                  : '选择左侧文件，或新建一个开始编辑'}
              </p>
              {!isLocalMode && (
                <button
                  type="button"
                  onClick={() => setNewFileOpen(true)}
                  className="rounded-lg border border-dashed border-slate-300 px-4 py-2 text-xs text-slate-500 transition-colors hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-indigo-500 dark:hover:text-indigo-400"
                >
                  新建文件
                </button>
              )}
            </div>
          )}
        </section>

        {/* Right: AI chat + tools panel (WaLiCode-style fused column) */}
        <aside className="hidden w-[28rem] shrink-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white lg:flex dark:border-zinc-800 dark:bg-[#18181b]">
          {/* Panel tabs: assistant/drawio always; terminal/git in local mode */}
          <div className="flex shrink-0 items-stretch border-b border-slate-100 dark:border-zinc-800">
            {(
              [
                { key: 'assistant', label: 'AI 对话', icon: Sparkles, visible: true },
                { key: 'drawio', label: '画板', icon: Shapes, visible: true },
                { key: 'terminal', label: '终端', icon: TerminalSquare, visible: isLocalMode },
                { key: 'git', label: 'Git', icon: GitBranch, visible: isLocalMode },
              ] as { key: 'assistant' | 'terminal' | 'git' | 'drawio'; label: string; icon: typeof Sparkles; visible: boolean }[]
            )
              .filter((t) => t.visible)
              .map((t) => {
                const Icon = t.icon;
                const active = rightTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setRightTab(t.key)}
                    data-testid={`right-tab-${t.key}`}
                    className={[
                      'flex flex-1 items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-[11px] font-semibold transition-colors',
                      active
                        ? 'border-indigo-500 text-indigo-600 dark:border-indigo-400 dark:text-indigo-300'
                        : 'border-transparent text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300',
                    ].join(' ')}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
          </div>

          {rightTab === 'terminal' && localProject && (
            <TerminalPanel key="terminal" projectName={localProject.name} />
          )}

          {rightTab === 'git' && localProject && <GitPanel key="git" projectName={localProject.name} />}

          {rightTab === 'drawio' && drawioLoaded && (
            <DrawioBoard
              key="drawio"
              initialXml={drawioXml}
              dark={theme === 'dark'}
              saving={drawioSaving}
              onSave={handleDrawioSave}
              onAiGenerate={handleDrawioAiGenerate}
            />
          )}

          {rightTab === 'assistant' && (
            <ChatAssistantPanel
              isLocalMode={isLocalMode}
              activeModel={activeModel}
              chatSession={chatSession}
              chatMessages={chatMessages}
              chatDraft={chatDraft}
              setChatDraft={setChatDraft}
              chatSending={chatSending}
              agentBusy={agentBusy}
              agentMode={agentMode}
              setAgentMode={setAgentMode}
              attachProjectContext={attachProjectContext}
              setAttachProjectContext={setAttachProjectContext}
              atSuggestions={atSuggestions}
              atActiveIndex={atActiveIndex}
              setAtActiveIndex={setAtActiveIndex}
              onChatSend={() => void handleChatSend()}
              onAtPick={applyAtSuggestion}
              onAtEscape={() => setAtSuggestions([])}
              pendingChanges={pendingChanges}
              applyingChange={applyingChange}
              onWriteDecision={(id, accept) => void handleWriteDecision(id, accept)}
              sshHosts={sshHosts}
              sshHostId={sshHostId}
              setSshHostId={setSshHostId}
              onAnalyze={() => void handleAnalyze()}
              analyzing={analyzing}
              analyzeReport={analyzeReport}
              onSubmitReview={() => void handleSubmitReview()}
              reviewSubmitting={reviewSubmitting}
              reviewResult={reviewResult}
              onGenerateArchitecture={handleGenerateArchitecture}
              activeFile={activeFile}
              hasSelection={Boolean(selectedCode)}
              assistLoading={assistLoading}
              assistError={assistError}
              assistResult={assistResult}
              customInstruction={customInstruction}
              setCustomInstruction={setCustomInstruction}
              onRunAssist={(action) => void runAssist(action)}
              onApplyCodeBlock={(code, mode) => applyCodeBlock(code, mode)}
            />
          )}
        </aside>
      </div>

      {/* New file modal */}
      {newFileOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#18181b]">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">新建工作区文件</h2>
              <button
                type="button"
                onClick={() => setNewFileOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 dark:text-zinc-500 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400">
                {modalError}
              </div>
            )}
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">文件名</label>
                <input
                  value={newFilename}
                  onChange={(e) => setNewFilename(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleCreateFile();
                  }}
                  placeholder="例如 utils.py / main.js"
                  autoFocus
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">语言</label>
                <select
                  value={newLanguage}
                  onChange={(e) => setNewLanguage(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFileOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleCreateFile}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import task modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-xl border border-slate-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-[#18181b]">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 p-5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-50">从 TDD 任务导入</h2>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 dark:text-zinc-500 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              {modalError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400">
                  {modalError}
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">选择需求</label>
                <select
                  value={importReqId ?? ''}
                  onChange={(e) => setImportReqId(e.target.value || null)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  <option value="">请选择需求...</option>
                  {importRequirements.map((req) => (
                    <option key={req.id} value={req.id}>
                      {req.title}
                    </option>
                  ))}
                </select>
              </div>
              {importReqId && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                    选择任务
                  </label>
                  {importTasks.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      加载任务中...
                    </div>
                  ) : (
                    <div className="max-h-52 space-y-1.5 overflow-y-auto">
                      {importTasks.map((task) => {
                        const canImport = !!task.test_code || !!task.implementation_code;
                        return (
                          <button
                            key={task.id}
                            type="button"
                            disabled={!canImport}
                            onClick={() => setImportTaskId(task.id)}
                            className={[
                              'flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors',
                              importTaskId === task.id
                                ? 'border-indigo-300 bg-indigo-50 dark:border-indigo-500/40 dark:bg-indigo-500/10'
                                : 'border-slate-200 hover:bg-slate-50 dark:border-zinc-700 dark:hover:bg-zinc-800',
                              canImport ? '' : 'cursor-not-allowed opacity-50',
                            ].join(' ')}
                          >
                            <span className="font-mono text-[11px] text-slate-400">#{task.order_index}</span>
                            <span className="min-w-0 flex-1 truncate text-xs text-slate-700 dark:text-zinc-200">
                              {task.title}
                            </span>
                            {task.test_code && <FlaskConical className="h-3.5 w-3.5 shrink-0 text-rose-500" />}
                            {task.implementation_code && (
                              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              {importReqId && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-zinc-300">
                    导入内容
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { value: 'both', label: '测试+实现' },
                        { value: 'implementation', label: '仅实现' },
                        { value: 'test', label: '仅测试' },
                      ] as { value: WorkspaceImportSlot; label: string }[]
                    ).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setImportSlot(option.value)}
                        className={[
                          'rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors',
                          importSlot === option.value
                            ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-300'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800',
                        ].join(' ')}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 p-5 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!importTaskId || importLoading}
                onClick={() => {
                  if (!importTaskId) return;
                  handleImportTask(importTaskId, importSlot).then((ok) => {
                    if (ok) setImportOpen(false);
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
              >
                {importLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                导入到工作区
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={[
            'fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-lg',
            toast.kind === 'ok'
              ? 'border-emerald-200 bg-white text-emerald-700 dark:border-emerald-500/30 dark:bg-zinc-900 dark:text-emerald-400'
              : 'border-rose-200 bg-white text-rose-700 dark:border-rose-500/30 dark:bg-zinc-900 dark:text-rose-400',
          ].join(' ')}
          role="status"
        >
          {toast.text}
        </div>
      )}

      {/* Mobile hint: panels hidden on small screens */}
      <div className="shrink-0 text-center text-[11px] text-slate-400 md:hidden dark:text-zinc-500">
        <ChevronDown className="mr-1 inline h-3 w-3" />
        文件树与 AI 面板在较宽的屏幕上显示（≥768px / ≥1024px）
      </div>
    </div>
  );
};

export default WorkspacePage;
