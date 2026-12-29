'use strict';

/**
 * Zero-dependency ZIP diagnostics archiver with secret redaction and retention.
 * Inspired by DSH Desktop's diagnostic-export-worker (keeps latest 3 archives).
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { maskSecrets } = require('./maskSecrets');
const logger = require('./logger');

const MAX_ARCHIVES = 3;
const MAX_SINGLE_LOG_BYTES = 2 * 1024 * 1024;
const ARCHIVE_RE = /^diagnostics-\d+(?:-[0-9a-f-]+)?\.zip$/u;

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

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

/**
 * Create a standard ZIP archive Buffer from [{ name, data: Buffer | string }].
 */
function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { dosDate, dosTime } = dosDateTime();

  for (const entry of entries) {
    const nameBuf = Buffer.from(String(entry.name).replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local file header (30 bytes)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function pruneOldArchives(diagDir) {
  try {
    const files = fs
      .readdirSync(diagDir)
      .filter((name) => ARCHIVE_RE.test(name))
      .map((name) => {
        const full = path.join(diagDir, name);
        try {
          const st = fs.lstatSync(full);
          if (!st.isFile() || st.isSymbolicLink()) return null;
          return { full, mtime: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);

    for (const stale of files.slice(MAX_ARCHIVES)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore prune failure
      }
    }
  } catch {
    // ignore
  }
}

function exportDiagnosticsBundle({
  userDataDir,
  logDir,
  appVersion,
  configSummary,
  backendStatus,
  profileSummary,
  pluginInventory,
  sandboxPolicy,
}) {
  const diagDir = path.join(userDataDir, 'diagnostics');
  fs.mkdirSync(diagDir, { recursive: true });

  const entries = [];

  const envReport = {
    exportedAt: new Date().toISOString(),
    appVersion: appVersion || 'unknown',
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron || null,
    osRelease: os.release(),
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    freeMemMB: Math.round(os.freemem() / (1024 * 1024)),
    config: configSummary || {},
    backend: backendStatus || {},
    profiles: profileSummary || {},
    plugins: pluginInventory || [],
    sandbox: sandboxPolicy || {},
  };

  entries.push({
    name: 'environment.json',
    data: maskSecrets(JSON.stringify(envReport, null, 2)),
  });

  // Collect recent desktop logs (redacted)
  if (logDir && fs.existsSync(logDir)) {
    try {
      const logFiles = fs
        .readdirSync(logDir)
        .filter((f) => f.endsWith('.log') || f.endsWith('.prev'))
        .map((f) => {
          const full = path.join(logDir, f);
          try {
            const st = fs.lstatSync(full);
            if (!st.isFile() || st.isSymbolicLink()) return null;
            return { name: f, full, mtime: st.mtimeMs, size: st.size };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 4);

      for (const lf of logFiles) {
        try {
          let content = fs.readFileSync(lf.full, 'utf8');
          if (Buffer.byteLength(content, 'utf8') > MAX_SINGLE_LOG_BYTES) {
            content = content.slice(-MAX_SINGLE_LOG_BYTES);
          }
          entries.push({
            name: `logs/${lf.name}`,
            data: maskSecrets(content),
          });
        } catch {
          // skip unreadable log
        }
      }
    } catch {
      // ignore
    }
  }

  // Collect memory ring logs as fallback
  entries.push({
    name: 'logs/recent-ring.log',
    data: maskSecrets(logger.getRecentLines(250).join('\n')),
  });

  const zipBuf = buildZipBuffer(entries);
  const stamp = Date.now();
  const shortId = crypto.randomBytes(4).toString('hex');
  const filename = `diagnostics-${stamp}-${shortId}.zip`;
  const archivePath = path.join(diagDir, filename);
  const tmpPath = `${archivePath}.tmp`;
  fs.writeFileSync(tmpPath, zipBuf);
  fs.renameSync(tmpPath, archivePath);

  pruneOldArchives(diagDir);
  logger.info('diagnostics', `Exported redacted diagnostics archive: ${archivePath} (${zipBuf.length} bytes)`);

  return {
    ok: true,
    archivePath,
    filename,
    sizeBytes: zipBuf.length,
    entryCount: entries.length,
    exportedAt: envReport.exportedAt,
  };
}

module.exports = {
  buildZipBuffer,
  exportDiagnosticsBundle,
};
