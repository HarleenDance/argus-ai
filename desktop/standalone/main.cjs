const { app, BrowserWindow, dialog, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');

const home = path.join(app.getPath('appData'), 'Argus AI Desktop');
const data = path.join(home, 'profile', 'data');
fs.mkdirSync(data, { recursive: true });
app.setPath('userData', home);
app.setAppUserModelId('ai.argus.standalone');
let win,
  child,
  closing = false,
  failed = false,
  origin = '';
const access = randomBytes(32).toString('hex');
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
  const ses = session.defaultSession;
  const { workspaceAccess } = require('./file-access.cjs');
  ses.setPermissionRequestHandler(workspaceAccess(() => win, () => origin, dialog));
  ses.setPermissionCheckHandler(() => false);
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
