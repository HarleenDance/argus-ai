'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const VALID_MODES = new Set(['local', 'remote', 'docker']);

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeRemoteUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

class DesktopConfig {
  constructor() {
    this.userDataDir = null;
    this.configPath = null;
    this.data = null;
  }

  init(userDataDir, defaultProjectRoot) {
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'config.json');

    let loaded = {};
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          loaded = parsed;
        }
      }
    } catch (err) {
      logger.warn('config', 'Failed to read existing config.json, resetting to defaults', err);
    }

    const mode = VALID_MODES.has(loaded.mode) ? loaded.mode : 'local';
    const jwtSecret =
      typeof loaded.jwtSecret === 'string' && loaded.jwtSecret.length >= 32
        ? loaded.jwtSecret
        : crypto.randomBytes(32).toString('hex');

    const projectRoot =
      typeof loaded.project_root === 'string' && loaded.project_root.trim()
        ? loaded.project_root.trim()
        : defaultProjectRoot;

    const remoteUrl = normalizeRemoteUrl(loaded.remoteUrl) || 'http://127.0.0.1:8080';
    const recentWorkspaces = Array.isArray(loaded.recentWorkspaces)
      ? loaded.recentWorkspaces.filter((p) => typeof p === 'string' && p.trim()).slice(0, 20)
      : [];
    const recentWorkspaceMeta =
      loaded.recentWorkspaceMeta && typeof loaded.recentWorkspaceMeta === 'object'
        ? loaded.recentWorkspaceMeta
        : {};

    this.data = {
      version: 2,
      mode,
      remoteUrl,
      project_root: projectRoot,
      pythonPath: typeof loaded.pythonPath === 'string' ? loaded.pythonPath.trim() : '',
      jwtSecret,
      minimizeToTray: loaded.minimizeToTray === true,
      disableHardwareAcceleration: loaded.disableHardwareAcceleration === true,
      sandboxPreset:
        typeof loaded.sandboxPreset === 'string' &&
        ['read-only', 'workspace-write', 'full-access'].includes(loaded.sandboxPreset)
          ? loaded.sandboxPreset
          : 'workspace-write',
      requireCommandApproval: loaded.requireCommandApproval !== false,
      lastWorkspacePath:
        typeof loaded.lastWorkspacePath === 'string' ? loaded.lastWorkspacePath.trim() : '',
      recentWorkspaces,
      recentWorkspaceMeta,
      windowBounds:
        loaded.windowBounds && typeof loaded.windowBounds === 'object'
          ? {
              width: Number(loaded.windowBounds.width) || 1440,
              height: Number(loaded.windowBounds.height) || 900,
              x: typeof loaded.windowBounds.x === 'number' ? loaded.windowBounds.x : undefined,
              y: typeof loaded.windowBounds.y === 'number' ? loaded.windowBounds.y : undefined,
              isMaximized: loaded.windowBounds.isMaximized === true,
            }
          : { width: 1440, height: 900, isMaximized: false },
    };

    this.save();
    return this.data;
  }

  get() {
    return this.data;
  }

  getDataDir() {
    const dir = path.join(this.userDataDir, 'data');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getPublicConfig() {
    const d = this.data || {};
    return {
      mode: d.mode || 'local',
      remoteUrl: d.remoteUrl || 'http://127.0.0.1:8080',
      projectRoot: d.project_root || '',
      pythonPath: d.pythonPath || '',
      minimizeToTray: d.minimizeToTray === true,
      disableHardwareAcceleration: d.disableHardwareAcceleration === true,
      sandboxPreset: d.sandboxPreset || 'workspace-write',
      requireCommandApproval: d.requireCommandApproval !== false,
      lastWorkspacePath: d.lastWorkspacePath || '',
      recentWorkspaces: Array.isArray(d.recentWorkspaces) ? d.recentWorkspaces : [],
      dataDir: this.userDataDir ? path.join(this.userDataDir, 'data') : '',
      logDir: this.userDataDir ? path.join(this.userDataDir, 'logs') : '',
    };
  }

  update(patch) {
    if (!patch || typeof patch !== 'object') return this.getPublicConfig();
    if (patch.mode !== undefined) {
      if (!VALID_MODES.has(patch.mode)) {
        throw new Error(`无效的运行模式: ${String(patch.mode)}`);
      }
      this.data.mode = patch.mode;
    }
    if (patch.remoteUrl !== undefined) {
      const normalized = normalizeRemoteUrl(patch.remoteUrl);
      if (!normalized) {
        throw new Error('远端服务地址格式无效（仅支持 http:// 或 https://）');
      }
      this.data.remoteUrl = normalized;
    }
    if (patch.projectRoot !== undefined && typeof patch.projectRoot === 'string') {
      this.data.project_root = patch.projectRoot.trim();
    }
    if (patch.pythonPath !== undefined && typeof patch.pythonPath === 'string') {
      this.data.pythonPath = patch.pythonPath.trim();
    }
    if (patch.minimizeToTray !== undefined) {
      this.data.minimizeToTray = Boolean(patch.minimizeToTray);
    }
    if (patch.disableHardwareAcceleration !== undefined) {
      this.data.disableHardwareAcceleration = Boolean(patch.disableHardwareAcceleration);
    }
    if (patch.sandboxPreset !== undefined && ['read-only', 'workspace-write', 'full-access'].includes(patch.sandboxPreset)) {
      this.data.sandboxPreset = patch.sandboxPreset;
    }
    if (patch.requireCommandApproval !== undefined) {
      this.data.requireCommandApproval = Boolean(patch.requireCommandApproval);
    }
    if (patch.lastWorkspacePath !== undefined && typeof patch.lastWorkspacePath === 'string') {
      const cleaned = patch.lastWorkspacePath.trim();
      this.data.lastWorkspacePath = cleaned;
      if (cleaned) {
        this.recordRecentWorkspace(cleaned);
        return this.getPublicConfig();
      }
    }
    this.save();
    return this.getPublicConfig();
  }

  recordRecentWorkspace(dirPath, customName) {
    const cleaned = String(dirPath || '').trim();
    if (!cleaned || !this.data) return [];
    this.data.lastWorkspacePath = cleaned;
    const prevList = Array.isArray(this.data.recentWorkspaces) ? this.data.recentWorkspaces : [];
    const nextList = [cleaned, ...prevList.filter((p) => p !== cleaned)].slice(0, 20);
    this.data.recentWorkspaces = nextList;
    if (!this.data.recentWorkspaceMeta || typeof this.data.recentWorkspaceMeta !== 'object') {
      this.data.recentWorkspaceMeta = {};
    }
    const prevMeta = this.data.recentWorkspaceMeta[cleaned] || {};
    this.data.recentWorkspaceMeta[cleaned] = {
      name: customName || prevMeta.name || path.basename(cleaned) || cleaned,
      lastOpenedAt: new Date().toISOString(),
      pinned: prevMeta.pinned === true,
    };
    this.save();
    return this.listRecentWorkspaces();
  }

  listRecentWorkspaces() {
    if (!this.data) return [];
    const list = Array.isArray(this.data.recentWorkspaces) ? this.data.recentWorkspaces : [];
    const metaMap = this.data.recentWorkspaceMeta || {};
    const items = list.map((rootPath) => {
      const meta = metaMap[rootPath] || {};
      let exists = false;
      try {
        exists = fs.existsSync(rootPath) && fs.statSync(rootPath).isDirectory();
      } catch {
        exists = false;
      }
      return {
        rootPath,
        name: meta.name || path.basename(rootPath) || rootPath,
        lastOpenedAt: meta.lastOpenedAt || null,
        pinned: meta.pinned === true,
        exists,
      };
    });
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return 0;
    });
    return items;
  }

  removeRecentWorkspace(dirPath) {
    const cleaned = String(dirPath || '').trim();
    if (!cleaned || !this.data) return this.listRecentWorkspaces();
    this.data.recentWorkspaces = (this.data.recentWorkspaces || []).filter((p) => p !== cleaned);
    if (this.data.recentWorkspaceMeta && this.data.recentWorkspaceMeta[cleaned]) {
      delete this.data.recentWorkspaceMeta[cleaned];
    }
    if (this.data.lastWorkspacePath === cleaned) {
      this.data.lastWorkspacePath = this.data.recentWorkspaces[0] || '';
    }
    this.save();
    return this.listRecentWorkspaces();
  }

  togglePinWorkspace(dirPath) {
    const cleaned = String(dirPath || '').trim();
    if (!cleaned || !this.data) return this.listRecentWorkspaces();
    if (!this.data.recentWorkspaceMeta || typeof this.data.recentWorkspaceMeta !== 'object') {
      this.data.recentWorkspaceMeta = {};
    }
    const prev = this.data.recentWorkspaceMeta[cleaned] || {
      name: path.basename(cleaned) || cleaned,
      lastOpenedAt: new Date().toISOString(),
    };
    this.data.recentWorkspaceMeta[cleaned] = { ...prev, pinned: !prev.pinned };
    this.save();
    return this.listRecentWorkspaces();
  }

  _workspaceCacheFile(workspaceKey) {
    const key = String(workspaceKey || 'default').trim() || 'default';
    const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
    const dir = path.join(this.userDataDir, 'workspace-storage');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${hash}.json`);
  }

  saveWorkspaceState(workspaceKey, state) {
    if (!this.userDataDir || !state || typeof state !== 'object') return { ok: false };
    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized, 'utf8') > 2 * 1024 * 1024) {
      throw new Error('工作区缓存超过 2MB 上限');
    }
    const target = this._workspaceCacheFile(workspaceKey);
    atomicWriteJson(target, state);
    return { ok: true };
  }

  loadWorkspaceState(workspaceKey) {
    if (!this.userDataDir) return null;
    const target = this._workspaceCacheFile(workspaceKey);
    try {
      if (!fs.existsSync(target)) return null;
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      logger.warn('config', `Failed to read workspace cache ${target}`, err);
      return null;
    }
  }

  clearWorkspaceState(workspaceKey) {
    if (!this.userDataDir) return { ok: true };
    const target = this._workspaceCacheFile(workspaceKey);
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // ignore
    }
    return { ok: true };
  }

  _checkpointsFile(workspaceKey) {
    const key = String(workspaceKey || 'default').trim() || 'default';
    const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
    const dir = path.join(this.userDataDir, 'checkpoints');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${hash}.json`);
  }

  loadCheckpoints(workspaceKey) {
    if (!this.userDataDir) return [];
    const target = this._checkpointsFile(workspaceKey);
    try {
      if (!fs.existsSync(target)) return [];
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      logger.warn('config', `Failed to read checkpoints ${target}`, err);
      return [];
    }
  }

  saveCheckpoints(workspaceKey, checkpoints) {
    if (!this.userDataDir || !Array.isArray(checkpoints)) return { ok: false, count: 0 };
    const MAX_DISK_BYTES = 25 * 1024 * 1024; // 25MB per workspace (vs 1.5MB localStorage)
    let trimmed = checkpoints.slice(0, 50);
    while (trimmed.length > 0) {
      const bytes = Buffer.byteLength(JSON.stringify(trimmed), 'utf8');
      if (bytes <= MAX_DISK_BYTES || trimmed.length === 1) break;
      trimmed = trimmed.slice(0, trimmed.length - 1);
    }
    const target = this._checkpointsFile(workspaceKey);
    atomicWriteJson(target, trimmed);
    return { ok: true, count: trimmed.length };
  }

  saveWindowBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return;
    this.data.windowBounds = {
      width: Math.max(1024, Number(bounds.width) || 1440),
      height: Math.max(640, Number(bounds.height) || 900),
      x: typeof bounds.x === 'number' ? bounds.x : undefined,
      y: typeof bounds.y === 'number' ? bounds.y : undefined,
      isMaximized: bounds.isMaximized === true,
    };
    this.save();
  }

  save() {
    if (!this.configPath || !this.data) return;
    try {
      atomicWriteJson(this.configPath, this.data);
    } catch (err) {
      logger.error('config', 'Failed to persist config.json', err);
    }
  }
}

module.exports = {
  DesktopConfig,
  normalizeRemoteUrl,
};
