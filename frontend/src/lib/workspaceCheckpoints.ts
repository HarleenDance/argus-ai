/**
 * Workspace AI Checkpoint Time-Machine.
 * - In Electron Desktop mode: persists atomically to disk (`userData/checkpoints/<hash>.json`, up to 50 snapshots / 25 MB).
 * - In Web Browser mode: falls back seamlessly to localStorage (up to 25 snapshots / 1.5 MB).
 */

import { getDesktopBridge } from './desktopBridge';

export interface CheckpointFileSnapshot {
  /** Normalized relative path, e.g. "src/app.ts" or "README.md" */
  relPath: string;
  /** Cloud file id (only present in cloud workspace mode) */
  fileId?: string;
  /** File content before AI modification (null means file did not exist prior to AI write) */
  previousContent: string | null;
  /** Whether the file existed prior to AI write */
  existed: boolean;
}

export interface WorkspaceCheckpoint {
  id: string;
  createdAt: string;
  source: 'chat-diff' | 'agent' | 'composer' | 'inline-edit' | 'manual';
  label: string;
  files: CheckpointFileSnapshot[];
  /** Optional linked AgentTrace id so rolling back auto-marks the trace as rolled_back */
  traceId?: string;
}

const STORAGE_PREFIX = 'argus_ide_checkpoints_v1::';
const MAX_LOCALSTORAGE_CHECKPOINTS = 25;
const MAX_DISK_CHECKPOINTS = 50;
const MAX_SNAPSHOT_BYTES = 1_500_000;

// In-memory mirror per workspaceKey so synchronous UI callers stay instant while desktop disk sync runs
const memoryCache = new Map<string, WorkspaceCheckpoint[]>();

function storageKey(workspaceKey: string): string {
  return `${STORAGE_PREFIX}${workspaceKey || 'default'}`;
}

export function loadCheckpoints(workspaceKey: string): WorkspaceCheckpoint[] {
  const cached = memoryCache.get(workspaceKey);
  if (cached) return cached;
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? (parsed as WorkspaceCheckpoint[]) : [];
    memoryCache.set(workspaceKey, list);
    return list;
  } catch {
    return [];
  }
}

/** Async loader that hydrates from Electron desktop disk storage (`userData/checkpoints`) when available. */
export async function loadCheckpointsAsync(workspaceKey: string): Promise<WorkspaceCheckpoint[]> {
  const desktop = getDesktopBridge();
  if (desktop?.fs?.loadCheckpoints) {
    try {
      const diskItems = await desktop.fs.loadCheckpoints(workspaceKey);
      if (Array.isArray(diskItems) && diskItems.length > 0) {
        const list = diskItems as WorkspaceCheckpoint[];
        memoryCache.set(workspaceKey, list);
        return list;
      }
      // One-time migration from legacy localStorage if disk store is empty
      const legacy = loadCheckpoints(workspaceKey);
      if (legacy.length > 0 && desktop.fs.saveCheckpoints) {
        void desktop.fs.saveCheckpoints(workspaceKey, legacy);
      }
      return legacy;
    } catch {
      return loadCheckpoints(workspaceKey);
    }
  }
  return loadCheckpoints(workspaceKey);
}

function persistCheckpoints(workspaceKey: string, list: WorkspaceCheckpoint[]): WorkspaceCheckpoint[] {
  const desktop = getDesktopBridge();
  if (desktop?.fs?.saveCheckpoints) {
    const diskTrimmed = list.slice(0, MAX_DISK_CHECKPOINTS);
    memoryCache.set(workspaceKey, diskTrimmed);
    void desktop.fs.saveCheckpoints(workspaceKey, diskTrimmed).catch(() => {});
    return diskTrimmed;
  }

  let trimmed = list.slice(0, MAX_LOCALSTORAGE_CHECKPOINTS);
  while (trimmed.length > 0) {
    try {
      const serialized = JSON.stringify(trimmed);
      if (serialized.length <= MAX_SNAPSHOT_BYTES || trimmed.length === 1) {
        window.localStorage.setItem(storageKey(workspaceKey), serialized);
        memoryCache.set(workspaceKey, trimmed);
        return trimmed;
      }
      trimmed = trimmed.slice(0, trimmed.length - 1);
    } catch {
      trimmed = trimmed.slice(0, trimmed.length - 1);
    }
  }
  try {
    window.localStorage.removeItem(storageKey(workspaceKey));
  } catch {
    // ignore
  }
  memoryCache.set(workspaceKey, []);
  return [];
}

export function addCheckpoint(
  workspaceKey: string,
  entry: Omit<WorkspaceCheckpoint, 'id' | 'createdAt'>,
): WorkspaceCheckpoint[] {
  if (!entry.files.length) return loadCheckpoints(workspaceKey);
  const existing = loadCheckpoints(workspaceKey);
  const next: WorkspaceCheckpoint = {
    ...entry,
    id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  return persistCheckpoints(workspaceKey, [next, ...existing]);
}

export function deleteCheckpoint(workspaceKey: string, checkpointId: string): WorkspaceCheckpoint[] {
  const existing = loadCheckpoints(workspaceKey);
  return persistCheckpoints(
    workspaceKey,
    existing.filter((cp) => cp.id !== checkpointId),
  );
}

export function clearCheckpoints(workspaceKey: string): void {
  memoryCache.set(workspaceKey, []);
  const desktop = getDesktopBridge();
  if (desktop?.fs?.saveCheckpoints) {
    void desktop.fs.saveCheckpoints(workspaceKey, []).catch(() => {});
  }
  try {
    window.localStorage.removeItem(storageKey(workspaceKey));
  } catch {
    // ignore
  }
}

export function formatCheckpointTime(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  } catch {
    return iso;
  }
}
