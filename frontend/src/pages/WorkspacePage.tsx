import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Editor, { DiffEditor } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock,
  Columns2,
  Command,
  Crosshair,
  Database,
  FileCode2,
  FileDiff,
  FilePlus2,
  FlaskConical,
  FolderOpen,
  FolderPlus,
  FolderUp,
  GitBranch,
  HardDrive,
  History,
  Layers,
  ListTree,
  Loader2,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  Search,
  Send,
  Shapes,
  Sparkles,
  TerminalSquare,
  Trash2,
  Upload,
  WrapText,
  X,
  Zap,
} from 'lucide-react';
import {
  ApiError,
  agentsApi,
  agentTracesApi,
  chatApi,
  llmProvidersApi,
  requirementsApi,
  reviewsApi,
  terminalsApi,
  workspaceApi,
} from '../lib/api';
import { useWorkspaceLayout } from '../components/workspace/useWorkspaceLayout';
import '../components/workspace/workspace.css';
import { getDesktopBridge, getStandaloneBridge } from '../lib/desktopBridge';
import { extensionLanguage, IMPORTABLE_EXTENSIONS, monacoLanguage, setupMonaco } from '../lib/monacoSetup';
import {
  isFsApiSupported,
  listRecentProjects,
  loadSavedProjectHandle,
  hasProjectPermission,
  openRecentProject,
  removeRecentProject,
  togglePinRecentProject,
  type LocalFileEntry,
  type LocalProjectHandle,
  type RecentWorkspaceEntry,
  pickProjectDirectory,
  requestProjectPermission,
  saveProjectHandle,
  walkDirectory,
  readFileText,
  writeFileText,
} from '../lib/localFs';
import {
  clearWorkspaceCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
  workspaceCacheKey,
} from '../lib/workspaceCache';
import TerminalPanel from '../components/workspace/TerminalPanel';
import GitPanel from '../components/workspace/GitPanel';
import { ConflictResolverBar } from '../components/workspace/ConflictResolverBar';
import DrawioBoard, { DRAWIO_FILE_PATH } from '../components/workspace/DrawioBoard';
import { loadSavedProjectPath } from '../components/workspace/AgentGate';
import ChatAssistantPanel from '../components/workspace/ChatAssistantPanel';
import { CreateAgentModal } from '../components/chat/CreateAgentModal';
import {
  APPROVAL_MODE_MAP,
  isDestructiveCommand,
  isSafeAutoCommand,
  useAgentApprovalMode,
} from '../lib/agentApproval';
import { IdeFileTree, type IdeTreeFile } from '../components/workspace/IdeFileTree';
import { IdeSearchPanel, type IdeSearchHit } from '../components/workspace/IdeSearchPanel';
import { QuickOpenModal } from '../components/workspace/QuickOpenModal';
import { IdeCommandPalette, type IdeCommandItem } from '../components/workspace/IdeCommandPalette';
import { IdeInputModal, type IdePromptDialogState } from '../components/workspace/IdeInputModal';
import { OutlineModal } from '../components/workspace/OutlineModal';
import { ProblemsPanel, type WorkspaceProblemItem } from '../components/workspace/ProblemsPanel';
import {
  addCheckpoint,
  deleteCheckpoint,
  formatCheckpointTime,
  loadCheckpoints,
  loadCheckpointsAsync,
  type CheckpointFileSnapshot,
  type WorkspaceCheckpoint,
} from '../lib/workspaceCheckpoints';
import { PENDING_WORKSPACE_PROMPT_KEY } from '../components/ops/AiOpsDiagnosePanel';
import { computeCodeChangeSummary } from '../lib/codeChangeHighlight';
import {
  buildAiConflictMergePrompt,
  parseGitConflicts,
  resolveAllConflicts,
  resolveConflictBlock,
  type ConflictResolutionChoice,
  type GitConflictBlock,
} from '../lib/gitConflict';
import { findWorkspaceSymbol, type SymbolMatch } from '../lib/symbolNav';
import { execCommand, runGit } from '../lib/localAgent';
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
import { useAuth } from '../contexts/AuthContext';
import { useView } from '../contexts/ViewContext';
import {
  AgentItem,
  ChatMessage,
  ChatSendAttachment,
  ChatSessionDetail,
  ChatToolCall,
  ComposeFileItem,
  LLMProvider,
  RequirementSummary,
  RequirementTask,
  TerminalHost,
  WorkspaceActionType,
  WorkspaceAnalyzeResult,
  WorkspaceAssistResult,
  WorkspaceFile,
  WorkspaceFileReviewResponse,
  WorkspaceImportSlot,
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
function isTddFile(file: WorkspaceFile): boolean {
  return file.source_type === 'tdd_impl' || file.source_type === 'tdd_test';
}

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
  const { user } = useAuth();
  const scopedKey = useCallback(
    (local: boolean, path?: string, name?: string) =>
      [user?.id, view, workspaceCacheKey(local, path, name)].join(':'),
    [user?.id, view],
  );
  const { theme } = useTheme();
  const [searchParams] = useSearchParams();

  // Files
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [fileQuery, setFileQuery] = useState('');
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [saving, setSaving] = useState(false);

  // Folder import (non-blocking chunked + cancellable)
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const importCancelRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Cursor / Trae IDE shell state (resizable panes, activity bar, bottom terminal, Quick Open, Focus mode)
  const [activityTab, setActivityTab] = useState<'explorer' | 'search' | 'git'>('explorer');
  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(250);
  const [rightPaneWidth, setRightPaneWidth] = useState<number>(400);
  const [rightPaneOpen, setRightPaneOpen] = useState<boolean>(true);
  const { body, drawer, dismiss, floatFiles, floatChat, left, right, showFiles, showChat,
    revealFiles, revealChat, toggleChat, maxTerminal } = useWorkspaceLayout(
    leftPaneWidth, rightPaneWidth, rightPaneOpen, setRightPaneOpen,
  );
  const [bottomTermOpen, setBottomTermOpen] = useState<boolean>(false);
  const [bottomTermHeight, setBottomTermHeight] = useState<number>(220);
  const [quickOpenVisible, setQuickOpenVisible] = useState<boolean>(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [searchReplaceOpen, setSearchReplaceOpen] = useState<boolean>(false);
  const [outlineOpen, setOutlineOpen] = useState<boolean>(false);
  const [bottomDrawerTab, setBottomDrawerTab] = useState<'terminal' | 'problems'>('terminal');
  const [problemsCount, setProblemsCount] = useState<number>(0);
  const [gitDiffView, setGitDiffView] = useState<{
    relPath: string;
    original: string;
    modified: string;
  } | null>(null);
  const [checkpoints, setCheckpoints] = useState<WorkspaceCheckpoint[]>([]);
  const [checkpointPopoverOpen, setCheckpointPopoverOpen] = useState<boolean>(false);
  const [restoringCheckpointId, setRestoringCheckpointId] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState<boolean>(false);
  const [recentWorkspaces, setRecentWorkspaces] = useState<RecentWorkspaceEntry[]>([]);
  const [recentDropdownOpen, setRecentDropdownOpen] = useState<boolean>(false);
  const [promptDialog, setPromptDialog] = useState<IdePromptDialogState | null>(null);
  const [tabCtxMenu, setTabCtxMenu] = useState<{ x: number; y: number; fileId: string } | null>(null);
  // Split Editor (VS Code Ctrl+\) & Cross-file Symbol Navigation (F12 / Shift+F12)
  const [splitFileKey, setSplitFileKey] = useState<string | null>(null);
  const [symbolPanel, setSymbolPanel] = useState<{
    symbol: string;
    mode: 'definition' | 'references';
    matches: SymbolMatch[];
    truncated: boolean;
  } | null>(null);
  const [symbolLoading, setSymbolLoading] = useState(false);
  const [ideFocusMode, setIdeFocusMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('argus-ide-focus') === '1';
    } catch {
      return false;
    }
  });
  const pendingJumpLineRef = useRef<number | null>(null);
  const cursorLinesRef = useRef<Record<string, number>>({});
  const cacheReadyKeyRef = useRef<string | null>(null);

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

  const pendingCacheRef = useRef<(() => void) | null>(null);
  // Per-workspace AI Checkpoint Time-Machine
  const currentWorkspaceKey = useMemo(
    () => scopedKey(isLocalMode, localProject?.rootPath, localProject?.cacheId ?? localProject?.name),
    [scopedKey, isLocalMode, localProject?.rootPath, localProject?.cacheId, localProject?.name],
  );

  useEffect(() => {
    setSplitFileKey(null);
    setCheckpoints(loadCheckpoints(currentWorkspaceKey));
    setGitDiffView(null);
    let cancelled = false;
    void loadCheckpointsAsync(currentWorkspaceKey).then((list) => {
      if (!cancelled) setCheckpoints(list);
    });
    return () => {
      cancelled = true;
    };
  }, [currentWorkspaceKey]);

  // Receive pending AIOps incident fix prompt when user clicks "转入 AI 工作区修复" from /ops
  useEffect(() => {
    try {
      const pending = window.sessionStorage.getItem(PENDING_WORKSPACE_PROMPT_KEY);
      if (pending) {
        window.sessionStorage.removeItem(PENDING_WORKSPACE_PROMPT_KEY);
        revealChat();
        setRightTab('assistant');
        setChatDraft(pending);
      }
    } catch {
      // ignore
    }
  }, []);

  const recordCheckpoint = useCallback(
    (
      source: WorkspaceCheckpoint['source'],
      label: string,
      fileSnapshots: CheckpointFileSnapshot[],
    ) => {
      if (!fileSnapshots.length) return;
      const updated = addCheckpoint(currentWorkspaceKey, {
        source,
        label,
        files: fileSnapshots,
      });
      setCheckpoints(updated);
    },
    [currentWorkspaceKey],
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

  // Effective model (BYOK) + provider list for inline model dropdown
  const [activeModel, setActiveModel] = useState<string | null>(null);
  const [llmProviders, setLlmProviders] = useState<LLMProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [switchingProvider, setSwitchingProvider] = useState(false);

  // Chat
  const [chatSession, setChatSession] = useState<ChatSessionDetail | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatAttachments, setChatAttachments] = useState<ChatSendAttachment[]>([]);
  const [chatSending, setChatSending] = useState(false);
  const [chatPhaseIndex, setChatPhaseIndex] = useState<number>(0);
  const [chatPhaseDetail, setChatPhaseDetail] = useState<string | null>(null);
  // @-mention file reference suggestions
  const [atSuggestions, setAtSuggestions] = useState<string[]>([]);
  const [atActiveIndex, setAtActiveIndex] = useState(0);

  // Monaco inline AI code change highlight preview
  const aiDecorationsRef = useRef<string[]>([]);
  const conflictDecorationsRef = useRef<string[]>([]);
  const hadConflictsFileRef = useRef<string | null>(null);
  const [conflictClearedFileId, setConflictClearedFileId] = useState<string | null>(null);
  const [stagingConflict, setStagingConflict] = useState(false);
  const [gitRefreshTick, setGitRefreshTick] = useState(0);
  const [aiHighlightPreview, setAiHighlightPreview] = useState<{
    label: string;
    relPath: string;
    originalCode: string;
    proposedCode: string;
    mode: 'replace' | 'full';
    startLine: number;
    endLine: number;
    addedCount: number;
    removedCount: number;
    messageId?: string;
  } | null>(null);

  // Agent mode (v0.13): the model may request read/write/command tools that
  // execute here in the browser and loop until the final answer.
  const [agentMode, setAgentMode] = useState(true);
  const [agentBusy, setAgentBusy] = useState(false);
  const [approvalMode, setApprovalMode] = useAgentApprovalMode();
  const [workspaceAgents, setWorkspaceAgents] = useState<AgentItem[]>([]);
  const [selectedAgentKey, setSelectedAgentKey] = useState<string>('');
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
  const [pendingChanges, setPendingChanges] = useState<Record<string, PendingFileChange>>({});
  const [applyingChange, setApplyingChange] = useState<string | null>(null);
  const [pendingCommands, setPendingCommands] = useState<
    Record<string, { command: string; status: 'pending' | 'approved' | 'rejected' }>
  >({});
  const [runningCommandId, setRunningCommandId] = useState<string | null>(null);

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
          const relTarget = file.path ? `${file.path}/${file.filename}` : file.filename;
          if (file.file_id) {
            if (tabs.some(t => t.fileId === file.file_id && t.dirty) || !file.original_updated_at) {
              notify('请先保存未提交的编辑，再重新生成提案', 'err');
              return;
            }
            recordCheckpoint('composer', `Composer 修改 ${relTarget}`, [
              {
                relPath: relTarget,
                fileId: file.file_id,
                previousContent: file.original_content,
                existed: true,
              },
            ]);
            const updated = await workspaceApi.save(view, file.file_id, {
              content: file.content, expected_updated_at: file.original_updated_at,
            });
            setTabs(prev => prev.map(t => t.fileId === updated.id && !t.dirty ? { ...t, buffer: updated.content } : t));
          } else {
            recordCheckpoint('composer', `Composer 新建 ${relTarget}`, [
              {
                relPath: relTarget,
                previousContent: null,
                existed: false,
              },
            ]);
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
        void agentTracesApi
          .create(view, {
            source: 'composer',
            title: `Composer ${accept ? '写入' : '拒绝'} ${file.path ? `${file.path}/` : ''}${file.filename}`,
            prompt_preview: composerInstruction,
            decision: accept ? 'accepted' : 'rejected',
            steps: [
              {
                step: 1,
                kind: 'composer',
                tool: 'composer_write',
                target: file.path ? `${file.path}/${file.filename}` : file.filename,
                ok: accept,
                summary: accept ? `已采纳并写入 ${file.content.length} 字符` : '用户拒绝了 Composer 变更提案',
              },
            ],
          })
          .catch(() => {});
      } catch (err) {
        notify(
          err instanceof ApiError ? err.message : `写入 ${file.filename} 失败`,
          'err',
        );
      } finally {
        setComposerApplying(null);
      }
    },
    [composerApplying, loadFiles, notify, recordCheckpoint, tabs, view],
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
  // Whole-folder import (non-blocking chunked scan + NUL guard + per-file fallback + cancel)
  // -------------------------------------------------------------------------

  const handleImportFolder = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      importCancelRef.current = false;
      setImporting(true);
      setImportProgress('正在筛选有效源码文件...');
      try {
        const skippedDirSet = new Set([
          'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out',
          '__pycache__', '.venv', 'venv', 'env', '.next', '.nuxt', 'target',
          '.idea', '.vscode', '.pytest_cache', '.mypy_cache', '.ruff_cache',
          'coverage', '.turbo', '.angular', 'vendor', 'bin', 'obj', '.gradle',
          'Pods', '.cache', 'tmp',
        ]);
        const MAX_FILES = 400;
        const MAX_FILE_BYTES = 200 * 1024;
        const allFiles = Array.from(fileList);

        const picked: { path: string; filename: string; file: File }[] = [];
        let skipped = 0;
        for (let idx = 0; idx < allFiles.length; idx += 1) {
          if (importCancelRef.current) {
            notify('已取消文件夹导入', 'err');
            return;
          }
          // Yield to UI thread every 80 entries so large folders never freeze the window
          if (idx > 0 && idx % 80 === 0) {
            setImportProgress(`筛选中 ${idx}/${allFiles.length}（已选 ${picked.length}）...`);
            await new Promise((r) => setTimeout(r, 0));
          }
          const file = allFiles[idx];
          const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const normalized = rel.replace(/\\/g, '/').split('/').filter(Boolean);
          if (normalized.length === 0) continue;
          const segments = normalized.slice(1).length > 0 ? normalized.slice(1) : normalized;
          if (segments.slice(0, -1).some((seg) => skippedDirSet.has(seg) || (seg.startsWith('.') && seg !== '.github'))) {
            skipped += 1;
            continue;
          }
          const filename = segments[segments.length - 1];
          const dirSegments = segments.slice(0, -1);
          const dirPath = dirSegments.join('/');
          const lower = filename.toLowerCase();
          const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
          if (
            !filename ||
            filename.length > 200 ||
            dirPath.length > 480 ||
            (filename.startsWith('.') && filename !== '.env' && filename !== '.env.example' && filename !== '.gitignore') ||
            filename.endsWith('.lock') ||
            (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext) && lower !== 'dockerfile') ||
            file.size > MAX_FILE_BYTES
          ) {
            skipped += 1;
            continue;
          }
          if (picked.length >= MAX_FILES) {
            skipped += 1;
            continue;
          }
          picked.push({ path: dirPath, filename, file });
        }

        if (picked.length === 0) {
          notify(`没有可导入的文本源码文件（跳过 ${skipped} 个依赖/二进制/超大文件）`, 'err');
          return;
        }

        let createdTotal = 0;
        let updatedTotal = 0;
        let failedCount = 0;
        const CHUNK = 20;

        for (let i = 0; i < picked.length; i += CHUNK) {
          if (importCancelRef.current) {
            notify(`已取消导入（此前已导入 ${createdTotal + updatedTotal} 个文件）`, 'err');
            break;
          }
          const chunk = picked.slice(i, i + CHUNK);
          setImportProgress(`上传中 ${Math.min(i + CHUNK, picked.length)}/${picked.length}...`);

          const prepared: Array<{ path: string; filename: string; language: string; content: string }> = [];
          for (const item of chunk) {
            try {
              const text = await item.file.text();
              // Skip binary files containing NUL bytes (prevents backend 422 batch rejection)
              if (text.includes('\u0000')) {
                skipped += 1;
                continue;
              }
              prepared.push({
                path: item.path,
                filename: item.filename,
                language: extensionLanguage(item.filename),
                content: text,
              });
            } catch {
              skipped += 1;
            }
          }
          if (prepared.length === 0) continue;

          try {
            const res = await workspaceApi.batchImport(view, { files: prepared });
            createdTotal += res.created;
            updatedTotal += res.updated;
          } catch {
            // Fallback: isolate bad file instead of aborting the whole batch
            for (const single of prepared) {
              if (importCancelRef.current) break;
              try {
                const res = await workspaceApi.batchImport(view, { files: [single] });
                createdTotal += res.created;
                updatedTotal += res.updated;
              } catch {
                failedCount += 1;
              }
            }
          }
          await new Promise((r) => setTimeout(r, 0));
        }

        await loadFiles();
        notify(
          `导入完成：新增 ${createdTotal}、更新 ${updatedTotal}` +
            (skipped > 0 ? `，跳过 ${skipped}` : '') +
            (failedCount > 0 ? `，失败 ${failedCount}` : ''),
          failedCount > 0 && createdTotal + updatedTotal === 0 ? 'err' : 'ok',
        );
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '文件夹导入失败', 'err');
      } finally {
        importCancelRef.current = false;
        setImportProgress(null);
        setImporting(false);
      }
    },
    [view, loadFiles, notify],
  );

  // -------------------------------------------------------------------------
  // Local project mode (Cursor-style "Open Folder" with real disk access)
  // -------------------------------------------------------------------------

  const refreshRecentWorkspaces = useCallback(async () => {
    const list = await listRecentProjects();
    setRecentWorkspaces(list);
  }, []);

  useEffect(() => {
    void refreshRecentWorkspaces();
  }, [refreshRecentWorkspaces]);

  const applyCachedLayout = useCallback((layout?: {
    leftPaneWidth?: number;
    rightPaneWidth?: number;
    bottomTermHeight?: number;
    bottomTermOpen?: boolean;
    rightPaneOpen?: boolean;
    wordWrap?: boolean;
    activityTab?: 'explorer' | 'search' | 'git';
  }) => {
    if (!layout) return;
    if (typeof layout.leftPaneWidth === 'number') {
      setLeftPaneWidth(Math.max(180, Math.min(440, layout.leftPaneWidth)));
    }
    if (typeof layout.rightPaneWidth === 'number') {
      setRightPaneWidth(Math.max(300, Math.min(680, layout.rightPaneWidth)));
    }
    if (typeof layout.bottomTermHeight === 'number') {
      setBottomTermHeight(Math.max(130, Math.min(480, layout.bottomTermHeight)));
    }
    if (typeof layout.bottomTermOpen === 'boolean') setBottomTermOpen(layout.bottomTermOpen);
    if (typeof layout.rightPaneOpen === 'boolean') setRightPaneOpen(layout.rightPaneOpen);
    if (typeof layout.wordWrap === 'boolean') setWordWrap(layout.wordWrap);
    if (layout.activityTab && ['explorer', 'search', 'git'].includes(layout.activityTab)) {
      setActivityTab(layout.activityTab);
    }
  }, []);

  const scanLocalProject = useCallback(
    async (project: LocalProjectHandle, opts?: { hydrateCache?: boolean; silent?: boolean }) => {
      const wsKey = scopedKey(true, project.rootPath, project.cacheId ?? project.name);
      const shouldHydrate = opts?.hydrateCache === true;
      let cachedSnap: Awaited<ReturnType<typeof loadWorkspaceCache>> = null;

      if (shouldHydrate) {
        cacheReadyKeyRef.current = null;
        cachedSnap = await loadWorkspaceCache(wsKey);
        if (cachedSnap) {
          applyCachedLayout(cachedSnap.layout);
          cursorLinesRef.current = { ...(cachedSnap.cursorLines || {}) };
          if (cachedSnap.expandedDirs.length > 0) {
            setExpandedDirs(new Set(cachedSnap.expandedDirs));
          }
          // Instant 0ms paint from cached file tree while fresh disk scan runs
          if (cachedSnap.cachedEntries && cachedSnap.cachedEntries.length > 0) {
            setLocalEntries(cachedSnap.cachedEntries);
            setLocalProject(project);
          }
        }
      }

      if (!cachedSnap?.cachedEntries?.length && !opts?.silent) {
        setLocalScanning(true);
      }
      try {
        const { entries, skipped } = await walkDirectory(project.dirHandle);
        setLocalEntries(entries);
        setLocalProject(project);

        // Restore previously open tabs + unsaved draft buffers from workspace cache
        if (shouldHydrate && cachedSnap && cachedSnap.openTabs.length > 0) {
          const entryMap = new Map(entries.map((e) => [localKeyOf(e), e]));
          const restoredTabs: EditorTab[] = [];
          for (const key of cachedSnap.openTabs.slice(0, 20)) {
            const entry = entryMap.get(key);
            if (!entry) continue;
            const draft = cachedSnap.dirtyBuffers?.[key];
            if (typeof draft === 'string') {
              restoredTabs.push({ fileId: key, buffer: draft, dirty: true });
            } else {
              try {
                const diskText = await readFileText(project.dirHandle, entry);
                restoredTabs.push({ fileId: key, buffer: diskText, dirty: false });
              } catch {
                // skip unreadable deleted file
              }
            }
          }
          if (restoredTabs.length > 0) {
            setLocalTabs(restoredTabs);
            const targetKey =
              cachedSnap.activeTabKey && restoredTabs.some((t) => t.fileId === cachedSnap.activeTabKey)
                ? cachedSnap.activeTabKey
                : restoredTabs[0].fileId;
            setActiveLocalKey(targetKey);
            const savedLine = cachedSnap.cursorLines?.[targetKey];
            if (savedLine && savedLine > 1) {
              pendingJumpLineRef.current = savedLine;
            }
          }
        }

        cacheReadyKeyRef.current = wsKey;
        void refreshRecentWorkspaces();
        if (!opts?.silent) {
          notify(
            `已打开本地项目「${project.name}」：${entries.length} 个文件` +
              (skipped > 0 ? `（跳过 ${skipped} 个依赖/二进制文件）` : '') +
              (shouldHydrate && cachedSnap?.openTabs?.length ? ' · 已恢复上次标签与工作区缓存' : ''),
          );
        }
      } catch (err) {
        if (!opts?.silent) {
          notify(err instanceof Error ? err.message : '扫描本地项目失败', 'err');
        }
      } finally {
        setLocalScanning(false);
      }
    },
    [scopedKey, notify, applyCachedLayout, localKeyOf, refreshRecentWorkspaces],
  );

  const handleOpenLocalProject = useCallback(async () => {
    try {
      const project = await pickProjectDirectory();
      pendingCacheRef.current?.();
      await saveProjectHandle(project);
      setRecentDropdownOpen(false);
      setLocalTabs([]);
      setActiveLocalKey(null);
      await scanLocalProject(project, { hydrateCache: true });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return; // user cancelled
      notify(err instanceof Error ? err.message : '打开本地项目失败', 'err');
    }
  }, [scanLocalProject, notify]);

  const handleOpenRecentWorkspace = useCallback(
    async (entry: RecentWorkspaceEntry) => {
      if (!entry.exists) {
        notify(`目录已不存在：${entry.rootPath || entry.name}`, 'err');
        return;
      }
      setRecentDropdownOpen(false);
      try {
        const project = await openRecentProject(entry);
        pendingCacheRef.current?.();
        setRestoreCandidate(null);
        setLocalTabs([]);
        setActiveLocalKey(null);
        await scanLocalProject(project, { hydrateCache: true });
      } catch (err) {
        notify(err instanceof Error ? err.message : '打开历史工作区失败', 'err');
      }
    },
    [scanLocalProject, notify],
  );

  const handleRestoreLocalProject = useCallback(
    async (project: LocalProjectHandle) => {
      const granted = await requestProjectPermission(project);
      if (!granted) {
        notify('未获得目录访问授权，请重新点击「恢复」并允许', 'err');
        return;
      }
      pendingCacheRef.current?.();
      setRestoreCandidate(null);
      setLocalTabs([]);
      setActiveLocalKey(null);
      await scanLocalProject(project, { hydrateCache: true });
    },
    [scanLocalProject, notify],
  );

  const exitLocalMode = useCallback(() => {
    pendingCacheRef.current?.();
    cacheReadyKeyRef.current = null;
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
    setRecentDropdownOpen(false);
  }, []);

  // Auto-restore the last opened local project with its cached tabs/drafts/layout
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!isFsApiSupported()) return;
      const saved = await loadSavedProjectHandle();
      if (cancelled || !saved) return;
      if (await hasProjectPermission(saved)) {
        setRestoreCandidate(null);
        await scanLocalProject(saved, { hydrateCache: true });
      } else {
        setRestoreCandidate(saved);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Restore cloud workspace cache (tabs, unsaved drafts, expanded dirs, layout) once cloud files arrive
  useEffect(() => {
    if (isLocalMode || filesLoading || !files.length) return;
    const wsKey = scopedKey(false);
    if (cacheReadyKeyRef.current === wsKey) return;
    let cancelled = false;
    void (async () => {
      const snap = await loadWorkspaceCache(wsKey);
      if (cancelled) return;
      if (snap) {
        applyCachedLayout(snap.layout);
        cursorLinesRef.current = { ...(snap.cursorLines || {}) };
        if (snap.expandedDirs.length > 0) {
          setExpandedDirs((prev) => new Set([...prev, ...snap.expandedDirs]));
        }
        if (files.length > 0 && snap.openTabs.length > 0) {
          const fileMap = new Map(files.map((f) => [f.id, f]));
          const restored: EditorTab[] = [];
          for (const id of snap.openTabs.slice(0, 20)) {
            const f = fileMap.get(id);
            if (!f) continue;
            const draft = snap.dirtyBuffers?.[id];
            if (typeof draft === 'string' && draft !== f.content) {
              restored.push({ fileId: id, buffer: draft, dirty: true });
            } else {
              restored.push({ fileId: id, buffer: f.content, dirty: false });
            }
          }
          if (restored.length > 0) {
            setTabs(restored);
            const active =
              snap.activeTabKey && restored.some((t) => t.fileId === snap.activeTabKey)
                ? snap.activeTabKey
                : restored[0].fileId;
            setActiveFileId(active);
          }
        }
      }
      cacheReadyKeyRef.current = wsKey;
    })();
    return () => {
      cancelled = true;
    };
  }, [isLocalMode, filesLoading, files, applyCachedLayout, scopedKey]);

  useEffect(() => {
    const flush = () => pendingCacheRef.current?.();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  // Debounced auto-save of per-workspace cache (tabs, active tab, unsaved drafts, tree, layout)
  useEffect(() => {
    const wsKey = currentWorkspaceKey;
    if (cacheReadyKeyRef.current !== wsKey) return;
    const persist = () => {
      const activeTabsList = isLocalMode ? localTabs : tabs;
      const dirtyBuffers: Record<string, string> = {};
      for (const t of activeTabsList) {
        if (t.dirty) dirtyBuffers[t.fileId] = t.buffer;
      }
      void saveWorkspaceCache(wsKey, {
        version: 1,
        updatedAt: new Date().toISOString(),
        openTabs: activeTabsList.map((t) => t.fileId),
        activeTabKey: isLocalMode ? activeLocalKey : activeFileId,
        dirtyBuffers,
        expandedDirs: Array.from(expandedDirs),
        cursorLines: cursorLinesRef.current,
        cachedEntries: isLocalMode ? localEntries : undefined,
        layout: {
          leftPaneWidth,
          rightPaneWidth,
          bottomTermHeight,
          bottomTermOpen,
          rightPaneOpen,
          wordWrap,
          activityTab,
        },
      });
    };
    const timer = window.setTimeout(persist, 500);
    pendingCacheRef.current = persist;
    return () => window.clearTimeout(timer);
  }, [
    currentWorkspaceKey,
    isLocalMode,
    localProject,
    localTabs,
    tabs,
    activeLocalKey,
    activeFileId,
    expandedDirs,
    localEntries,
    leftPaneWidth,
    rightPaneWidth,
    bottomTermHeight,
    bottomTermOpen,
    rightPaneOpen,
    wordWrap,
    activityTab,
  ]);

  // Auto-refresh local project silently on window focus (VS Code external change sync)
  useEffect(() => {
    if (!isLocalMode || !localProject) return;
    let lastRefresh = Date.now();
    const onFocus = () => {
      if (Date.now() - lastRefresh < 4000) return;
      lastRefresh = Date.now();
      void scanLocalProject(localProject, { silent: true });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isLocalMode, localProject, scanLocalProject]);

  const openLocalFile = useCallback(
    async (entry: LocalFileEntry, forceReload = false) => {
      const key = localKeyOf(entry);
      setActiveLocalKey(key);
      // Preserve unsaved dirty edits or already-open tabs instantaneously (no flicker / data loss)
      const existingTab = localTabs.find((t) => t.fileId === key);
      if (existingTab && !forceReload) {
        setSelection(null);
        return;
      }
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
    [localProject, localKeyOf, localTabs, notify],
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
        updateLocalTab(activeFile.id, (t) => ({ ...t, dirty: t.buffer !== buffer }));
        notify(`已写入本地磁盘：${activeFile.filename}`);
      } else {
        const updated = await workspaceApi.save(view, activeFile.id, { content: buffer });
        setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
        // Edits typed while the save was in flight belong to the next revision.
        updateTab(updated.id, (t) => t.buffer === buffer
          ? { ...t, buffer: updated.content, dirty: false }
          : { ...t, dirty: t.buffer !== updated.content });
        notify(
          !isTddFile(updated)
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

  const dirtyCount = useMemo(
    () => (isLocalMode ? localTabs : tabs).filter((t) => t.dirty).length,
    [isLocalMode, localTabs, tabs],
  );

  const handleSaveAll = useCallback(async () => {
    const activeList = isLocalMode ? localTabs : tabs;
    const dirtyTabs = activeList.filter((t) => t.dirty);
    if (dirtyTabs.length === 0 || saving) return;
    setSaving(true);
    let okCount = 0;
    try {
      if (isLocalMode && localProject) {
        for (const t of dirtyTabs) {
          const entry = localEntries.find((e) => localKeyOf(e) === t.fileId);
          if (!entry) continue;
          await writeFileText(localProject.dirHandle, entry, t.buffer);
          updateLocalTab(t.fileId, (tab) => ({ ...tab, dirty: tab.buffer !== t.buffer }));
          okCount += 1;
        }
      } else {
        for (const t of dirtyTabs) {
          const updated = await workspaceApi.save(view, t.fileId, { content: t.buffer });
          setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
          updateTab(updated.id, (tab) => tab.buffer === t.buffer
            ? { ...tab, buffer: updated.content, dirty: false }
            : { ...tab, dirty: tab.buffer !== updated.content });
          okCount += 1;
        }
      }
      notify(`已保存全部 ${okCount} 个修改的文件`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '批量保存失败', 'err');
    } finally {
      setSaving(false);
    }
  }, [isLocalMode, localTabs, tabs, saving, localProject, localEntries, localKeyOf, updateLocalTab, view, updateTab, notify]);

  const closeOtherTabs = useCallback(
    (keepId: string) => {
      if (isLocalMode) {
        setLocalTabs((prev) => prev.filter((t) => t.fileId === keepId));
        setActiveLocalKey(keepId);
      } else {
        setTabs((prev) => prev.filter((t) => t.fileId === keepId));
        setActiveFileId(keepId);
      }
    },
    [isLocalMode],
  );

  const closeTabsToRight = useCallback(
    (pivotId: string) => {
      if (isLocalMode) {
        setLocalTabs((prev) => {
          const idx = prev.findIndex((t) => t.fileId === pivotId);
          return idx === -1 ? prev : prev.slice(0, idx + 1);
        });
      } else {
        setTabs((prev) => {
          const idx = prev.findIndex((t) => t.fileId === pivotId);
          return idx === -1 ? prev : prev.slice(0, idx + 1);
        });
      }
    },
    [isLocalMode],
  );

  const closeAllTabs = useCallback(() => {
    if (isLocalMode) {
      setLocalTabs([]);
      setActiveLocalKey(null);
    } else {
      setTabs([]);
      setActiveFileId(null);
    }
  }, [isLocalMode]);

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
      editor.onDidDispose(() => {
        inlineProvider.dispose();
        if (editorRef.current === editor) {
          editorRef.current = null;
          inlineAbortRef.current?.abort();
        }
      });
    },
    [],
  );

  const reloadWorkspaceAgents = useCallback(async () => {
    try {
      const res = await agentsApi.list(view, false);
      setWorkspaceAgents(res.items);
    } catch {
      // non-fatal
    }
  }, [view]);

  // Load the effective BYOK model badge, configured provider list, and selectable agents.
  useEffect(() => {
    void Promise.all([
      llmProvidersApi.active(view).catch(() => null),
      llmProvidersApi.list(view).catch(() => null),
      agentsApi.list(view, false).catch(() => null),
    ]).then(([activeRes, listRes, agentRes]) => {
      if (activeRes?.model) setActiveModel(activeRes.model);
      if (listRes?.items) {
        setLlmProviders(listRes.items);
        const activeItem = listRes.items.find((p) => p.is_active);
        if (activeItem) {
          setSelectedProviderId(activeItem.id);
          setActiveModel(activeItem.model);
        }
      }
      if (agentRes?.items) {
        setWorkspaceAgents(agentRes.items);
      }
    });
  }, [view]);

  const handleDeleteWorkspaceAgent = useCallback(
    async (agent: AgentItem) => {
      if (!agent.profile_id) return;
      if (!window.confirm(`确认删除自定义智能体「${agent.name}」？`)) return;
      try {
        await agentsApi.remove(view, agent.profile_id);
        if (selectedAgentKey === agent.key) setSelectedAgentKey('');
        await reloadWorkspaceAgents();
        notify(`已删除智能体「${agent.name}」`);
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '删除智能体失败', 'err');
      }
    },
    [view, selectedAgentKey, reloadWorkspaceAgents, notify],
  );

  const handleSelectProvider = useCallback(
    async (provider: LLMProvider) => {
      setSelectedProviderId(provider.id);
      setActiveModel(provider.model);
      setSwitchingProvider(true);
      try {
        await llmProvidersApi.activate(view, provider.id);
        setLlmProviders((prev) =>
          prev.map((item) => ({ ...item, is_active: item.id === provider.id })),
        );
        notify(`已切换模型：${provider.name} (${provider.model})`);
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '切换模型失败', 'err');
      } finally {
        setSwitchingProvider(false);
      }
    },
    [view, notify],
  );

  // Clear Monaco inline AI diff highlights cleanly
  const clearAiHighlight = useCallback(() => {
    setAiHighlightPreview(null);
    if (editorRef.current && aiDecorationsRef.current.length > 0) {
      aiDecorationsRef.current = editorRef.current.deltaDecorations(aiDecorationsRef.current, []);
    }
  }, []);

  // Auto-clear highlight when switching active file
  useEffect(() => {
    clearAiHighlight();
  }, [activeFileId, activeLocalKey, clearAiHighlight]);

  const triggerMonacoCodeHighlight = useCallback(
    (
      proposedCode: string,
      label: string,
      mode: 'replace' | 'full',
      overrideOriginal?: string,
      overrideRelPath?: string,
      messageId?: string,
    ) => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      const cur = activeFileRef.current;
      const relPath =
        overrideRelPath ||
        (cur ? (cur.path ? `${cur.path}/${cur.filename}` : cur.filename) : 'current.txt');
      const useSelectionRange = mode === 'replace' && selection && selection.text.trim().length > 0;
      const startLine = useSelectionRange ? selection.startLine : 1;
      const originalCode =
        overrideOriginal ?? (useSelectionRange ? selection.text : model?.getValue() ?? buffer);
      const summary = computeCodeChangeSummary(originalCode, proposedCode, startLine);
      const maxLine = model ? model.getLineCount() : Math.max(1, originalCode.split(/\r?\n/).length);

      const decorations: monaco.editor.IModelDeltaDecoration[] = [];
      const removedSet = new Set(summary.removedEditorLines);
      const modifiedSet = new Set(summary.modifiedEditorLines);

      for (const ln of removedSet) {
        const clamped = Math.max(1, Math.min(maxLine, ln));
        decorations.push({
          range: new monaco.Range(clamped, 1, clamped, 1),
          options: {
            isWholeLine: true,
            className: 'argus-monaco-diff-removed',
            linesDecorationsClassName: 'argus-monaco-gutter-removed',
            overviewRuler: {
              color: '#f43f5e',
              position: monaco.editor.OverviewRulerLane.Right,
            },
          },
        });
      }
      for (const ln of modifiedSet) {
        if (removedSet.has(ln)) continue;
        const clamped = Math.max(1, Math.min(maxLine, ln));
        decorations.push({
          range: new monaco.Range(clamped, 1, clamped, 1),
          options: {
            isWholeLine: true,
            className: 'argus-monaco-diff-modified',
            linesDecorationsClassName: 'argus-monaco-gutter-modified',
            overviewRuler: {
              color: '#6366f1',
              position: monaco.editor.OverviewRulerLane.Right,
            },
          },
        });
      }

      if (decorations.length === 0 && model) {
        const end = useSelectionRange ? Math.min(maxLine, selection.endLine) : Math.min(maxLine, 12);
        decorations.push({
          range: new monaco.Range(startLine, 1, Math.max(startLine, end), 1),
          options: {
            isWholeLine: true,
            className: 'argus-monaco-diff-added',
            linesDecorationsClassName: 'argus-monaco-gutter-added',
            overviewRuler: {
              color: '#10b981',
              position: monaco.editor.OverviewRulerLane.Right,
            },
          },
        });
      }

      if (editor) {
        aiDecorationsRef.current = editor.deltaDecorations(aiDecorationsRef.current, decorations);
        const firstLine =
          summary.removedEditorLines[0] ?? summary.modifiedEditorLines[0] ?? startLine;
        editor.revealLineInCenter(Math.max(1, Math.min(maxLine, firstLine)));
      }

      const endLine = useSelectionRange
        ? selection.endLine
        : Math.max(startLine, ...(summary.removedEditorLines.length ? summary.removedEditorLines : [maxLine]));

      setAiHighlightPreview({
        label,
        relPath,
        originalCode,
        proposedCode,
        mode,
        startLine,
        endLine,
        addedCount: summary.addedCount,
        removedCount: summary.removedCount,
        messageId,
      });
    },
    [selection, buffer],
  );

  // -------------------------------------------------------------------------
  // Git Visual Conflict Resolver (VS Code / Cursor style)
  // -------------------------------------------------------------------------
  const activeConflicts = useMemo(() => parseGitConflicts(buffer), [buffer]);

  useEffect(() => {
    const fileId = activeFile?.id ?? null;
    if (!fileId) {
      hadConflictsFileRef.current = null;
      setConflictClearedFileId(null);
      return;
    }
    if (activeConflicts.length > 0) {
      hadConflictsFileRef.current = fileId;
      setConflictClearedFileId(null);
    } else if (hadConflictsFileRef.current === fileId) {
      setConflictClearedFileId(fileId);
    }
  }, [activeFile?.id, activeConflicts.length]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (activeConflicts.length === 0) {
      if (conflictDecorationsRef.current.length > 0) {
        conflictDecorationsRef.current = editor.deltaDecorations(conflictDecorationsRef.current, []);
      }
      return;
    }
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    for (const block of activeConflicts) {
      decorations.push({
        range: new monaco.Range(block.startLine, 1, block.startLine, 1),
        options: {
          isWholeLine: true,
          className: 'argus-conflict-current-header',
          linesDecorationsClassName: 'argus-conflict-gutter-current',
          overviewRuler: { color: '#10b981', position: monaco.editor.OverviewRulerLane.Right },
        },
      });
      const currentBodyEnd = (block.baseLine ?? block.sepLine) - 1;
      if (currentBodyEnd >= block.startLine + 1) {
        decorations.push({
          range: new monaco.Range(block.startLine + 1, 1, currentBodyEnd, 1),
          options: {
            isWholeLine: true,
            className: 'argus-conflict-current-bg',
            linesDecorationsClassName: 'argus-conflict-gutter-current',
          },
        });
      }
      decorations.push({
        range: new monaco.Range(block.sepLine, 1, block.sepLine, 1),
        options: {
          isWholeLine: true,
          className: 'argus-conflict-sep',
          linesDecorationsClassName: 'argus-conflict-gutter-sep',
          overviewRuler: { color: '#f59e0b', position: monaco.editor.OverviewRulerLane.Center },
        },
      });
      if (block.endLine - 1 >= block.sepLine + 1) {
        decorations.push({
          range: new monaco.Range(block.sepLine + 1, 1, block.endLine - 1, 1),
          options: {
            isWholeLine: true,
            className: 'argus-conflict-incoming-bg',
            linesDecorationsClassName: 'argus-conflict-gutter-incoming',
          },
        });
      }
      decorations.push({
        range: new monaco.Range(block.endLine, 1, block.endLine, 1),
        options: {
          isWholeLine: true,
          className: 'argus-conflict-incoming-header',
          linesDecorationsClassName: 'argus-conflict-gutter-incoming',
          overviewRuler: { color: '#0ea5e9', position: monaco.editor.OverviewRulerLane.Right },
        },
      });
    }
    conflictDecorationsRef.current = editor.deltaDecorations(conflictDecorationsRef.current, decorations);
  }, [activeConflicts, activeFile?.id]);

  const applyResolvedBuffer = useCallback(
    (next: string) => {
      if (!activeFile) return;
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
    },
    [activeFile, isLocalMode, updateLocalTab, updateTab],
  );

  const handleJumpToConflict = useCallback((block: GitConflictBlock) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.revealLineInCenter(block.startLine);
    editor.setPosition({ lineNumber: block.startLine, column: 1 });
    editor.focus();
  }, []);

  const handleResolveConflictOne = useCallback(
    (index: number, choice: ConflictResolutionChoice) => {
      const next = resolveConflictBlock(buffer, index, choice);
      applyResolvedBuffer(next);
      const label =
        choice === 'current' ? '当前分支' : choice === 'incoming' ? '传入分支' : '两边代码';
      notify(`已采用${label}解决第 ${index + 1} 处冲突（记得保存或一键标记已解决）`);
    },
    [buffer, applyResolvedBuffer, notify],
  );

  const handleResolveConflictAll = useCallback(
    (choice: 'current' | 'incoming' | 'both') => {
      const count = activeConflicts.length;
      const next = resolveAllConflicts(buffer, choice);
      applyResolvedBuffer(next);
      const label = choice === 'current' ? '当前分支' : choice === 'incoming' ? '传入分支' : '两边代码';
      notify(`已批量采用${label}解决全部 ${count} 处冲突`);
    },
    [activeConflicts.length, buffer, applyResolvedBuffer, notify],
  );

  const handleAskAiMergeConflict = useCallback(
    (block: GitConflictBlock) => {
      if (!activeFile) return;
      const relPath = activeFile.path ? `${activeFile.path}/${activeFile.filename}` : activeFile.filename;
      const prompt = buildAiConflictMergePrompt(relPath, buffer, block);
      setRightTab('assistant');
      revealChat();
      setChatDraft(prompt);
      notify(`已将第 ${block.index + 1} 处冲突填入右侧 AI 对话框，点击发送即可生成智能合并代码`);
    },
    [activeFile, buffer, revealChat, notify],
  );

  const handleSaveAndMarkConflictResolved = useCallback(async () => {
    if (!activeFile || !isLocalMode || !localProject || !localActiveEntry || stagingConflict) return;
    setStagingConflict(true);
    try {
      await writeFileText(localProject.dirHandle, localActiveEntry, buffer);
      updateLocalTab(activeFile.id, (t) => ({ ...t, dirty: t.buffer !== buffer }));
      const gitCwd = localProject.rootPath || loadSavedProjectPath(localProject.name);
      const relPath = localActiveEntry.path
        ? `${localActiveEntry.path}/${localActiveEntry.filename}`
        : localActiveEntry.filename;
      if (gitCwd) {
        const res = await runGit('stage_file', gitCwd, { filePath: relPath });
        if (!res.ok) {
          notify(res.stderr || '已保存文件，但 git add 标记失败', 'err');
          return;
        }
      }
      hadConflictsFileRef.current = null;
      setConflictClearedFileId(null);
      setGitRefreshTick((n) => n + 1);
      notify(`已保存并标记 ${relPath} 冲突已解决（git add 完成）`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '标记已解决失败', 'err');
    } finally {
      setStagingConflict(false);
    }
  }, [activeFile, isLocalMode, localProject, localActiveEntry, stagingConflict, buffer, updateLocalTab, notify]);

  const handleOpenFileFromGit = useCallback(
    (relPath: string) => {
      setGitDiffView(null);
      if (!isLocalMode) return;
      const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const parts = norm.split('/');
      const filename = parts.pop() || norm;
      const dirPath = parts.join('/');
      const found = localEntries.find(
        (e) => (e.path ? `${e.path}/${e.filename}` : e.filename) === norm,
      );
      void openLocalFile(
        found || { path: dirPath, filename, language: extensionLanguage(filename), size: 0 },
        true,
      );
    },
    [isLocalMode, localEntries, openLocalFile],
  );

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
          provider_id: selectedProviderId,
        });
        setAssistResult(res);
        // Automatically highlight proposed code changes right inside Monaco for code-modifying actions
        if (res.code_blocks.length > 0 && action !== 'explain') {
          const actionLabel =
            action === 'optimize'
              ? 'AI 优化预览'
              : action === 'fix'
                ? 'AI 修复预览'
                : action === 'comment'
                  ? 'AI 注释预览'
                  : 'AI 指令改动预览';
          triggerMonacoCodeHighlight(
            res.code_blocks[0],
            actionLabel,
            hasSelection ? 'replace' : 'full',
            code,
          );
        }
      } catch (err) {
        setAssistError(err instanceof ApiError ? err.message : 'AI 助手调用失败');
      } finally {
        setAssistLoading(null);
      }
    },
    [activeFile, selection, buffer, view, customInstruction, selectedProviderId, triggerMonacoCodeHighlight],
  );

  const applyCodeBlock = useCallback((code: string, mode: 'replace' | 'insert') => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const currentActive = activeFileRef.current;
    if (currentActive) {
      const relTarget = currentActive.path
        ? `${currentActive.path}/${currentActive.filename}`
        : currentActive.filename;
      recordCheckpoint('inline-edit', `AI 编辑 ${relTarget}`, [
        {
          relPath: relTarget,
          fileId: isLocalMode ? undefined : currentActive.id,
          previousContent: model.getValue(),
          existed: true,
        },
      ]);
    }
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
  }, [isLocalMode, activeLocalKey, updateLocalTab, activeFileId, updateTab, recordCheckpoint]);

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
        provider_id: selectedProviderId,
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
      const tokens = Array.from(
        new Set([...text.matchAll(/@([A-Za-z0-9_.\-/\\]+)/g)].map((m) => m[1])),
      ).slice(0, 8);
      if (tokens.length === 0) return [];
      if (isLocalMode && localProject) {
        const loaded = await Promise.all(
          tokens.map(async (token) => {
            const entry = localEntries.find(
              (e) =>
                localKeyOf(e) === token ||
                e.filename === token ||
                localKeyOf(e).endsWith('/' + token),
            );
            if (!entry) return null;
            try {
              return { name: localKeyOf(entry), content: await readFileText(localProject.dirHandle, entry) };
            } catch {
              return null;
            }
          }),
        );
        return loaded.filter((item): item is { name: string; content: string } => item !== null);
      }
      const refs: { name: string; content: string }[] = [];
      for (const token of tokens) {
        const file = files.find(
          (f) =>
            (f.path ? `${f.path}/${f.filename}` : f.filename) === token ||
            f.filename === token ||
            (f.path ? `${f.path}/${f.filename}` : f.filename).endsWith('/' + token),
        );
        if (file) refs.push({ name: file.path ? `${file.path}/${file.filename}` : file.filename, content: file.content });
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
      let cwd = localProject?.rootPath || loadSavedProjectPath(localProject?.name ?? '');
      if (!cwd && localProject?.name) {
        const standalone = getStandaloneBridge();
        if (standalone) {
          cwd = (await standalone.getApprovedPath(localProject.name).catch(() => null)) || '';
        }
      }
      if (!cwd) {
        return { ok: false, output: '未找到本地项目绝对路径，请先在内嵌终端确认一次目录路径。' };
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
          output: `执行失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
    [isLocalMode, localProject, view, sshHostId],
  );

  // Agent loop: execute the model's tool call under the active Sandbox approval
  // policy (manual / auto / full), feed the result back through the API, and
  // continue until the model stops requesting tools.
  const runAgentLoop = useCallback(
    async (sessionId: string, assistantMsg: ChatMessage, step: number): Promise<void> => {
      const toolCall: ChatToolCall | null | undefined = assistantMsg.tool_call;
      if (!toolCall || step > MAX_AGENT_STEPS) return;

      // 1. File write tool: manual & auto require explicit confirmation;
      //    full-access records a Time-Machine checkpoint and auto-applies.
      if (toolCall.tool === AGENT_TOOL_WRITE) {
        const path = normalizeToolPath(String(toolCall.args.path ?? ''));
        const content = String(toolCall.args.content ?? '');
        const existing = await readFileByPath(path);
        const oldContent = existing.ok ? existing.output : '';

        if (approvalMode !== 'full') {
          setPendingChanges((prev) => ({
            ...prev,
            [assistantMsg.id]: {
              path,
              content,
              oldContent,
              status: 'pending',
            },
          }));
          return;
        }

        setAgentBusy(true);
        try {
          const cloudTarget = !isLocalMode ? findCloudFile(path) : null;
          const existed = isLocalMode
            ? Boolean(findLocalEntry(path))
            : Boolean(cloudTarget);
          recordCheckpoint('agent', `完全访问自动写入 ${path}`, [
            {
              relPath: path,
              fileId: cloudTarget?.id,
              previousContent: existed ? oldContent : null,
              existed,
            },
          ]);
          const exec = await writeFileByPath(path, content);
          const output = truncateForModel(exec.output);
          setPendingChanges((prev) => ({
            ...prev,
            [assistantMsg.id]: {
              path,
              content,
              oldContent,
              status: exec.ok ? 'applied' : 'rejected',
            },
          }));
          if (exec.ok) {
            notify(`完全访问：已自动写入 ${path}（已创建时光机快照）`);
          }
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
          notify(err instanceof ApiError ? err.message : '自动写入文件失败', 'err');
        } finally {
          setAgentBusy(false);
        }
        return;
      }

      // 2. Shell command tool:
      //    - Hard guardrail blocks catastrophic commands in all modes.
      //    - manual: always requires user confirmation.
      //    - auto: safe read-only / test commands run automatically; mutating commands ask user.
      //    - full: runs directly without prompting.
      if (toolCall.tool === AGENT_TOOL_COMMAND) {
        const command = String(toolCall.args.command ?? '').trim();
        if (isDestructiveCommand(command)) {
          setAgentBusy(true);
          try {
            const blockedOutput = `沙盒安全硬拦截：禁止执行高危系统命令「${command}」。`;
            setPendingCommands((prev) => ({
              ...prev,
              [assistantMsg.id]: { command, status: 'rejected' },
            }));
            const res = await chatApi.sendToolResult(view, sessionId, {
              assistant_message_id: assistantMsg.id,
              tool: toolCall.tool,
              ok: false,
              output: blockedOutput,
              tools: agentTools,
            });
            setChatMessages((prev) => [
              ...prev,
              makeToolMessage(assistantMsg.id, sessionId, false, blockedOutput),
              res.assistant_message,
            ]);
          } finally {
            setAgentBusy(false);
          }
          return;
        }

        const autoAllowCommand =
          approvalMode === 'full' || (approvalMode === 'auto' && isSafeAutoCommand(command));
        if (!autoAllowCommand) {
          setPendingCommands((prev) => ({
            ...prev,
            [assistantMsg.id]: { command, status: 'pending' },
          }));
          return;
        }
      }

      // 3. Safe read_file or approved run_command
      setAgentBusy(true);
      try {
        const exec =
          toolCall.tool === AGENT_TOOL_COMMAND
            ? await runCommandTool(String(toolCall.args.command ?? ''))
            : await readFileByPath(String(toolCall.args.path ?? ''));
        if (toolCall.tool === AGENT_TOOL_COMMAND) {
          setPendingCommands((prev) => ({
            ...prev,
            [assistantMsg.id]: {
              command: String(toolCall.args.command ?? ''),
              status: 'approved',
            },
          }));
        }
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
    [
      view,
      agentTools,
      approvalMode,
      isLocalMode,
      findCloudFile,
      findLocalEntry,
      recordCheckpoint,
      writeFileByPath,
      readFileByPath,
      runCommandTool,
      notify,
    ],
  );

  const handleCommandDecision = useCallback(
    async (messageId: string, approve: boolean) => {
      const message = chatMessages.find((m) => m.id === messageId);
      const toolCall = message?.tool_call;
      const sessionId = chatSession?.id;
      if (!message || !toolCall || !sessionId || agentBusy) return;
      const command = String(toolCall.args.command ?? '');
      setRunningCommandId(messageId);
      setAgentBusy(true);
      try {
        const exec = approve
          ? await runCommandTool(command)
          : { ok: false, output: `用户拒绝执行命令：${command}` };
        setPendingCommands((prev) => ({
          ...prev,
          [messageId]: { command, status: approve ? 'approved' : 'rejected' },
        }));
        const output = truncateForModel(exec.output);
        const res = await chatApi.sendToolResult(view, sessionId, {
          assistant_message_id: messageId,
          tool: toolCall.tool,
          ok: exec.ok,
          output,
          tools: agentTools,
        });
        setChatMessages((prev) => [
          ...prev,
          makeToolMessage(messageId, sessionId, exec.ok, output),
          res.assistant_message,
        ]);
        if (res.tool_call) {
          await runAgentLoop(sessionId, res.assistant_message, 1);
        }
      } catch (err) {
        notify(err instanceof ApiError ? err.message : '命令审批结果回传失败', 'err');
      } finally {
        setRunningCommandId(null);
        setAgentBusy(false);
      }
    },
    [chatMessages, chatSession, agentBusy, runCommandTool, view, agentTools, runAgentLoop, notify],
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
      if (accept) {
        setApplyingChange(messageId);
        const existingSnap = pendingChanges[messageId];
        const cloudTarget = !isLocalMode ? findCloudFile(path) : null;
        const existed = isLocalMode
          ? Boolean(findLocalEntry(path))
          : Boolean(cloudTarget);
        recordCheckpoint('agent', `Agent 写入 ${path}`, [
          {
            relPath: path,
            fileId: cloudTarget?.id,
            previousContent: existed ? (existingSnap?.oldContent ?? '') : null,
            existed,
          },
        ]);
      }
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
        void agentTracesApi
          .create(view, {
            session_id: sessionId,
            source: 'agent',
            title: `Agent ${accept ? '写入' : '拒绝'} ${path}`,
            prompt_preview: message.content || `write_file(${path})`,
            model_used: message.model_used || '',
            is_fallback: Boolean(message.is_fallback),
            total_tokens: Number(message.total_tokens || 0),
            latency_ms: Number(message.latency_ms || 0),
            decision: exec.ok && accept ? 'accepted' : 'rejected',
            steps: [
              {
                step: 1,
                kind: 'tool',
                tool: toolCall.tool,
                target: path,
                ok: exec.ok && accept,
                summary: output.slice(0, 600),
                diff_preview: `${(pendingChanges[messageId]?.oldContent ?? '').length} → ${content.length} chars`,
              },
            ],
          })
          .catch(() => {});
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
    [
      chatMessages,
      chatSession,
      agentBusy,
      view,
      agentTools,
      writeFileByPath,
      runAgentLoop,
      notify,
      pendingChanges,
      isLocalMode,
      findCloudFile,
      findLocalEntry,
      recordCheckpoint,
    ],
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
    const rawText = chatDraft.trim();
    const attachmentsToSend = chatAttachments;
    if ((!rawText && attachmentsToSend.length === 0) || chatSending) return;
    const effectivePrompt = rawText || `请分析我上传的 ${attachmentsToSend.length} 个附件并给出建议`;
    const optimisticId = `optimistic-${Date.now()}`;
    const optimisticUserMsg: ChatMessage = {
      id: optimisticId,
      session_id: chatSession?.id ?? 'pending',
      role: 'user',
      content: effectivePrompt,
      attachments: attachmentsToSend.map((a) => ({
        filename: a.filename,
        mime_type: a.mime_type,
        size: a.size,
      })),
      created_at: new Date().toISOString(),
    };

    setChatDraft('');
    setChatAttachments([]);
    setChatMessages((prev) => [...prev, optimisticUserMsg]);
    setChatSending(true);
    setChatPhaseIndex(0);
    setChatPhaseDetail(
      attachmentsToSend.length > 0
        ? `正在解析 ${attachmentsToSend.length} 个附件与 @引用文件…`
        : '正在读取当前文件与 @引用上下文…',
    );
    try {
      const refsPromise = collectReferencedFiles(effectivePrompt);
      let sessionId = chatSession?.id ?? null;
      const [refs, createdSession] = await Promise.all([
        refsPromise,
        sessionId
          ? Promise.resolve(null)
          : chatApi.createSession(view, {
              context_type: 'general',
              title: activeFile ? `AI 工作区：${activeFile.filename}` : 'AI 工作区对话',
            }),
      ]);
      if (createdSession) {
        setChatSession(createdSession);
        sessionId = createdSession.id;
      }

      setChatPhaseIndex(1);
      setChatPhaseDetail(
        refs.length > 0
          ? `已装载 ${refs.length} 个引用文件，正在构建项目语义上下文…`
          : '正在注入当前代码与工作区结构上下文…',
      );

      const fileId = !isLocalMode && activeFile ? activeFile.id : undefined;
      if (!isLocalMode) {
        for (const file of files) {
          if (refs.length >= 8) break;
          const rel = file.path ? `${file.path}/${file.filename}` : file.filename;
          if (contextFileIds.has(file.id) && !refs.some((r) => r.name === rel)) {
            refs.push({ name: rel, content: file.content });
          }
        }
      }
      const text =
        isLocalMode || attachProjectContext || refs.length > 0
          ? buildProjectContext(effectivePrompt, refs)
          : effectivePrompt;

      const activeAgentObj = selectedAgentKey
        ? workspaceAgents.find((a) => a.key === selectedAgentKey) ?? null
        : null;
      setChatPhaseIndex(2);
      setChatPhaseDetail(
        `正在调用 ${activeModel || 'AI 引擎'} 深度推理${
          activeAgentObj
            ? `（${activeAgentObj.name} · ${APPROVAL_MODE_MAP[approvalMode].label}）`
            : agentMode
              ? `（Agent · ${APPROVAL_MODE_MAP[approvalMode].label}）`
              : ''
        }…`,
      );

      const res = await chatApi.sendMessage(
        view,
        sessionId!,
        text,
        fileId,
        agentMode,
        agentTools,
        selectedAgentKey || undefined,
        attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
        false,
        selectedProviderId,
      );

      setChatPhaseIndex(3);
      setChatPhaseDetail('正在渲染回答与代码变更 Diff…');
      setChatMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticId),
        { ...res.user_message, content: effectivePrompt },
        res.assistant_message,
      ]);
      if (agentMode && res.tool_call) {
        await runAgentLoop(sessionId!, res.assistant_message, 1);
      }
    } catch (err) {
      setChatMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      setChatDraft(rawText);
      setChatAttachments(attachmentsToSend);
      notify(err instanceof ApiError ? err.message : '发送消息失败', 'err');
    } finally {
      setChatSending(false);
      setChatPhaseDetail(null);
    }
  }, [
    activeFile,
    activeModel,
    chatDraft,
    chatAttachments,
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
    selectedAgentKey,
    workspaceAgents,
    approvalMode,
    selectedProviderId,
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

  const generalFiles = filteredFiles.filter((f) => !isTddFile(f));
  const tddFiles = filteredFiles.filter(isTddFile);
  const selectedCode = selection && selection.text.trim().length > 0 ? selection.text : null;

  const toggleDir = useCallback((dir: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  }, []);

  const toggleTreeDir = useCallback((dir: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  }, []);

  // Auto-expand folders cleanly on load/import:
  // - Local mode: expand up to 6 top-level dirs (fast & clean for large repos)
  // - Cloud mode: expand all dir prefixes (up to 30) so imported/cloud files are immediately visible
  useEffect(() => {
    const dirsToOpen = new Set<string>();
    if (isLocalMode) {
      if (localEntries.length === 0) return;
      for (const e of localEntries) {
        if (e.path) {
          const first = e.path.split('/')[0];
          if (first) dirsToOpen.add(first);
        }
      }
      if (dirsToOpen.size > 0) {
        setExpandedDirs((prev) => (prev.size > 0 ? prev : new Set([...dirsToOpen].slice(0, 6))));
      }
      return;
    }
    if (generalFiles.length === 0) return;
    for (const f of generalFiles) {
      if (!f.path) continue;
      const parts = f.path.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        dirsToOpen.add(acc);
      }
    }
    if (dirsToOpen.size > 0) {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        let added = 0;
        for (const d of dirsToOpen) {
          if (!next.has(d) && added < 30) {
            next.add(d);
            added += 1;
          }
        }
        return added > 0 ? next : prev;
      });
    }
  }, [isLocalMode, localEntries, generalFiles]);

  // Reveal active file's parent folders in Explorer (like VS Code / Cursor auto-reveal)
  useEffect(() => {
    const activePath = isLocalMode
      ? localEntries.find((e) => localKeyOf(e) === activeLocalKey)?.path
      : files.find((f) => f.id === activeFileId)?.path;
    if (!activePath) return;
    const parts = activePath.split('/').filter(Boolean);
    if (parts.length === 0) return;
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let acc = '';
      let changed = false;
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        if (!next.has(acc)) {
          next.add(acc);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [isLocalMode, activeLocalKey, activeFileId, localEntries, files]);

  // Unified IDE file tree model (nested real tree for both local & cloud modes)
  const ideTreeFiles: IdeTreeFile[] = useMemo(() => {
    if (isLocalMode) {
      const dirtyMap = new Map(localTabs.map((t) => [t.fileId, t.dirty]));
      return localEntries.map((entry) => {
        const key = localKeyOf(entry);
        return {
          key,
          path: entry.path || '',
          filename: entry.filename,
          language: entry.language,
          dirty: dirtyMap.get(key) === true,
        };
      });
    }
    const dirtyMap = new Map(tabs.map((t) => [t.fileId, t.dirty]));
    return generalFiles.map((f) => ({
      key: f.id,
      path: f.path || '',
      filename: f.filename,
      language: f.language,
      dirty: dirtyMap.get(f.id) === true,
    }));
  }, [isLocalMode, localEntries, localTabs, localKeyOf, generalFiles, tabs]);

  const handleToggleIdeFocus = useCallback(() => {
    const next = !ideFocusMode;
    setIdeFocusMode(next);
    try { localStorage.setItem('argus-ide-focus', String(Number(next))); } catch { /* session only */ }
    window.dispatchEvent(new CustomEvent('argus:ide-focus-mode', { detail: next }));
  }, [ideFocusMode]);

  // Close dropdowns / tab context menu on click outside or Escape
  useEffect(() => {
    if (!recentDropdownOpen && !tabCtxMenu) return;
    const onClose = () => {
      setRecentDropdownOpen(false);
      setTabCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', onClose);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClose);
      window.removeEventListener('keydown', onKey);
    };
  }, [recentDropdownOpen, tabCtxMenu]);

  const handleGoToLine = useCallback(() => {
    const totalLines = buffer ? buffer.split('\n').length : 1;
    setPromptDialog({
      mode: 'input',
      title: '转到行 (Ctrl+G)',
      description: `当前文件共 ${totalLines} 行，输入目标行号跳转：`,
      placeholder: `1 - ${totalLines}`,
      initialValue: String(editorRef.current?.getPosition()?.lineNumber ?? 1),
      confirmLabel: '跳转',
      onConfirm: (raw) => {
        const line = Math.max(1, Math.min(totalLines, Number.parseInt(raw, 10) || 1));
        if (editorRef.current) {
          editorRef.current.revealLineInCenter(line);
          editorRef.current.setPosition({ lineNumber: line, column: 1 });
          editorRef.current.focus();
          const curKey = isLocalMode ? activeLocalKey : activeFileId;
          if (curKey) cursorLinesRef.current[curKey] = line;
        }
      },
    });
  }, [buffer, isLocalMode, activeLocalKey, activeFileId]);

  // Open a file in the right-side Split Editor pane (VS Code Ctrl+\)
  const openInSplitPane = useCallback(
    async (fileKey: string) => {
      if (isLocalMode) {
        const entry = localEntries.find((e) => localKeyOf(e) === fileKey);
        if (!entry) return;
        if (!localTabs.some((t) => t.fileId === fileKey) && localProject) {
          try {
            const content = await readFileText(localProject.dirHandle, entry);
            setLocalTabs((prev) =>
              prev.some((t) => t.fileId === fileKey)
                ? prev
                : [...prev, { fileId: fileKey, buffer: content, dirty: false }],
            );
          } catch (err) {
            notify(err instanceof Error ? err.message : '读取分屏文件失败', 'err');
            return;
          }
        }
        setSplitFileKey(fileKey);
        return;
      }
      const f = files.find((item) => item.id === fileKey);
      if (!f) return;
      if (!tabs.some((t) => t.fileId === fileKey)) {
        setTabs((prev) =>
          prev.some((t) => t.fileId === fileKey)
            ? prev
            : [...prev, { fileId: fileKey, buffer: f.content, dirty: false }],
        );
      }
      setSplitFileKey(fileKey);
    },
    [isLocalMode, localEntries, localKeyOf, localTabs, localProject, files, tabs, notify],
  );

  const handleToggleSplitEditor = useCallback(() => {
    if (splitFileKey) {
      setSplitFileKey(null);
      return;
    }
    const curKey = isLocalMode ? activeLocalKey : activeFileId;
    if (!curKey) return;
    const allTabs = isLocalMode ? localTabs : tabs;
    const otherTab = allTabs.find((t) => t.fileId !== curKey);
    void openInSplitPane(otherTab ? otherTab.fileId : curKey);
  }, [splitFileKey, isLocalMode, activeLocalKey, activeFileId, localTabs, tabs, openInSplitPane]);

  const splitMeta = useMemo(() => {
    if (!splitFileKey) return null;
    if (isLocalMode) {
      const entry = localEntries.find((e) => localKeyOf(e) === splitFileKey);
      const tab = localTabs.find((t) => t.fileId === splitFileKey);
      if (!entry || !tab) return null;
      return {
        key: splitFileKey,
        label: entry.path ? `${entry.path}/${entry.filename}` : entry.filename,
        language: entry.language,
        buffer: tab.buffer,
        dirty: tab.dirty,
      };
    }
    const f = files.find((item) => item.id === splitFileKey);
    const tab = tabs.find((t) => t.fileId === splitFileKey);
    if (!f || !tab) return null;
    return {
      key: splitFileKey,
      label: f.path ? `${f.path}/${f.filename}` : f.filename,
      language: f.language,
      buffer: tab.buffer,
      dirty: tab.dirty,
    };
  }, [splitFileKey, isLocalMode, localEntries, localKeyOf, localTabs, files, tabs]);

  const handleJumpToSearchHit = useCallback(
    (hit: IdeSearchHit) => {
      dismiss();
      setGitDiffView(null);
      pendingJumpLineRef.current = hit.line;
      if (isLocalMode) {
        const key = hit.path ? `${hit.path}/${hit.filename}` : hit.filename;
        const entry = localEntries.find((e) => localKeyOf(e) === key);
        if (entry) {
          void openLocalFile(entry);
        } else {
          void openLocalFile({ path: hit.path, filename: hit.filename, language: hit.language, size: 0 });
        }
      } else {
        const found = files.find((f) => (f.path || '') === (hit.path || '') && f.filename === hit.filename);
        if (found) openFile(found);
      }
    },
    [isLocalMode, localEntries, localKeyOf, openLocalFile, files, openFile],
  );

  // Refresh open local tabs from disk after Global Replace / Git Discard / Pull / Checkpoint Restore
  const handleRefreshOpenLocalTabs = useCallback(
    async (changedFiles?: string[]) => {
      if (!isLocalMode || !localProject) return;
      const targets = changedFiles && changedFiles.length > 0 ? new Set(changedFiles) : null;
      await scanLocalProject(localProject, { silent: true });
      for (const tab of localTabs) {
        if (targets && !targets.has(tab.fileId)) continue;
        const norm = tab.fileId.replace(/\\/g, '/');
        const slash = norm.lastIndexOf('/');
        const relDir = slash === -1 ? '' : norm.slice(0, slash);
        const filename = slash === -1 ? norm : norm.slice(slash + 1);
        try {
          const fresh = await readFileText(localProject.dirHandle, { path: relDir, filename });
          setLocalTabs((prev) =>
            prev.map((t) => (t.fileId === tab.fileId ? { ...t, buffer: fresh, dirty: false } : t)),
          );
        } catch {
          // file may have been deleted
        }
      }
    },
    [isLocalMode, localProject, localTabs, scanLocalProject],
  );

  // Cloud-mode Global Find & Replace
  const handleReplaceCloud = useCallback(
    async (
      query: string,
      replacement: string,
      caseSensitive: boolean,
    ): Promise<{ filesChanged: number; replacements: number; files: string[] }> => {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
      let filesChanged = 0;
      let replacements = 0;
      const changedFiles: string[] = [];
      const checkpointSnaps: CheckpointFileSnapshot[] = [];

      for (const f of files) {
        const content = f.content || '';
        const hits = content.match(regex);
        if (!hits || hits.length === 0) continue;
        const updatedContent = content.replace(regex, () => replacement);
        const rel = f.path ? `${f.path}/${f.filename}` : f.filename;
        checkpointSnaps.push({
          relPath: rel,
          fileId: f.id,
          previousContent: content,
          existed: true,
        });
        await workspaceApi.save(view, f.id, { content: updatedContent });
        setTabs((prev) =>
          prev.map((t) => (t.fileId === f.id ? { ...t, buffer: updatedContent, dirty: false } : t)),
        );
        filesChanged += 1;
        replacements += hits.length;
        changedFiles.push(rel);
      }

      if (checkpointSnaps.length > 0) {
        recordCheckpoint('manual', `全局替换「${query}」→「${replacement}」`, checkpointSnaps);
        await loadFiles();
      }
      return { filesChanged, replacements, files: changedFiles };
    },
    [files, view, recordCheckpoint, loadFiles],
  );

  // AI Checkpoint Time-Machine manual snapshot + 1-click rollback
  const handleCreateManualCheckpoint = useCallback(() => {
    const cur = activeFileRef.current;
    if (!cur) {
      notify('请先打开一个文件后再创建时光机快照', 'err');
      return;
    }
    const rel = cur.path ? `${cur.path}/${cur.filename}` : cur.filename;
    const currentText = editorRef.current?.getModel()?.getValue() ?? cur.content;
    recordCheckpoint('manual', `手动快照 · ${rel}`, [
      {
        relPath: rel,
        fileId: isLocalMode ? undefined : cur.id,
        previousContent: currentText,
        existed: true,
      },
    ]);
    notify(`已创建时光机快照：${rel}`);
  }, [isLocalMode, recordCheckpoint, notify]);

  const handleRestoreCheckpoint = useCallback(
    async (cp: WorkspaceCheckpoint) => {
      if (restoringCheckpointId) return;
      setRestoringCheckpointId(cp.id);
      try {
        let restoredCount = 0;
        const desktop = getDesktopBridge();
        for (const snap of cp.files) {
          const norm = snap.relPath.replace(/\\/g, '/');
          const slash = norm.lastIndexOf('/');
          const relDir = slash === -1 ? '' : norm.slice(0, slash);
          const filename = slash === -1 ? norm : norm.slice(slash + 1);

          if (isLocalMode && localProject) {
            if (snap.existed && snap.previousContent !== null) {
              await writeFileText(localProject.dirHandle, { path: relDir, filename }, snap.previousContent);
              setLocalTabs((prev) =>
                prev.map((t) =>
                  t.fileId === norm ? { ...t, buffer: snap.previousContent!, dirty: false } : t,
                ),
              );
              restoredCount += 1;
            } else if (!snap.existed && desktop && localProject.rootPath) {
              await desktop.fs.deleteEntry(localProject.rootPath, norm).catch(() => {});
              restoredCount += 1;
            }
          } else {
            const target =
              (snap.fileId ? files.find((f) => f.id === snap.fileId) : null) ||
              files.find((f) => (f.path ? `${f.path}/${f.filename}` : f.filename) === norm);
            if (snap.existed && snap.previousContent !== null) {
              if (target) {
                await workspaceApi.save(view, target.id, { content: snap.previousContent });
                setTabs((prev) =>
                  prev.map((t) =>
                    t.fileId === target.id ? { ...t, buffer: snap.previousContent!, dirty: false } : t,
                  ),
                );
              } else {
                await workspaceApi.create(view, {
                  filename,
                  path: relDir || undefined,
                  language: extensionLanguage(filename),
                  content: snap.previousContent,
                });
              }
              restoredCount += 1;
            } else if (!snap.existed && target) {
              await workspaceApi.remove(view, target.id);
              restoredCount += 1;
            }
          }
        }
        if (isLocalMode && localProject) {
          await scanLocalProject(localProject, { silent: true });
        } else {
          await loadFiles();
        }
        setCheckpointPopoverOpen(false);
        notify(`时光机已回滚「${cp.label}」（恢复 ${restoredCount} 个文件）`);
        void agentTracesApi
          .create(view, {
            source: 'checkpoint-rollback',
            title: `时光机回滚：${cp.label}`,
            prompt_preview: `用户回滚了快照 ${cp.id}（来源 ${cp.source}）`,
            decision: 'rolled_back',
            feedback_note: `恢复 ${restoredCount} 个文件：${cp.files.map((f) => f.relPath).join(', ')}`,
            steps: cp.files.map((f, idx) => ({
              step: idx + 1,
              kind: 'rollback',
              tool: 'checkpoint_restore',
              target: f.relPath,
              ok: true,
              summary: f.existed ? '已恢复至修改前快照内容' : '已删除 AI 新建文件',
            })),
          })
          .catch(() => {});
      } catch (err) {
        notify(err instanceof Error ? `回滚失败：${err.message}` : '回滚快照失败', 'err');
      } finally {
        setRestoringCheckpointId(null);
      }
    },
    [restoringCheckpointId, isLocalMode, localProject, files, view, scanLocalProject, loadFiles, notify],
  );

  const handleJumpToProblem = useCallback(
    (filePath: string, line: number, column = 1) => {
      const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
      const slash = norm.lastIndexOf('/');
      const relDir = slash === -1 ? '' : norm.slice(0, slash);
      const filename = slash === -1 ? norm : norm.slice(slash + 1);
      handleJumpToSearchHit({
        path: relDir,
        filename,
        language: extensionLanguage(filename),
        line,
        column,
        preview: '',
      });
    },
    [handleJumpToSearchHit],
  );

  const handleAskAiFixProblem = useCallback(
    (problem: WorkspaceProblemItem) => {
      handleJumpToProblem(problem.filePath, problem.line, problem.column);
      revealChat();
      setRightTab('assistant');
      const codePart = problem.code ? ` [${problem.code}]` : '';
      setChatDraft(
        `请帮我修复 @${problem.filePath} 第 ${problem.line} 行${codePart} 的报错：\n${problem.message}\n\n请先检查上下文并给出最小化修改方案。`,
      );
      notify(`已定位到 ${problem.filePath}:${problem.line} 并填充 AI 修复指令`);
    },
    [handleJumpToProblem, notify, revealChat],
  );

  // Cross-file Go to Definition (F12) & Find All References (Shift+F12)
  const handleSymbolLookup = useCallback(
    async (mode: 'definition' | 'references', explicitSymbol?: string) => {
      let sym = explicitSymbol?.trim() || '';
      if (!sym && editorRef.current) {
        const model = editorRef.current.getModel();
        const pos = editorRef.current.getPosition();
        if (model && pos) {
          sym = model.getWordAtPosition(pos)?.word || '';
        }
      }
      if (!sym) {
        notify('请先将光标放在函数名、类名或变量名上，再按 F12 / Shift+F12', 'err');
        return;
      }
      setSymbolLoading(true);
      try {
        const res = await findWorkspaceSymbol({
          symbol: sym,
          mode,
          isLocalMode,
          localRootPath: localProject?.rootPath,
          cloudFiles: files,
          maxResults: 60,
        });
        if (res.matches.length === 0) {
          notify(`未在工作区找到「${sym}」的${mode === 'definition' ? '定义' : '引用'}`, 'err');
          setSymbolPanel(null);
          return;
        }
        // Single definition -> jump directly like VS Code F12!
        if (mode === 'definition' && res.matches.length === 1) {
          const hit = res.matches[0];
          setSymbolPanel(null);
          handleJumpToSearchHit(hit);
          notify(`已跳转到定义：${hit.path ? `${hit.path}/` : ''}${hit.filename}:${hit.line}`);
          return;
        }
        setSymbolPanel({ symbol: sym, mode, matches: res.matches, truncated: res.truncated });
      } catch (err) {
        notify(err instanceof Error ? err.message : '符号查找失败', 'err');
      } finally {
        setSymbolLoading(false);
      }
    },
    [isLocalMode, localProject, files, handleJumpToSearchHit, notify],
  );

  // IDE global shortcuts: Ctrl+P Quick Open, Ctrl+Shift+P Command Palette, Ctrl+Shift+F Search,
  // Ctrl+` Terminal, Ctrl+G Go to Line, Alt+Z Word Wrap, Ctrl+Alt+S Save All, Ctrl+\ Split, F12/Shift+F12
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && e.shiftKey && key === 'p') {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if (mod && !e.shiftKey && key === 'p') {
        e.preventDefault();
        setQuickOpenVisible(true);
      } else if (mod && e.shiftKey && key === 'f') {
        e.preventDefault();
        revealFiles(); setActivityTab('search');
        setSearchReplaceOpen(false);
      } else if (mod && e.shiftKey && key === 'h') {
        e.preventDefault();
        revealFiles(); setActivityTab('search');
        setSearchReplaceOpen(true);
      } else if (mod && e.shiftKey && key === 'o') {
        e.preventDefault();
        setOutlineOpen(true);
      } else if (mod && e.key === '`') {
        e.preventDefault();
        setBottomTermOpen((v) => !v);
      } else if (mod && !e.shiftKey && key === 'g') {
        e.preventDefault();
        handleGoToLine();
      } else if (e.altKey && !mod && key === 'z') {
        e.preventDefault();
        setWordWrap((v) => !v);
      } else if (mod && e.altKey && key === 's') {
        e.preventDefault();
        void handleSaveAll();
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        handleToggleSplitEditor();
      } else if (e.key === 'F12' && !mod && !e.altKey) {
        e.preventDefault();
        void handleSymbolLookup(e.shiftKey ? 'references' : 'definition');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleGoToLine, handleSaveAll, handleToggleSplitEditor, handleSymbolLookup, revealFiles]);

  // Apply pending search line jump once editor updates
  useEffect(() => {
    const line = pendingJumpLineRef.current;
    if (!line || !editorRef.current) return;
    const timer = window.setTimeout(() => {
      if (!editorRef.current) return;
      editorRef.current.revealLineInCenter(line);
      editorRef.current.setPosition({ lineNumber: line, column: 1 });
      editorRef.current.focus();
      pendingJumpLineRef.current = null;
    }, 120);
    return () => window.clearTimeout(timer);
  }, [activeFileId, activeLocalKey]);

  const handleOpenTreeFile = useCallback(
    (item: IdeTreeFile) => {
      dismiss();
      if (isLocalMode) {
        const entry = localEntries.find((e) => localKeyOf(e) === item.key);
        if (entry) void openLocalFile(entry);
      } else {
        const file = files.find((f) => f.id === item.key);
        if (file) openFile(file);
      }
    },
    [isLocalMode, localEntries, localKeyOf, openLocalFile, files, openFile],
  );

  // Native local file CRUD (Electron-safe custom modals, zero window.prompt/confirm)
  const canMutateLocalDisk = Boolean(isLocalMode && localProject?.rootPath && getDesktopBridge());

  const handleLocalCreateFile = useCallback(
    (dirPath: string) => {
      if (!localProject?.rootPath) return;
      setPromptDialog({
        mode: 'input',
        title: '新建本地文件',
        description: dirPath ? `目标目录：${dirPath}/` : '支持子路径，例如 src/utils.ts',
        placeholder: dirPath ? 'filename.ts' : 'src/utils.ts',
        confirmLabel: '创建并打开',
        onConfirm: async (name) => {
          const cleaned = name.replace(/\\/g, '/').replace(/^\/+/, '');
          const fullRel = dirPath ? `${dirPath}/${cleaned}` : cleaned;
          const parts = fullRel.split('/').filter(Boolean);
          const filename = parts.pop();
          if (!filename) return;
          const relDir = parts.join('/');
          try {
            await writeFileText(localProject.dirHandle, { path: relDir, filename }, '');
            await scanLocalProject(localProject, { silent: true });
            if (relDir) setExpandedDirs((prev) => new Set([...prev, relDir]));
            await openLocalFile({ path: relDir, filename, language: extensionLanguage(filename), size: 0 }, true);
            notify(`已创建文件：${fullRel}`);
          } catch (err) {
            notify(err instanceof Error ? err.message : '新建文件失败', 'err');
          }
        },
      });
    },
    [localProject, scanLocalProject, openLocalFile, notify],
  );

  const handleLocalCreateFolder = useCallback(
    (dirPath: string) => {
      const desktop = getDesktopBridge();
      if (!desktop || !localProject?.rootPath) return;
      setPromptDialog({
        mode: 'input',
        title: '新建本地文件夹',
        description: dirPath ? `将在 ${dirPath}/ 下创建子目录：` : '将在项目根目录创建文件夹：',
        placeholder: 'components/common',
        confirmLabel: '创建目录',
        onConfirm: async (name) => {
          const relPath = dirPath ? `${dirPath}/${name}` : name;
          try {
            await desktop.fs.createFolder(localProject.rootPath!, relPath);
            await scanLocalProject(localProject, { silent: true });
            setExpandedDirs((prev) => new Set([...prev, relPath]));
            notify(`已创建目录：${relPath}`);
          } catch (err) {
            notify(err instanceof Error ? err.message : '新建文件夹失败', 'err');
          }
        },
      });
    },
    [localProject, scanLocalProject, notify],
  );

  const handleLocalDeleteEntry = useCallback(
    (relPath: string, isDir: boolean) => {
      const desktop = getDesktopBridge();
      if (!desktop || !localProject?.rootPath) return;
      setPromptDialog({
        mode: 'confirm',
        title: `删除本地${isDir ? '文件夹' : '文件'}`,
        description: `确认永久删除磁盘中的「${relPath}」？此操作不可撤销。`,
        confirmLabel: '确认删除',
        danger: true,
        onConfirm: async () => {
          try {
            await desktop.fs.deleteEntry(localProject.rootPath!, relPath);
            setLocalTabs((prev) => prev.filter((t) => t.fileId !== relPath && !t.fileId.startsWith(`${relPath}/`)));
            if (activeLocalKey === relPath || activeLocalKey?.startsWith(`${relPath}/`)) {
              setActiveLocalKey(null);
            }
            await scanLocalProject(localProject, { silent: true });
            notify(`已删除：${relPath}`);
          } catch (err) {
            notify(err instanceof Error ? err.message : '删除失败', 'err');
          }
        },
      });
    },
    [localProject, activeLocalKey, scanLocalProject, notify],
  );

  const handleLocalRenameEntry = useCallback(
    (relPath: string, currentName: string) => {
      const desktop = getDesktopBridge();
      if (!desktop || !localProject?.rootPath) return;
      setPromptDialog({
        mode: 'input',
        title: `重命名「${currentName}」`,
        description: `当前路径：${relPath}`,
        initialValue: currentName,
        placeholder: currentName,
        confirmLabel: '重命名',
        onConfirm: async (nextName) => {
          if (!nextName || nextName === currentName) return;
          const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
          const toRel = parent ? `${parent}/${nextName}` : nextName;
          try {
            await desktop.fs.renameEntry(localProject.rootPath!, relPath, toRel);
            setLocalTabs((prev) => prev.map((t) => (t.fileId === relPath ? { ...t, fileId: toRel } : t)));
            if (activeLocalKey === relPath) setActiveLocalKey(toRel);
            await scanLocalProject(localProject, { silent: true });
            notify(`已重命名为：${toRel}`);
          } catch (err) {
            notify(err instanceof Error ? err.message : '重命名失败', 'err');
          }
        },
      });
    },
    [localProject, activeLocalKey, scanLocalProject, notify],
  );

  const handleCopyRelPath = useCallback(
    (relPath: string) => {
      void navigator.clipboard?.writeText(relPath).catch(() => {});
      notify(`已复制路径：${relPath}`);
    },
    [notify],
  );

  const handleMentionInChat = useCallback(
    (relPath: string) => {
      revealChat();
      setRightTab('assistant');
      setCustomInstruction((prev) => (prev ? `${prev} @${relPath}` : `请帮我分析 @${relPath} `));
      notify(`已在 AI 助手中引用 @${relPath}`);
    },
    [notify, revealChat],
  );

  // VS Code / Cursor Command Palette (Ctrl+Shift+P) entries
  const ideCommands: IdeCommandItem[] = useMemo(() => {
    const base: IdeCommandItem[] = [
      {
        id: 'open-folder',
        category: '工作区',
        label: '打开本地项目文件夹...',
        run: () => void handleOpenLocalProject(),
      },
      {
        id: 'quick-open',
        category: '导航',
        label: '快速跳文件 (Quick Open)',
        shortcut: 'Ctrl+P',
        run: () => setQuickOpenVisible(true),
      },
      {
        id: 'global-search',
        category: '搜索',
        label: '全工作区代码内容搜索',
        shortcut: 'Ctrl+Shift+F',
        run: () => {
          revealFiles(); setActivityTab('search');
          setSearchReplaceOpen(false);
        },
      },
      {
        id: 'global-replace',
        category: '搜索',
        label: '全工作区查找与批量替换',
        shortcut: 'Ctrl+Shift+H',
        run: () => {
          revealFiles(); setActivityTab('search');
          setSearchReplaceOpen(true);
        },
      },
      {
        id: 'file-outline',
        category: '导航',
        label: '当前文件符号大纲 (Outline)',
        shortcut: 'Ctrl+Shift+O',
        run: () => setOutlineOpen(true),
      },
      {
        id: 'open-problems',
        category: '诊断',
        label: '打开底部问题诊断面板 (Problems)',
        run: () => {
          setBottomTermOpen(true);
          setBottomDrawerTab('problems');
        },
      },
      {
        id: 'create-checkpoint',
        category: '时光机',
        label: '创建当前文件 AI 时光机快照',
        run: handleCreateManualCheckpoint,
      },
      {
        id: 'goto-line',
        category: '导航',
        label: '转到指定行号',
        shortcut: 'Ctrl+G',
        run: handleGoToLine,
      },
      {
        id: 'goto-definition',
        category: '导航',
        label: '跨文件转到定义 (Go to Definition)',
        shortcut: 'F12',
        run: () => void handleSymbolLookup('definition'),
      },
      {
        id: 'find-references',
        category: '导航',
        label: '跨文件查找所有引用 (Find References)',
        shortcut: 'Shift+F12',
        run: () => void handleSymbolLookup('references'),
      },
      {
        id: 'toggle-split-editor',
        category: '视图',
        label: splitFileKey ? '关闭左右分屏编辑器' : '开启左右分屏编辑器 (Split Editor)',
        shortcut: 'Ctrl+\\',
        run: handleToggleSplitEditor,
      },
      {
        id: 'toggle-terminal',
        category: '视图',
        label: bottomTermOpen ? '隐藏底部终端' : '显示底部终端',
        shortcut: 'Ctrl+`',
        run: () => setBottomTermOpen((v) => !v),
      },
      {
        id: 'toggle-ai-pane',
        category: '视图',
        label: showChat ? '隐藏右侧 AI 助手栏' : '显示右侧 AI 助手栏',
        run: toggleChat,
      },
      {
        id: 'toggle-focus',
        category: '视图',
        label: ideFocusMode ? '退出专注 IDE 全屏模式' : '进入专注 IDE 全屏模式',
        run: handleToggleIdeFocus,
      },
      {
        id: 'toggle-word-wrap',
        category: '编辑器',
        label: wordWrap ? '关闭自动换行 (Word Wrap)' : '开启自动换行 (Word Wrap)',
        shortcut: 'Alt+Z',
        run: () => setWordWrap((v) => !v),
      },
      {
        id: 'save-all',
        category: '文件',
        label: `保存所有未保存文件 (${dirtyCount})`,
        shortcut: 'Ctrl+Alt+S',
        run: () => void handleSaveAll(),
      },
      {
        id: 'close-all-tabs',
        category: '标签页',
        label: '关闭全部编辑器标签页',
        run: closeAllTabs,
      },
      {
        id: 'open-git',
        category: 'Git',
        label: '打开源代码管理 (Git 面板)',
        run: () => { revealFiles(); setActivityTab('git'); },
      },
      {
        id: 'clear-ws-cache',
        category: '工作区',
        label: '清空当前工作区状态缓存（标签/草稿/布局）',
        run: () => {
          const wsKey = currentWorkspaceKey;
          void clearWorkspaceCache(wsKey).then(() => notify('已清空当前工作区缓存'));
        },
      },
    ];
    if (canMutateLocalDisk) {
      base.splice(1, 0,
        {
          id: 'new-local-file',
          category: '文件',
          label: '在项目根目录新建本地文件...',
          run: () => handleLocalCreateFile(''),
        },
        {
          id: 'new-local-folder',
          category: '文件',
          label: '在项目根目录新建本地文件夹...',
          run: () => handleLocalCreateFolder(''),
        },
      );
    }
    if (isLocalMode) {
      base.push({
        id: 'switch-cloud',
        category: '工作区',
        label: '切换到云端工作区',
        run: exitLocalMode,
      });
    }
    for (const r of recentWorkspaces) {
      base.push({
        id: `recent:${r.id}`,
        category: '最近项目',
        label: r.name,
        detail: r.rootPath || '浏览器本地句柄',
        run: () => void handleOpenRecentWorkspace(r),
      });
    }
    return base;
  }, [
    handleOpenLocalProject,
    handleCreateManualCheckpoint,
    handleGoToLine,
    handleSymbolLookup,
    splitFileKey,
    handleToggleSplitEditor,
    bottomTermOpen,
    showChat,
    toggleChat,
    revealFiles,
    currentWorkspaceKey,
    ideFocusMode,
    handleToggleIdeFocus,
    wordWrap,
    dirtyCount,
    handleSaveAll,
    closeAllTabs,
    isLocalMode,
    localProject,
    canMutateLocalDisk,
    handleLocalCreateFile,
    handleLocalCreateFolder,
    exitLocalMode,
    recentWorkspaces,
    handleOpenRecentWorkspace,
    notify,
  ]);

  // Resizable split drag helpers (smooth VS Code / Cursor dividers)
  const startResizeLeft = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = leftPaneWidth;
      const onMove = (mv: MouseEvent) => {
        setLeftPaneWidth(Math.max(180, Math.min(440, startW + (mv.clientX - startX))));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [leftPaneWidth],
  );

  const startResizeRight = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = rightPaneWidth;
      const onMove = (mv: MouseEvent) => {
        setRightPaneWidth(Math.max(300, Math.min(680, startW - (mv.clientX - startX))));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [rightPaneWidth],
  );

  const startResizeBottom = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = bottomTermHeight;
      const onMove = (mv: MouseEvent) => {
        setBottomTermHeight(Math.max(130, Math.min(480, startH - (mv.clientY - startY))));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [bottomTermHeight],
  );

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

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------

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

  return (
    <div className="argus-ide flex h-full min-w-0 flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#0e0f12] dark:text-zinc-100">
      {/* IDE Compact Title / Command Bar (Cursor / Trae style) */}
      <div className="ide-titlebar flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 dark:border-zinc-800 dark:bg-[#14151a]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="ide-brand inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-zinc-100">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
            <span>Argus IDE</span>
          </span>
          <span className="ide-brand text-slate-300 dark:text-zinc-700">|</span>
          {/* VS Code / Cursor / Trae Recent Workspace Switcher */}
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => {
                void refreshRecentWorkspaces();
                setRecentDropdownOpen((v) => !v);
              }}
              data-testid="workspace-recent-switcher"
              title="切换最近打开的项目目录（自动恢复标签、草稿与工作区缓存）"
              className={[
                'inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                isLocalMode
                  ? 'bg-emerald-500/10 font-mono text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700',
              ].join(' ')}
            >
              {isLocalMode ? <HardDrive className="h-3 w-3" /> : <FolderOpen className="h-3 w-3 text-indigo-500" />}
              <span className="ide-name max-w-44 truncate">
                {isLocalMode ? localProject?.name : '云端工作区'}
              </span>
              <span className="text-[10px] opacity-75">
                · {isLocalMode ? localEntries.length : files.length} 文件
              </span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {recentDropdownOpen && (
              <div
                data-testid="workspace-recent-menu"
                className="absolute left-0 top-full z-50 mt-1.5 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#181920]"
              >
                <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
                    <Clock className="h-3.5 w-3.5 text-indigo-500" />
                    最近打开的工作区
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleOpenLocalProject()}
                    className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                  >
                    + 打开新目录
                  </button>
                </div>

                <div className="max-h-72 overflow-y-auto py-1">
                  {recentWorkspaces.length === 0 ? (
                    <div className="px-3 py-5 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                      暂无历史本地项目，点击右上角「+ 打开新目录」打开后将自动缓存
                    </div>
                  ) : (
                    recentWorkspaces.map((item) => {
                      const isCurrent =
                        isLocalMode &&
                        ((item.rootPath && item.rootPath === localProject?.rootPath) ||
                          (!item.rootPath && item.name === localProject?.name));
                      return (
                        <div
                          key={item.id}
                          className={[
                            'group flex items-center gap-1.5 px-2.5 py-2 text-xs transition-colors',
                            isCurrent
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'hover:bg-slate-100 dark:hover:bg-zinc-800/70',
                          ].join(' ')}
                        >
                          <button
                            type="button"
                            onClick={() => void handleOpenRecentWorkspace(item)}
                            className="flex min-w-0 flex-1 flex-col text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                              <span className="truncate font-mono font-medium text-slate-800 dark:text-zinc-100">
                                {item.name}
                              </span>
                              {isCurrent && (
                                <span className="rounded bg-emerald-500/20 px-1 text-[9px] text-emerald-700 dark:text-emerald-300">
                                  当前
                                </span>
                              )}
                              {!item.exists && (
                                <span className="rounded bg-rose-500/15 px-1 text-[9px] text-rose-500">
                                  目录不存在
                                </span>
                              )}
                            </div>
                            <span
                              className="mt-0.5 truncate pl-5 font-mono text-[10px] text-slate-400 dark:text-zinc-500"
                              title={item.rootPath || item.name}
                            >
                              {item.rootPath || '浏览器本地项目句柄'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void togglePinRecentProject(item.id).then((list) => setRecentWorkspaces(list))
                            }
                            title={item.pinned ? '取消置顶' : '置顶项目'}
                            className={`rounded p-1 transition-colors ${
                              item.pinned
                                ? 'text-amber-500 hover:bg-amber-500/10'
                                : 'text-slate-400 opacity-0 hover:bg-slate-200 group-hover:opacity-100 dark:hover:bg-zinc-700'
                            }`}
                          >
                            {item.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void removeRecentProject(item.id).then((list) => setRecentWorkspaces(list))
                            }
                            title="从最近列表移除"
                            className="rounded p-1 text-slate-400 opacity-0 hover:bg-rose-100 hover:text-rose-600 group-hover:opacity-100 dark:hover:bg-rose-500/20"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {isLocalMode && (
                  <div className="border-t border-slate-100 p-1.5 dark:border-zinc-800">
                    <button
                      type="button"
                      onClick={exitLocalMode}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      切换到云端工作区
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setQuickOpenVisible(true)}
            title="快速打开文件 (Ctrl+P)"
            className="ide-secondary hidden items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 md:inline-flex dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <Search className="h-3 w-3" />
            <span>快速跳文件...</span>
            <kbd className="rounded bg-white px-1 font-mono text-[10px] text-slate-400 dark:bg-zinc-800">Ctrl+P</kbd>
          </button>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            data-testid="workspace-cmd-palette-btn"
            title="IDE 命令面板 (Ctrl+Shift+P)"
            className="hidden items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 lg:inline-flex dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <Command className="h-3 w-3 text-indigo-500" />
            <kbd className="font-mono text-[10px] text-slate-400">Ctrl+Shift+P</kbd>
          </button>
          <button
            type="button"
            onClick={() => setOutlineOpen(true)}
            data-testid="workspace-outline-btn"
            title="当前文件符号大纲 (Ctrl+Shift+O)"
            className="hidden items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-100 xl:inline-flex dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <ListTree className="h-3 w-3 text-indigo-500" />
            <span>大纲</span>
          </button>
          {/* AI Checkpoint Time-Machine Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setCheckpointPopoverOpen((v) => !v)}
              data-testid="workspace-checkpoint-btn"
              title="AI 修改时光机：查看历史快照并一键回滚"
              className={[
                'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                checkpointPopoverOpen
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <History className="h-3 w-3 text-amber-500" />
              <span className="hidden sm:inline">时光机</span>
              {checkpoints.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-1 font-mono text-[9px] text-amber-600 dark:text-amber-300">
                  {checkpoints.length}
                </span>
              )}
            </button>
            {checkpointPopoverOpen && (
              <div
                data-testid="workspace-checkpoint-popover"
                className="absolute top-full left-0 z-50 mt-1.5 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-[#14151a]"
              >
                <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 dark:border-zinc-800">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-zinc-100">
                    <History className="h-3.5 w-3.5 text-amber-500" />
                    AI 修改时光机
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleCreateManualCheckpoint}
                      data-testid="workspace-checkpoint-create-btn"
                      className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-500"
                    >
                      + 创建快照
                    </button>
                    <button
                      type="button"
                      onClick={() => setCheckpointPopoverOpen(false)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto p-1.5">
                  {checkpoints.length === 0 ? (
                    <div className="px-3 py-6 text-center text-[11px] text-slate-400 dark:text-zinc-500">
                      AI 每次改写代码前都会自动生成快照，也可点击右上角「+ 创建快照」手动备份。
                    </div>
                  ) : (
                    checkpoints.map((cp) => (
                      <div
                        key={cp.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-zinc-800/70"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11px] font-medium text-slate-800 dark:text-zinc-200">
                            {cp.label}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-zinc-500">
                            {formatCheckpointTime(cp.createdAt)} · {cp.files.length} 个文件
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={restoringCheckpointId === cp.id}
                            onClick={() => void handleRestoreCheckpoint(cp)}
                            data-testid={`checkpoint-restore-${cp.id}`}
                            className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            {restoringCheckpointId === cp.id ? '回滚中' : '回滚'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCheckpoints(deleteCheckpoint(currentWorkspaceKey, cp.id))}
                            className="rounded p-0.5 text-slate-400 hover:text-rose-500"
                            title="删除此快照"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          {restoreCandidate && !isLocalMode && (
            <button
              type="button"
              onClick={() => void handleRestoreLocalProject(restoreCandidate)}
              data-testid="workspace-restore-local-btn"
              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
            >
              <HardDrive className="h-3 w-3" />
              恢复「{restoreCandidate.name}」
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleOpenLocalProject()}
            disabled={localScanning}
            data-testid="workspace-open-local-btn"
            title="选择本地项目，保存时写回磁盘。使用 AI 前请核对将发送的内容。"
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-60"
          >
            {localScanning ? <Loader2 className="h-3 w-3 animate-spin" /> : <FolderOpen className="h-3 w-3" />}
            {isLocalMode ? '切换项目目录' : '打开本地文件夹'}
          </button>
          {isLocalMode && (
            <button
              type="button"
              onClick={exitLocalMode}
              data-testid="workspace-exit-local-btn"
              title="切换回云端工作区"
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <X className="h-3 w-3" />
              云端模式
            </button>
          )}
          {!isLocalMode && (
            <>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                // @ts-expect-error non-standard folder picker attributes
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
                title="分批上传本地源码到云端工作区（自动跳过依赖与二进制；桌面端推荐直接点左侧「打开本地文件夹」零上传秒开）"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {importing ? <Loader2 className="h-3 w-3 animate-spin" /> : <FolderUp className="h-3 w-3" />}
                {importProgress ?? '导入云端'}
              </button>
              {importing && (
                <button
                  type="button"
                  onClick={() => {
                    importCancelRef.current = true;
                  }}
                  className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="hidden items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 xl:inline-flex dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Upload aria-label="从 TDD 任务导入" className="h-3 w-3" />
                <span className="ide-caption">TDD 导入</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setBottomTermOpen((v) => !v)}
            title="开关底部终端面板 (Ctrl+`)"
            className={[
              'rounded-md p-1.5 transition-colors',
              bottomTermOpen
                ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <PanelBottom className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleChat}
            data-testid="workspace-toggle-chat"
            aria-label="AI 助手"
            aria-expanded={showChat}
            title="开关右侧 AI 助手面板"
            className={[
              'rounded-md p-1.5 transition-colors',
              showChat
                ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            <PanelRight className="inline h-3.5 w-3.5" /> {floatChat && <span className="ml-1">AI</span>}
          </button>
          <button
            type="button"
            onClick={handleToggleIdeFocus}
            title={ideFocusMode ? '退出 IDE 全屏专注模式（恢复平台导航栏）' : '进入 IDE 全屏专注模式（隐藏外层导航，100% 满屏写代码）'}
            data-testid="workspace-ide-focus-btn"
            className={[
              'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
              ideFocusMode
                ? 'border-indigo-500 bg-indigo-600 text-white hover:bg-indigo-500'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
            ].join(' ')}
          >
            {ideFocusMode ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            <span className="hidden sm:inline">{ideFocusMode ? '退出专注' : '专注 IDE'}</span>
          </button>
        </div>
      </div>

      {/* Main 4-pane Cursor/Trae IDE Body */}
      <div ref={body} className="relative flex min-h-0 flex-1 overflow-hidden">
        {drawer && <button type="button" className="ide-shade" aria-label="收起浮动面板" onClick={dismiss} />}
        {/* Far Left: 44px IDE Activity Bar */}
        <nav
          aria-label="IDE 活动栏"
          className="relative z-[22] flex w-11 shrink-0 flex-col items-center justify-between border-r border-slate-200 bg-slate-100/80 py-2 md:flex dark:border-zinc-800 dark:bg-[#111217]"
        >
          <div className="flex flex-col items-center gap-1.5">
            {(
              [
                { key: 'explorer', label: '资源管理器', icon: FolderOpen },
                { key: 'search', label: '全局搜索 (Ctrl+Shift+F)', icon: Search },
                { key: 'git', label: '源代码管理 (Git)', icon: GitBranch },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = showFiles && activityTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (floatFiles && drawer === 'files' && active) dismiss();
                    else { revealFiles(); setActivityTab(item.key); }
                  }}
                  title={item.label}
                  data-testid={`ide-activity-${item.key}`}
                  className={[
                    'relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                    active
                      ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                      : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                  ].join(' ')}
                >
                  {active && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-indigo-500" />}
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
          </div>
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setBottomTermOpen((v) => !v)}
              title="切换底部终端 (Ctrl+`)"
              className={[
                'flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                bottomTermOpen
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                  : 'text-slate-500 hover:bg-slate-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <TerminalSquare className="h-4 w-4" />
            </button>
          </div>
        </nav>

        {/* Left Resizable Sidebar: Explorer / Search / Git */}
        <aside
          data-testid="workspace-files"
          style={{ width: left, display: showFiles ? 'flex' : 'none' }}
          className={(floatFiles ? 'ide-drawer left-11 ' : '') + 'shrink-0 flex-col border-r border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#14151a]'}
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-slate-100 px-3 dark:border-zinc-800">
            <span className="truncate text-[11px] font-semibold tracking-wider text-slate-500 uppercase dark:text-zinc-400">
              {activityTab === 'explorer'
                ? isLocalMode
                  ? localProject?.name || '资源管理器'
                  : '云端资源管理器'
                : activityTab === 'search'
                  ? '全局搜索'
                  : '源代码管理 (GIT)'}
            </span>
            {activityTab === 'explorer' && (
              <div className="flex items-center gap-0.5">
                {canMutateLocalDisk ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleLocalCreateFile('')}
                      title="新建本地文件"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLocalCreateFolder('')}
                      title="新建本地文件夹"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : !isLocalMode ? (
                  <button
                    type="button"
                    onClick={() => setNewFileOpen(true)}
                    title="新建云端文件"
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {isLocalMode && localProject && (
                  <button
                    type="button"
                    onClick={() => void scanLocalProject(localProject)}
                    title="刷新本地目录树"
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${localScanning ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
            )}
          </div>

          {activityTab === 'explorer' && (
            <>
              <div className="shrink-0 border-b border-slate-100 px-2 py-1.5 dark:border-zinc-800/80">
                <input
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder="过滤文件名 / 路径..."
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:placeholder:text-zinc-500"
                />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {localScanning ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在加载目录树...
                  </div>
                ) : !isLocalMode && filesLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    加载中...
                  </div>
                ) : ideTreeFiles.length === 0 && (!isLocalMode ? tddFiles.length === 0 : true) ? (
                  <div className="space-y-2 px-3 py-8 text-center text-xs text-slate-400 dark:text-zinc-500">
                    <p>{isLocalMode ? '当前目录暂无可编辑源码文件' : '尚未打开项目文件夹'}</p>
                    <button
                      type="button"
                      onClick={() => void handleOpenLocalProject()}
                      className="block w-full rounded-md bg-emerald-600 px-2.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      打开本地文件夹（推荐）
                    </button>
                    {!isLocalMode && (
                      <button
                        type="button"
                        onClick={() => setNewFileOpen(true)}
                        className="block w-full rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-slate-500 hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-700 dark:text-zinc-400"
                      >
                        新建云端文件
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {!isLocalMode && tddFiles.length > 0 && <div className="px-2 pt-2">{renderTddSection()}</div>}
                    <IdeFileTree
                      files={ideTreeFiles}
                      activeKey={isLocalMode ? activeLocalKey : activeFileId}
                      filterQuery={fileQuery}
                      canMutateLocal={canMutateLocalDisk}
                      onOpenFile={handleOpenTreeFile}
                      onCreateFileInDir={handleLocalCreateFile}
                      onCreateFolderInDir={handleLocalCreateFolder}
                      onDeleteEntry={handleLocalDeleteEntry}
                      onRenameEntry={handleLocalRenameEntry}
                      onCopyRelPath={handleCopyRelPath}
                      onMentionInChat={handleMentionInChat}
                      expandedDirs={expandedDirs}
                      onToggleDir={toggleTreeDir}
                      contextFileIds={!isLocalMode ? contextFileIds : undefined}
                      onToggleContextFile={!isLocalMode ? toggleContextFile : undefined}
                    />
                  </>
                )}
              </div>
            </>
          )}

          {activityTab === 'search' && (
            <IdeSearchPanel
              isLocalMode={isLocalMode}
              localRootPath={localProject?.rootPath}
              cloudFiles={files}
              onJumpToMatch={handleJumpToSearchHit}
              replaceOpen={searchReplaceOpen}
              onToggleReplace={setSearchReplaceOpen}
              onReplaceCloud={handleReplaceCloud}
              onAfterReplace={(changed) => void handleRefreshOpenLocalTabs(changed)}
            />
          )}

          {activityTab === 'git' && (
            isLocalMode && localProject ? (
              <GitPanel
                key={`left-git-${localProject.rootPath || localProject.name}`}
                projectName={localProject.name}
                localRootPath={localProject.rootPath}
                refreshTrigger={gitRefreshTick}
                onOpenFile={handleOpenFileFromGit}
                onOpenFileDiff={(relPath, original, modified) => setGitDiffView({ relPath, original, modified })}
                onFilesChanged={() => void handleRefreshOpenLocalTabs()}
              />
            ) : (
              <div className="space-y-3 p-4 text-center text-xs text-slate-500 dark:text-zinc-400">
                <GitBranch className="mx-auto h-7 w-7 text-slate-400" />
                <p>打开本地项目文件夹后，即可在此直接查看 Git 变更、Diff、分支切换与 AI 生成提交信息。</p>
                <button
                  type="button"
                  onClick={() => void handleOpenLocalProject()}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  打开本地文件夹
                </button>
              </div>
            )
          )}
        </aside>

        {/* Left Drag Resize Handle */}
        <div
          style={{ display: floatFiles ? "none" : "block" }}
          onMouseDown={startResizeLeft}
          className="hidden w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-indigo-500/50 md:block"
          title="拖拽调整左侧边栏宽度"
        />

        {/* Center: Monaco Editor / Git Side-by-Side Diff + Bottom Resizable Terminal/Problems Drawer */}
        <section className="ide-editor flex min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-[#18181b]">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {gitDiffView ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="workspace-git-diff-editor">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex min-w-0 items-center gap-2">
                  <FileDiff className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="truncate font-mono font-semibold text-slate-800 dark:text-zinc-100">
                    {gitDiffView.relPath}
                  </span>
                  <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                    HEAD ↔ 工作区
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setGitDiffView(null)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                >
                  <X className="h-3 w-3" />
                  返回编辑器
                </button>
              </div>
              <div className="min-h-0 flex-1">
                <DiffEditor
                  height="100%"
                  language={monacoLanguage(extensionLanguage(gitDiffView.relPath))}
                  theme={theme === 'dark' ? 'argus-dark' : 'vs'}
                  original={gitDiffView.original}
                  modified={gitDiffView.modified}
                  options={{
                    readOnly: true,
                    renderSideBySide: true,
                    automaticLayout: true,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    fontSize: 13,
                  }}
                />
              </div>
            </div>
          ) : activeFile ? (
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
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setTabCtxMenu({ x: e.clientX, y: e.clientY, fileId: tab.fileId });
                        }}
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
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 px-2.5 py-1.5 dark:border-zinc-800">
                <div className="flex min-w-0 items-center gap-1.5">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  <span className="truncate font-mono text-[11px] text-slate-700 dark:text-zinc-200">
                    {activeFile.path ? `${activeFile.path}/` : ''}
                    {activeFile.filename}
                  </span>
                  {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title="未保存" />}
                  {selectedCode && (
                    <span className="hidden shrink-0 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700 sm:inline dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
                      L{selection!.startLine}-{selection!.endLine}
                    </span>
                  )}
                </div>
                <div className="ide-editor-actions flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleSymbolLookup('definition')}
                    disabled={symbolLoading}
                    title="转到定义 (F12)"
                    data-testid="workspace-goto-def-btn"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Crosshair className="h-3 w-3" />
                    定义
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleSplitEditor}
                    title="切换左右分屏编辑 (Ctrl+\)"
                    data-testid="workspace-split-editor-btn"
                    className={[
                      'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                      splitFileKey
                        ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                    ].join(' ')}
                  >
                    <Columns2 className="h-3 w-3" />
                    分屏
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleTabComplete}
                    title={tabCompleteOn ? 'Tab 行内 AI 补全已开启' : 'Tab 行内 AI 补全已关闭'}
                    data-testid="workspace-tab-complete-toggle"
                    className={[
                      'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                      tabCompleteOn
                        ? 'border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300'
                        : 'border-slate-200 bg-white text-slate-400 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500',
                    ].join(' ')}
                  >
                    <Zap className="h-3 w-3" />
                    Tab
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleReindexCodebase()}
                    disabled={reindexing}
                    title={reindexNote ?? '重建 @codebase 检索索引'}
                    data-testid="workspace-reindex-btn"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    {reindexing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Database className="h-3 w-3" />}
                    索引
                  </button>
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={() => setRulesOpen((v) => !v)}
                      title="项目规则 AGENTS.md"
                      data-testid="workspace-project-rules-btn"
                      className={[
                        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                        rulesActive
                          ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                          : 'border-slate-200 bg-white text-slate-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
                      ].join(' ')}
                    >
                      <ScrollText className="h-3 w-3" />
                      规则
                    </button>
                  )}
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={() => setComposerOpen((v) => !v)}
                      title="Composer 多文件编辑"
                      data-testid="workspace-composer-btn"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      <Layers className="h-3 w-3" />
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
                    className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300"
                  >
                    <Sparkles className="h-3 w-3" />
                    AI 编辑
                  </button>
                  <button
                    type="button"
                    disabled={!dirty || saving}
                    onClick={handleSave}
                    data-testid="workspace-save-btn"
                    title="保存 (Ctrl+S)"
                    className={[
                      'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium disabled:opacity-50',
                      isLocalMode
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                        : 'border-slate-200 bg-white text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200',
                    ].join(' ')}
                  >
                    {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                    保存
                  </button>
                  <button
                    type="button"
                    disabled={reviewSubmitting}
                    onClick={handleSubmitReview}
                    data-testid="workspace-review-btn"
                    title="提交 AI 代码审查"
                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {reviewSubmitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                    审查
                  </button>
                  {!isLocalMode && (
                    <button
                      type="button"
                      onClick={handleDeleteFile}
                      title="删除文件"
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-500 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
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

              {/* Git Merge Conflict Visual Resolver Bar */}
              <ConflictResolverBar
                relPath={activeFile.path ? `${activeFile.path}/${activeFile.filename}` : activeFile.filename}
                conflicts={activeConflicts}
                justCleared={conflictClearedFileId === activeFile.id}
                canStageResolved={Boolean(isLocalMode && localProject && localActiveEntry)}
                stagingResolved={stagingConflict}
                onJumpToConflict={handleJumpToConflict}
                onResolveOne={handleResolveConflictOne}
                onResolveAll={handleResolveConflictAll}
                onAskAiMerge={handleAskAiMergeConflict}
                onSaveAndMarkResolved={() => void handleSaveAndMarkConflictResolved()}
                onDismissCleared={() => {
                  hadConflictsFileRef.current = null;
                  setConflictClearedFileId(null);
                }}
              />

              {/* AI Inline Code Change Visual Highlight Bar */}
              {aiHighlightPreview && (
                <div
                  data-testid="workspace-ai-highlight-bar"
                  className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-gradient-to-r from-indigo-50 via-sky-50/80 to-emerald-50/70 px-3 py-1.5 text-xs dark:border-indigo-500/30 dark:from-indigo-500/15 dark:via-sky-500/10 dark:to-emerald-500/10"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                    <span className="truncate font-semibold text-indigo-800 dark:text-indigo-200">
                      {aiHighlightPreview.label}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 font-mono text-[10.5px] font-semibold dark:bg-zinc-900/80">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{aiHighlightPreview.addedCount}
                      </span>
                      <span className="text-rose-600 dark:text-rose-400">
                        -{aiHighlightPreview.removedCount}
                      </span>
                    </span>
                    <span className="hidden font-mono text-[10.5px] text-slate-500 sm:inline dark:text-zinc-400">
                      L{aiHighlightPreview.startLine}–L{aiHighlightPreview.endLine} 已在编辑器高亮
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="workspace-ai-highlight-diff-btn"
                      onClick={() =>
                        setGitDiffView({
                          relPath: aiHighlightPreview.relPath,
                          original: aiHighlightPreview.originalCode,
                          modified: aiHighlightPreview.proposedCode,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/30 dark:bg-zinc-900 dark:text-indigo-300"
                    >
                      <Columns2 className="h-3 w-3" />
                      分栏 Diff
                    </button>
                    <button
                      type="button"
                      data-testid="workspace-ai-highlight-accept-btn"
                      onClick={() => {
                        if (aiHighlightPreview.messageId) {
                          void handleWriteDecision(aiHighlightPreview.messageId, true);
                        } else {
                          applyCodeBlock(aiHighlightPreview.proposedCode, 'replace');
                        }
                        clearAiHighlight();
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                    >
                      <Check className="h-3 w-3" />
                      接受变更
                    </button>
                    <button
                      type="button"
                      data-testid="workspace-ai-highlight-dismiss-btn"
                      onClick={clearAiHighlight}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                    >
                      <X className="h-3 w-3" />
                      清除高亮
                    </button>
                  </div>
                </div>
              )}

              {/* Monaco + Split Editor + Cmd+K inline edit */}
              <div className="relative flex min-h-0 flex-1 overflow-hidden" data-testid="workspace-editor">
                <div className="relative min-h-0 min-w-0 flex-1">
                  <Editor
                    key={JSON.stringify([currentWorkspaceKey, activeFile.id])}
                    height="100%"
                    language={monacoLanguage(activeFile.language)}
                    theme={theme === 'dark' ? 'argus-dark' : 'vs'}
                    beforeMount={(m) => {
                      m.editor.defineTheme('argus-dark', {
                        base: 'vs-dark',
                        inherit: true,
                        rules: [],
                        colors: {
                          'editor.background': '#14151c',
                          'editorGutter.background': '#14151c',
                        },
                      });
                    }}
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
                      // Monaco's deferred word highlighter rejects on rapid model disposal.
                      occurrencesHighlight: 'off',
                      minimap: { enabled: !splitMeta },
                      automaticLayout: true,
                      scrollBeyondLastLine: false,
                      wordWrap: wordWrap ? 'on' : 'off',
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
                </div>

                {/* Right Split Editor Pane (VS Code Ctrl+\) */}
                {splitMeta && (
                  <div
                    data-testid="workspace-split-pane"
                    className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-slate-200 dark:border-zinc-800"
                  >
                    <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-2.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/60">
                      <select
                        value={splitMeta.key}
                        onChange={(e) => void openInSplitPane(e.target.value)}
                        className="min-w-0 max-w-60 truncate rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        {ideTreeFiles.slice(0, 120).map((f) => (
                          <option key={f.key} value={f.key}>
                            {f.path ? `${f.path}/${f.filename}` : f.filename}
                          </option>
                        ))}
                      </select>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {splitMeta.dirty && (
                          <span className="text-[10px] text-amber-600 dark:text-amber-400">● 未保存</span>
                        )}
                        <button
                          type="button"
                          onClick={() => setSplitFileKey(null)}
                          title="关闭分屏"
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="min-h-0 flex-1">
                      <Editor
                        key={JSON.stringify([currentWorkspaceKey, splitMeta.key])}
                        height="100%"
                        language={monacoLanguage(splitMeta.language)}
                        theme={theme === 'dark' ? 'argus-dark' : 'vs'}
                        value={splitMeta.buffer}
                        onChange={(value) => {
                          const next = value ?? '';
                          if (isLocalMode) {
                            updateLocalTab(splitMeta.key, (t) => ({ ...t, buffer: next, dirty: true }));
                          } else {
                            updateTab(splitMeta.key, (t) => ({ ...t, buffer: next, dirty: true }));
                          }
                        }}
                        options={{
                          fontSize: 13,
                          occurrencesHighlight: 'off',
                          minimap: { enabled: false },
                          automaticLayout: true,
                          scrollBeyondLastLine: false,
                          wordWrap: wordWrap ? 'on' : 'off',
                          tabSize: 4,
                          padding: { top: 10, bottom: 10 },
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Cross-file Symbol Definition / Reference Peek Drawer */}
                {symbolPanel && (
                  <div
                    data-testid="workspace-symbol-panel"
                    className="absolute right-3 bottom-3 left-3 z-20 flex max-h-56 flex-col overflow-hidden rounded-xl border border-indigo-200 bg-white/95 shadow-2xl backdrop-blur dark:border-indigo-500/30 dark:bg-[#14151c]/95"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 px-3 py-1.5 text-[11px] dark:border-zinc-800">
                      <span className="font-semibold text-slate-700 dark:text-zinc-200">
                        {symbolPanel.mode === 'definition' ? '符号定义' : '全部引用'}：
                        <code className="ml-1 font-mono text-indigo-600 dark:text-indigo-400">
                          {symbolPanel.symbol}
                        </code>
                        <span className="ml-2 font-normal text-slate-400">
                          ({symbolPanel.matches.length} 处{symbolPanel.truncated ? '，已截断' : ''})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setSymbolPanel(null)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/70">
                      {symbolPanel.matches.map((hit, idx) => {
                        const rel = hit.path ? `${hit.path}/${hit.filename}` : hit.filename;
                        return (
                          <div
                            key={`${rel}:${hit.line}:${idx}`}
                            className="flex items-center gap-2 px-3 py-1.5 text-[11px] hover:bg-slate-100/80 dark:hover:bg-zinc-800/70"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                handleJumpToSearchHit(hit);
                                setSymbolPanel(null);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              {hit.isDefinition && (
                                <span className="shrink-0 rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  定义
                                </span>
                              )}
                              <span className="shrink-0 font-mono font-medium text-slate-700 dark:text-zinc-200">
                                {rel}:{hit.line}
                              </span>
                              <span className="truncate font-mono text-slate-500 dark:text-zinc-400">
                                {hit.preview}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const targetKey = isLocalMode
                                  ? rel
                                  : files.find((f) => (f.path || '') === (hit.path || '') && f.filename === hit.filename)?.id;
                                if (targetKey) void openInSplitPane(targetKey);
                              }}
                              className="shrink-0 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-200 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-700"
                              title="在右侧分屏打开"
                            >
                              分屏
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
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

              {/* Editor empty fallback when no tab open */}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-8 text-center text-slate-400 dark:text-zinc-500">
              <FileCode2 className="h-10 w-10 text-indigo-500/70" />
              <div>
                <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                  {isLocalMode
                    ? `已打开本地项目「${localProject?.name}」`
                    : '打开项目，开始编辑'}
                </p>
                <p className="mt-1 max-w-md text-xs leading-relaxed">
                  {isLocalMode
                    ? '左侧目录树直接读写磁盘，标签页、未保存草稿和面板布局均已按项目自动缓存。'
                    : '选择文件夹后可直接编辑本地文件。保存会写回磁盘，使用 AI 时请先核对发送范围。'}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {!isLocalMode && (
                  <button
                    type="button"
                    onClick={() => void handleOpenLocalProject()}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    打开本地文件夹
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setQuickOpenVisible(true)}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  快速跳文件 (Ctrl+P)
                </button>
                <button
                  type="button"
                  onClick={() => setCommandPaletteOpen(true)}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  命令面板 (Ctrl+Shift+P)
                </button>
                {!isLocalMode && (
                  <button
                    type="button"
                    onClick={() => setNewFileOpen(true)}
                    className="rounded-lg border border-dashed border-slate-300 px-3.5 py-2 text-xs text-slate-500 hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-700 dark:text-zinc-400"
                  >
                    新建云端文件
                  </button>
                )}
              </div>

              {/* VS Code-style Recent Projects quick cards */}
              {recentWorkspaces.length > 0 && (
                <div className="mt-2 w-full max-w-lg rounded-xl border border-slate-200/80 bg-white/80 p-3 text-left dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-indigo-500" />
                      最近打开的项目（点击直接进入）
                    </span>
                    <span className="text-[10px] font-normal text-slate-400">{recentWorkspaces.length} 个缓存</span>
                  </div>
                  <div className="space-y-1">
                    {recentWorkspaces.slice(0, 6).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void handleOpenRecentWorkspace(item)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-zinc-800"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                          <span className="truncate font-mono font-medium text-slate-800 dark:text-zinc-100">
                            {item.name}
                          </span>
                          {item.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-500" />}
                        </div>
                        <span className="max-w-52 truncate font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                          {item.rootPath || '浏览器句柄'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid max-w-lg grid-cols-2 gap-x-6 gap-y-1 text-[11px] text-slate-400 sm:grid-cols-3 dark:text-zinc-500">
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Ctrl+P</kbd> 快速跳文件</span>
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Ctrl+Shift+P</kbd> 命令面板</span>
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Ctrl+Shift+F</kbd> 全局搜索</span>
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Ctrl+`</kbd> 底部终端</span>
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Ctrl+G</kbd> 转到行号</span>
                <span><kbd className="font-mono text-slate-600 dark:text-zinc-300">Alt+Z</kbd> 自动换行</span>
              </div>
            </div>
          )}
          </div>

          {/* Bottom Resizable Terminal Drawer (Cursor / Trae / VS Code style) */}
          {bottomTermOpen && (
            <>
              <div
                onMouseDown={startResizeBottom}
                className="h-1 shrink-0 cursor-row-resize bg-slate-200 transition-colors hover:bg-indigo-500 dark:bg-zinc-800"
                title="拖拽调整终端高度"
              />
              <div
                style={{ height: Math.min(bottomTermHeight, maxTerminal) }}
                className="flex shrink-0 flex-col overflow-hidden bg-slate-950"
              >
                <div className="flex h-7 shrink-0 items-center justify-between border-b border-slate-800 px-2 text-[11px] text-slate-300">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setBottomDrawerTab('terminal')}
                      data-testid="bottom-tab-terminal"
                      className={[
                        'inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-medium transition-colors',
                        bottomDrawerTab === 'terminal'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200',
                      ].join(' ')}
                    >
                      <TerminalSquare className="h-3.5 w-3.5 text-emerald-400" />
                      终端 {isLocalMode && localProject ? `· ${localProject.name}` : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => setBottomDrawerTab('problems')}
                      data-testid="bottom-tab-problems"
                      className={[
                        'inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-medium transition-colors',
                        bottomDrawerTab === 'problems'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200',
                      ].join(' ')}
                    >
                      <AlertCircle className={`h-3.5 w-3.5 ${problemsCount > 0 ? 'text-rose-400' : 'text-amber-400'}`} />
                      问题 (Problems)
                      {problemsCount > 0 && (
                        <span className="rounded-full bg-rose-500/20 px-1.5 font-mono text-[10px] text-rose-300">
                          {problemsCount}
                        </span>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBottomTermOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    title="关闭底部面板"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {bottomDrawerTab === 'problems' ? (
                  isLocalMode && localProject ? (
                    <ProblemsPanel
                      key={`bottom-problems-${localProject.rootPath || localProject.name}`}
                      projectName={localProject.name}
                      localRootPath={localProject.rootPath}
                      onJumpToProblem={handleJumpToProblem}
                      onAskAiFix={handleAskAiFixProblem}
                      onCountChange={setProblemsCount}
                    />
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-xs text-slate-400">
                      <span>打开本地项目文件夹后，可在此一键运行 TypeScript / Ruff / Pytest 诊断并交给 AI 修复。</span>
                      <button
                        type="button"
                        onClick={() => void handleOpenLocalProject()}
                        className="rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        打开本地文件夹
                      </button>
                    </div>
                  )
                ) : isLocalMode && localProject ? (
                  <TerminalPanel
                    key={`bottom-term-${localProject.rootPath || localProject.name}`}
                    projectName={localProject.name}
                    localRootPath={localProject.rootPath}
                  />
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-xs text-slate-400">
                    <span>打开本地项目文件夹后即可在底部终端直接运行 shell / pytest / npm 命令。</span>
                    <button
                      type="button"
                      onClick={() => void handleOpenLocalProject()}
                      className="rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      打开本地文件夹
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* Right Drag Resize Handle */}
        {showChat && !floatChat && (
          <div
            onMouseDown={startResizeRight}
            className="hidden w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-indigo-500/50 lg:block"
            title="拖拽调整右侧 AI 面板宽度"
          />
        )}

        {/* Right: AI Composer / Agent / Drawio Panel */}
        {showChat && (
        <aside
          data-testid="workspace-assistant"
          style={{ width: right }}
          className={(floatChat ? 'ide-drawer right-0 ' : '') + 'flex shrink-0 flex-col overflow-hidden border-l border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#14151a]'}
        >
          {floatChat && <button type="button" onClick={dismiss} className="shrink-0 self-end px-3 py-1 text-xs text-indigo-500">关闭助手 · Esc</button>}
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
            <TerminalPanel
              key={`terminal-${localProject.rootPath || localProject.name}`}
              projectName={localProject.name}
              localRootPath={localProject.rootPath}
            />
          )}

          {rightTab === 'git' && localProject && (
            <GitPanel
              key={`git-${localProject.rootPath || localProject.name}`}
              projectName={localProject.name}
              localRootPath={localProject.rootPath}
              refreshTrigger={gitRefreshTick}
              onOpenFile={handleOpenFileFromGit}
              onOpenFileDiff={(relPath, original, modified) => setGitDiffView({ relPath, original, modified })}
              onFilesChanged={() => void handleRefreshOpenLocalTabs()}
            />
          )}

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
              view={view}
              activeModel={activeModel}
              providers={llmProviders}
              selectedProviderId={selectedProviderId}
              onSelectProvider={(p) => void handleSelectProvider(p)}
              switchingProvider={switchingProvider}
              approvalMode={approvalMode}
              onApprovalModeChange={(nextMode) => {
                setApprovalMode(nextMode);
                notify(`沙盒审批已切换为「${APPROVAL_MODE_MAP[nextMode].label}」：${APPROVAL_MODE_MAP[nextMode].subtitle}`);
              }}
              agents={workspaceAgents}
              selectedAgentKey={selectedAgentKey}
              onSelectBuiltinAgent={(kind) => {
                setSelectedAgentKey('');
                setAgentMode(kind === 'agent');
                notify(kind === 'agent' ? '已切换到内置 Agent 模式' : '已切换到内置 Chat 问答模式');
              }}
              onSelectCustomAgent={(agent) => {
                setSelectedAgentKey(agent.key);
                setAgentMode(true);
                notify(`已切换智能体：${agent.icon} ${agent.name}`);
              }}
              onOpenCreateAgent={() => setCreateAgentOpen(true)}
              onDeleteCustomAgent={(agent) => void handleDeleteWorkspaceAgent(agent)}
              chatSession={chatSession}
              chatMessages={chatMessages}
              chatDraft={chatDraft}
              setChatDraft={setChatDraft}
              chatAttachments={chatAttachments}
              setChatAttachments={setChatAttachments}
              onAttachmentError={(msg) => notify(msg, 'err')}
              chatSending={chatSending}
              chatPhaseIndex={chatPhaseIndex}
              chatPhaseDetail={chatPhaseDetail}
              agentBusy={agentBusy}
              agentMode={agentMode}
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
              pendingCommands={pendingCommands}
              runningCommandId={runningCommandId}
              onCommandDecision={(id, approve) => void handleCommandDecision(id, approve)}
              currentEditorCode={buffer}
              currentSelectedCode={selection?.text ?? null}
              onPreviewCodeChange={(proposed, label, mode) =>
                triggerMonacoCodeHighlight(proposed, label, mode)
              }
              onOpenSideBySideDiff={(relPath, original, modified) =>
                setGitDiffView({ relPath, original, modified })
              }
              onPreviewAgentChange={(relPath, oldContent, newContent, messageId) =>
                triggerMonacoCodeHighlight(
                  newContent,
                  `Agent 修改预览 · ${relPath.split('/').pop() || relPath}`,
                  'full',
                  oldContent,
                  relPath,
                  messageId,
                )
              }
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
              onApplyCodeBlock={(code, mode) => {
                applyCodeBlock(code, mode);
                clearAiHighlight();
              }}
            />
          )}
        </aside>
        )}
      </div>

      {/* Classic IDE Bottom Status Bar (24px) */}
      <footer className="ide-status flex h-6 shrink-0 items-center justify-between border-t border-slate-200 bg-indigo-600 px-3 text-[11px] text-white/95 dark:border-zinc-800 dark:bg-[#181920] dark:text-zinc-300">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { revealFiles(); setActivityTab('git'); }}
            className="inline-flex items-center gap-1 hover:text-white"
            title="切换 Git 源代码管理面板"
          >
            <GitBranch className="h-3 w-3" />
            <span>{isLocalMode ? localProject?.name : '云端工作区'}</span>
          </button>
          <button
            type="button"
            onClick={() => setBottomTermOpen((v) => !v)}
            className="inline-flex items-center gap-1 hover:text-white"
            title="开关底部终端 (Ctrl+`)"
          >
            <TerminalSquare className="h-3 w-3" />
            <span>终端</span>
          </button>
          <span className="hidden opacity-80 sm:inline">
            {isLocalMode ? `${localEntries.length} 本地文件` : `${files.length} 云端文件`}
          </span>
        </div>
        <div className="flex items-center gap-3 font-mono text-[10px]">
          {dirtyCount > 1 && (
            <button
              type="button"
              onClick={() => void handleSaveAll()}
              className="rounded bg-white/15 px-1.5 py-0.5 text-white hover:bg-white/25"
              title="保存所有修改 (Ctrl+Alt+S)"
            >
              全部保存 ({dirtyCount})
            </button>
          )}
          {activeFile && (
            <>
              <span>{activeFile.language}</span>
              <button
                type="button"
                onClick={handleGoToLine}
                className="hover:underline"
                title="点击转到行号 (Ctrl+G)"
              >
                {buffer.split('\n').length} 行
              </button>
              <span>{dirty ? '● 未保存（已缓存草稿）' : isLocalMode ? '本地磁盘' : '已同步'}</span>
            </>
          )}
          <button
            type="button"
            onClick={() => setWordWrap((v) => !v)}
            className="inline-flex items-center gap-1 hover:underline"
            title="切换自动换行 (Alt+Z)"
          >
            <WrapText className="h-3 w-3" />
            <span>换行: {wordWrap ? '开' : '关'}</span>
          </button>
          <span>UTF-8</span>
          <span>{tabCompleteOn ? 'Tab 补全: 开' : 'Tab 补全: 关'}</span>
        </div>
      </footer>

      {/* Editor Tab Right-Click Context Menu */}
      {tabCtxMenu && (
        <div
          style={{
            left: `${Math.min(tabCtxMenu.x, window.innerWidth - 190)}px`,
            top: `${Math.min(tabCtxMenu.y, window.innerHeight - 180)}px`,
          }}
          data-testid="ide-tab-context-menu"
          className="fixed z-50 w-44 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-xl dark:border-zinc-700 dark:bg-[#1a1b22]"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              void openInSplitPane(tabCtxMenu.fileId);
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            在右侧分屏打开
          </button>
          <button
            type="button"
            onClick={() => {
              if (isLocalMode) closeLocalTab(tabCtxMenu.fileId);
              else closeTab(tabCtxMenu.fileId);
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            关闭标签页
          </button>
          <button
            type="button"
            onClick={() => {
              closeOtherTabs(tabCtxMenu.fileId);
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            关闭其他标签页
          </button>
          <button
            type="button"
            onClick={() => {
              closeTabsToRight(tabCtxMenu.fileId);
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            关闭右侧标签页
          </button>
          <button
            type="button"
            onClick={() => {
              closeAllTabs();
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            关闭全部标签页
          </button>
          <div className="my-1 border-t border-slate-100 dark:border-zinc-800" />
          <button
            type="button"
            onClick={() => {
              const target = isLocalMode
                ? tabCtxMenu.fileId
                : (() => {
                    const f = files.find((item) => item.id === tabCtxMenu.fileId);
                    return f ? (f.path ? `${f.path}/${f.filename}` : f.filename) : tabCtxMenu.fileId;
                  })();
              handleCopyRelPath(target);
              setTabCtxMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            复制文件路径
          </button>
        </div>
      )}

      {/* Quick Open Modal (Ctrl+P) */}
      <QuickOpenModal
        open={quickOpenVisible}
        files={ideTreeFiles}
        onClose={() => setQuickOpenVisible(false)}
        onSelect={handleOpenTreeFile}
      />

      {/* File Symbol Outline Modal (Ctrl+Shift+O) */}
      <OutlineModal
        open={outlineOpen}
        filename={activeFile?.filename || ''}
        language={activeFile?.language || ''}
        content={buffer}
        onSelectLine={(line) => {
          if (editorRef.current) {
            editorRef.current.revealLineInCenter(line);
            editorRef.current.setPosition({ lineNumber: line, column: 1 });
            editorRef.current.focus();
          }
        }}
        onClose={() => setOutlineOpen(false)}
      />

      {/* IDE Command Palette (Ctrl+Shift+P) */}
      <IdeCommandPalette
        open={commandPaletteOpen}
        commands={ideCommands}
        onClose={() => setCommandPaletteOpen(false)}
      />

      {/* Electron-safe Input / Confirm Modal (replaces window.prompt / window.confirm) */}
      <IdeInputModal
        dialog={promptDialog}
        onClose={() => setPromptDialog(null)}
      />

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

      {/* Create Custom Agent Modal + AI Smart-Generate Sub-Modal (Reference Image 5) */}
      <CreateAgentModal
        open={createAgentOpen}
        view={view}
        selectedProviderId={selectedProviderId}
        onClose={() => setCreateAgentOpen(false)}
        onCreated={(profile) => {
          void reloadWorkspaceAgents().then(() => {
            setSelectedAgentKey(profile.id);
            setAgentMode(true);
            notify(`已创建并切换到智能体「${profile.name}」`);
          });
        }}
      />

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
