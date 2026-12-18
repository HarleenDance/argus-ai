// Argus AI 桌面启动器主进程：
// 1. 启动画面显示进度 -> 2. 确保 Docker 服务可用 -> 3. 加载平台 http://localhost:8080
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const APP_URL = 'http://localhost:8080';
const DEFAULT_PROJECT_ROOT = app.isPackaged
  ? (process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath))
  : path.resolve(__dirname, '../..');
const DOCKER_DESKTOP_EXE = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';

let mainWindow = null;

function sendStatus(text) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('boot:status', text);
  }
}

function sendError(text) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('boot:error', text);
  }
}

// portable exe 会解压到临时目录，配置必须落在 userData（%APPDATA%\argus-ai-desktop）
function loadProjectRoot() {
  const configPath = path.join(app.getPath('userData'), 'config.json');
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (cfg.project_root) return cfg.project_root;
    }
  } catch {
    // 配置损坏时回落到默认值
  }
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({ project_root: DEFAULT_PROJECT_ROOT }, null, 2),
      'utf8',
    );
  } catch {
    // 写入失败不影响启动
  }
  return DEFAULT_PROJECT_ROOT;
}

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (err) =>
      resolve({ code: -1, stdout: '', stderr: String(err.message) }),
    );
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function waitFor(fn, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

async function ensurePlatform() {
  if (await checkHealth()) {
    return { ok: true };
  }

  sendStatus('正在检查 Docker 环境...');
  let info = await runCommand('docker', ['info']);
  if (info.code !== 0) {
    sendStatus('正在启动 Docker Desktop（最长等待 3 分钟）...');
    try {
      spawn(DOCKER_DESKTOP_EXE, [], { detached: true, stdio: 'ignore' }).unref();
    } catch {
      // 路径不存在时继续，由下面的超时兜底提示
    }
    const dockerUp = await waitFor(
      async () => (await runCommand('docker', ['info'])).code === 0,
      180000,
      3000,
    );
    if (!dockerUp) {
      return {
        ok: false,
        error:
          'Docker Desktop 启动超时。请手动启动 Docker Desktop，然后点击「重试」。',
      };
    }
  }

  sendStatus('正在启动 Argus AI 容器...');
  const projectRoot = loadProjectRoot();
  if (!fs.existsSync(path.join(projectRoot, 'docker-compose.yml'))) {
    return {
      ok: false,
      error: `未找到 ${path.join(projectRoot, 'docker-compose.yml')}。请编辑 %APPDATA%\\argus-ai-desktop\\config.json 中的 project_root 指向项目目录。`,
    };
  }
  const up = await runCommand('docker', ['compose', 'up', '-d', '--wait'], {
    cwd: projectRoot,
  });
  if (up.code !== 0) {
    const detail = (up.stderr || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-2)
      .join(' ');
    return {
      ok: false,
      error: `容器启动失败：${detail || '请检查 Docker 状态后重试'}`,
    };
  }

  sendStatus('等待服务就绪...');
  const healthy = await waitFor(checkHealth, 120000, 2000);
  if (!healthy) {
    return { ok: false, error: '服务健康检查超时，请查看容器日志（docker compose logs）' };
  }
  return { ok: true };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#09090b',
    title: 'Argus AI',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'splash.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // 平台内的外链走系统默认浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  createWindow();
  const result = await ensurePlatform();
  if (!mainWindow) return;
  if (result.ok) {
    mainWindow.loadURL(APP_URL).catch(() => {
      sendError('页面加载失败，请点击「重试」');
    });
  } else {
    sendError(result.error);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

ipcMain.handle('boot:retry', async () => {
  sendError(null);
  const result = await ensurePlatform();
  if (result.ok) {
    if (mainWindow) {
      await mainWindow.loadURL(APP_URL).catch(() => sendError('页面加载失败'));
    }
    return true;
  }
  sendError(result.error);
  return false;
});
