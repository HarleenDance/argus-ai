'use strict';

const { spawn, spawnSync } = require('child_process');
const logger = require('./logger');

const tracked = new Map(); // pid -> { child, label }

function trackChild(child, label) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  tracked.set(pid, { child, label });
  const cleanup = () => {
    tracked.delete(pid);
  };
  child.once('exit', cleanup);
  child.once('error', cleanup);
}

function killProcessTree(pid, label = 'child') {
  return new Promise((resolve) => {
    if (!pid || typeof pid !== 'number') {
      resolve();
      return;
    }
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.once('error', () => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already dead
        }
        resolve();
      });
      killer.once('close', () => {
        logger.info('processTree', `Killed process tree pid=${pid} (${label})`);
        resolve();
      });
      return;
    }

    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        resolve();
        return;
      }
    }
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already dead
        }
      }
      resolve();
    }, 800);
  });
}

function killProcessTreeSync(pid) {
  if (!pid || typeof pid !== 'number') return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 3000,
      });
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

async function killAllTracked() {
  const entries = Array.from(tracked.entries());
  tracked.clear();
  await Promise.all(entries.map(([pid, meta]) => killProcessTree(pid, meta.label)));
}

function killAllTrackedSync() {
  const entries = Array.from(tracked.entries());
  tracked.clear();
  for (const [pid] of entries) {
    killProcessTreeSync(pid);
  }
}

module.exports = {
  trackChild,
  killProcessTree,
  killProcessTreeSync,
  killAllTracked,
  killAllTrackedSync,
};
