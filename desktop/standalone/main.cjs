const { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const readline = require('node:readline');
const { createNativeSpeechController } = require('./speech.cjs');

const home = path.join(app.getPath('appData'), 'Argus AI Desktop');
const data = path.join(home, 'profile', 'data');
const approvedStorePath = path.join(home, 'approved-workspaces.json');
const authCachePath = path.join(home, 'auth-session.json');
fs.mkdirSync(data, { recursive: true });
app.setPath('userData', home);
app.setAppUserModelId('ai.argus.standalone');
let win,
  child,
  closing = false,
  failed = false,
  origin = '';
const access = randomBytes(32).toString('hex');
const streamProcs = new Map();
let speechCtrl = null;
const MAX_OUTPUT = 120_000;
const CMD_TIMEOUT_MS = 120_000;

const SENSITIVE_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube']);
const HARD_DANGEROUS_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f\s+\/(?:\s|$)/i,
  /\brm\s+-[a-z]*f[a-z]*r\s+\/(?:\s|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bmkfs\./i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bcurl\b[^|]*\|\s*(sh|bash|powershell|pwsh)\b/i,
  /\biwr\b[^|]*\|\s*iex\b/i,
];

const SIMPLE_GIT_ACTIONS = {
  status: ['status', '--porcelain=v1', '-b'],
  diff: ['diff', 'HEAD'],
  diff_unstaged: ['diff'],
  log: ['log', '--oneline', '-n', '15'],
  stage: ['add', '-A'],
  branch: ['branch', '--format=%(refname:short)'],
  pull: ['pull', '--ff-only'],
  pull_merge: ['pull', '--no-rebase'],
  merge_abort: ['merge', '--abort'],
  merge_continue: ['commit', '--no-edit'],
  push: ['push'],
};

function normCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSubPath(rootPath, candidatePath) {
  const root = normCompare(rootPath);
  const cand = normCompare(candidatePath);
  if (cand === root) return true;
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  return cand.startsWith(withSep);
}

function isSensitiveDir(targetPath) {
  const norm = normCompare(targetPath);
  if (process.platform === 'win32') {
    const winDir = normCompare(process.env.WINDIR || 'C:\\Windows');
    if (isSubPath(winDir, norm)) return true;
    if (/^[a-z]:\\?$/i.test(norm)) return true;
  } else if (norm === '/' || isSubPath('/etc', norm) || isSubPath('/usr', norm) || isSubPath('/System', norm)) {
    return true;
  }
  const homeDir = os.homedir();
  for (const seg of SENSITIVE_SEGMENTS) {
    if (isSubPath(path.join(homeDir, seg), norm)) return true;
  }
  return norm
    .split(path.sep)
    .filter(Boolean)
    .some((seg) => SENSITIVE_SEGMENTS.has(seg.toLowerCase()));
}

function loadApprovedMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(approvedStorePath, 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch {
    // fresh install
  }
  return {};
}

const approvedByName = loadApprovedMap();

function rememberApprovedDir(dirPath) {
  if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath) || isSensitiveDir(dirPath)) return;
  const resolved = path.resolve(dirPath);
  const base = path.basename(resolved).toLowerCase();
  if (!base) return;
  approvedByName[base] = resolved;
  try {
    fs.writeFileSync(approvedStorePath, JSON.stringify(approvedByName, null, 2), 'utf8');
  } catch {
    // non-fatal
  }
}

function assertTrustedSender(event) {
  if (!origin || !win || win.isDestroyed() || event.sender !== win.webContents) {
    throw new Error('Untrusted IPC sender');
  }
  const current = new URL(win.webContents.getURL());
  if (current.origin !== origin) {
    throw new Error('IPC origin mismatch');
  }
}

function validateCwd(rawCwd) {
  if (typeof rawCwd !== 'string' || !rawCwd.trim() || rawCwd.includes('\0') || !path.isAbsolute(rawCwd.trim())) {
    throw new Error('工作目录必须是有效的本机绝对路径');
  }
  const resolved = path.resolve(rawCwd.trim());
  if (isSensitiveDir(resolved)) {
    throw new Error('禁止在系统敏感目录执行命令');
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`目录不存在：${rawCwd}`);
  }
  return resolved;
}

function validateRelFilePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new Error('缺少有效文件路径');
  }
  const cleaned = rawPath.trim().replace(/\\/g, '/');
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new Error('文件路径必须为项目相对路径');
  }
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
    throw new Error('文件路径包含非法目录穿越');
  }
  return parts.join('/');
}

function killProcTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-proc.pid, 'SIGTERM');
    }
  } catch {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
}

function runGitFile(args, cwd) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: CMD_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            ok: true,
            stdout: String(stdout || '').slice(-MAX_OUTPUT),
            stderr: String(stderr || '').slice(-MAX_OUTPUT),
            returncode: 0,
          });
          return;
        }
        resolve({
          ok: false,
          stdout: String(stdout || '').slice(-MAX_OUTPUT),
          stderr: String(stderr || err.message || 'git failed').slice(-MAX_OUTPUT),
          returncode: typeof err.code === 'number' ? err.code : -1,
        });
      },
    );
  });
}

function readAuthCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(authCachePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return { token: null, username: '', remember: true };
    let token = null;
    if (raw.encryptedToken && safeStorage?.isEncryptionAvailable?.()) {
      try {
        token = safeStorage.decryptString(Buffer.from(raw.encryptedToken, 'base64'));
      } catch {
        token = null;
      }
    } else if (typeof raw.token === 'string' && raw.token) {
      token = raw.token;
    }
    return {
      token,
      username: typeof raw.username === 'string' ? raw.username : '',
      remember: raw.remember !== false,
    };
  } catch {
    return { token: null, username: '', remember: true };
  }
}

function writeAuthCache({ token, username, remember }) {
  try {
    const payload = {
      username: typeof username === 'string' ? username : '',
      remember: remember !== false,
    };
    if (token && remember !== false) {
      if (safeStorage?.isEncryptionAvailable?.()) {
        payload.encryptedToken = safeStorage.encryptString(String(token)).toString('base64');
      } else {
        payload.token = String(token);
      }
    }
    fs.writeFileSync(authCachePath, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // non-fatal
  }
}

function registerLocalIpc() {
  ipcMain.handle('standalone:auth:get', (event) => {
    assertTrustedSender(event);
    return readAuthCache();
  });

  ipcMain.handle('standalone:auth:save', (event, payload) => {
    assertTrustedSender(event);
    writeAuthCache(payload || {});
    return { ok: true };
  });

  ipcMain.handle('standalone:auth:clear', (event) => {
    assertTrustedSender(event);
    const prev = readAuthCache();
    writeAuthCache({ token: null, username: prev.username, remember: prev.remember });
    return { ok: true };
  });

  speechCtrl = createNativeSpeechController((payload) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('standalone:speech:event', payload);
    }
  });

  ipcMain.handle('standalone:speech:start', (event, lang) => {
    assertTrustedSender(event);
    return speechCtrl.start(lang || 'zh');
  });

  ipcMain.handle('standalone:speech:stop', (event) => {
    assertTrustedSender(event);
    return speechCtrl.stop();
  });

  ipcMain.handle('standalone:getApprovedPath', (event, projectName) => {
    assertTrustedSender(event);
    const key = String(projectName || '').trim().toLowerCase();
    if (!key) return null;
    const hit = approvedByName[key];
    if (hit && fs.existsSync(hit) && fs.statSync(hit).isDirectory()) return hit;
    return null;
  });

  ipcMain.handle('standalone:pickDirectory', async (event) => {
    assertTrustedSender(event);
    const res = await dialog.showOpenDialog(win, {
      title: '选择本地项目根目录',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      return { canceled: true };
    }
    const chosen = path.resolve(res.filePaths[0]);
    if (isSensitiveDir(chosen)) {
      throw new Error('禁止选择系统敏感目录');
    }
    rememberApprovedDir(chosen);
    return { canceled: false, rootPath: chosen, name: path.basename(chosen) };
  });

  ipcMain.handle('standalone:terminal:exec', (event, command, cwd) => {
    assertTrustedSender(event);
    const safeCwd = validateCwd(cwd);
    const cmd = String(command || '').trim();
    if (!cmd) return { ok: false, stdout: '', stderr: '命令不能为空', returncode: 1 };
    if (HARD_DANGEROUS_PATTERNS.some((re) => re.test(cmd))) {
      return { ok: false, stdout: '', stderr: '沙盒安全拦截：禁止执行高危系统命令', returncode: 403 };
    }
    return new Promise((resolve) => {
      const proc = spawn(cmd, {
        cwd: safeCwd,
        shell: true,
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
      let out = '';
      let errOut = '';
      const timer = setTimeout(() => {
        killProcTree(proc);
        resolve({ ok: false, stdout: out.slice(-MAX_OUTPUT), stderr: '命令执行超时（120秒）', returncode: -1 });
      }, CMD_TIMEOUT_MS);
      proc.stdout?.on('data', (buf) => {
        out = (out + buf.toString('utf8')).slice(-MAX_OUTPUT);
      });
      proc.stderr?.on('data', (buf) => {
        errOut = (errOut + buf.toString('utf8')).slice(-MAX_OUTPUT);
      });
      proc.once('error', (err) => {
        clearTimeout(timer);
        resolve({ ok: false, stdout: out, stderr: err.message, returncode: -1 });
      });
      proc.once('close', (code) => {
        clearTimeout(timer);
        resolve({ ok: code === 0, stdout: out, stderr: errOut, returncode: typeof code === 'number' ? code : -1 });
      });
    });
  });

  ipcMain.handle('standalone:terminal:startStream', (event, sessionId, command, cwd) => {
    assertTrustedSender(event);
    const safeCwd = validateCwd(cwd);
    const sid = String(sessionId || '').trim();
    const cmd = String(command || '').trim();
    if (!sid || !cmd) throw new Error('无效的终端会话或命令');
    if (HARD_DANGEROUS_PATTERNS.some((re) => re.test(cmd))) {
      throw new Error('沙盒安全拦截：禁止执行高危系统命令');
    }
    if (streamProcs.has(sid)) {
      killProcTree(streamProcs.get(sid));
      streamProcs.delete(sid);
    }
    const proc = spawn(cmd, {
      cwd: safeCwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    });
    streamProcs.set(sid, proc);
    const emit = (payload) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('standalone:terminal:event', payload);
      }
    };
    proc.stdout?.on('data', (buf) => emit({ sessionId: sid, stream: 'stdout', data: buf.toString('utf8') }));
    proc.stderr?.on('data', (buf) => emit({ sessionId: sid, stream: 'stderr', data: buf.toString('utf8') }));
    proc.once('error', (err) => {
      streamProcs.delete(sid);
      emit({ sessionId: sid, stream: 'stderr', data: err.message + '\n' });
      emit({ sessionId: sid, stream: 'exit', code: -1 });
    });
    proc.once('close', (code) => {
      streamProcs.delete(sid);
      emit({ sessionId: sid, stream: 'exit', code: typeof code === 'number' ? code : -1 });
    });
    return { ok: true, pid: proc.pid || 0 };
  });

  ipcMain.handle('standalone:terminal:writeStream', (event, sessionId, text) => {
    assertTrustedSender(event);
    const proc = streamProcs.get(String(sessionId || ''));
    if (!proc || !proc.stdin || proc.stdin.destroyed) {
      return { ok: false, error: '进程已结束或不支持 stdin' };
    }
    proc.stdin.write(String(text ?? ''), 'utf8');
    return { ok: true };
  });

  ipcMain.handle('standalone:terminal:killStream', (event, sessionId) => {
    assertTrustedSender(event);
    const sid = String(sessionId || '');
    const proc = streamProcs.get(sid);
    if (!proc) return { ok: true, killed: false };
    streamProcs.delete(sid);
    killProcTree(proc);
    return { ok: true, killed: true };
  });

  ipcMain.handle('standalone:git:run', async (event, action, cwd, extra = {}) => {
    assertTrustedSender(event);
    const safeCwd = validateCwd(cwd);
    if (action === 'commit') {
      const msg = String(extra?.message || '').trim();
      if (!msg) return { ok: false, stdout: '', stderr: '提交说明不能为空', returncode: 1 };
      await runGitFile(['add', '-A'], safeCwd);
      return runGitFile(['commit', '-m', msg], safeCwd);
    }
    if (action === 'checkout') {
      const branch = String(extra?.branch || '').trim();
      if (!branch || branch.startsWith('-') || !/^[A-Za-z0-9._\-/]+$/.test(branch)) {
        return { ok: false, stdout: '', stderr: '分支名称不合法', returncode: 1 };
      }
      return runGitFile(['checkout', branch], safeCwd);
    }
    if (action === 'merge') {
      const branch = String(extra?.branch || '').trim();
      if (!branch || branch.startsWith('-') || !/^[A-Za-z0-9._\-/]+$/.test(branch)) {
        return { ok: false, stdout: '', stderr: '待合并的分支名称不合法', returncode: 1 };
      }
      return runGitFile(['merge', '--no-ff', branch], safeCwd);
    }
    if (action === 'diff_file') return runGitFile(['diff', 'HEAD', '--', validateRelFilePath(extra?.filePath)], safeCwd);
    if (action === 'show_head') return runGitFile(['show', `HEAD:${validateRelFilePath(extra?.filePath)}`], safeCwd);
    if (action === 'stage_file') return runGitFile(['add', '--', validateRelFilePath(extra?.filePath)], safeCwd);
    if (action === 'unstage_file') return runGitFile(['reset', 'HEAD', '--', validateRelFilePath(extra?.filePath)], safeCwd);
    if (action === 'discard_file') return runGitFile(['checkout', '--', validateRelFilePath(extra?.filePath)], safeCwd);
    const argv = SIMPLE_GIT_ACTIONS[action];
    if (!argv) return { ok: false, stdout: '', stderr: `不支持的 Git 操作：${action}`, returncode: 1 };
    return runGitFile(argv, safeCwd);
  });
}

const status = (msg) =>
  fs.writeFileSync(
    path.join(home, 'startup.log'),
    new Date().toISOString() + ' ' + app.getVersion() + ' ' + msg + '\n',
  );
function fail(message) {
  if (failed || closing) return;
  failed = true;
  status('error ' + message);
  dialog.showErrorBox(
    'Argus AI · 启动失败',
    message + '\n请检查磁盘空间和数据目录写入权限。重新启动前请保留此目录。\n' + home,
  );
  app.quit();
}
function external(url) {
  if (/^https:\/\/github\.com\/HarleenDance\/argus-ai(?:\/|$)/.test(url)) void shell.openExternal(url);
}
async function start() {
  status('starting');
  registerLocalIpc();
  const ses = session.defaultSession;
  const { workspaceAccess } = require('./file-access.cjs');
  const handleWorkspacePerm = workspaceAccess(
    () => win,
    () => origin,
    dialog,
    (approvedPath) => rememberApprovedDir(approvedPath),
  );
  ses.setPermissionRequestHandler((contents, permission, done, details) => {
    try {
      if (
        permission === 'media' &&
        origin &&
        win &&
        !win.isDestroyed() &&
        contents === win.webContents &&
        details?.requestingUrl &&
        new URL(details.requestingUrl).origin === origin &&
        (!Array.isArray(details.mediaTypes) || details.mediaTypes.every((t) => t === 'audio'))
      ) {
        done(true);
        return;
      }
    } catch {
      // fall through to deny
    }
    void handleWorkspacePerm(contents, permission, done, details);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (
      permission === 'media' &&
      origin &&
      requestingOrigin === origin &&
      (!details?.mediaType || details.mediaType === 'audio')
    ) {
      return true;
    }
    return false;
  });
  ses.webRequest.onBeforeRequest((details, cb) => {
    const url = new URL(details.url);
    cb({ cancel: ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.origin !== origin });
  });
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = details.requestHeaders;
    if (origin && new URL(details.url).origin === origin) headers['X-Argus-Desktop'] = access;
    cb({ requestHeaders: headers });
  });
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 820,
    minHeight: 640,
    title: 'Argus AI',
    icon: path.join(__dirname, 'argus.ico'),
    backgroundColor: '#101c34',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: false,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!origin || new URL(url).origin !== origin) {
      event.preventDefault();
      external(url);
    }
  });
  win.webContents.on('render-process-gone', () => fail('页面进程已退出。'));
  await win.loadFile(path.join(__dirname, 'start.html'));
  if (closing || win.isDestroyed()) return;
  const resources = process.resourcesPath;
  const env = {};
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemDrive',
    'COMSPEC',
  ])
    if (process.env[key]) env[key] = process.env[key];
  env.PATH = path.join(env.SystemRoot, 'System32');
  if (process.env.PATH) env.ARGUS_USER_PATH = process.env.PATH;
  env.ARGUS_PREFERRED_PORT = '18492';
  env.ARGUS_LOCAL_ACCESS = access;
  child = spawn(
    path.join(resources, 'python', 'python.exe'),
    ['-B', '-u', path.join(resources, 'serve.py')],
    {
      env,
      cwd: data,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => fail('本地服务在 90 秒内没有就绪。'), 90000);
  child.once('error', () => fail('无法启动安装包内的 Python 服务。'));
  child.once('exit', (code) => {
    clearTimeout(timer);
    child = null;
    if (closing) app.quit();
    else fail('本地服务退出，状态码 ' + code + '。');
  });
  readline.createInterface({ input: child.stdout }).on('line', async (line) => {
    if (origin || closing || !line.startsWith('{"host":')) return;
    try {
      const ready = JSON.parse(line);
      if (!/^127\.0\.0\.1:\d+$/.test(ready.host) || ready.version !== app.getVersion()) throw Error();
      origin = 'http://' + ready.host;
      const res = await fetch(origin + '/api/health', {
        headers: { 'X-Argus-Desktop': access },
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
      const health = await res.json();
      if (!res.ok || health.db !== 'connected' || health.version !== ready.version) throw Error();
      await win.loadURL(origin + '/studio');
      if (closing) return;
      const rendered = await win.webContents.executeJavaScript(
        "new Promise(resolve=>{let n=0;const t=setInterval(()=>{if(document.querySelector('#root')?.innerText.trim()){clearInterval(t);resolve(true)}else if(++n>80){clearInterval(t);resolve(false)}},100)})",
      );
      if (!rendered) throw Error();
      clearTimeout(timer);
      status('ready db=connected ui=rendered host=' + ready.host);
    } catch {
      fail('本地服务或界面未通过启动检查。');
    }
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    speechCtrl?.stop();
    for (const proc of streamProcs.values()) {
      killProcTree(proc);
    }
    streamProcs.clear();
    if (child) {
      event.preventDefault();
      if (!closing) {
        closing = true;
        child.stdin.end();
        setTimeout(() => child?.kill(), 6500).unref();
      }
    } else closing = true;
  });
  app
    .whenReady()
    .then(start)
    .catch(() => fail('桌面窗口初始化失败。'));
}
