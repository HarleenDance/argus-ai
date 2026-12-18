/**
 * Local project access via the File System Access API.
 *
 * Gives the workspace Cursor-like "Open Folder" behaviour: the browser hands
 * us a read/write directory handle to a real folder on the user's disk, so
 * the editor reads and writes actual files instead of cloud copies.
 *
 * Supported in Chromium browsers (Chrome / Edge / Opera). The handle is
 * persisted in IndexedDB so the project can be re-opened across reloads.
 */

import { extensionLanguage, IMPORTABLE_EXTENSIONS } from './monacoSetup';

// ---------------------------------------------------------------------------
// Minimal structural types for the File System Access API (not part of the
// project's ES2020/DOM lib set, so we declare what we use).
// ---------------------------------------------------------------------------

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
const MAX_FILE_BYTES = 1024 * 1024; // 1MB guard for the tree itself

export function isFsApiSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as DirectoryPicker).showDirectoryPicker === 'function'
  );
}

/** Ask the user to pick a project folder with read/write access. */
export async function pickProjectDirectory(): Promise<LocalProjectHandle> {
  const picker = window as unknown as DirectoryPicker;
  if (typeof picker.showDirectoryPicker !== 'function') {
    throw new Error('当前浏览器不支持本地目录访问，请使用 Chrome / Edge，或改用「导入到云端」');
  }
  const dirHandle = await picker.showDirectoryPicker({ mode: 'readwrite' });
  return { name: dirHandle.name, dirHandle };
}

/** Walk the picked folder and collect importable text-file entries. */
export async function walkDirectory(
  dirHandle: FsDirHandle,
  onProgress?: (kept: number) => void,
): Promise<{ entries: LocalFileEntry[]; skipped: number }> {
  const entries: LocalFileEntry[] = [];
  let skipped = 0;

  const walk = async (handle: FsDirHandle, prefix: string): Promise<void> => {
    for await (const [name, child] of handle.entries()) {
      if (entries.length >= MAX_FILES) return;
      if (child.kind === 'directory') {
        if (SKIP_DIRS.has(name)) {
          skipped += 1;
          continue;
        }
        await walk(child, prefix ? `${prefix}/${name}` : name);
        continue;
      }
      const lower = name.toLowerCase();
      const dot = lower.lastIndexOf('.');
      const ext = dot > 0 ? lower.slice(dot + 1) : '';
      const file = await child.getFile();
      if (
        (name.startsWith('.') && name !== '.env') ||
        name.endsWith('.lock') ||
        (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext)) ||
        file.size > MAX_FILE_BYTES
      ) {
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
  const fileHandle = await resolveFileHandle(dirHandle, entry, false);
  const file = await fileHandle.getFile();
  return file.text();
}

/** Write text back to the local disk (Cursor-style real save). */
export async function writeFileText(
  dirHandle: FsDirHandle,
  entry: { path: string; filename: string },
  content: string,
): Promise<void> {
  const fileHandle = await resolveFileHandle(dirHandle, entry, true);
  if (!fileHandle.createWritable) {
    throw new Error('当前浏览器不支持写回本地文件');
  }
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

// ---------------------------------------------------------------------------
// Handle persistence (IndexedDB) so the project survives page reloads
// ---------------------------------------------------------------------------

const DB_NAME = 'argus-local-fs';
const STORE = 'project-handles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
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
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(project.dirHandle, 'last');
  } catch {
    // Persistence is best-effort; opening still works within the session.
  }
}

/** Load the last opened project, regardless of permission state. */
export async function loadSavedProjectHandle(): Promise<LocalProjectHandle | null> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readonly');
    const handle = await idbRequest<FsDirHandle | undefined>(
      tx.objectStore(STORE).get('last') as IDBRequest<FsDirHandle | undefined>,
    );
    if (!handle) return null;
    return { name: handle.name, dirHandle: handle };
  } catch {
    return null;
  }
}

/** Check whether read/write permission is still granted for the handle. */
export async function hasProjectPermission(project: LocalProjectHandle): Promise<boolean> {
  const handle = project.dirHandle;
  if (!handle.queryPermission) return true;
  return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted';
}

/** Ask for read/write permission again (required after page reloads). */
export async function requestProjectPermission(project: LocalProjectHandle): Promise<boolean> {
  const handle = project.dirHandle;
  if (!handle.requestPermission) return true;
  return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
}

export async function clearSavedProjectHandle(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete('last');
  } catch {
    // ignore
  }
}
