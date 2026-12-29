'use strict';

const fs = require('fs');
const path = require('path');
const { maskSecrets } = require('./maskSecrets');

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5MB per file
const MAX_RING_LINES = 250;

class DesktopLogger {
  constructor() {
    this.logDir = null;
    this.logFile = null;
    this.ring = [];
  }

  init(baseDir) {
    try {
      this.logDir = path.join(baseDir, 'logs');
      fs.mkdirSync(this.logDir, { recursive: true });
      const dateTag = new Date().toISOString().slice(0, 10);
      this.logFile = path.join(this.logDir, `argus-desktop-${dateTag}.log`);
      this._rotateIfOversized();
    } catch {
      this.logDir = null;
      this.logFile = null;
    }
  }

  _rotateIfOversized() {
    if (!this.logFile) return;
    try {
      if (fs.existsSync(this.logFile)) {
        const stat = fs.statSync(this.logFile);
        if (stat.size > MAX_LOG_BYTES) {
          const rotated = `${this.logFile}.prev`;
          try {
            if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
            fs.renameSync(this.logFile, rotated);
          } catch {
            // ignore rotation error
          }
        }
      }
    } catch {
      // ignore stat error
    }
  }

  _format(level, scope, message, detail) {
    const ts = new Date().toISOString();
    let suffix = '';
    if (detail !== undefined && detail !== null) {
      if (detail instanceof Error) {
        suffix = ` | ${detail.stack || detail.message}`;
      } else if (typeof detail === 'string') {
        suffix = ` | ${detail}`;
      } else {
        try {
          suffix = ` | ${JSON.stringify(detail)}`;
        } catch {
          suffix = ` | ${String(detail)}`;
        }
      }
    }
    return maskSecrets(`[${ts}] [${level}] [${scope}] ${message}${suffix}`);
  }

  write(level, scope, message, detail) {
    const line = this._format(level, scope, message, detail);
    this.ring.push(line);
    if (this.ring.length > MAX_RING_LINES) {
      this.ring.splice(0, this.ring.length - MAX_RING_LINES);
    }
    if (level === 'ERROR') {
      process.stderr.write(`${line}\n`);
    } else if (process.env.ARGUS_DESKTOP_DEBUG === '1') {
      process.stdout.write(`${line}\n`);
    }
    if (this.logFile) {
      try {
        fs.appendFileSync(this.logFile, `${line}\n`, 'utf8');
      } catch {
        // never crash because of log write failure
      }
    }
  }

  info(scope, message, detail) {
    this.write('INFO', scope, message, detail);
  }

  warn(scope, message, detail) {
    this.write('WARN', scope, message, detail);
  }

  error(scope, message, detail) {
    this.write('ERROR', scope, message, detail);
  }

  getRecentLines(limit = 120) {
    const safeLimit = Math.max(1, Math.min(limit, MAX_RING_LINES));
    return this.ring.slice(-safeLimit);
  }

  getLogDir() {
    return this.logDir;
  }

  getLogFile() {
    return this.logFile;
  }
}

module.exports = new DesktopLogger();
