'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const logger = require('./logger');
const { trackChild, killProcessTree } = require('./processTree');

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
  'uploads',
  'artifacts',
  'logs',
  'tmp',
]);

function isSkippedDirName(name) {
  if (!name) return true;
  if (SKIP_DIRS.has(name) || SENSITIVE_DIR_SEGMENTS.has(name.toLowerCase())) return true;
  // Skip hidden dot-directories (e.g. .codex_deps, .screenshots, .tmp_course_pdfs) except .github
  if (name.startsWith('.') && name !== '.github') return true;
  return false;
}

const IMPORTABLE_EXTENSIONS = new Set([
  'py', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'html', 'htm', 'css',
  'scss', 'less', 'md', 'mdx', 'sql', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'txt', 'xml', 'svg',
  'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'vue',
  'svelte', 'dockerfile', 'gitignore', 'drawio',
]);

const MAX_FILES = 3000;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2MB
const MAX_OUTPUT_CHARS = 150_000;
const DEFAULT_CMD_TIMEOUT_MS = 120_000;

const GIT_ACTIONS = {
  status: ['status', '--porcelain=v1', '-b'],
  diff: ['diff', 'HEAD'],
  diff_unstaged: ['diff'],
  log: ['log', '--oneline', '-n', '15'],
  stage: ['add', '-A'],
  branch: ['branch', '--format=%(refname:short)'],
};

const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube']);

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSubPath(rootPath, candidatePath) {
  const root = normalizeForCompare(rootPath);
  const cand = normalizeForCompare(candidatePath);
  if (cand === root) return true;
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  return cand.startsWith(withSep);
}

function isSensitiveSystemPath(targetPath) {
  const norm = normalizeForCompare(targetPath);
  if (process.platform === 'win32') {
    const winDir = normalizeForCompare(process.env.WINDIR || 'C:\\Windows');
    if (isSubPath(winDir, norm)) return true;
    // Block root drive itself (e.g. C:\) as workspace root
    if (/^[a-z]:\\?$/i.test(norm)) return true;
  } else {
    if (norm === '/' || isSubPath('/etc', norm) || isSubPath('/usr', norm) || isSubPath('/System', norm)) {
      return true;
    }
  }
  const home = os.homedir();
  for (const seg of SENSITIVE_DIR_SEGMENTS) {
    if (isSubPath(path.join(home, seg), norm)) return true;
  }
  const parts = norm.split(path.sep).filter(Boolean);
  if (parts.some((seg) => SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase()))) {
    return true;
  }
  return false;
}

function detectLanguage(filename) {
  const lower = filename.toLowerCase();
  if (lower === 'dockerfile') return 'dockerfile';
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  const map = {
    py: 'python',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    json: 'json',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'css',
    md: 'markdown',
    mdx: 'markdown',
    sql: 'sql',
    sh: 'shell',
    bash: 'shell',
    ps1: 'shell',
    yml: 'yaml',
    yaml: 'yaml',
    go: 'go',
    java: 'java',
    rs: 'rust',
    xml: 'xml',
    svg: 'xml',
  };
  return map[ext] || 'text';
}

function runExecFile(cmd, args, cwd, timeoutMs = DEFAULT_CMD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            ok: true,
            stdout: String(stdout || '').slice(-MAX_OUTPUT_CHARS),
            stderr: String(stderr || '').slice(-MAX_OUTPUT_CHARS),
            returncode: 0,
          });
          return;
        }
        const code = typeof err.code === 'number' ? err.code : err.killed ? -1 : 1;
        resolve({
          ok: false,
          stdout: String(stdout || '').slice(-MAX_OUTPUT_CHARS),
          stderr: String(stderr || err.message || '执行失败').slice(-MAX_OUTPUT_CHARS),
          returncode: code,
        });
      },
    );
  });
}

class LocalBridge {
  constructor({ sandboxPolicy } = {}) {
    this.sandboxPolicy = sandboxPolicy || null;
    this.authorizedRoots = new Set(); // canonical absolute paths
    this.runningSessions = new Map(); // sessionId -> { child, cwd }
  }

  authorizeRoot(dirPath) {
    if (!dirPath || typeof dirPath !== 'string') {
      throw new Error('目录路径不能为空');
    }
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const real = fs.realpathSync(resolved);
    if (isSensitiveSystemPath(real)) {
      throw new Error(`出于安全限制，不允许将系统或敏感凭据目录作为工作区：${real}`);
    }
    this.authorizedRoots.add(normalizeForCompare(real));
    return real;
  }

  _assertAuthorizedRoot(rootPath) {
    if (!rootPath || typeof rootPath !== 'string') {
      throw new Error('缺少工作区路径');
    }
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`工作区目录不存在：${resolved}`);
    }
    const realRoot = fs.realpathSync(resolved);
    if (isSensitiveSystemPath(realRoot)) {
      throw new Error('禁止访问系统或敏感凭据目录');
    }
    const key = normalizeForCompare(realRoot);
    if (!this.authorizedRoots.has(key)) {
      throw new Error('该目录尚未在桌面端授权打开，请先通过「打开本地项目」选择目录');
    }
    return realRoot;
  }

  _resolveSafeFilePath(rootPath, relDir, filename, { forWrite = false } = {}) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const cleanFilename = String(filename || '').trim();
    if (!cleanFilename || cleanFilename.includes('..') || /[\\/]/.test(cleanFilename)) {
      throw new Error(`非法文件名：${cleanFilename}`);
    }
    const cleanRel = String(relDir || '')
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg && seg !== '.');
    if (cleanRel.some((seg) => seg === '..')) {
      throw new Error('禁止跨目录路径穿越');
    }

    const candidate = path.resolve(realRoot, ...cleanRel, cleanFilename);
    if (!isSubPath(realRoot, candidate) || isSensitiveSystemPath(candidate)) {
      throw new Error('拒绝访问工作区边界之外的路径');
    }

    // Verify existing ancestor realpath to prevent symlink escape
    let checkPath = candidate;
    while (!fs.existsSync(checkPath)) {
      const parent = path.dirname(checkPath);
      if (parent === checkPath) break;
      checkPath = parent;
    }
    if (fs.existsSync(checkPath)) {
      const realAncestor = fs.realpathSync(checkPath);
      if (!isSubPath(realRoot, realAncestor) || isSensitiveSystemPath(realAncestor)) {
        throw new Error('检测到软链接指向工作区外，已拦截');
      }
    }

    if (forWrite && cleanRel.some((seg) => SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase()))) {
      throw new Error('禁止写入敏感凭据目录');
    }

    return candidate;
  }

  async walkDirectory(rootPath) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const entries = [];
    let skipped = 0;

    const walk = async (absDir, relPrefix) => {
      if (entries.length >= MAX_FILES) return;
      let dirents;
      try {
        dirents = await fsp.readdir(absDir, { withFileTypes: true });
      } catch {
        skipped += 1;
        return;
      }

      for (const dirent of dirents) {
        if (entries.length >= MAX_FILES) return;
        const name = dirent.name;
        const full = path.join(absDir, name);

        if (dirent.isSymbolicLink()) {
          skipped += 1;
          continue;
        }

        if (dirent.isDirectory()) {
          if (isSkippedDirName(name)) {
            skipped += 1;
            continue;
          }
          await walk(full, relPrefix ? `${relPrefix}/${name}` : name);
          continue;
        }

        if (!dirent.isFile()) continue;

        const lower = name.toLowerCase();
        const dot = lower.lastIndexOf('.');
        const ext = dot > 0 ? lower.slice(dot + 1) : '';
        let stat;
        try {
          stat = await fsp.stat(full);
        } catch {
          skipped += 1;
          continue;
        }

        const isAllowedDotfile = name === '.env' || name === '.env.example' || name === '.gitignore';
        if (
          (name.startsWith('.') && !isAllowedDotfile) ||
          name.endsWith('.lock') ||
          (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext) && lower !== 'dockerfile') ||
          stat.size > MAX_FILE_BYTES
        ) {
          skipped += 1;
          continue;
        }

        entries.push({
          path: relPrefix,
          filename: name,
          language: detectLanguage(name),
          size: stat.size,
        });
      }
    };

    await walk(realRoot, '');
    entries.sort((a, b) => {
      const pa = a.path || '';
      const pb = b.path || '';
      if (pa === pb) return a.filename.localeCompare(b.filename);
      if (pa === '') return -1;
      if (pb === '') return 1;
      return pa.localeCompare(pb);
    });

    return { entries, skipped, rootPath: realRoot };
  }

  async readFile(rootPath, relDir, filename) {
    const filePath = this._resolveSafeFilePath(rootPath, relDir, filename, { forWrite: false });
    const stat = await fsp.stat(filePath);
    if (stat.size > MAX_FILE_BYTES * 2) {
      throw new Error('文件超过 4MB，暂不支持在编辑器中直接打开');
    }
    return fsp.readFile(filePath, 'utf8');
  }

  async writeFile(rootPath, relDir, filename, content) {
    const filePath = this._resolveSafeFilePath(rootPath, relDir, filename, { forWrite: true });
    if (this.sandboxPolicy) {
      this.sandboxPolicy.assertCanWriteFile(filePath);
    }
    const dir = path.dirname(filePath);
    await fsp.mkdir(dir, { recursive: true });
    const data = typeof content === 'string' ? content : String(content ?? '');
    const tmpPath = `${filePath}.argus-${process.pid}-${Date.now()}.tmp`;
    await fsp.writeFile(tmpPath, data, 'utf8');
    try {
      await fsp.rename(tmpPath, filePath);
    } catch {
      // Fallback for Windows antivirus/lock interference during atomic rename
      await fsp.writeFile(filePath, data, 'utf8');
      await fsp.unlink(tmpPath).catch(() => {});
    }
    return { ok: true };
  }

  _resolveSafeRelPath(rootPath, relPath, { forWrite = false } = {}) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const segs = String(relPath || '')
      .replace(/\\/g, '/')
      .split('/')
      .filter((s) => s && s !== '.');
    if (segs.some((s) => s === '..')) {
      throw new Error('禁止跨目录路径穿越');
    }
    const candidate = segs.length > 0 ? path.resolve(realRoot, ...segs) : realRoot;
    if (!isSubPath(realRoot, candidate) || isSensitiveSystemPath(candidate)) {
      throw new Error('拒绝访问工作区边界之外的路径');
    }
    let checkPath = candidate;
    while (!fs.existsSync(checkPath)) {
      const parent = path.dirname(checkPath);
      if (parent === checkPath) break;
      checkPath = parent;
    }
    if (fs.existsSync(checkPath)) {
      const realAncestor = fs.realpathSync(checkPath);
      if (!isSubPath(realRoot, realAncestor) || isSensitiveSystemPath(realAncestor)) {
        throw new Error('检测到软链接指向工作区外，已拦截');
      }
    }
    if (forWrite && segs.some((s) => SENSITIVE_DIR_SEGMENTS.has(s.toLowerCase()))) {
      throw new Error('禁止修改敏感凭据目录');
    }
    return { realRoot, candidate, relPosix: segs.join('/') };
  }

  /** Lazy single-level directory listing (instant open even on 50k-file monorepos). */
  async listDir(rootPath, relDir = '') {
    const { candidate, relPosix } = this._resolveSafeRelPath(rootPath, relDir, { forWrite: false });
    const dirents = await fsp.readdir(candidate, { withFileTypes: true });
    const items = [];
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      const name = dirent.name;
      if (SENSITIVE_DIR_SEGMENTS.has(name.toLowerCase())) continue;
      const full = path.join(candidate, name);
      const itemRel = relPosix ? `${relPosix}/${name}` : name;
      if (dirent.isDirectory()) {
        if (name === '.git') continue;
        items.push({
          kind: 'directory',
          name,
          relPath: itemRel,
          path: relPosix,
          ignored: SKIP_DIRS.has(name),
        });
      } else if (dirent.isFile()) {
        let size = 0;
        try {
          size = (await fsp.stat(full)).size;
        } catch {
          continue;
        }
        items.push({
          kind: 'file',
          name,
          filename: name,
          relPath: itemRel,
          path: relPosix,
          language: detectLanguage(name),
          size,
        });
      }
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return { items, relDir: relPosix };
  }

  async createFolder(rootPath, relPath) {
    const { candidate } = this._resolveSafeRelPath(rootPath, relPath, { forWrite: true });
    if (this.sandboxPolicy) {
      this.sandboxPolicy.assertCanWriteFile(candidate);
    }
    await fsp.mkdir(candidate, { recursive: true });
    return { ok: true };
  }

  async deleteEntry(rootPath, relPath) {
    const { realRoot, candidate } = this._resolveSafeRelPath(rootPath, relPath, { forWrite: true });
    if (normalizeForCompare(candidate) === normalizeForCompare(realRoot)) {
      throw new Error('不允许删除工作区根目录');
    }
    if (this.sandboxPolicy) {
      this.sandboxPolicy.assertCanWriteFile(candidate);
    }
    await fsp.rm(candidate, { recursive: true, force: false });
    return { ok: true };
  }

  async renameEntry(rootPath, fromRelPath, toRelPath) {
    const src = this._resolveSafeRelPath(rootPath, fromRelPath, { forWrite: true });
    const dst = this._resolveSafeRelPath(rootPath, toRelPath, { forWrite: true });
    if (normalizeForCompare(src.candidate) === normalizeForCompare(src.realRoot)) {
      throw new Error('不允许重命名工作区根目录');
    }
    if (this.sandboxPolicy) {
      this.sandboxPolicy.assertCanWriteFile(dst.candidate);
    }
    await fsp.mkdir(path.dirname(dst.candidate), { recursive: true });
    await fsp.rename(src.candidate, dst.candidate);
    return { ok: true };
  }

  /** Fast workspace content search (like VS Code / Cursor Ctrl+Shift+F). */
  async searchContent(rootPath, query, { maxMatches = 120, caseSensitive = false } = {}) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const needle = String(query || '').trim();
    if (!needle) return { matches: [], truncated: false };
    const cmpNeedle = caseSensitive ? needle : needle.toLowerCase();
    const matches = [];
    let truncated = false;
    let scannedFiles = 0;

    const walk = async (absDir, relPrefix) => {
      if (truncated || scannedFiles >= MAX_FILES) return;
      let dirents;
      try {
        dirents = await fsp.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (truncated || scannedFiles >= MAX_FILES) return;
        const name = dirent.name;
        if (dirent.isSymbolicLink()) continue;
        const full = path.join(absDir, name);
        if (dirent.isDirectory()) {
          if (isSkippedDirName(name)) continue;
          await walk(full, relPrefix ? `${relPrefix}/${name}` : name);
          continue;
        }
        if (!dirent.isFile()) continue;
        const lower = name.toLowerCase();
        const dot = lower.lastIndexOf('.');
        const ext = dot > 0 ? lower.slice(dot + 1) : '';
        if (name.endsWith('.lock') || (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext) && lower !== 'dockerfile')) {
          continue;
        }
        let stat;
        try {
          stat = await fsp.stat(full);
        } catch {
          continue;
        }
        if (stat.size === 0 || stat.size > 512 * 1024) continue;
        scannedFiles += 1;
        let text;
        try {
          text = await fsp.readFile(full, 'utf8');
        } catch {
          continue;
        }
        if (text.includes('\u0000')) continue;
        const hay = caseSensitive ? text : text.toLowerCase();
        if (!hay.includes(cmpNeedle)) continue;
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          const hayLine = caseSensitive ? line : line.toLowerCase();
          const col = hayLine.indexOf(cmpNeedle);
          if (col !== -1) {
            matches.push({
              path: relPrefix,
              filename: name,
              language: detectLanguage(name),
              line: i + 1,
              column: col + 1,
              preview: line.trim().slice(0, 180),
            });
            if (matches.length >= maxMatches) {
              truncated = true;
              break;
            }
          }
        }
      }
    };

    await walk(realRoot, '');
    return { matches, truncated };
  }

  /** Cross-file Go-to-Definition & Find-References symbol index across workspace. */
  async findSymbol(rootPath, symbol, mode = 'definition', { maxResults = 60 } = {}) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const sym = String(symbol || '').trim();
    if (!sym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym)) {
      return { matches: [], truncated: false };
    }
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const defRegex = new RegExp(
      `(?:^|\\s)(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|class|function|interface|type|enum|struct|trait|fn|func\\s+(?:\\([^)]*\\)\\s+)?|record)\\s+${escaped}\\b|(?:^|\\s)(?:export\\s+)?(?:const|let|var)\\s+${escaped}\\s*(?::[^=]+)?=`,
    );
    const refRegex = new RegExp(`\\b${escaped}\\b`);

    const matches = [];
    let truncated = false;
    let scannedFiles = 0;

    const walk = async (absDir, relPrefix) => {
      if (truncated || scannedFiles >= MAX_FILES) return;
      let dirents;
      try {
        dirents = await fsp.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (truncated || scannedFiles >= MAX_FILES) return;
        const name = dirent.name;
        if (dirent.isSymbolicLink()) continue;
        const full = path.join(absDir, name);
        if (dirent.isDirectory()) {
          if (isSkippedDirName(name)) continue;
          await walk(full, relPrefix ? `${relPrefix}/${name}` : name);
          continue;
        }
        if (!dirent.isFile()) continue;
        const lower = name.toLowerCase();
        const dot = lower.lastIndexOf('.');
        const ext = dot > 0 ? lower.slice(dot + 1) : '';
        if (name.endsWith('.lock') || (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext))) continue;
        let stat;
        try {
          stat = await fsp.stat(full);
        } catch {
          continue;
        }
        if (stat.size === 0 || stat.size > 512 * 1024) continue;
        scannedFiles += 1;
        let text;
        try {
          text = await fsp.readFile(full, 'utf8');
        } catch {
          continue;
        }
        if (text.includes('\u0000') || !text.includes(sym)) continue;
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (!line.includes(sym)) continue;
          const isDef = defRegex.test(line);
          if (mode === 'definition' && !isDef) continue;
          const m = refRegex.exec(line);
          if (!m) continue;
          matches.push({
            path: relPrefix,
            filename: name,
            language: detectLanguage(name),
            line: i + 1,
            column: m.index + 1,
            preview: line.trim().slice(0, 180),
            isDefinition: isDef,
          });
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
    };

    await walk(realRoot, '');
    matches.sort((a, b) => Number(b.isDefinition) - Number(a.isDefinition));
    return { matches, truncated };
  }

  /** Cross-file Find & Replace (Ctrl+Shift+H) with sandbox & atomic-write safety. */
  async replaceInWorkspace(rootPath, query, replacement, { caseSensitive = false, maxFiles = 100 } = {}) {
    const realRoot = this._assertAuthorizedRoot(rootPath);
    const needle = String(query || '');
    if (!needle) return { filesChanged: 0, replacements: 0, files: [] };
    const rep = String(replacement ?? '');
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, caseSensitive ? 'g' : 'gi');

    let filesChanged = 0;
    let replacements = 0;
    const changedFiles = [];

    const walk = async (absDir, relPrefix) => {
      if (filesChanged >= maxFiles) return;
      let dirents;
      try {
        dirents = await fsp.readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (filesChanged >= maxFiles) return;
        const name = dirent.name;
        if (dirent.isSymbolicLink()) continue;
        const full = path.join(absDir, name);
        if (dirent.isDirectory()) {
          if (isSkippedDirName(name)) continue;
          await walk(full, relPrefix ? `${relPrefix}/${name}` : name);
          continue;
        }
        if (!dirent.isFile()) continue;
        const lower = name.toLowerCase();
        const dot = lower.lastIndexOf('.');
        const ext = dot > 0 ? lower.slice(dot + 1) : '';
        if (name.endsWith('.lock') || (ext !== '' && !IMPORTABLE_EXTENSIONS.has(ext))) continue;
        let stat;
        try {
          stat = await fsp.stat(full);
        } catch {
          continue;
        }
        if (stat.size === 0 || stat.size > 512 * 1024) continue;
        let text;
        try {
          text = await fsp.readFile(full, 'utf8');
        } catch {
          continue;
        }
        if (text.includes('\u0000')) continue;
        const hits = text.match(re);
        if (!hits || hits.length === 0) continue;
        const nextText = text.replace(re, () => rep);
        if (nextText === text) continue;
        await this.writeFile(realRoot, relPrefix, name, nextText);
        filesChanged += 1;
        replacements += hits.length;
        changedFiles.push(relPrefix ? `${relPrefix}/${name}` : name);
      }
    };

    await walk(realRoot, '');
    return { filesChanged, replacements, files: changedFiles };
  }

  async runGit(action, cwd, extra = {}) {
    const realCwd = this._assertAuthorizedRoot(cwd);
    if (this.sandboxPolicy) {
      this.sandboxPolicy.assertCanGitWrite(action, realCwd);
    }

    if (action === 'commit') {
      const message = String(extra?.message || '').trim();
      if (!message) {
        return { ok: false, stdout: '', stderr: '提交说明不能为空', returncode: 1 };
      }
      const stageRes = await runExecFile('git', GIT_ACTIONS.stage, realCwd);
      if (!stageRes.ok) return stageRes;
      return runExecFile('git', ['commit', '-m', message], realCwd);
    }

    if (action === 'checkout') {
      const branch = String(extra?.branch || '').trim();
      if (!branch || branch.startsWith('-') || !/^[A-Za-z0-9._\-/]+$/.test(branch)) {
        return { ok: false, stdout: '', stderr: '分支名格式无效', returncode: 1 };
      }
      return runExecFile('git', ['checkout', branch], realCwd);
    }

    if (action === 'merge') {
      const branch = String(extra?.branch || '').trim();
      if (!branch || branch.startsWith('-') || !/^[A-Za-z0-9._\-/]+$/.test(branch)) {
        return { ok: false, stdout: '', stderr: '待合并的分支名格式无效', returncode: 1 };
      }
      return runExecFile('git', ['merge', '--no-ff', branch], realCwd);
    }

    if (action === 'merge_abort') {
      return runExecFile('git', ['merge', '--abort'], realCwd);
    }

    if (action === 'merge_continue') {
      return runExecFile('git', ['commit', '--no-edit'], realCwd);
    }

    if (action === 'push') {
      return runExecFile('git', ['push'], realCwd);
    }

    if (action === 'pull') {
      return runExecFile('git', ['pull', '--ff-only'], realCwd);
    }

    if (action === 'pull_merge') {
      return runExecFile('git', ['pull', '--no-rebase'], realCwd);
    }

    if (
      action === 'show_head' ||
      action === 'diff_file' ||
      action === 'stage_file' ||
      action === 'unstage_file' ||
      action === 'discard_file'
    ) {
      const { relPosix } = this._resolveSafeRelPath(realCwd, extra?.filePath || '', {
        forWrite: action !== 'show_head' && action !== 'diff_file',
      });
      if (!relPosix) {
        return { ok: false, stdout: '', stderr: '缺少有效文件路径', returncode: 1 };
      }
      if (action === 'show_head') {
        return runExecFile('git', ['show', `HEAD:${relPosix}`], realCwd);
      }
      if (action === 'diff_file') {
        return runExecFile('git', ['diff', 'HEAD', '--', relPosix], realCwd);
      }
      if (action === 'stage_file') {
        return runExecFile('git', ['add', '--', relPosix], realCwd);
      }
      if (action === 'unstage_file') {
        return runExecFile('git', ['restore', '--staged', '--', relPosix], realCwd);
      }
      return runExecFile('git', ['checkout', '--', relPosix], realCwd);
    }

    if (Object.prototype.hasOwnProperty.call(GIT_ACTIONS, action)) {
      return runExecFile('git', GIT_ACTIONS[action], realCwd);
    }

    return { ok: false, stdout: '', stderr: `不支持的 Git 操作: ${String(action)}`, returncode: 1 };
  }

  _assertValidCwd(cwd) {
    if (!cwd || typeof cwd !== 'string') {
      throw new Error('缺少命令执行目录');
    }
    const resolved = path.resolve(cwd);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    const real = fs.realpathSync(resolved);
    if (isSensitiveSystemPath(real)) {
      throw new Error('禁止在系统敏感目录下执行命令');
    }
    // Must reside inside an authorized workspace root
    const allowed = Array.from(this.authorizedRoots).some((root) => isSubPath(root, real));
    if (!allowed) {
      throw new Error('命令执行目录超出已授权的工作区范围');
    }
    return real;
  }

  async execCommand(command, cwd, timeoutMs = DEFAULT_CMD_TIMEOUT_MS) {
    const cmdText = String(command || '').trim();
    if (!cmdText) {
      return { ok: false, stdout: '', stderr: '命令不能为空', returncode: 1 };
    }
    let realCwd;
    try {
      realCwd = this._assertValidCwd(cwd);
      if (this.sandboxPolicy) {
        await this.sandboxPolicy.assertCanRunCommand(cmdText, realCwd);
      }
    } catch (err) {
      return { ok: false, stdout: '', stderr: err.message, returncode: 1 };
    }

    return new Promise((resolve) => {

      const child = spawn(cmdText, {
        cwd: realCwd,
        shell: true,
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
      trackChild(child, `exec:${cmdText.slice(0, 32)}`);

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(async () => {
        if (settled) return;
        settled = true;
        await killProcessTree(child.pid, 'exec-timeout');
        resolve({
          ok: false,
          stdout: stdout.slice(-MAX_OUTPUT_CHARS),
          stderr: `${stderr}\n[timeout after ${Math.round(timeoutMs / 1000)}s]`.trim(),
          returncode: -1,
        });
      }, timeoutMs);

      child.stdout?.on('data', (d) => {
        stdout += String(d);
        if (stdout.length > MAX_OUTPUT_CHARS * 2) {
          stdout = stdout.slice(-MAX_OUTPUT_CHARS);
        }
      });
      child.stderr?.on('data', (d) => {
        stderr += String(d);
        if (stderr.length > MAX_OUTPUT_CHARS * 2) {
          stderr = stderr.slice(-MAX_OUTPUT_CHARS);
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, stdout, stderr: err.message, returncode: -1 });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const rc = typeof code === 'number' ? code : -1;
        resolve({
          ok: rc === 0,
          stdout: stdout.slice(-MAX_OUTPUT_CHARS),
          stderr: stderr.slice(-MAX_OUTPUT_CHARS),
          returncode: rc,
        });
      });
    });
  }

  async startStreamCommand(sessionId, command, cwd, onEvent) {
    const id = String(sessionId || '').trim();
    const cmdText = String(command || '').trim();
    if (!id || !cmdText) {
      throw new Error('无效的终端会话参数');
    }
    if (this.runningSessions.has(id)) {
      throw new Error('该终端会话仍在执行上一条命令，请等待结束或先停止');
    }
    const realCwd = this._assertValidCwd(cwd);
    if (this.sandboxPolicy) {
      await this.sandboxPolicy.assertCanRunCommand(cmdText, realCwd);
    }

    const child = spawn(cmdText, {
      cwd: realCwd,
      shell: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', FORCE_COLOR: '1' },
    });
    trackChild(child, `term:${id}`);
    this.runningSessions.set(id, { child, cwd: realCwd });

    const emit = (payload) => {
      try {
        onEvent(payload);
      } catch (err) {
        logger.warn('localBridge', 'Failed to emit stream event', err);
      }
    };

    child.stdout?.on('data', (chunk) => {
      emit({ sessionId: id, stream: 'stdout', data: String(chunk) });
    });
    child.stderr?.on('data', (chunk) => {
      emit({ sessionId: id, stream: 'stderr', data: String(chunk) });
    });
    child.on('error', (err) => {
      this.runningSessions.delete(id);
      emit({ sessionId: id, stream: 'stderr', data: `${err.message}\n` });
      emit({ sessionId: id, stream: 'exit', code: -1 });
    });
    child.on('close', (code) => {
      this.runningSessions.delete(id);
      emit({ sessionId: id, stream: 'exit', code: typeof code === 'number' ? code : -1 });
    });

    return { ok: true, pid: child.pid || 0 };
  }

  writeStreamInput(sessionId, data) {
    const entry = this.runningSessions.get(sessionId);
    if (!entry || !entry.child || !entry.child.stdin || !entry.child.stdin.writable) {
      return { ok: false, error: '当前终端没有运行中的可交互进程' };
    }
    entry.child.stdin.write(String(data ?? ''));
    return { ok: true };
  }

  async killStreamCommand(sessionId) {
    const entry = this.runningSessions.get(sessionId);
    if (!entry) return { ok: true, killed: false };
    this.runningSessions.delete(sessionId);
    if (entry.child && entry.child.pid) {
      await killProcessTree(entry.child.pid, `term:${sessionId}`);
    }
    return { ok: true, killed: true };
  }

  async killAllSessions() {
    const entries = Array.from(this.runningSessions.entries());
    this.runningSessions.clear();
    await Promise.all(
      entries.map(([, entry]) =>
        entry.child && entry.child.pid ? killProcessTree(entry.child.pid, 'term-shutdown') : Promise.resolve(),
      ),
    );
  }
}

module.exports = {
  LocalBridge,
  isSubPath,
  isSensitiveSystemPath,
};
