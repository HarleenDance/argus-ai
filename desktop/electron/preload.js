'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

// Splash screen bridge (boot & recovery controls)
contextBridge.exposeInMainWorld('argusBoot', {
  onStatus: (callback) => subscribe('boot:status', callback),
  onError: (callback) => subscribe('boot:error', callback),
  retry: () => ipcRenderer.invoke('boot:retry'),
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  updateConfigAndRetry: (patch) => ipcRenderer.invoke('boot:update-and-retry', patch),
  openLogsDir: () => ipcRenderer.invoke('desktop:open-logs-dir'),
  getRecentLogs: () => ipcRenderer.invoke('desktop:get-recent-logs'),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
});

// Main application desktop bridge (strictly allowlisted IPC)
contextBridge.exposeInMainWorld('argusDesktop', {
  isDesktop: true,
  platform: process.platform,

  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  updateConfigAndReconnect: (patch) => ipcRenderer.invoke('desktop:update-config-reconnect', patch),
  restartBackend: () => ipcRenderer.invoke('desktop:restart-backend'),
  openLogsDir: () => ipcRenderer.invoke('desktop:open-logs-dir'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  getRecentLogs: () => ipcRenderer.invoke('desktop:get-recent-logs'),
  onBackendState: (callback) => subscribe('desktop:backend-state', callback),
  onNavigate: (callback) => subscribe('desktop:navigate', callback),

  fs: {
    pickDirectory: () => ipcRenderer.invoke('fs:pick-directory'),
    authorizeSavedDirectory: (dirPath) => ipcRenderer.invoke('fs:authorize-saved', dirPath),
    walkDirectory: (rootPath) => ipcRenderer.invoke('fs:walk-directory', rootPath),
    listDir: (rootPath, relDir) => ipcRenderer.invoke('fs:list-dir', { rootPath, relDir }),
    createFolder: (rootPath, relPath) => ipcRenderer.invoke('fs:create-folder', { rootPath, relPath }),
    deleteEntry: (rootPath, relPath) => ipcRenderer.invoke('fs:delete-entry', { rootPath, relPath }),
    renameEntry: (rootPath, fromRelPath, toRelPath) =>
      ipcRenderer.invoke('fs:rename-entry', { rootPath, fromRelPath, toRelPath }),
    searchContent: (rootPath, query, opts) =>
      ipcRenderer.invoke('fs:search-content', { rootPath, query, opts }),
    findSymbol: (rootPath, symbol, mode, opts) =>
      ipcRenderer.invoke('fs:find-symbol', { rootPath, symbol, mode, opts }),
    replaceInWorkspace: (rootPath, query, replacement, opts) =>
      ipcRenderer.invoke('fs:replace-in-workspace', { rootPath, query, replacement, opts }),
    readFile: (rootPath, relDir, filename) =>
      ipcRenderer.invoke('fs:read-file', { rootPath, relDir, filename }),
    writeFile: (rootPath, relDir, filename, content) =>
      ipcRenderer.invoke('fs:write-file', { rootPath, relDir, filename, content }),
    getLastWorkspace: () => ipcRenderer.invoke('fs:get-last-workspace'),
    clearLastWorkspace: () => ipcRenderer.invoke('fs:clear-last-workspace'),
    listRecentWorkspaces: () => ipcRenderer.invoke('fs:list-recent-workspaces'),
    openRecentWorkspace: (dirPath) => ipcRenderer.invoke('fs:open-recent-workspace', dirPath),
    removeRecentWorkspace: (dirPath) => ipcRenderer.invoke('fs:remove-recent-workspace', dirPath),
    pinRecentWorkspace: (dirPath) => ipcRenderer.invoke('fs:pin-recent-workspace', dirPath),
    loadWorkspaceCache: (workspaceKey) => ipcRenderer.invoke('fs:load-workspace-cache', workspaceKey),
    saveWorkspaceCache: (workspaceKey, state) =>
      ipcRenderer.invoke('fs:save-workspace-cache', { workspaceKey, state }),
    clearWorkspaceCache: (workspaceKey) => ipcRenderer.invoke('fs:clear-workspace-cache', workspaceKey),
    loadCheckpoints: (workspaceKey) => ipcRenderer.invoke('fs:load-checkpoints', workspaceKey),
    saveCheckpoints: (workspaceKey, checkpoints) =>
      ipcRenderer.invoke('fs:save-checkpoints', { workspaceKey, checkpoints }),
  },

  git: {
    run: (action, cwd, extra) => ipcRenderer.invoke('git:run', { action, cwd, extra }),
  },

  terminal: {
    exec: (command, cwd) => ipcRenderer.invoke('term:exec', { command, cwd }),
    startStream: (sessionId, command, cwd) =>
      ipcRenderer.invoke('term:start-stream', { sessionId, command, cwd }),
    writeStream: (sessionId, data) =>
      ipcRenderer.invoke('term:write-stream', { sessionId, data }),
    killStream: (sessionId) => ipcRenderer.invoke('term:kill-stream', { sessionId }),
    onStreamEvent: (callback) => subscribe('term:stream-event', callback),
  },

  // --- DSH Desktop Parity Modules ---
  plugins: {
    list: () => ipcRenderer.invoke('plugins:list'),
    previewToggle: (pluginId, action) => ipcRenderer.invoke('plugins:preview-toggle', { pluginId, action }),
    executeToggle: (previewId) => ipcRenderer.invoke('plugins:execute-toggle', { previewId }),
    pickAndInstallDirectory: (opts) => ipcRenderer.invoke('plugins:pick-install-dir', opts || {}),
    pickAndInstallZip: () => ipcRenderer.invoke('plugins:pick-install-zip'),
    installDirectory: (dirPath, opts) => ipcRenderer.invoke('plugins:install-dir', { dirPath, ...(opts || {}) }),
    uninstall: (pluginId) => ipcRenderer.invoke('plugins:uninstall', { pluginId }),
    updateSettings: (pluginId, patch) => ipcRenderer.invoke('plugins:update-settings', { pluginId, patch }),
    reload: () => ipcRenderer.invoke('plugins:reload'),
    getSidebarEntries: () => ipcRenderer.invoke('plugins:sidebar-entries'),
    getAgentContext: () => ipcRenderer.invoke('plugins:agent-context'),
    invokeTool: (toolName, args) => ipcRenderer.invoke('plugins:invoke-tool', { toolName, args }),
    onChanged: (callback) => subscribe('plugins:changed', callback),
  },

  profiles: {
    list: () => ipcRenderer.invoke('profiles:list'),
    create: (name, opts) => ipcRenderer.invoke('profiles:create', { name, ...(opts || {}) }),
    select: (name) => ipcRenderer.invoke('profiles:select', { name }),
    delete: (name) => ipcRenderer.invoke('profiles:delete', { name }),
  },

  sandbox: {
    get: () => ipcRenderer.invoke('sandbox:get'),
    set: (patch) => ipcRenderer.invoke('sandbox:set', patch),
  },

  diagnostics: {
    export: () => ipcRenderer.invoke('diagnostics:export'),
  },

  updater: {
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    checkNow: () => ipcRenderer.invoke('updater:check-now'),
    setAutoCheck: (enabled) => ipcRenderer.invoke('updater:set-auto-check', { enabled }),
    openRelease: (url) => ipcRenderer.invoke('updater:open-release', { url }),
  },

  // --- Standard MCP (Model Context Protocol) Client ---
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    getConfigPath: () => ipcRenderer.invoke('mcp:get-config-path'),
    getRawJson: () => ipcRenderer.invoke('mcp:get-raw-json'),
    importRawJson: (jsonText) => ipcRenderer.invoke('mcp:import-raw-json', { jsonText }),
    saveServer: (name, spec) => ipcRenderer.invoke('mcp:save-server', { name, spec }),
    removeServer: (name) => ipcRenderer.invoke('mcp:remove-server', { name }),
    connect: (name) => ipcRenderer.invoke('mcp:connect', { name }),
    disconnect: (name) => ipcRenderer.invoke('mcp:disconnect', { name }),
    callTool: (serverName, toolName, args) =>
      ipcRenderer.invoke('mcp:call-tool', { serverName, toolName, args }),
  },
});
