'use strict';

const EventEmitter = require('events');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const logger = require('./logger');
const { trackChild, killProcessTree } = require('./processTree');

const DOCKER_DESKTOP_EXE = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
const MAX_RESTARTS = 3;
const MAX_BACKEND_LOG_LINES = 150;

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr?.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (err) => {
      resolve({ code: -1, stdout: '', stderr: String(err.message) });
    });
    child.on('close', (code) => {
      resolve({ code: typeof code === 'number' ? code : -1, stdout, stderr });
    });
  });
}

function checkHealthUrl(baseUrl, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL('/health', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    } catch {
      resolve({ ok: false, status: 0, error: '无效的服务地址' });
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (body.length < 4096) body += String(chunk);
      });
      res.on('end', () => {
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode || 0,
          body,
        });
      });
    });
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message }));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: 'timeout' });
    });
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

function toSqliteUrl(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return `sqlite+aiosqlite:///${normalized}`;
}

class BackendManager extends EventEmitter {
  constructor({ config, resourcesPath, getDataDir }) {
    super();
    this.config = config;
    this.resourcesPath = resourcesPath || '';
    this.getDataDir = typeof getDataDir === 'function' ? getDataDir : () => config.getDataDir();
    this.child = null;
    this.state = 'stopped'; // stopped | starting | running | degraded | error
    this.mode = 'local';
    this.backendUrl = null;
    this.lastError = null;
    this.restartCount = 0;
    this.stopping = false;
    this.healthTimer = null;
    this.backendLogs = [];
    this.pythonExe = null;
  }

  _pushLog(stream, raw) {
    const lines = String(raw || '')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    for (const line of lines) {
      const entry = `[${stream}] ${line}`;
      this.backendLogs.push(entry);
      if (this.backendLogs.length > MAX_BACKEND_LOG_LINES) {
        this.backendLogs.shift();
      }
      logger.info('backend', entry);
    }
  }

  _setState(nextState, detail) {
    this.state = nextState;
    if (nextState === 'error' && detail) {
      this.lastError = detail;
    } else if (nextState === 'running') {
      this.lastError = null;
    }
    this.emit('state', this.getStatus());
  }

  getStatus() {
    return {
      state: this.state,
      mode: this.mode,
      backendUrl: this.backendUrl,
      lastError: this.lastError,
      restartCount: this.restartCount,
      pythonExe: this.pythonExe,
      recentLogs: this.backendLogs.slice(-40),
    };
  }

  _collectAncestorDirs(startDir, maxLevels = 4) {
    const dirs = [];
    if (!startDir) return dirs;
    let cur = path.resolve(startDir);
    for (let i = 0; i <= maxLevels; i += 1) {
      dirs.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return dirs;
  }

  _resolveBackendDir() {
    const cfg = this.config.get();
    const candidates = [];
    if (this.resourcesPath) {
      candidates.push(path.join(this.resourcesPath, 'backend'));
    }
    for (const dir of this._collectAncestorDirs(cfg && cfg.project_root, 4)) {
      candidates.push(path.join(dir, 'backend'));
    }
    candidates.push(path.resolve(__dirname, '../../backend'));

    for (const dir of candidates) {
      if (dir && fs.existsSync(path.join(dir, 'app', 'main.py'))) {
        return dir;
      }
    }
    return null;
  }

  async _resolvePythonExecutable() {
    const cfg = this.config.get();
    const candidates = [];

    if (cfg.pythonPath) {
      candidates.push({ cmd: cfg.pythonPath, prefixArgs: [] });
    }
    if (this.resourcesPath) {
      candidates.push({
        cmd: path.join(this.resourcesPath, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'),
        prefixArgs: [],
      });
    }
    const rootPool = [
      ...this._collectAncestorDirs(cfg.project_root, 4),
      ...this._collectAncestorDirs(path.resolve(__dirname, '../..'), 2),
    ].filter(Boolean);
    for (const root of rootPool) {
      if (process.platform === 'win32') {
        candidates.push({ cmd: path.join(root, '.venv', 'Scripts', 'python.exe'), prefixArgs: [] });
        candidates.push({ cmd: path.join(root, 'venv', 'Scripts', 'python.exe'), prefixArgs: [] });
      } else {
        candidates.push({ cmd: path.join(root, '.venv', 'bin', 'python'), prefixArgs: [] });
        candidates.push({ cmd: path.join(root, 'venv', 'bin', 'python'), prefixArgs: [] });
      }
    }
    if (process.platform === 'win32') {
      candidates.push({ cmd: 'python', prefixArgs: [] });
      candidates.push({ cmd: 'py', prefixArgs: ['-3'] });
    } else {
      candidates.push({ cmd: 'python3', prefixArgs: [] });
      candidates.push({ cmd: 'python', prefixArgs: [] });
    }

    const seen = new Set();
    const checkedErrors = [];
    for (const cand of candidates) {
      const key = `${cand.cmd}|${cand.prefixArgs.join(' ')}`;
      if (seen.has(key)) continue;
      seen.add(key);

      // Skip explicit absolute paths that do not exist
      if (path.isAbsolute(cand.cmd) && !fs.existsSync(cand.cmd)) {
        continue;
      }

      const probe = await runCommand(cand.cmd, [
        ...cand.prefixArgs,
        '-c',
        'import fastapi, uvicorn, aiosqlite, sqlalchemy, asyncssh, cryptography; print("OK")',
      ]);
      if (probe.code === 0 && probe.stdout.includes('OK')) {
        return cand;
      }
      checkedErrors.push(`${cand.cmd}: ${(probe.stderr || probe.stdout || `exit ${probe.code}`).trim().split(/\r?\n/)[0]}`);
    }
    return { error: checkedErrors.slice(0, 3).join(' ; ') };
  }

  async start(onProgress) {
    const emitProgress = (msg) => {
      logger.info('backend', msg);
      if (typeof onProgress === 'function') onProgress(msg);
    };

    await this.stop();
    this.stopping = false;
    this.restartCount = 0;
    this.lastError = null;
    this.backendLogs = [];

    const cfg = this.config.get();
    this.mode = cfg.mode || 'local';
    this._setState('starting');

    if (this.mode === 'remote') {
      return this._startRemote(cfg.remoteUrl, emitProgress);
    }
    if (this.mode === 'docker') {
      return this._startDocker(emitProgress);
    }
    return this._startLocalSidecar(emitProgress);
  }

  async _startRemote(remoteUrl, emitProgress) {
    if (!remoteUrl) {
      const err = '未配置远端团队服务地址，请在启动页或桌面设置中填写。';
      this._setState('error', err);
      return { ok: false, error: err };
    }
    emitProgress(`正在连接团队服务器 ${remoteUrl} ...`);
    const health = await checkHealthUrl(remoteUrl, 6000);
    if (!health.ok) {
      const err = `无法连接到团队服务器 ${remoteUrl}（${health.error || `HTTP ${health.status}`}）。请检查地址、网络或切换为「本机单机模式」。`;
      this._setState('error', err);
      return { ok: false, error: err };
    }
    this.backendUrl = remoteUrl;
    this._setState('running');
    this._startHealthWatch();
    return { ok: true, backendUrl: this.backendUrl };
  }

  async _startDocker(emitProgress) {
    const dockerUrl = 'http://127.0.0.1:8080';
    emitProgress('正在检测本地 Docker 服务...');
    if ((await checkHealthUrl(dockerUrl, 2500)).ok) {
      this.backendUrl = dockerUrl;
      this._setState('running');
      this._startHealthWatch();
      return { ok: true, backendUrl: this.backendUrl };
    }

    const info = await runCommand('docker', ['info']);
    if (info.code !== 0) {
      emitProgress('正在尝试启动 Docker Desktop（最长等待 3 分钟）...');
      try {
        if (fs.existsSync(DOCKER_DESKTOP_EXE)) {
          spawn(DOCKER_DESKTOP_EXE, [], { detached: true, stdio: 'ignore' }).unref();
        }
      } catch {
        // ignore
      }
      const dockerUp = await waitFor(
        async () => (await runCommand('docker', ['info'])).code === 0,
        180000,
        3000,
      );
      if (!dockerUp) {
        const err = 'Docker Desktop 启动超时。建议直接切换到「本机单机模式（零 Docker）」立即使用，或手动启动 Docker 后重试。';
        this._setState('error', err);
        return { ok: false, error: err };
      }
    }

    const projectRoot = this.config.get().project_root;
    if (!projectRoot || !fs.existsSync(path.join(projectRoot, 'docker-compose.yml'))) {
      const err = `未找到 docker-compose.yml（当前目录：${projectRoot || '未设置'}）。你可以切换为「本机单机模式」免 Docker 运行。`;
      this._setState('error', err);
      return { ok: false, error: err };
    }

    emitProgress('正在拉起 Argus AI Docker 容器...');
    let up = await runCommand('docker', ['compose', 'up', '-d', '--wait'], { cwd: projectRoot });
    if (up.code !== 0) {
      // Fallback for legacy Windows installations providing `docker-compose` v1 binary
      const fallbackUp = await runCommand('docker-compose', ['up', '-d'], { cwd: projectRoot });
      if (fallbackUp.code === 0) {
        up = fallbackUp;
      }
    }
    if (up.code !== 0) {
      const detail = (up.stderr || '').trim().split(/\r?\n/).slice(-2).join(' ');
      const err = `Docker 容器启动失败：${detail || '请检查 Docker 日志'}`;
      this._setState('error', err);
      return { ok: false, error: err };
    }

    emitProgress('等待 Docker 服务健康检查...');
    const healthy = await waitFor(async () => (await checkHealthUrl(dockerUrl, 2500)).ok, 120000, 2000);
    if (!healthy) {
      const err = 'Docker 服务健康检查超时，请检查 docker compose logs。';
      this._setState('error', err);
      return { ok: false, error: err };
    }

    this.backendUrl = dockerUrl;
    this._setState('running');
    this._startHealthWatch();
    return { ok: true, backendUrl: this.backendUrl };
  }

  async _startLocalSidecar(emitProgress) {
    emitProgress('正在定位本地后端引擎...');
    const backendDir = this._resolveBackendDir();
    if (!backendDir) {
      const err = '未找到 backend/app/main.py。请在设置中确认项目目录，或切换为「团队远端模式」。';
      this._setState('error', err);
      return { ok: false, error: err };
    }

    emitProgress('正在检测本地 Python 运行环境（零 Docker）...');
    const py = await this._resolvePythonExecutable();
    if (!py || py.error) {
      const err = `未检测到包含 FastAPI/SQLite 依赖的 Python 环境（${py?.error || '未安装'}）。请确认项目 .venv 存在，或在下方切换为「团队远端模式 / Docker 模式」。`;
      this._setState('error', err);
      return { ok: false, error: err };
    }
    this.pythonExe = py.cmd;

    const port = await findFreePort('127.0.0.1');
    const dataDir = this.getDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'argus.db');
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const cfg = this.config.get();
    const env = {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      DATABASE_URL: toSqliteUrl(dbPath),
      JWT_SECRET: cfg.jwtSecret,
      JWT_EXPIRE_MINUTES: '43200',
      SANDBOX_MODE: 'local',
      BACKUP_DIR: backupDir,
      CORS_ORIGINS: 'http://127.0.0.1,http://localhost',
      ENVIRONMENT: 'desktop',
    };

    emitProgress(`正在启动本地 Argus 服务（127.0.0.1:${port}，SQLite WAL）...`);
    const args = [
      ...py.prefixArgs,
      '-m',
      'uvicorn',
      'app.main:app',
      '--app-dir',
      backendDir,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--log-level',
      'info',
    ];

    const child = spawn(py.cmd, args, {
      cwd: backendDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    trackChild(child, 'argus-backend-sidecar');

    child.stdout.on('data', (d) => this._pushLog('stdout', d));
    child.stderr.on('data', (d) => this._pushLog('stderr', d));

    let earlyExit = null;
    child.once('exit', (code, signal) => {
      earlyExit = { code, signal };
      if (this.child === child) {
        this.child = null;
      }
      if (!this.stopping && this.state === 'running') {
        logger.error('backend', `Local sidecar crashed unexpectedly (code=${code}, signal=${signal})`);
        this._handleUnexpectedCrash();
      }
    });

    const targetUrl = `http://127.0.0.1:${port}`;
    const ready = await waitFor(async () => {
      if (earlyExit) return true;
      return (await checkHealthUrl(targetUrl, 1500)).ok;
    }, 35000, 400);

    if (earlyExit || !ready) {
      const tail = this.backendLogs.slice(-4).join(' | ');
      const err = earlyExit
        ? `本地后端启动后异常退出（exit ${earlyExit.code}）：${tail || '请查看日志文件'}`
        : `本地后端健康检查超时（35s）：${tail || '请查看日志文件'}`;
      await this.stop();
      this._setState('error', err);
      return { ok: false, error: err };
    }

    this.backendUrl = targetUrl;
    this._setState('running');
    this._startHealthWatch();
    return { ok: true, backendUrl: this.backendUrl };
  }

  async _handleUnexpectedCrash() {
    if (this.stopping) return;
    if (this.restartCount >= MAX_RESTARTS) {
      const err = `本地后端连续异常退出 ${MAX_RESTARTS} 次，已停止自动重启。请查看日志并点击「重启服务」。`;
      this._setState('error', err);
      this.emit('crashed', err);
      return;
    }
    this.restartCount += 1;
    const delay = this.restartCount * 1500;
    this._setState('degraded', `本地服务异常退出，${Math.round(delay / 1000)} 秒后自动恢复（第 ${this.restartCount}/${MAX_RESTARTS} 次）...`);
    await new Promise((r) => setTimeout(r, delay));
    if (this.stopping) return;
    const res = await this._startLocalSidecar(() => {});
    if (res.ok) {
      this.emit('restarted', res.backendUrl);
    } else {
      this.emit('crashed', res.error);
    }
  }

  _startHealthWatch() {
    this._stopHealthWatch();
    this.healthTimer = setInterval(async () => {
      if (this.stopping || !this.backendUrl) return;
      const health = await checkHealthUrl(this.backendUrl, 4000);
      if (!health.ok && this.state === 'running') {
        this._setState('degraded', '后端健康检查暂时无响应');
      } else if (health.ok && this.state === 'degraded') {
        this._setState('running');
      }
    }, 15000);
    this.healthTimer.unref();
  }

  _stopHealthWatch() {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  async stop() {
    this.stopping = true;
    this._stopHealthWatch();
    const proc = this.child;
    this.child = null;
    if (proc && proc.pid) {
      await killProcessTree(proc.pid, 'argus-backend-sidecar');
    }
    this.backendUrl = null;
    this._setState('stopped');
  }
}

module.exports = {
  BackendManager,
  findFreePort,
  checkHealthUrl,
};
