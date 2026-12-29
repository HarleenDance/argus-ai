'use strict';

/**
 * Scheduled & Interactive Update Checker
 * Inspired by DSH Desktop's updates.ts + update-checker.ts.
 */

const fs = require('fs');
const https = require('https');
const path = require('path');
const logger = require('./logger');

const DEFAULT_REPO = 'HarleenDance/argus-ai';
const REQUEST_TIMEOUT_MS = 12_000;

function parseSemVer(raw) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(String(raw || '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function fetchLatestReleaseJson(repo, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        headers: {
          'User-Agent': 'Argus-AI-Desktop',
          Accept: 'application/vnd.github+json',
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (d) => {
          if (raw.length < 256 * 1024) raw += String(d);
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(raw));
            } catch (e) {
              reject(e);
            }
          } else {
            reject(new Error(`GitHub API HTTP ${res.statusCode || 0}`));
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('检查更新超时'));
    });
  });
}

class DesktopUpdater {
  constructor({ currentVersion, userDataDir, repo = DEFAULT_REPO }) {
    this.currentVersion = currentVersion || '0.43.0';
    this.userDataDir = userDataDir;
    this.repo = repo;
    this.statePath = path.join(userDataDir, 'updater-state.json');
    this.checking = false;
    this.lastResult = null;
    this.pollTimer = null;
  }

  _readState() {
    try {
      if (fs.existsSync(this.statePath)) {
        return JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      }
    } catch {
      // ignore
    }
    return { autoCheck: true, lastCheckedAt: null, lastPromptedVersion: null };
  }

  _saveState(state) {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch {
      // ignore
    }
  }

  getStatus() {
    const state = this._readState();
    return {
      currentVersion: this.currentVersion,
      repo: this.repo,
      checking: this.checking,
      autoCheck: state.autoCheck !== false,
      lastCheckedAt: state.lastCheckedAt || null,
      lastResult: this.lastResult,
    };
  }

  setAutoCheck(enabled) {
    const state = this._readState();
    state.autoCheck = Boolean(enabled);
    this._saveState(state);
    if (state.autoCheck) this.startSchedule();
    else this.stopSchedule();
    return this.getStatus();
  }

  async checkNow() {
    if (this.checking) return this.getStatus();
    this.checking = true;
    try {
      const release = await fetchLatestReleaseJson(this.repo);
      const latestTag = String(release.tag_name || '').replace(/^v/i, '');
      const cmp = compareSemVer(latestTag, this.currentVersion);
      const exeAsset = Array.isArray(release.assets)
        ? release.assets.find((a) => String(a.name || '').toLowerCase().endsWith('.exe'))
        : null;

      const status = cmp > 0 ? 'update-available' : 'up-to-date';
      this.lastResult = {
        status,
        latestVersion: latestTag || this.currentVersion,
        releaseName: release.name || latestTag,
        releaseUrl: release.html_url || `https://github.com/${this.repo}/releases`,
        downloadUrl: exeAsset?.browser_download_url || release.html_url || '',
        publishedAt: release.published_at || null,
        notes: String(release.body || '').slice(0, 1200),
      };

      const state = this._readState();
      state.lastCheckedAt = new Date().toISOString();
      this._saveState(state);
      logger.info('updater', `Update check finished: ${status} (current=${this.currentVersion}, latest=${latestTag})`);
    } catch (err) {
      this.lastResult = {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
      logger.warn('updater', `Update check failed: ${this.lastResult.error}`);
    } finally {
      this.checking = false;
    }
    return this.getStatus();
  }

  startSchedule() {
    this.stopSchedule();
    const state = this._readState();
    if (state.autoCheck === false) return;
    // Delayed initial check (90s after launch) so startup stays fast and never blocks UI
    this.pollTimer = setTimeout(() => {
      void this.checkNow();
      this.pollTimer = setInterval(() => {
        void this.checkNow();
      }, 6 * 60 * 60 * 1000);
      this.pollTimer.unref();
    }, 90_000);
    this.pollTimer.unref();
  }

  stopSchedule() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

module.exports = {
  DesktopUpdater,
  parseSemVer,
  compareSemVer,
};
