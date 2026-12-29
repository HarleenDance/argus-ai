'use strict';

/**
 * Multi-Profile manager with active / pending / lastKnownGood rollback state machine.
 * Inspired by DSH Desktop's profile-manager.ts.
 */

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DEFAULT_PROFILE = 'desktop';
const PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
const STATE_VERSION = 1;

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function assertValidProfileName(name) {
  if (typeof name !== 'string' || !PROFILE_NAME_RE.test(name) || name === '.' || name === '..') {
    throw new Error(`非法 Profile 名称：${String(name)}（仅允许字母/数字/._-，1-48字符）`);
  }
}

class ProfileManager {
  constructor() {
    this.userDataDir = null;
    this.profilesRoot = null;
    this.statePath = null;
    this.state = null;
  }

  init(userDataDir) {
    this.userDataDir = userDataDir;
    this.profilesRoot = path.join(userDataDir, 'profiles');
    this.statePath = path.join(userDataDir, 'profiles-state.json');
    fs.mkdirSync(this.profilesRoot, { recursive: true });

    // Load persisted state or initialize defaults
    let loaded = null;
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        if (parsed && parsed.version === STATE_VERSION && typeof parsed.active === 'string') {
          assertValidProfileName(parsed.active);
          loaded = {
            version: STATE_VERSION,
            active: parsed.active,
            lastKnownGood:
              typeof parsed.lastKnownGood === 'string' && PROFILE_NAME_RE.test(parsed.lastKnownGood)
                ? parsed.lastKnownGood
                : DEFAULT_PROFILE,
            pending:
              typeof parsed.pending === 'string' && PROFILE_NAME_RE.test(parsed.pending)
                ? parsed.pending
                : undefined,
            lastRollbackReason:
              typeof parsed.lastRollbackReason === 'string' ? parsed.lastRollbackReason : undefined,
          };
        }
      }
    } catch (err) {
      logger.warn('profiles', 'Invalid profiles-state.json, resetting to defaults', err);
    }

    this.state = loaded || {
      version: STATE_VERSION,
      active: DEFAULT_PROFILE,
      lastKnownGood: DEFAULT_PROFILE,
    };

    // Ensure default profile directory exists and migrate legacy root data/ if present
    this._ensureProfileDir(DEFAULT_PROFILE, '默认桌面工作环境');
    this._migrateLegacyDataIfNeeded();

    // If a pending switch was requested before restart, activate it tentatively;
    // commitBootSuccess() will promote it to lastKnownGood once backend is healthy.
    if (this.state.pending) {
      if (this._profileExists(this.state.pending)) {
        this.state.active = this.state.pending;
      } else {
        delete this.state.pending;
      }
    }

    if (!this._profileExists(this.state.active)) {
      this.state.active = DEFAULT_PROFILE;
    }
    this._saveState();
    return this.getSummary();
  }

  _migrateLegacyDataIfNeeded() {
    const legacyDb = path.join(this.userDataDir, 'data', 'argus.db');
    const defaultDataDir = this.getProfileDataDir(DEFAULT_PROFILE);
    const targetDb = path.join(defaultDataDir, 'argus.db');
    if (fs.existsSync(legacyDb) && !fs.existsSync(targetDb)) {
      try {
        fs.mkdirSync(defaultDataDir, { recursive: true });
        fs.copyFileSync(legacyDb, targetDb);
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(legacyDb + suffix)) {
            fs.copyFileSync(legacyDb + suffix, targetDb + suffix);
          }
        }
        logger.info('profiles', 'Migrated legacy SQLite database into default desktop profile');
      } catch (err) {
        logger.warn('profiles', 'Failed to copy legacy SQLite db into default profile', err);
      }
    }
  }

  _profileDir(name) {
    assertValidProfileName(name);
    return path.join(this.profilesRoot, name);
  }

  _profileExists(name) {
    return fs.existsSync(path.join(this._profileDir(name), 'profile.json'));
  }

  _ensureProfileDir(name, description = '') {
    const dir = this._profileDir(name);
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
    const metaPath = path.join(dir, 'profile.json');
    if (!fs.existsSync(metaPath)) {
      atomicWriteJson(metaPath, {
        name,
        description: description || `${name} 工作环境`,
        createdAt: new Date().toISOString(),
        mode: 'local',
        remoteUrl: 'http://127.0.0.1:8080',
      });
    }
    return dir;
  }

  _saveState() {
    if (!this.statePath || !this.state) return;
    atomicWriteJson(this.statePath, this.state);
  }

  getActiveName() {
    return this.state?.active || DEFAULT_PROFILE;
  }

  getProfileDir(name = this.getActiveName()) {
    return this._profileDir(name);
  }

  getProfileDataDir(name = this.getActiveName()) {
    const dir = path.join(this._profileDir(name), 'data');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getProfilePluginsDir(name = this.getActiveName()) {
    const dir = path.join(this._profileDir(name), 'plugins');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getProfileMeta(name = this.getActiveName()) {
    const metaPath = path.join(this._profileDir(name), 'profile.json');
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch {
      return { name, description: '' };
    }
  }

  list() {
    if (!this.profilesRoot || !fs.existsSync(this.profilesRoot)) return [];
    const results = [];
    for (const dirent of fs.readdirSync(this.profilesRoot, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      if (!PROFILE_NAME_RE.test(dirent.name)) continue;
      const dir = path.join(this.profilesRoot, dirent.name);
      const metaPath = path.join(dir, 'profile.json');
      if (!fs.existsSync(metaPath)) continue;
      let meta = { name: dirent.name, description: '' };
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {
        // fallback
      }
      const dbPath = path.join(dir, 'data', 'argus.db');
      const dbSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
      results.push({
        name: dirent.name,
        description: meta.description || '',
        createdAt: meta.createdAt || null,
        dir,
        dbSizeBytes,
        isActive: dirent.name === this.state.active,
        isLastKnownGood: dirent.name === this.state.lastKnownGood,
        isDefault: dirent.name === DEFAULT_PROFILE,
      });
    }
    results.sort((a, b) => {
      if (a.isDefault) return -1;
      if (b.isDefault) return 1;
      return a.name.localeCompare(b.name);
    });
    return results;
  }

  getSummary() {
    return {
      active: this.state.active,
      lastKnownGood: this.state.lastKnownGood,
      pending: this.state.pending || null,
      lastRollbackReason: this.state.lastRollbackReason || null,
      profiles: this.list(),
    };
  }

  create(name, { description = '', cloneFrom = '' } = {}) {
    assertValidProfileName(name);
    if (this._profileExists(name)) {
      throw new Error(`Profile "${name}" 已存在`);
    }
    const targetDir = this._ensureProfileDir(name, description);
    if (cloneFrom) {
      assertValidProfileName(cloneFrom);
      if (!this._profileExists(cloneFrom)) {
        throw new Error(`源 Profile "${cloneFrom}" 不存在`);
      }
      const srcDir = this._profileDir(cloneFrom);
      for (const file of ['plugins-state.json', 'plugins-registry.json', 'plugin-settings.json']) {
        const srcFile = path.join(srcDir, file);
        if (fs.existsSync(srcFile)) {
          fs.copyFileSync(srcFile, path.join(targetDir, file));
        }
      }
    }
    logger.info('profiles', `Created profile "${name}"${cloneFrom ? ` (cloned from ${cloneFrom})` : ''}`);
    return this.getSummary();
  }

  select(name) {
    assertValidProfileName(name);
    if (!this._profileExists(name)) {
      throw new Error(`Profile "${name}" 不存在`);
    }
    if (name === this.state.active) {
      return { changed: false, summary: this.getSummary() };
    }
    this.state.pending = name;
    this.state.active = name;
    delete this.state.lastRollbackReason;
    this._saveState();
    logger.info('profiles', `Selected profile "${name}" (lastKnownGood=${this.state.lastKnownGood})`);
    return { changed: true, summary: this.getSummary() };
  }

  commitBootSuccess() {
    if (!this.state) return;
    if (this.state.pending || this.state.lastKnownGood !== this.state.active) {
      this.state.lastKnownGood = this.state.active;
      delete this.state.pending;
      this._saveState();
      logger.info('profiles', `Committed profile "${this.state.active}" as lastKnownGood`);
    }
  }

  rollbackToLastKnownGood(reason) {
    if (!this.state) return { rolledBack: false };
    const fallback = this._profileExists(this.state.lastKnownGood)
      ? this.state.lastKnownGood
      : DEFAULT_PROFILE;
    if (this.state.active === fallback) {
      return { rolledBack: false, active: this.state.active };
    }
    const failed = this.state.active;
    this.state.active = fallback;
    delete this.state.pending;
    this.state.lastRollbackReason = `Profile "${failed}" 启动失败（${reason || '未知原因'}），已自动回退到 "${fallback}"`;
    this._saveState();
    logger.warn('profiles', this.state.lastRollbackReason);
    return { rolledBack: true, failed, active: fallback, reason: this.state.lastRollbackReason };
  }

  delete(name) {
    assertValidProfileName(name);
    if (name === DEFAULT_PROFILE) {
      throw new Error('默认 Profile "desktop" 不可删除');
    }
    if (name === this.state.active) {
      throw new Error('无法删除当前正在使用的 Profile，请先切换到其他 Profile');
    }
    const dir = this._profileDir(name);
    if (!fs.existsSync(dir)) {
      throw new Error(`Profile "${name}" 不存在`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    if (this.state.lastKnownGood === name) {
      this.state.lastKnownGood = DEFAULT_PROFILE;
    }
    if (this.state.pending === name) {
      delete this.state.pending;
    }
    this._saveState();
    logger.info('profiles', `Deleted profile "${name}"`);
    return this.getSummary();
  }
}

module.exports = {
  ProfileManager,
  DEFAULT_PROFILE,
  assertValidProfileName,
};
