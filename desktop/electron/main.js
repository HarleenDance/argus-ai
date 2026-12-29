'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');

const logger = require('./logger');
const { DesktopConfig } = require('./config');
const { BackendManager } = require('./backendManager');
const { DesktopGateway } = require('./gateway');
const { LocalBridge } = require('./localBridge');
const { ProfileManager } = require('./profileManager');
const { PluginRuntime } = require('./pluginRuntime');
const { SandboxPolicy } = require('./sandboxPolicy');
const { exportDiagnosticsBundle } = require('./diagnostics');
const { DesktopUpdater } = require('./updater');
const { McpManager } = require('./mcpManager');
const { killAllTracked, killAllTrackedSync } = require('./processTree');

const DEFAULT_PROJECT_ROOT = app.isPackaged
  ? process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath)
  : path.resolve(__dirname, '../..');

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const IS_SAFE_MODE =
  process.argv.includes('--safe-mode') || process.env.ARGUS_SAFE_MODE === '1';

let mainWindow = null;
let tray = null;
let config = null;
let profileManager = null;
let pluginRuntime = null;
let sandboxPolicy = null;
let backendManager = null;
let gateway = null;
let localBridge = null;
let mcpManager = null;
let updater = null;
let isQuitting = false;
let bootGeneration = 0;
let cleanupPromise = null;
let gpuCrashCount = 0;

// Allow isolated userData directory for automated verification without touching real user data.
if (process.env.ARGUS_USER_DATA_DIR && process.env.ARGUS_USER_DATA_DIR.trim()) {
  try {
    fs.mkdirSync(process.env.ARGUS_USER_DATA_DIR.trim(), { recursive: true });
    app.setPath('userData', process.env.ARGUS_USER_DATA_DIR.trim());
  } catch {
    // ignore invalid override
  }
}

// Pre-read hardware acceleration preference before app.whenReady() (Electron requirement).
try {
  const preCfgPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(preCfgPath)) {
    const raw = JSON.parse(fs.readFileSync(preCfgPath, 'utf8'));
    if (raw && raw.disableHardwareAcceleration === true) {
      app.disableHardwareAcceleration();
    }
  }
} catch {
  // ignore pre-boot config parse failure
}

// Enforce single instance to avoid duplicate SQLite writers or conflicting state.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// ---------------------------------------------------------------------------
// Global crash & exception guards (never silently swallow; always log)
// ---------------------------------------------------------------------------

process.on('uncaughtException', (err) => {
  logger.error('main', 'Uncaught exception in main process', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('main', 'Unhandled promise rejection in main process', reason);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveStaticDir() {
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'frontend-dist'));
  }
  const projectRoot = config?.get()?.project_root;
  if (projectRoot) {
    candidates.push(path.join(projectRoot, 'frontend', 'dist'));
  }
  candidates.push(path.resolve(__dirname, '../../frontend/dist'));

  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function sendBootStatus(text) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('boot:status', String(text || ''));
  }
}

function sendBootError(text) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('boot:error', text);
  }
}

function sendBackendState(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:backend-state', status);
  }
}

function sendPluginsChanged(plugins) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('plugins:changed', plugins);
  }
}

function navigateRenderer(routePath) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('desktop:navigate', routePath);
  }
}

function computeSafeBounds(saved) {
  const width = Math.max(1024, Number(saved?.width) || 1440);
  const height = Math.max(640, Number(saved?.height) || 900);
  const base = { width, height };

  if (typeof saved?.x === 'number' && typeof saved?.y === 'number') {
    const displays = screen.getAllDisplays();
    const visible = displays.some((disp) => {
      const area = disp.workArea;
      const overlapX = saved.x < area.x + area.width - 80 && saved.x + width > area.x + 80;
      const overlapY = saved.y < area.y + area.height - 60 && saved.y + height > area.y + 40;
      return overlapX && overlapY;
    });
    if (visible) {
      base.x = saved.x;
      base.y = saved.y;
    }
  }
  return base;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function loadAppIcon() {
  const pngPath = path.resolve(__dirname, '../assets/icon.png');
  if (fs.existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath);
    if (!img.isEmpty()) return img;
  }
  return buildFallbackTrayIcon();
}

function buildFallbackTrayIcon() {
  const w = 16;
  const h = 16;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * (w * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x += 1) {
      const idx = rowStart + 1 + x * 4;
      const inBorder = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const isCorner = (x === 0 || x === w - 1) && (y === 0 || y === h - 1);
      if (isCorner) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
      } else if (inBorder) {
        raw[idx] = 99;
        raw[idx + 1] = 102;
        raw[idx + 2] = 241;
        raw[idx + 3] = 255;
      } else {
        const isA =
          (y >= 4 && y <= 11 && (x === 7 - Math.floor((y - 4) / 2) || x === 8 + Math.floor((y - 4) / 2))) ||
          (y === 9 && x >= 6 && x <= 9);
        if (isA) {
          raw[idx] = 255;
          raw[idx + 1] = 255;
          raw[idx + 2] = 255;
          raw[idx + 3] = 255;
        } else {
          raw[idx] = 79;
          raw[idx + 1] = 70;
          raw[idx + 2] = 229;
          raw[idx + 3] = 255;
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}

function doExportDiagnostics({ reveal = true } = {}) {
  const res = exportDiagnosticsBundle({
    userDataDir: app.getPath('userData'),
    logDir: logger.getLogDir(),
    appVersion: app.getVersion(),
    configSummary: config?.getPublicConfig(),
    backendStatus: backendManager?.getStatus(),
    profileSummary: profileManager?.getSummary(),
    pluginInventory: pluginRuntime?.listPlugins(),
    sandboxPolicy: sandboxPolicy?.getState(),
  });
  if (reveal && res.archivePath) {
    shell.showItemInFolder(res.archivePath);
  }
  return res;
}

function refreshTrayMenu() {
  if (!tray) return;
  try {
    const profileSummary = profileManager?.getSummary();
    const profileSubmenu = (profileSummary?.profiles || []).map((p) => ({
      label: p.isDefault ? `${p.name}（默认）` : p.name,
      type: 'radio',
      checked: p.isActive,
      click: () => {
        if (!p.isActive) {
          void switchActiveProfile(p.name);
        }
      },
    }));

    const contextMenu = Menu.buildFromTemplate([
      {
        label: '显示主窗口',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow();
            void bootstrapApp();
          }
        },
      },
      {
        label: '打开桌面插件中心',
        click: () => navigateRenderer('/desktop-plugins'),
      },
      { type: 'separator' },
      {
        label: `当前 Profile：${profileSummary?.active || 'desktop'}`,
        submenu: profileSubmenu,
      },
      {
        label: '导出脱敏诊断包 (.zip)',
        click: () => {
          try {
            doExportDiagnostics({ reveal: true });
          } catch (err) {
            logger.error('diagnostics', 'Tray diagnostics export failed', err);
          }
        },
      },
      {
        label: '检查应用更新',
        click: async () => {
          const st = await updater?.checkNow();
          if (st?.lastResult?.status === 'update-available' && mainWindow && !mainWindow.isDestroyed()) {
            const pick = dialog.showMessageBoxSync(mainWindow, {
              type: 'info',
              title: '发现新版本',
              message: `发现 Argus AI 新版本 v${st.lastResult.latestVersion}（当前 v${st.currentVersion}）`,
              buttons: ['前往下载页', '稍后'],
              defaultId: 0,
            });
            if (pick === 0 && st.lastResult.releaseUrl) {
              void shell.openExternal(st.lastResult.releaseUrl);
            }
          }
        },
      },
      { type: 'separator' },
      {
        label: '重启本地服务',
        click: () => void restartBackendAndReload(),
      },
      {
        label: '打开日志目录',
        click: () => {
          const dir = logger.getLogDir();
          if (dir) void shell.openPath(dir);
        },
      },
      { type: 'separator' },
      {
        label: '完全退出 Argus AI',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(contextMenu);
  } catch (err) {
    logger.warn('tray', 'Failed to refresh tray menu', err);
  }
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(loadAppIcon().resize({ width: 16, height: 16 }));
    tray.setToolTip(`Argus AI Desktop${IS_SAFE_MODE ? ' (安全模式)' : ''}`);
    refreshTrayMenu();
    tray.on('double-click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    logger.warn('tray', 'Failed to create system tray icon', err);
  }
}

function createApplicationMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开桌面插件与环境中心',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => navigateRenderer('/desktop-plugins'),
        },
        { type: 'separator' },
        {
          label: '退出',
          accelerator: 'Alt+F4',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载页面' },
        { role: 'forceReload', label: '强制刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '服务与诊断',
      submenu: [
        {
          label: '重启本地后端服务',
          click: () => void restartBackendAndReload(),
        },
        {
          label: '导出脱敏诊断包 (.zip)',
          click: () => {
            try {
              doExportDiagnostics({ reveal: true });
            } catch (err) {
              logger.error('diagnostics', 'Menu diagnostics export failed', err);
            }
          },
        },
        {
          label: '打开日志目录',
          click: () => {
            const dir = logger.getLogDir();
            if (dir) void shell.openPath(dir);
          },
        },
        {
          label: '打开当前 Profile 数据目录',
          click: () => {
            if (profileManager) void shell.openPath(profileManager.getProfileDataDir());
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const savedBounds = config.get().windowBounds;
  const safeBounds = computeSafeBounds(savedBounds);

  mainWindow = new BrowserWindow({
    ...safeBounds,
    minWidth: 1024,
    minHeight: 640,
    icon: loadAppIcon(),
    backgroundColor: '#09090b',
    title: IS_SAFE_MODE ? 'Argus AI (安全模式)' : 'Argus AI',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  if (savedBounds?.isMaximized) {
    mainWindow.maximize();
  }

  let saveTimer = null;
  const scheduleBoundsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const isMaximized = mainWindow.isMaximized();
      const b = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
      config.saveWindowBounds({ ...b, isMaximized });
    }, 300);
  };

  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('maximize', scheduleBoundsSave);
  mainWindow.on('unmaximize', scheduleBoundsSave);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  });

  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  }, 1200).unref();

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        void shell.openExternal(url);
      }
    } catch {
      // ignore malformed URL
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowedOrigins = [gateway?.getOrigin(), process.env.ARGUS_DEV_URL].filter(Boolean);
    const isAllowed =
      url.startsWith('file://') ||
      allowedOrigins.some((origin) => url.startsWith(origin));
    if (!isAllowed) {
      event.preventDefault();
      try {
        const parsed = new URL(url);
        if (SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
          void shell.openExternal(url);
        }
      } catch {
        // ignore
      }
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logger.error('renderer', 'Renderer process gone', details);
    if (!mainWindow || mainWindow.isDestroyed() || isQuitting) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'error',
      title: 'Argus AI 渲染恢复',
      message: '界面进程意外中断（原因：' + (details?.reason || 'unknown') + '）。',
      detail: '后端服务与本地数据未受影响，点击「重新加载」即可恢复工作台。',
      buttons: ['重新加载', '退出'],
      defaultId: 0,
    });
    if (choice === 0) {
      void loadAppUrl();
    } else {
      isQuitting = true;
      app.quit();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return;
    logger.warn('renderer', `did-fail-load (${errorCode}): ${errorDescription} -> ${validatedURL}`);
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && config?.get()?.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    if (saveTimer) clearTimeout(saveTimer);
    if (mainWindow && !mainWindow.isDestroyed()) {
      const isMaximized = mainWindow.isMaximized();
      const b = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
      config.saveWindowBounds({ ...b, isMaximized });
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadFile(path.join(__dirname, 'splash.html'));
}

async function getAppEntryUrl() {
  if (process.env.ARGUS_DEV_URL) {
    return process.env.ARGUS_DEV_URL;
  }
  const mode = config.get().mode;
  if (gateway && gateway.getOrigin()) {
    const staticDir = resolveStaticDir();
    if (staticDir) {
      return gateway.getOrigin();
    }
    if (mode === 'remote' || mode === 'docker') {
      return backendManager.backendUrl;
    }
  }
  return gateway?.getOrigin() || backendManager?.backendUrl || '';
}

async function loadAppUrl() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const entryUrl = await getAppEntryUrl();
  if (!entryUrl) {
    sendBootError('未找到可加载的前端地址，请确认已构建 frontend/dist。');
    return;
  }
  try {
    await mainWindow.loadURL(entryUrl);
  } catch (err) {
    logger.error('main', `Failed to load app URL ${entryUrl}`, err);
    await mainWindow.loadFile(path.join(__dirname, 'splash.html')).catch(() => {});
    sendBootError(`界面加载失败（${err.message}），请点击「重试启动」。`);
  }
}

async function initActiveProfilePlugins() {
  await pluginRuntime.init({
    profileName: profileManager.getActiveName(),
    profileDir: profileManager.getProfileDir(),
    profileDataDir: profileManager.getProfileDataDir(),
    safeMode: IS_SAFE_MODE,
  });
  refreshTrayMenu();
}

async function switchActiveProfile(name) {
  const res = profileManager.select(name);
  if (res.changed) {
    await initActiveProfilePlugins();
    await restartBackendAndReload();
  }
  return profileManager.getSummary();
}

async function bootstrapApp() {
  const gen = ++bootGeneration;
  const isStale = () => gen !== bootGeneration || isQuitting;
  try {
    sendBootError(null);
    sendBootStatus(`正在加载 Profile「${profileManager.getActiveName()}」与本地插件...`);

    await initActiveProfilePlugins();
    if (isStale()) return;

    sendBootStatus('正在初始化本地网关...');
    const staticDir = resolveStaticDir();
    if (!gateway) {
      gateway = new DesktopGateway({
        staticDir,
        getBackendUrl: () => backendManager?.backendUrl || null,
        matchPluginRoute: (urlPath) => pluginRuntime?.matchRoute(urlPath) || null,
        // Stable localhost origin keeps localStorage / IndexedDB intact across desktop restarts
        preferredPort: process.env.ARGUS_USER_DATA_DIR ? 0 : 18765,
      });
      await gateway.start();
    } else {
      gateway.staticDir = staticDir;
    }

    if (isStale()) return;

    if (!staticDir && config.get().mode === 'local' && !process.env.ARGUS_DEV_URL) {
      sendBootError('未找到前端构建产物 frontend/dist，请先在 frontend 目录执行 npm run build。');
      return;
    }

    let result = await backendManager.start((msg) => {
      if (!isStale()) sendBootStatus(msg);
    });
    if (isStale() || !mainWindow || mainWindow.isDestroyed()) return;

    // Auto-rollback to lastKnownGood profile if a newly switched profile fails to boot
    if (!result.ok) {
      const rb = profileManager.rollbackToLastKnownGood(result.error);
      if (rb.rolledBack) {
        sendBootStatus(`新 Profile 启动失败，已自动回退到「${rb.active}」并重试...`);
        await initActiveProfilePlugins();
        result = await backendManager.start((msg) => {
          if (!isStale()) sendBootStatus(msg);
        });
      }
    }

    if (isStale() || !mainWindow || mainWindow.isDestroyed()) return;

    if (result.ok) {
      profileManager.commitBootSuccess();
      refreshTrayMenu();
      sendBootStatus('后端已就绪，正在打开工作台...');
      await loadAppUrl();
      if (process.env.ARGUS_DESKTOP_SELFTEST === '1' && mainWindow && !mainWindow.isDestroyed()) {
        const consoleErrors = [];
        mainWindow.webContents.on('console-message', (_ev, level, message) => {
          if (level >= 3) consoleErrors.push(message);
        });
        setTimeout(async () => {
          try {
            const report = await mainWindow.webContents.executeJavaScript(`
              (async () => {
                const hasDesktop = Boolean(window.argusDesktop && window.argusDesktop.isDesktop);
                const info = hasDesktop ? await window.argusDesktop.getInfo() : null;
                const plugins = hasDesktop ? await window.argusDesktop.plugins.list() : [];
                const profiles = hasDesktop ? await window.argusDesktop.profiles.list() : null;
                const sandbox = hasDesktop ? await window.argusDesktop.sandbox.get() : null;
                const rootHtmlLen = (document.getElementById('root')?.innerHTML || '').length;
                const healthRes = await fetch('/api/health');
                const healthJson = await healthRes.json();
                const skillSnapRes = await fetch('/api/skill-evolution/snapshot');
                const skillSnapOk = skillSnapRes.ok;
                return {
                  hasDesktop,
                  mode: info?.config?.mode || null,
                  backendState: info?.backend?.state || null,
                  activeProfile: profiles?.active || null,
                  pluginCount: plugins.length,
                  sandboxPreset: sandbox?.presetId || null,
                  skillSnapOk,
                  rootHtmlLen,
                  apiHealthStatus: healthRes.status,
                  dbStatus: healthJson?.db || null,
                  url: window.location.href,
                };
              })()
            `);
            report.consoleErrors = consoleErrors;
            process.stdout.write(`SELFTEST_RESULT:${JSON.stringify(report)}\n`);
          } catch (err) {
            process.stderr.write(`SELFTEST_ERROR:${err.message}\n`);
          } finally {
            isQuitting = true;
            app.quit();
          }
        }, 2000);
      }
    } else {
      sendBootError(result.error || '启动失败，请查看日志后重试。');
    }
  } catch (err) {
    logger.error('boot', 'Unexpected error during bootstrap', err);
    if (!isStale()) {
      sendBootError(`启动异常：${err.message || String(err)}`);
    }
  }
}

async function restartBackendAndReload() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadFile(path.join(__dirname, 'splash.html')).catch(() => {});
  }
  await bootstrapApp();
}

// ---------------------------------------------------------------------------
// IPC Handlers
// ---------------------------------------------------------------------------

function registerIpcHandlers() {
  ipcMain.handle('boot:retry', async () => {
    await bootstrapApp();
    return true;
  });

  ipcMain.handle('boot:update-and-retry', async (_event, patch) => {
    config.update(patch);
    await bootstrapApp();
    return config.getPublicConfig();
  });

  ipcMain.handle('desktop:get-config', () => config.getPublicConfig());

  ipcMain.handle('desktop:get-info', () => ({
    isDesktop: true,
    safeMode: IS_SAFE_MODE,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    platform: process.platform,
    config: config.getPublicConfig(),
    backend: backendManager.getStatus(),
    profile: profileManager.getSummary(),
    sandbox: sandboxPolicy.getState(),
    gatewayOrigin: gateway?.getOrigin() || '',
  }));

  ipcMain.handle('desktop:update-config-reconnect', async (_event, patch) => {
    const updated = config.update(patch);
    const shouldReconnect =
      patch &&
      (patch.mode !== undefined ||
        patch.remoteUrl !== undefined ||
        patch.pythonPath !== undefined ||
        patch.projectRoot !== undefined);
    if (shouldReconnect) {
      void restartBackendAndReload();
    }
    return updated;
  });

  ipcMain.handle('desktop:restart-backend', async () => {
    const res = await backendManager.start(() => {});
    return { ...res, status: backendManager.getStatus() };
  });

  ipcMain.handle('desktop:open-logs-dir', async () => {
    const dir = logger.getLogDir();
    if (dir) {
      await shell.openPath(dir);
      return { ok: true, dir };
    }
    return { ok: false, dir: '' };
  });

  ipcMain.handle('desktop:open-data-dir', async () => {
    const dir = profileManager ? profileManager.getProfileDataDir() : config.getDataDir();
    await shell.openPath(dir);
    return { ok: true, dir };
  });

  ipcMain.handle('desktop:get-recent-logs', () => ({
    main: logger.getRecentLines(100),
    backend: backendManager.getStatus().recentLogs,
  }));

  // --- Native File System Bridge ---
  ipcMain.handle('fs:pick-directory', async () => {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showOpenDialog(parentWin, {
      title: '选择本地项目目录',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const chosen = res.filePaths[0];
    const authorized = localBridge.authorizeRoot(chosen);
    config.recordRecentWorkspace(authorized);
    return {
      canceled: false,
      rootPath: authorized,
      name: path.basename(authorized) || authorized,
    };
  });

  ipcMain.handle('fs:authorize-saved', (_event, dirPath) => {
    const authorized = localBridge.authorizeRoot(dirPath);
    config.recordRecentWorkspace(authorized);
    return { ok: true, rootPath: authorized, name: path.basename(authorized) || authorized };
  });

  ipcMain.handle('fs:list-recent-workspaces', () => config.listRecentWorkspaces());

  ipcMain.handle('fs:open-recent-workspace', (_event, dirPath) => {
    const authorized = localBridge.authorizeRoot(dirPath);
    config.recordRecentWorkspace(authorized);
    return { ok: true, rootPath: authorized, name: path.basename(authorized) || authorized };
  });

  ipcMain.handle('fs:remove-recent-workspace', (_event, dirPath) =>
    config.removeRecentWorkspace(dirPath),
  );

  ipcMain.handle('fs:pin-recent-workspace', (_event, dirPath) =>
    config.togglePinWorkspace(dirPath),
  );

  ipcMain.handle('fs:load-workspace-cache', (_event, workspaceKey) =>
    config.loadWorkspaceState(workspaceKey),
  );

  ipcMain.handle('fs:save-workspace-cache', (_event, payload) =>
    config.saveWorkspaceState(payload?.workspaceKey, payload?.state),
  );

  ipcMain.handle('fs:clear-workspace-cache', (_event, workspaceKey) =>
    config.clearWorkspaceState(workspaceKey),
  );

  ipcMain.handle('fs:load-checkpoints', (_event, workspaceKey) =>
    config.loadCheckpoints(workspaceKey),
  );

  ipcMain.handle('fs:save-checkpoints', (_event, payload) =>
    config.saveCheckpoints(payload?.workspaceKey, payload?.checkpoints),
  );

  ipcMain.handle('fs:get-last-workspace', () => {
    const last = config.get().lastWorkspacePath;
    if (!last || !fs.existsSync(last)) return null;
    try {
      const authorized = localBridge.authorizeRoot(last);
      return { rootPath: authorized, name: path.basename(authorized) || authorized };
    } catch {
      return null;
    }
  });

  ipcMain.handle('fs:clear-last-workspace', () => {
    config.update({ lastWorkspacePath: '' });
    return { ok: true };
  });

  ipcMain.handle('fs:walk-directory', async (_event, rootPath) => localBridge.walkDirectory(rootPath));

  ipcMain.handle('fs:list-dir', async (_event, payload) =>
    localBridge.listDir(payload?.rootPath, payload?.relDir || ''),
  );

  ipcMain.handle('fs:create-folder', async (_event, payload) =>
    localBridge.createFolder(payload?.rootPath, payload?.relPath),
  );

  ipcMain.handle('fs:delete-entry', async (_event, payload) =>
    localBridge.deleteEntry(payload?.rootPath, payload?.relPath),
  );

  ipcMain.handle('fs:rename-entry', async (_event, payload) =>
    localBridge.renameEntry(payload?.rootPath, payload?.fromRelPath, payload?.toRelPath),
  );

  ipcMain.handle('fs:search-content', async (_event, payload) =>
    localBridge.searchContent(payload?.rootPath, payload?.query, payload?.opts),
  );

  ipcMain.handle('fs:find-symbol', async (_event, payload) =>
    localBridge.findSymbol(payload?.rootPath, payload?.symbol, payload?.mode, payload?.opts),
  );

  ipcMain.handle('fs:replace-in-workspace', async (_event, payload) =>
    localBridge.replaceInWorkspace(payload?.rootPath, payload?.query, payload?.replacement, payload?.opts),
  );

  ipcMain.handle('fs:read-file', async (_event, payload) =>
    localBridge.readFile(payload?.rootPath, payload?.relDir, payload?.filename),
  );

  ipcMain.handle('fs:write-file', async (_event, payload) =>
    localBridge.writeFile(payload?.rootPath, payload?.relDir, payload?.filename, payload?.content),
  );

  // --- Native Git & Terminal Bridge ---
  ipcMain.handle('git:run', async (_event, payload) =>
    localBridge.runGit(payload?.action, payload?.cwd, payload?.extra),
  );

  ipcMain.handle('term:exec', async (_event, payload) =>
    localBridge.execCommand(payload?.command, payload?.cwd),
  );

  ipcMain.handle('term:start-stream', async (_event, payload) =>
    localBridge.startStreamCommand(payload?.sessionId, payload?.command, payload?.cwd, (ev) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('term:stream-event', ev);
      }
    }),
  );

  ipcMain.handle('term:write-stream', (_event, payload) =>
    localBridge.writeStreamInput(payload?.sessionId, payload?.data),
  );

  ipcMain.handle('term:kill-stream', async (_event, payload) =>
    localBridge.killStreamCommand(payload?.sessionId),
  );

  // --- DSH-Style Plugin Runtime IPC ---
  ipcMain.handle('plugins:list', () => pluginRuntime.listPlugins());

  ipcMain.handle('plugins:preview-toggle', (_event, payload) =>
    pluginRuntime.previewToggle(payload?.pluginId, payload?.action),
  );

  ipcMain.handle('plugins:execute-toggle', async (_event, payload) =>
    pluginRuntime.executeToggle(payload?.previewId),
  );

  ipcMain.handle('plugins:pick-install-dir', async (_event, opts) => {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showOpenDialog(parentWin, {
      title: '选择本地 Argus / DSH 插件目录',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const installed = await pluginRuntime.installFromDirectory(res.filePaths[0], {
      link: opts?.link !== false,
    });
    return { canceled: false, ...installed };
  });

  ipcMain.handle('plugins:pick-install-zip', async () => {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showOpenDialog(parentWin, {
      title: '选择插件 .zip 安装包',
      properties: ['openFile'],
      filters: [{ name: 'Plugin ZIP Archive', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const installed = await pluginRuntime.installFromZip(res.filePaths[0]);
    return { canceled: false, ...installed };
  });

  ipcMain.handle('plugins:install-dir', async (_event, payload) =>
    pluginRuntime.installFromDirectory(payload?.dirPath, { link: payload?.link !== false }),
  );

  ipcMain.handle('plugins:uninstall', async (_event, payload) =>
    pluginRuntime.uninstall(payload?.pluginId),
  );

  ipcMain.handle('plugins:update-settings', async (_event, payload) =>
    pluginRuntime.updateSettings(payload?.pluginId, payload?.patch),
  );

  ipcMain.handle('plugins:reload', async () => pluginRuntime.reloadAll());

  ipcMain.handle('plugins:sidebar-entries', () => pluginRuntime.getSidebarEntries());

  ipcMain.handle('plugins:agent-context', () => {
    const base = pluginRuntime.getAgentContext();
    const mcpTools = mcpManager ? mcpManager.getAgentTools() : [];
    return {
      tools: [...(base.tools || []), ...mcpTools],
      prompts: base.prompts || [],
    };
  });

  ipcMain.handle('plugins:invoke-tool', async (_event, payload) => {
    const name = String(payload?.toolName || '');
    if (name.startsWith('mcp__') && mcpManager) {
      const parts = name.split('__');
      const serverName = parts[1];
      const toolName = parts.slice(2).join('__');
      const res = await mcpManager.callTool(serverName, toolName, payload?.args);
      return { ok: true, pluginId: `mcp:${serverName}`, toolName: name, result: res.result };
    }
    return pluginRuntime.invokeTool(name, payload?.args);
  });

  // --- Standard MCP Client IPC ---
  ipcMain.handle('mcp:list', () => mcpManager.listServers());
  ipcMain.handle('mcp:get-config-path', () => mcpManager.getConfigPath());
  ipcMain.handle('mcp:get-raw-json', () => mcpManager.getRawJson());
  ipcMain.handle('mcp:import-raw-json', (_event, payload) => mcpManager.importRawJson(payload?.jsonText));
  ipcMain.handle('mcp:save-server', (_event, payload) => mcpManager.saveServer(payload?.name, payload?.spec));
  ipcMain.handle('mcp:remove-server', async (_event, payload) => mcpManager.removeServer(payload?.name));
  ipcMain.handle('mcp:connect', async (_event, payload) => mcpManager.connect(payload?.name));
  ipcMain.handle('mcp:disconnect', async (_event, payload) => mcpManager.disconnect(payload?.name));
  ipcMain.handle('mcp:call-tool', async (_event, payload) =>
    mcpManager.callTool(payload?.serverName, payload?.toolName, payload?.args),
  );

  // --- Multi-Profile Management IPC ---
  ipcMain.handle('profiles:list', () => profileManager.getSummary());

  ipcMain.handle('profiles:create', (_event, payload) => {
    const summary = profileManager.create(payload?.name, {
      description: payload?.description || '',
      cloneFrom: payload?.cloneFrom || '',
    });
    refreshTrayMenu();
    return summary;
  });

  ipcMain.handle('profiles:select', async (_event, payload) => switchActiveProfile(payload?.name));

  ipcMain.handle('profiles:delete', (_event, payload) => {
    const summary = profileManager.delete(payload?.name);
    refreshTrayMenu();
    return summary;
  });

  // --- Sandbox Policy IPC ---
  ipcMain.handle('sandbox:get', () => sandboxPolicy.getState());

  ipcMain.handle('sandbox:set', (_event, patch) => sandboxPolicy.setPolicy(patch || {}));

  // --- Diagnostics Export IPC ---
  ipcMain.handle('diagnostics:export', () => doExportDiagnostics({ reveal: true }));

  // --- Updater IPC ---
  ipcMain.handle('updater:get-status', () => updater.getStatus());

  ipcMain.handle('updater:check-now', async () => updater.checkNow());

  ipcMain.handle('updater:set-auto-check', (_event, payload) =>
    updater.setAutoCheck(Boolean(payload?.enabled)),
  );

  ipcMain.handle('updater:open-release', async (_event, payload) => {
    const targetUrl = String(payload?.url || '');
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        await shell.openExternal(targetUrl);
        return { ok: true };
      }
    } catch {
      // ignore invalid url
    }
    return { ok: false };
  });
}

// ---------------------------------------------------------------------------
// Graceful shutdown (guarantee zero orphan Python / shell processes)
// ---------------------------------------------------------------------------

async function shutdownAll() {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    logger.info('main', 'Shutting down Argus AI Desktop...');
    try {
      if (updater) updater.stopSchedule();
    } catch {
      // ignore
    }
    try {
      if (pluginRuntime) await pluginRuntime.disposeAll();
    } catch (err) {
      logger.warn('shutdown', 'Error disposing plugins', err);
    }
    try {
      if (mcpManager) await mcpManager.disposeAll();
    } catch (err) {
      logger.warn('shutdown', 'Error disposing MCP servers', err);
    }
    try {
      if (localBridge) await localBridge.killAllSessions();
    } catch (err) {
      logger.warn('shutdown', 'Error stopping terminal sessions', err);
    }
    try {
      if (gateway) await gateway.close();
    } catch (err) {
      logger.warn('shutdown', 'Error closing gateway', err);
    }
    try {
      if (backendManager) await backendManager.stop();
    } catch (err) {
      logger.warn('shutdown', 'Error stopping backendManager', err);
    }
    try {
      await killAllTracked();
    } catch (err) {
      logger.warn('shutdown', 'Error killing remaining tracked children', err);
    }
    logger.info('main', 'Shutdown complete');
  })();
  return cleanupPromise;
}

// ---------------------------------------------------------------------------
// App Lifecycle
// ---------------------------------------------------------------------------

if (gotLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('child-process-gone', (_event, details) => {
    logger.warn('main', 'Electron child process gone', details);
    if (details && details.type === 'GPU') {
      gpuCrashCount += 1;
      if (gpuCrashCount >= 2 && config) {
        logger.error('main', 'Repeated GPU crashes detected; persisting software rendering fallback for next launch');
        config.update({ disableHardwareAcceleration: true });
      }
    }
  });

  app.whenReady().then(async () => {
    const userDataDir = app.getPath('userData');
    logger.init(userDataDir);
    logger.info(
      'main',
      `Argus AI Desktop v${app.getVersion()} starting (Electron ${process.versions.electron}, safeMode=${IS_SAFE_MODE})`,
    );

    config = new DesktopConfig();
    config.init(userDataDir, DEFAULT_PROJECT_ROOT);

    profileManager = new ProfileManager();
    profileManager.init(userDataDir);

    mcpManager = new McpManager();
    mcpManager.init(userDataDir);

    sandboxPolicy = new SandboxPolicy({
      config,
      approveHandler: async ({ command, cwd, reasons }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return false;
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: '高危命令执行审批（Argus 安全沙箱）',
          message: `检测到潜在高危命令：${reasons}`,
          detail: `工作目录：${cwd}\n即将执行命令：\n${command}\n\n请确认是否放行执行？`,
          buttons: ['拒绝执行', '确认放行'],
          defaultId: 0,
          cancelId: 0,
        });
        return choice.response === 1;
      },
    });

    localBridge = new LocalBridge({ sandboxPolicy });
    const lastWs = config.get().lastWorkspacePath;
    if (lastWs && fs.existsSync(lastWs)) {
      try {
        localBridge.authorizeRoot(lastWs);
      } catch {
        // ignore invalid saved path
      }
    }

    pluginRuntime = new PluginRuntime();
    pluginRuntime.on('changed', (list) => {
      sendPluginsChanged(list);
    });

    backendManager = new BackendManager({
      config,
      resourcesPath: app.isPackaged ? process.resourcesPath : '',
      getDataDir: () => profileManager.getProfileDataDir(),
    });
    backendManager.on('state', (status) => {
      sendBackendState(status);
    });

    updater = new DesktopUpdater({
      currentVersion: app.getVersion(),
      userDataDir,
    });
    if (process.env.ARGUS_DESKTOP_SELFTEST !== '1') {
      updater.startSchedule();
    }

    registerIpcHandlers();
    createApplicationMenu();
    createTray();
    createWindow();
    await bootstrapApp();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      isQuitting = true;
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (!cleanupPromise) {
      event.preventDefault();
      void shutdownAll().finally(() => {
        app.quit();
      });
    }
  });

  app.on('will-quit', () => {
    killAllTrackedSync();
  });
}
