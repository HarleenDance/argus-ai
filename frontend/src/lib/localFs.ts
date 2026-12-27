/**
 * Local project access via Electron native IPC (desktop mode) with seamless
 * fallback to the browser File System Access API (web mode).
 */

import { getDesktopBridge } from './desktopBridge';
import { extensionLanguage, IMPORTABLE_EXTENSIONS } from './monacoSetup';

export interface FsWritable {
  write(data: string | Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
}

export interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable?(options?: { keepExistingData?: boolean }): Promise<FsWritable>;
  queryPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionStateName>;
  requestPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionStateName>;
}

export interface FsDirHandle {
  kind: 'directory';
  name: string;
  isSameEntry?(other: FsDirHandle): Promise<boolean>;
  /** Present when backed by the Electron native filesystem bridge. */
  __desktopRootPath?: string;
  entries(): AsyncIterableIterator<[string, FsDirHandle | FsFileHandle]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
  queryPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionStateName>;
  requestPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionStateName>;
}

type PermissionStateName = 'granted' | 'denied' | 'prompt';

interface DirectoryPicker {
  showDirectoryPicker?(options?: { mode?: 'read' | 'readwrite' }): Promise<FsDirHandle>;
}

export interface LocalFileEntry {
  /** POSIX-style relative directory ("" for root files). */
  path: string;
  filename: string;
  language: string;
  /** Size in bytes (used to keep large files out of the tree). */
  size: number;
}

export interface LocalProjectHandle {
  name: string;
  dirHandle: FsDirHandle;
  cacheId?: string;
  /** Absolute disk path when opened through the Electron desktop bridge. */
  rootPath?: string;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.next',
  '.nuxt',
  'target',
  '.idea',
  '.vscode',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'coverage',
  '.turbo',
  '.angular',
  'vendor',
]);

const MAX_FILES = 800;
const MAX_FILE_BYTES = 1024 * 1024; // 1MB guard for browser mode

function syncProjectPathCache(projectName: string, rootPath: string): void {
  try {
    const key = `argus-local-path-${projectName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    localStorage.setItem(key, rootPath);
  } catch {
    // ignore storage errors
  }
}

function makeDesktopDirHandle(name: string, rootPath: string): FsDirHandle {
  return {
    kind: 'directory',
    name,
    __desktopRootPath: rootPath,
    async *entries() {
      // Desktop mode walks via IPC in walkDirectory(); this stub satisfies FsDirHandle.
    },
    async getDirectoryHandle() {
      throw new Error('Desktop handle uses IPC');
    },
    async getFileHandle() {
      throw new Error('Desktop handle uses IPC');
    },
    async queryPermission() {
      return 'granted';
    },
    async requestPermission() {
      return 'granted';
    },
  };
}

export function isFsApiSupported(): boolean {
  if (getDesktopBridge()) return true;
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as DirectoryPicker).showDirectoryPicker === 'function'
  );
}

/** Ask the user to pick a project folder with read/write access. */
export async function pickProjectDirectory(): Promise<LocalProjectHandle> {
  const desktop = getDesktopBridge();
  if (desktop) {
    const picked = await desktop.fs.pickDirectory();
    if (picked.canceled || !picked.rootPath) {
      throw new DOMException('用户取消了目录选择', 'AbortError');
    }
    const name = picked.name || picked.rootPath.split(/[\\/]/).filter(Boolean).pop() || 'workspace';
    syncProjectPathCache(name, picked.rootPath);
    return {
      name,
      rootPath: picked.rootPath,
      dirHandle: makeDesktopDirHandle(name, picked.rootPath),
    };
  }

  const picker = window as unknown as DirectoryPicker;
  if (typeof picker.showDirectoryPicker !== 'function') {
    throw new Error('当前浏览器不支持本地目录访问，请使用桌面客户端或 Chrome / Edge');
  }
  const dirHandle = await picker.showDirectoryPicker({ mode: 'readwrite' });
  return { name: dirHandle.name, dirHandle };
}

/** Walk the picked folder and collect importable text-file entries. */
export async function walkDirectory(
  dirHandle: FsDirHandle,
  onProgress?: (kept: number) => void,
): Promise<{ entries: LocalFileEntry[]; skipped: number }> {
  const desktop = getDesktopBridge();
  if (desktop && dirHandle.__desktopRootPath) {
    const res = await desktop.fs.walkDirectory(dirHandle.__desktopRootPath);
    onProgress?.(res.entries.length);
    return { entries: res.entries, skipped: res.skipped };
  }

  const entries: LocalFileEntry[] = [];
  let skipped = 0;

  const walk = async (handle: FsDirHandle, prefix: string): Promise<void> => {
    for await (const [name, child] of handle.entries()) {
      if (entries.length >= MAX_FILES) return;
      if (child.kind === 'directory') {
        if (SKIP_DIRS.has(name) || (name.startsWith('.') && name !== '.github')) {
          skipped += 1;
          continue;
        }
        await walk(child, prefix ? `${prefix}/${name}` : name);
        continue;
      }
      const lower = name.toLowerCase();
      const dot = lower.lastIndexOf('.');
      const ext = dot > 0 ? lower.slice(dot + 1) : '';
      if (name.startsWith('.') || name.endsWith('.lock') || (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext))) {
        skipped += 1;
        continue;
      }
      // An unreadable or disappearing file must not abort the entire project scan.
      const file = await child.getFile().catch(() => null);
      if (!file || file.size > MAX_FILE_BYTES) {
        skipped += 1;
        continue;
      }
      entries.push({
        path: prefix,
        filename: name,
        language: extensionLanguage(name),
        size: file.size,
      });
      onProgress?.(entries.length);
    }
  };

  await walk(dirHandle, '');
  entries.sort((a, b) => {
    const pa = a.path || '';
    const pb = b.path || '';
    if (pa === pb) return a.filename.localeCompare(b.filename);
    if (pa === '') return -1;
    if (pb === '') return 1;
    return pa.localeCompare(pb);
  });
  return { entries, skipped };
}

async function resolveFileHandle(
  dirHandle: FsDirHandle,
  entry: { path: string; filename: string },
  create: boolean,
): Promise<FsFileHandle> {
  let dir = dirHandle;
  if (entry.path) {
    for (const segment of entry.path.split('/').filter(Boolean)) {
      dir = await dir.getDirectoryHandle(segment, { create });
    }
  }
  return dir.getFileHandle(entry.filename, { create });
}

/** Read a text file from the opened local project. */
export async function readFileText(
  dirHandle: FsDirHandle,
  entry: { path: string; filename: string },
): Promise<string> {
  const desktop = getDesktopBridge();
  if (desktop && dirHandle.__desktopRootPath) {
    return desktop.fs.readFile(dirHandle.__desktopRootPath, entry.path, entry.filename);
  }
  const fileHandle = await resolveFileHandle(dirHandle, entry, false);
  const file = await fileHandle.getFile();
  return file.text();
}

/** Write text back to the local disk (atomic write in desktop mode). */
export async function writeFileText(
  dirHandle: FsDirHandle,
  entry: { path: string; filename: string },
  content: string,
): Promise<void> {
  const desktop = getDesktopBridge();
  if (desktop && dirHandle.__desktopRootPath) {
    await desktop.fs.writeFile(dirHandle.__desktopRootPath, entry.path, entry.filename, content);
    return;
  }
  const fileHandle = await resolveFileHandle(dirHandle, entry, true);
  if (!fileHandle.createWritable) {
    throw new Error('当前浏览器不支持写回本地文件');
  }
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

// ---------------------------------------------------------------------------
// Handle & Recent Projects persistence (Electron config.json; Web IndexedDB)
// ---------------------------------------------------------------------------

export interface RecentWorkspaceEntry {
  /** Unique key: absolute rootPath in desktop mode, or "web:<name>" in browser mode. */
  id: string;
  name: string;
  rootPath?: string;
  lastOpenedAt: string | null;
  pinned: boolean;
  exists: boolean;
  kind: 'desktop' | 'browser';
}

interface StoredBrowserRecent {
  id: string;
  name: string;
  handle: FsDirHandle;
  lastOpenedAt: string;
  pinned: boolean;
}

const DB_NAME = 'argus-local-fs';
const DB_VERSION = 2;
const STORE = 'project-handles';
const RECENT_STORE = 'recent-handles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
      if (!db.objectStoreNames.contains(RECENT_STORE)) {
        db.createObjectStore(RECENT_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export async function saveProjectHandle(project: LocalProjectHandle): Promise<void> {
  if (getDesktopBridge()) {
    if (project.rootPath) {
      syncProjectPathCache(project.name, project.rootPath);
    }
    return;
  }
  // Different folders can have the same basename. Never attach a draft to
  // another directory just because their relative paths happen to match.
  project.cacheId ??= crypto.randomUUID();
  try {
    const db = await openDb();
    const existingRows = await idbRequest<StoredBrowserRecent[]>(
      db.transaction(RECENT_STORE, 'readonly').objectStore(RECENT_STORE).getAll(),
    );
    let existing: StoredBrowserRecent | undefined;
    for (const row of existingRows) {
      if (row.name !== project.name) continue;
      if (row.id === project.cacheId || await project.dirHandle.isSameEntry?.(row.handle).catch(() => false)) {
        existing = row;
        break;
      }
    }
    const id = existing?.id ?? project.cacheId;
    project.cacheId = id;
    const tx = db.transaction([STORE, RECENT_STORE], 'readwrite');
    tx.objectStore(STORE).put(project.dirHandle, 'last');
    tx.objectStore(STORE).put(id, 'lastId');
    const record: StoredBrowserRecent = {
      id,
      name: project.name,
      handle: project.dirHandle,
      lastOpenedAt: new Date().toISOString(),
      pinned: existing?.pinned === true,
    };
    tx.objectStore(RECENT_STORE).put(record);
  } catch {
    // Persistence is best-effort; opening still works within the session.
  }
}

/** List all recently opened workspaces (pinned first, then MRU). */
export async function listRecentProjects(): Promise<RecentWorkspaceEntry[]> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const rows = await desktop.fs.listRecentWorkspaces();
      return rows.map((r) => ({
        id: r.rootPath,
        name: r.name,
        rootPath: r.rootPath,
        lastOpenedAt: r.lastOpenedAt,
        pinned: r.pinned,
        exists: r.exists,
        kind: 'desktop' as const,
      }));
    } catch {
      return [];
    }
  }

  try {
    const db = await openDb();
    const tx = db.transaction(RECENT_STORE, 'readonly');
    const rows = await idbRequest<StoredBrowserRecent[]>(
      tx.objectStore(RECENT_STORE).getAll() as IDBRequest<StoredBrowserRecent[]>,
    );
    return (rows || [])
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return String(b.lastOpenedAt || '').localeCompare(String(a.lastOpenedAt || ''));
      })
      .slice(0, 15)
      .map((r) => ({
        id: r.id,
        name: r.name,
        lastOpenedAt: r.lastOpenedAt,
        pinned: r.pinned === true,
        exists: true,
        kind: 'browser' as const,
      }));
  } catch {
    return [];
  }
}

/** Open a previously cached recent workspace by its entry id/rootPath. */
export async function openRecentProject(entry: RecentWorkspaceEntry): Promise<LocalProjectHandle> {
  const desktop = getDesktopBridge();
  if (desktop && entry.rootPath) {
    const res = await desktop.fs.openRecentWorkspace(entry.rootPath);
    syncProjectPathCache(res.name, res.rootPath);
    return {
      name: res.name,
      rootPath: res.rootPath,
      dirHandle: makeDesktopDirHandle(res.name, res.rootPath),
    };
  }

  const db = await openDb();
  const tx = db.transaction(RECENT_STORE, 'readonly');
  const rec = await idbRequest<StoredBrowserRecent | undefined>(
    tx.objectStore(RECENT_STORE).get(entry.id) as IDBRequest<StoredBrowserRecent | undefined>,
  );
  if (!rec || !rec.handle) {
    throw new Error('未找到该历史项目的目录句柄，请重新点击「打开本地文件夹」选择');
  }
  const project: LocalProjectHandle = { name: rec.name, dirHandle: rec.handle, cacheId: rec.id };
  const permitted = (await hasProjectPermission(project)) || (await requestProjectPermission(project));
  if (!permitted) {
    throw new Error('未获得该目录读写权限，请在浏览器弹窗中点击允许');
  }
  await saveProjectHandle(project);
  return project;
}

export async function removeRecentProject(id: string): Promise<RecentWorkspaceEntry[]> {
  const desktop = getDesktopBridge();
  if (desktop) {
    const rows = await desktop.fs.removeRecentWorkspace(id);
    return rows.map((r) => ({
      id: r.rootPath,
      name: r.name,
      rootPath: r.rootPath,
      lastOpenedAt: r.lastOpenedAt,
      pinned: r.pinned,
      exists: r.exists,
      kind: 'desktop' as const,
    }));
  }
  try {
    const db = await openDb();
    const tx = db.transaction(RECENT_STORE, 'readwrite');
    await idbRequest(tx.objectStore(RECENT_STORE).delete(id));
  } catch {
    // ignore
  }
  return listRecentProjects();
}

export async function togglePinRecentProject(id: string): Promise<RecentWorkspaceEntry[]> {
  const desktop = getDesktopBridge();
  if (desktop) {
    const rows = await desktop.fs.pinRecentWorkspace(id);
    return rows.map((r) => ({
      id: r.rootPath,
      name: r.name,
      rootPath: r.rootPath,
      lastOpenedAt: r.lastOpenedAt,
      pinned: r.pinned,
      exists: r.exists,
      kind: 'desktop' as const,
    }));
  }
  try {
    const db = await openDb();
    const tx = db.transaction(RECENT_STORE, 'readwrite');
    const store = tx.objectStore(RECENT_STORE);
    const rec = await idbRequest<StoredBrowserRecent | undefined>(
      store.get(id) as IDBRequest<StoredBrowserRecent | undefined>,
    );
    if (rec) {
      await idbRequest(store.put({ ...rec, pinned: !rec.pinned }));
    }
  } catch {
    // ignore
  }
  return listRecentProjects();
}

/** Load the last opened project, regardless of permission state. */
export async function loadSavedProjectHandle(): Promise<LocalProjectHandle | null> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const saved = await desktop.fs.getLastWorkspace();
      if (!saved || !saved.rootPath) return null;
      syncProjectPathCache(saved.name, saved.rootPath);
      return {
        name: saved.name,
        rootPath: saved.rootPath,
        dirHandle: makeDesktopDirHandle(saved.name, saved.rootPath),
      };
    } catch {
      return null;
    }
  }

  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const [handle, cacheId] = await Promise.all([
      idbRequest<FsDirHandle | undefined>(store.get('last')),
      idbRequest<string | undefined>(store.get('lastId')),
    ]);
    if (!handle) return null;
    return { name: handle.name, dirHandle: handle, cacheId: cacheId ?? crypto.randomUUID() };
  } catch {
    return null;
  }
}

/** Check whether read/write permission is still granted for the handle. */
export async function hasProjectPermission(project: LocalProjectHandle): Promise<boolean> {
  if (getDesktopBridge() && project.dirHandle.__desktopRootPath) {
    return true;
  }
  const handle = project.dirHandle;
  if (!handle.queryPermission) return true;
  return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted';
}

/** Ask for read/write permission again (required after page reloads in web mode). */
export async function requestProjectPermission(project: LocalProjectHandle): Promise<boolean> {
  const desktop = getDesktopBridge();
  if (desktop && project.dirHandle.__desktopRootPath) {
    try {
      await desktop.fs.authorizeSavedDirectory(project.dirHandle.__desktopRootPath);
      return true;
    } catch {
      return false;
    }
  }
  const handle = project.dirHandle;
  if (!handle.requestPermission) return true;
  return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
}

export async function clearSavedProjectHandle(): Promise<void> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      await desktop.fs.clearLastWorkspace();
    } catch {
      // ignore
    }
    return;
  }
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete('last');
  } catch {
    // ignore
  }
}
