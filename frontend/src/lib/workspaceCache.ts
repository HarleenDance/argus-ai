/**
 * VS Code / Cursor / Trae-style per-workspace state persistence.
 *
 * Persists open tabs, active tab, unsaved draft buffers, expanded explorer dirs,
 * last cursor line per file, cached file list (for instant zero-flicker paint),
 * and IDE pane layout. Uses Electron disk storage (userData/workspace-storage/)
 * when running in desktop mode, mirrored with localStorage for web browsers.
 */

import { getDesktopBridge } from './desktopBridge';
import type { LocalFileEntry } from './localFs';

export interface WorkspaceLayoutCache {
  leftPaneWidth: number;
  rightPaneWidth: number;
  bottomTermHeight: number;
  bottomTermOpen: boolean;
  rightPaneOpen: boolean;
  wordWrap: boolean;
  activityTab: 'explorer' | 'search' | 'git';
}

export interface WorkspaceCacheSnapshot {
  version: 1;
  updatedAt: string;
  openTabs: string[];
  activeTabKey: string | null;
  dirtyBuffers: Record<string, string>;
  expandedDirs: string[];
  cursorLines: Record<string, number>;
  cachedEntries?: LocalFileEntry[];
  layout?: Partial<WorkspaceLayoutCache>;
}

const LS_PREFIX = 'argus-ws-cache-v1:';
const MAX_SINGLE_DRAFT_CHARS = 200_000;
const MAX_TOTAL_DRAFT_CHARS = 900_000;
const MAX_CACHED_ENTRIES = 1200;

export function workspaceCacheKey(isLocalMode: boolean, rootPath?: string, projectName?: string): string {
  if (!isLocalMode) return 'cloud:default';
  if (rootPath) return `local:${rootPath.toLowerCase()}`;
  return `web:${projectName || 'default'}`;
}

function sanitizeSnapshot(raw: WorkspaceCacheSnapshot): WorkspaceCacheSnapshot {
  const safeDrafts: Record<string, string> = {};
  let usedChars = 0;
  for (const [k, v] of Object.entries(raw.dirtyBuffers || {})) {
    if (typeof v !== 'string' || v.length > MAX_SINGLE_DRAFT_CHARS) continue;
    if (usedChars + v.length > MAX_TOTAL_DRAFT_CHARS) break;
    safeDrafts[k] = v;
    usedChars += v.length;
  }

  const safeEntries = Array.isArray(raw.cachedEntries)
    ? raw.cachedEntries.slice(0, MAX_CACHED_ENTRIES)
    : undefined;

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    openTabs: Array.isArray(raw.openTabs) ? raw.openTabs.slice(0, 40) : [],
    activeTabKey: raw.activeTabKey || null,
    dirtyBuffers: safeDrafts,
    expandedDirs: Array.isArray(raw.expandedDirs) ? raw.expandedDirs.slice(0, 120) : [],
    cursorLines: raw.cursorLines && typeof raw.cursorLines === 'object' ? raw.cursorLines : {},
    cachedEntries: safeEntries,
    layout: raw.layout,
  };
}

function lsKey(workspaceKey: string): string {
  return `${LS_PREFIX}${workspaceKey}`;
}

function readFromLocalStorage(workspaceKey: string): WorkspaceCacheSnapshot | null {
  try {
    const raw = localStorage.getItem(lsKey(workspaceKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceCacheSnapshot;
    if (!parsed || parsed.version !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeToLocalStorage(workspaceKey: string, snap: WorkspaceCacheSnapshot): void {
  const serialized = JSON.stringify(snap);
  try {
    localStorage.setItem(lsKey(workspaceKey), serialized);
  } catch {
    // Evict oldest workspace caches if localStorage is near quota, then retry once
    try {
      const keys: Array<{ k: string; ts: string }> = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX) && k !== lsKey(workspaceKey)) {
          try {
            const parsed = JSON.parse(localStorage.getItem(k) || '{}') as { updatedAt?: string };
            keys.push({ k, ts: parsed.updatedAt || '' });
          } catch {
            keys.push({ k, ts: '' });
          }
        }
      }
      keys.sort((a, b) => a.ts.localeCompare(b.ts));
      for (const item of keys.slice(0, Math.max(2, Math.ceil(keys.length / 2)))) {
        localStorage.removeItem(item.k);
      }
      localStorage.setItem(lsKey(workspaceKey), serialized);
    } catch {
      // ignore if still full (Electron disk cache remains authoritative)
    }
  }
}

export async function loadWorkspaceCache(workspaceKey: string): Promise<WorkspaceCacheSnapshot | null> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const disk = await desktop.fs.loadWorkspaceCache(workspaceKey);
      if (disk && disk.version === 1) {
        return disk as unknown as WorkspaceCacheSnapshot;
      }
    } catch {
      // fall back to localStorage mirror
    }
  }
  return readFromLocalStorage(workspaceKey);
}

export async function saveWorkspaceCache(workspaceKey: string, snapshot: WorkspaceCacheSnapshot): Promise<void> {
  const clean = sanitizeSnapshot(snapshot);
  writeToLocalStorage(workspaceKey, clean);
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      await desktop.fs.saveWorkspaceCache(workspaceKey, clean as unknown as Record<string, unknown>);
    } catch {
      // best-effort disk mirror
    }
  }
}

export async function clearWorkspaceCache(workspaceKey: string): Promise<void> {
  try {
    localStorage.removeItem(lsKey(workspaceKey));
  } catch {
    // ignore
  }
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      await desktop.fs.clearWorkspaceCache(workspaceKey);
    } catch {
      // ignore
    }
  }
}
