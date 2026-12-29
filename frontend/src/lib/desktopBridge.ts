/**
 * Typed bridge for Electron desktop capabilities exposed via preload.js.
 * Always falls back gracefully (returns null) when running in a standard web browser.
 */

export type DesktopRunMode = 'local' | 'remote' | 'docker';
export type BackendRuntimeState = 'stopped' | 'starting' | 'running' | 'degraded' | 'error';
export type SandboxPresetId = 'read-only' | 'workspace-write' | 'full-access';

export interface DesktopPublicConfig {
  mode: DesktopRunMode;
  remoteUrl: string;
  projectRoot: string;
  pythonPath: string;
  minimizeToTray: boolean;
  disableHardwareAcceleration?: boolean;
  sandboxPreset?: SandboxPresetId;
  requireCommandApproval?: boolean;
  lastWorkspacePath: string;
  recentWorkspaces: string[];
  dataDir: string;
  logDir: string;
}

export interface DesktopBackendStatus {
  state: BackendRuntimeState;
  mode: DesktopRunMode;
  backendUrl: string | null;
  lastError: string | null;
  restartCount: number;
  pythonExe: string | null;
  recentLogs: string[];
}

export interface DesktopProfileItem {
  name: string;
  description: string;
  createdAt: string | null;
  dir: string;
  dbSizeBytes: number;
  isActive: boolean;
  isLastKnownGood: boolean;
  isDefault: boolean;
}

export interface DesktopProfileSummary {
  active: string;
  lastKnownGood: string;
  pending: string | null;
  lastRollbackReason: string | null;
  profiles: DesktopProfileItem[];
}

export interface DesktopPluginSettingField {
  key: string;
  label: string;
  type: 'boolean' | 'string' | 'number' | 'select';
  default: unknown;
  description?: string;
  min?: number;
  max?: number;
  options?: string[];
}

export interface DesktopPluginSidebarEntry {
  pluginId: string;
  label: string;
  title: string;
  panelPath: string;
}

export interface DesktopPluginItem {
  id: string;
  name: string;
  packageName: string;
  version: string;
  description: string;
  author: string;
  protocol: string;
  source: 'builtin' | 'external';
  installMode: string;
  sourceDir: string | null;
  immutable: boolean;
  mutable: boolean;
  status: 'active' | 'disabled' | 'error' | 'compat-degraded' | 'safe-mode-skipped';
  error: string | null;
  sidebar: DesktopPluginSidebarEntry | null;
  settingsSchema: DesktopPluginSettingField[];
  settings: Record<string, unknown>;
  toolNames: Array<{ name: string; description: string }>;
  routePaths: string[];
  promptCount: number;
}

export interface DesktopPluginTogglePreview {
  previewId: string;
  action: 'enable' | 'disable';
  pluginId: string;
  pluginName: string;
  profileName: string;
  expiresAt: number;
  expiresAtIso: string;
}

export interface DesktopSandboxPreset {
  id: SandboxPresetId;
  label: string;
  description: string;
  allowWriteFiles: boolean;
  allowGitWrite: boolean;
  allowShellExec: boolean;
}

export interface DesktopSandboxState {
  presetId: SandboxPresetId;
  preset: DesktopSandboxPreset;
  presets: DesktopSandboxPreset[];
  requireCommandApproval: boolean;
  preferredShell: string;
  auditLog: Array<{
    ts: string;
    action: string;
    command?: string;
    target?: string;
    cwd?: string;
    decision: string;
    reason?: string;
  }>;
}

export interface DesktopDiagnosticsResult {
  ok: boolean;
  archivePath: string;
  filename: string;
  sizeBytes: number;
  entryCount: number;
  exportedAt: string;
}

export interface DesktopUpdaterStatus {
  currentVersion: string;
  repo: string;
  checking: boolean;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  lastResult: {
    status: 'update-available' | 'up-to-date' | 'error';
    latestVersion?: string;
    releaseName?: string;
    releaseUrl?: string;
    downloadUrl?: string;
    publishedAt?: string | null;
    notes?: string;
    error?: string;
  } | null;
}

export interface DesktopInfo {
  isDesktop: true;
  safeMode?: boolean;
  version: string;
  electronVersion: string;
  platform: string;
  config: DesktopPublicConfig;
  backend: DesktopBackendStatus;
  profile?: DesktopProfileSummary;
  sandbox?: DesktopSandboxState;
  gatewayOrigin: string;
}

export interface DesktopPickDirectoryResult {
  canceled: boolean;
  rootPath?: string;
  name?: string;
}

export interface DesktopWalkEntry {
  path: string;
  filename: string;
  language: string;
  size: number;
}

export interface DesktopExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  returncode: number;
}

export interface DesktopMcpToolItem {
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface DesktopMcpServerItem {
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  url: string;
  enabled: boolean;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error: string | null;
  tools: DesktopMcpToolItem[];
}

export interface DesktopTermStreamEvent {
  sessionId: string;
  stream: 'stdout' | 'stderr' | 'exit';
  data?: string;
  code?: number;
}

export interface DesktopSpeechEvent {
  type: 'ready' | 'interim' | 'final' | 'error' | 'end';
  text?: string;
  recognizer?: string;
  message?: string;
  reason?: string;
}

export interface DesktopSpeechBridge {
  start(lang?: string): Promise<{ ok: boolean; pid?: number; error?: string }>;
  stop(): Promise<{ ok: boolean; stopped?: boolean }>;
  onEvent(callback: (event: DesktopSpeechEvent) => void): () => void;
}

export interface ArgusDesktopAPI {
  isDesktop: true;
  platform: string;
  getInfo(): Promise<DesktopInfo>;
  getConfig(): Promise<DesktopPublicConfig>;
  updateConfigAndReconnect(
    patch: Partial<{
      mode: DesktopRunMode;
      remoteUrl: string;
      projectRoot: string;
      pythonPath: string;
      minimizeToTray: boolean;
    }>,
  ): Promise<DesktopPublicConfig>;
  restartBackend(): Promise<{ ok: boolean; error?: string; status: DesktopBackendStatus }>;
  openLogsDir(): Promise<{ ok: boolean; dir: string }>;
  openDataDir(): Promise<{ ok: boolean; dir: string }>;
  getRecentLogs(): Promise<{ main: string[]; backend: string[] }>;
  onBackendState(callback: (status: DesktopBackendStatus) => void): () => void;
  onNavigate(callback: (routePath: string) => void): () => void;

  fs: {
    pickDirectory(): Promise<DesktopPickDirectoryResult>;
    authorizeSavedDirectory(dirPath: string): Promise<{ ok: boolean; rootPath: string; name: string }>;
    walkDirectory(rootPath: string): Promise<{ entries: DesktopWalkEntry[]; skipped: number; rootPath: string }>;
    listDir(
      rootPath: string,
      relDir?: string,
    ): Promise<{
      items: Array<{
        kind: 'directory' | 'file';
        name: string;
        filename?: string;
        relPath: string;
        path: string;
        language?: string;
        size?: number;
        ignored?: boolean;
      }>;
      relDir: string;
    }>;
    createFolder(rootPath: string, relPath: string): Promise<{ ok: boolean }>;
    deleteEntry(rootPath: string, relPath: string): Promise<{ ok: boolean }>;
    renameEntry(rootPath: string, fromRelPath: string, toRelPath: string): Promise<{ ok: boolean }>;
    searchContent(
      rootPath: string,
      query: string,
      opts?: { maxMatches?: number; caseSensitive?: boolean },
    ): Promise<{
      matches: Array<{
        path: string;
        filename: string;
        language: string;
        line: number;
        column: number;
        preview: string;
      }>;
      truncated: boolean;
    }>;
    replaceInWorkspace(
      rootPath: string,
      query: string,
      replacement: string,
      opts?: { caseSensitive?: boolean; maxFiles?: number },
    ): Promise<{ filesChanged: number; replacements: number; files: string[] }>;
    findSymbol(
      rootPath: string,
      symbol: string,
      mode?: 'definition' | 'references',
      opts?: { maxResults?: number },
    ): Promise<{
      matches: Array<{
        path: string;
        filename: string;
        language: string;
        line: number;
        column: number;
        preview: string;
        isDefinition: boolean;
      }>;
      truncated: boolean;
    }>;
    readFile(rootPath: string, relDir: string, filename: string): Promise<string>;
    writeFile(rootPath: string, relDir: string, filename: string, content: string): Promise<{ ok: boolean }>;
    getLastWorkspace(): Promise<{ rootPath: string; name: string } | null>;
    clearLastWorkspace(): Promise<{ ok: boolean }>;
    listRecentWorkspaces(): Promise<
      Array<{
        rootPath: string;
        name: string;
        lastOpenedAt: string | null;
        pinned: boolean;
        exists: boolean;
      }>
    >;
    openRecentWorkspace(dirPath: string): Promise<{ ok: boolean; rootPath: string; name: string }>;
    removeRecentWorkspace(
      dirPath: string,
    ): Promise<
      Array<{
        rootPath: string;
        name: string;
        lastOpenedAt: string | null;
        pinned: boolean;
        exists: boolean;
      }>
    >;
    pinRecentWorkspace(
      dirPath: string,
    ): Promise<
      Array<{
        rootPath: string;
        name: string;
        lastOpenedAt: string | null;
        pinned: boolean;
        exists: boolean;
      }>
    >;
    loadWorkspaceCache(workspaceKey: string): Promise<Record<string, unknown> | null>;
    saveWorkspaceCache(workspaceKey: string, state: Record<string, unknown>): Promise<{ ok: boolean }>;
    clearWorkspaceCache(workspaceKey: string): Promise<{ ok: boolean }>;
    loadCheckpoints(workspaceKey: string): Promise<unknown[]>;
    saveCheckpoints(workspaceKey: string, checkpoints: unknown[]): Promise<{ ok: boolean; count: number }>;
  };

  git: {
    run(action: string, cwd: string, extra?: Record<string, unknown>): Promise<DesktopExecResult>;
  };

  terminal: {
    exec(command: string, cwd: string): Promise<DesktopExecResult>;
    startStream(sessionId: string, command: string, cwd: string): Promise<{ ok: boolean; pid: number }>;
    writeStream(sessionId: string, data: string): Promise<{ ok: boolean; error?: string }>;
    killStream(sessionId: string): Promise<{ ok: boolean; killed: boolean }>;
    onStreamEvent(callback: (event: DesktopTermStreamEvent) => void): () => void;
  };

  plugins: {
    list(): Promise<DesktopPluginItem[]>;
    previewToggle(pluginId: string, action: 'enable' | 'disable'): Promise<DesktopPluginTogglePreview>;
    executeToggle(previewId: string): Promise<{ ok: boolean; plugins: DesktopPluginItem[] }>;
    pickAndInstallDirectory(opts?: { link?: boolean }): Promise<{ canceled: boolean; pluginId?: string; plugins?: DesktopPluginItem[] }>;
    pickAndInstallZip(): Promise<{ canceled: boolean; pluginId?: string; plugins?: DesktopPluginItem[] }>;
    installDirectory(dirPath: string, opts?: { link?: boolean }): Promise<{ ok: boolean; pluginId: string; plugins: DesktopPluginItem[] }>;
    uninstall(pluginId: string): Promise<{ ok: boolean; pluginId: string; plugins: DesktopPluginItem[] }>;
    updateSettings(pluginId: string, patch: Record<string, unknown>): Promise<{ ok: boolean; settings: Record<string, unknown>; plugins: DesktopPluginItem[] }>;
    reload(): Promise<DesktopPluginItem[]>;
    getSidebarEntries(): Promise<DesktopPluginSidebarEntry[]>;
    getAgentContext(): Promise<{
      tools: Array<{ pluginId: string; name: string; description: string }>;
      prompts: Array<{ pluginId: string; name: string; order: number; text: string }>;
    }>;
    invokeTool(toolName: string, args?: Record<string, unknown>): Promise<{ ok: boolean; pluginId: string; toolName: string; result: unknown }>;
    onChanged(callback: (plugins: DesktopPluginItem[]) => void): () => void;
  };

  profiles: {
    list(): Promise<DesktopProfileSummary>;
    create(name: string, opts?: { description?: string; cloneFrom?: string }): Promise<DesktopProfileSummary>;
    select(name: string): Promise<DesktopProfileSummary>;
    delete(name: string): Promise<DesktopProfileSummary>;
  };

  sandbox: {
    get(): Promise<DesktopSandboxState>;
    set(patch: Partial<{ presetId: SandboxPresetId; requireCommandApproval: boolean }>): Promise<DesktopSandboxState>;
  };

  diagnostics: {
    export(): Promise<DesktopDiagnosticsResult>;
  };

  updater: {
    getStatus(): Promise<DesktopUpdaterStatus>;
    checkNow(): Promise<DesktopUpdaterStatus>;
    setAutoCheck(enabled: boolean): Promise<DesktopUpdaterStatus>;
    openRelease(url: string): Promise<{ ok: boolean }>;
  };

  mcp: {
    list(): Promise<DesktopMcpServerItem[]>;
    getConfigPath(): Promise<string>;
    getRawJson(): Promise<string>;
    importRawJson(jsonText: string): Promise<DesktopMcpServerItem[]>;
    saveServer(
      name: string,
      spec: {
        transport?: 'stdio' | 'http';
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        enabled?: boolean;
      },
    ): Promise<DesktopMcpServerItem[]>;
    removeServer(name: string): Promise<DesktopMcpServerItem[]>;
    connect(name: string): Promise<DesktopMcpServerItem[]>;
    disconnect(name: string): Promise<DesktopMcpServerItem[]>;
    callTool(
      serverName: string,
      toolName: string,
      args?: Record<string, unknown>,
    ): Promise<{ ok: boolean; serverName: string; toolName: string; result: unknown }>;
  };

  speech?: DesktopSpeechBridge;
}

export interface ArgusStandaloneAPI {
  isStandalone: true;
  platform: string;
  auth?: {
    getCachedSession(): Promise<{ token: string | null; username: string; remember: boolean }>;
    saveCachedSession(payload: { token: string | null; username: string; remember: boolean }): Promise<{ ok: boolean }>;
    clearCachedSession(): Promise<{ ok: boolean }>;
  };
  getApprovedPath(projectName: string): Promise<string | null>;
  pickDirectory(): Promise<DesktopPickDirectoryResult>;
  terminal: {
    exec(command: string, cwd: string): Promise<DesktopExecResult>;
    startStream(sessionId: string, command: string, cwd: string): Promise<{ ok: boolean; pid: number }>;
    writeStream(sessionId: string, data: string): Promise<{ ok: boolean; error?: string }>;
    killStream(sessionId: string): Promise<{ ok: boolean; killed: boolean }>;
    onStreamEvent(callback: (event: DesktopTermStreamEvent) => void): () => void;
  };
  git: {
    run(action: string, cwd: string, extra?: Record<string, unknown>): Promise<DesktopExecResult>;
  };
  speech?: DesktopSpeechBridge;
}

declare global {
  interface Window {
    argusDesktop?: ArgusDesktopAPI;
    argusStandalone?: ArgusStandaloneAPI;
  }
}

export function getDesktopBridge(): ArgusDesktopAPI | null {
  if (typeof window !== 'undefined' && window.argusDesktop && window.argusDesktop.isDesktop) {
    return window.argusDesktop;
  }
  return null;
}

export function getStandaloneBridge(): ArgusStandaloneAPI | null {
  if (typeof window !== 'undefined' && window.argusStandalone && window.argusStandalone.isStandalone) {
    return window.argusStandalone;
  }
  return null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}

export function openPluginPanelOverlay(entry: { title: string; panelPath: string }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('argus:open-plugin-panel', { detail: entry }));
}
