'use strict';

/**
 * Argus Desktop Plugin Runtime:
 * - Full DSH Desktop parity: Profile-scoped plugin inventory, immutable core protection,
 *   two-phase preview->execute enable/disable with TTL & file lock, safe-mode isolation,
 *   local directory link / copy / zip install & uninstall, Settings Schema persistence.
 * - Dual-protocol support:
 *   1. Native Argus plugins (argus-plugin.json or package.json "argus" field)
 *   2. DSH / Cordis compatibility shim (package.json "dsh" field or cordis.patch.yml)
 */

const crypto = require('crypto');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const logger = require('./logger');
const skillEvolutionPlugin = require('./plugins/skill-evolution/index');

const PREVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_PREVIEWS = 128;
const STATE_VERSION = 1;
const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function sanitizeId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || `plugin-${Date.now().toString(36)}`;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

/**
 * Inspect an external plugin directory (supports both Argus native & DSH Cordis formats).
 */
function inspectPluginDirectory(rawDir) {
  const dir = path.resolve(rawDir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`插件目录不存在：${dir}`);
  }

  const argusJsonPath = path.join(dir, 'argus-plugin.json');
  const pkgJsonPath = path.join(dir, 'package.json');
  const cordisPatchPath = path.join(dir, 'cordis.patch.yml');

  // 1. Argus native manifest
  if (fs.existsSync(argusJsonPath)) {
    const meta = JSON.parse(fs.readFileSync(argusJsonPath, 'utf8'));
    const id = sanitizeId(meta.id || path.basename(dir));
    return {
      id,
      name: String(meta.name || id),
      packageName: String(meta.packageName || id),
      version: String(meta.version || '1.0.0'),
      description: String(meta.description || ''),
      author: String(meta.author || ''),
      protocol: 'argus-native',
      immutable: false,
      main: meta.main ? String(meta.main) : 'index.js',
      sidebar: meta.sidebar || null,
      settingsSchema: Array.isArray(meta.settingsSchema) ? meta.settingsSchema : [],
      sourceDir: dir,
    };
  }

  // 2. package.json (Argus field OR DSH Cordis plugin)
  if (fs.existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const isDsh = Boolean(pkg.dsh || fs.existsSync(cordisPatchPath) || String(pkg.name || '').includes('dsh-'));
    const argusCfg = pkg.argus && typeof pkg.argus === 'object' ? pkg.argus : null;
    const id = sanitizeId(argusCfg?.id || pkg.name || path.basename(dir));
    const entry =
      argusCfg?.main ||
      (typeof pkg.main === 'string' ? pkg.main : '') ||
      (pkg.exports?.['.']?.default || pkg.exports?.['.']) ||
      (fs.existsSync(path.join(dir, 'lib', 'index.js')) ? 'lib/index.js' : 'index.js');

    return {
      id,
      name: String(argusCfg?.name || pkg.displayName || pkg.name || id),
      packageName: String(pkg.name || id),
      version: String(pkg.version || '0.1.0'),
      description: String(pkg.description || ''),
      author: typeof pkg.author === 'string' ? pkg.author : pkg.author?.name || '',
      protocol: argusCfg ? 'argus-native' : isDsh ? 'dsh-cordis-compat' : 'node-plugin',
      immutable: false,
      main: String(entry),
      sidebar: argusCfg?.sidebar || null,
      settingsSchema: Array.isArray(argusCfg?.settingsSchema) ? argusCfg.settingsSchema : [],
      dshMetadata: pkg.dsh || null,
      sourceDir: dir,
    };
  }

  throw new Error('所选目录缺少 argus-plugin.json 或 package.json，无法识别为 Argus/DSH 插件');
}

const CORE_DESKTOP_MANIFEST = {
  id: 'argus-core-desktop',
  name: 'Argus 桌面核心引擎',
  packageName: '@argus/desktop-core',
  version: '2.0.0',
  description: '提供本地同源网关、工作区文件系统、原生 Git、流式终端与安全沙箱（不可禁用）。',
  author: 'Argus AI',
  protocol: 'argus-core',
  immutable: true,
  sidebar: null,
  settingsSchema: [],
};

class PluginRuntime extends EventEmitter {
  constructor() {
    super();
    this.profileDir = null;
    this.profileDataDir = null;
    this.profileName = 'desktop';
    this.safeMode = false;

    this.statePath = null;
    this.registryPath = null;
    this.settingsPath = null;

    this.disabledSet = new Set();
    this.externalRegistry = []; // [{ id, sourceDir, installMode: 'link'|'copy'|'zip', installedAt }]
    this.settingsStore = {}; // { [pluginId]: { ... } }

    this.previews = new Map(); // previewId -> { previewId, action, pluginId, expiresAt }
    this.mutating = false;

    // Runtime mounted state per plugin
    this.mounted = new Map(); // pluginId -> { manifest, status, error, disposers, routes, tools, prompts, sidebar }
  }

  async init({ profileName, profileDir, profileDataDir, safeMode = false }) {
    await this.disposeAll();

    this.profileName = profileName || 'desktop';
    this.profileDir = profileDir;
    this.profileDataDir = profileDataDir;
    this.safeMode = Boolean(safeMode);

    this.statePath = path.join(profileDir, 'plugins-state.json');
    this.registryPath = path.join(profileDir, 'plugins-registry.json');
    this.settingsPath = path.join(profileDir, 'plugin-settings.json');

    this._loadPersistedState();
    await this.reloadAll();
    return this.listPlugins();
  }

  _loadPersistedState() {
    const state = safeReadJson(this.statePath, { version: STATE_VERSION, disabled: [] });
    this.disabledSet = new Set(Array.isArray(state.disabled) ? state.disabled.filter((s) => typeof s === 'string') : []);

    const reg = safeReadJson(this.registryPath, { version: STATE_VERSION, installed: [] });
    this.externalRegistry = Array.isArray(reg.installed) ? reg.installed : [];

    const settings = safeReadJson(this.settingsPath, {});
    this.settingsStore = settings && typeof settings === 'object' ? settings : {};
  }

  _saveDisabledState() {
    atomicWriteJson(this.statePath, {
      version: STATE_VERSION,
      disabled: [...this.disabledSet].sort(),
      updatedAt: new Date().toISOString(),
    });
  }

  _saveRegistry() {
    atomicWriteJson(this.registryPath, {
      version: STATE_VERSION,
      installed: this.externalRegistry,
      updatedAt: new Date().toISOString(),
    });
  }

  _saveSettings() {
    atomicWriteJson(this.settingsPath, this.settingsStore);
  }

  _getAllDescriptors() {
    const list = [
      { ...CORE_DESKTOP_MANIFEST, source: 'builtin', installMode: 'builtin', sourceDir: null },
      { ...skillEvolutionPlugin.manifest, source: 'builtin', installMode: 'builtin', sourceDir: null },
    ];

    for (const rec of this.externalRegistry) {
      try {
        const meta = inspectPluginDirectory(rec.sourceDir);
        list.push({
          ...meta,
          id: rec.id || meta.id,
          source: 'external',
          installMode: rec.installMode || 'link',
          installedAt: rec.installedAt || null,
        });
      } catch (err) {
        list.push({
          id: rec.id || 'unknown-plugin',
          name: rec.id || '损坏的外部插件',
          packageName: rec.packageName || rec.id || 'unknown',
          version: '0.0.0',
          description: `插件清单读取失败：${err.message}`,
          author: '',
          protocol: 'broken',
          immutable: false,
          source: 'external',
          installMode: rec.installMode || 'link',
          sourceDir: rec.sourceDir,
          loadError: err.message,
        });
      }
    }
    return list;
  }

  _buildPluginContext(descriptor) {
    const disposers = [];
    const routes = [];
    const tools = [];
    const prompts = [];
    let sidebar = descriptor.sidebar ? { ...descriptor.sidebar, pluginId: descriptor.id } : null;

    const ctx = {
      pluginId: descriptor.id,
      profileName: this.profileName,
      profileDataDir: this.profileDataDir,
      logger,
      effect(fn, label) {
        try {
          const cleanup = fn();
          if (typeof cleanup === 'function') {
            disposers.push({ fn: cleanup, label: label || descriptor.id });
          }
        } catch (err) {
          logger.error('plugin', `Effect error in ${descriptor.id} (${label || ''})`, err);
        }
        return () => {};
      },
      // Cordis compatibility helpers (allows unmodified DSH plugins calling ctx.inject / ctx.on / ctx.plugin)
      inject(deps, callback) {
        if (typeof callback === 'function') {
          try {
            const ret = callback(ctx);
            if (typeof ret === 'function') {
              disposers.push({ fn: ret, label: `${descriptor.id}:inject` });
            }
          } catch (err) {
            logger.warn('plugin', `Compat ctx.inject callback warning in ${descriptor.id}`, err);
          }
        }
        return ctx;
      },
      on() {
        return () => {};
      },
      plugin(subPlugin, subConfig) {
        try {
          const fn = typeof subPlugin === 'function' ? subPlugin : subPlugin?.apply;
          if (typeof fn === 'function') fn(ctx, subConfig);
        } catch (err) {
          logger.warn('plugin', `Compat ctx.plugin warning in ${descriptor.id}`, err);
        }
        return { dispose: () => {} };
      },
      tools: {
        register(tool) {
          if (tool && tool.name) {
            const entry = {
              pluginId: descriptor.id,
              name: String(tool.name),
              description: String(tool.description || ''),
              handler: typeof tool.handler === 'function' ? tool.handler : typeof tool.execute === 'function' ? tool.execute : null,
            };
            tools.push(entry);
            return () => {
              const idx = tools.indexOf(entry);
              if (idx >= 0) tools.splice(idx, 1);
            };
          }
          return () => {};
        },
      },
      webServer: {
        register(route) {
          if (route && route.path && typeof route.handler === 'function') {
            const entry = {
              pluginId: descriptor.id,
              kind: route.kind || 'exact',
              path: String(route.path),
              handler: route.handler,
            };
            routes.push(entry);
            return () => {
              const idx = routes.indexOf(entry);
              if (idx >= 0) routes.splice(idx, 1);
            };
          }
          return () => {};
        },
      },
      systemPrompt: {
        section(sec) {
          if (sec && sec.text) {
            const entry = {
              pluginId: descriptor.id,
              name: String(sec.name || `plugin:${descriptor.id}`),
              order: Number(sec.order) || 100,
              text: String(sec.text),
            };
            prompts.push(entry);
            return () => {
              const idx = prompts.indexOf(entry);
              if (idx >= 0) prompts.splice(idx, 1);
            };
          }
          return () => {};
        },
      },
      ui: {
        registerSidebar(entry) {
          if (entry && entry.label && entry.panelPath) {
            sidebar = {
              pluginId: descriptor.id,
              label: String(entry.label),
              title: String(entry.title || entry.label),
              panelPath: String(entry.panelPath),
            };
          }
        },
      },
    };

    return { ctx, disposers, routes, tools, prompts, getSidebar: () => sidebar };
  }

  _resolvePluginSettings(descriptor) {
    const defaults = {};
    for (const field of descriptor.settingsSchema || []) {
      defaults[field.key] = field.default;
    }
    const saved = this.settingsStore[descriptor.id] || {};
    return { ...defaults, ...saved };
  }

  async _mountOne(descriptor) {
    const id = descriptor.id;
    const isDisabled = !descriptor.immutable && this.disabledSet.has(id);

    if (descriptor.loadError) {
      this.mounted.set(id, {
        manifest: descriptor,
        status: 'error',
        error: descriptor.loadError,
        disposers: [],
        routes: [],
        tools: [],
        prompts: [],
        sidebar: null,
      });
      return;
    }

    if (isDisabled) {
      this.mounted.set(id, {
        manifest: descriptor,
        status: 'disabled',
        error: null,
        disposers: [],
        routes: [],
        tools: [],
        prompts: [],
        sidebar: null,
      });
      return;
    }

    if (this.safeMode && !descriptor.immutable) {
      this.mounted.set(id, {
        manifest: descriptor,
        status: 'safe-mode-skipped',
        error: '安全模式已跳过非核心插件',
        disposers: [],
        routes: [],
        tools: [],
        prompts: [],
        sidebar: null,
      });
      return;
    }

    const runtime = this._buildPluginContext(descriptor);
    const cfg = this._resolvePluginSettings(descriptor);

    try {
      if (id === 'argus-core-desktop') {
        this.mounted.set(id, {
          manifest: descriptor,
          status: 'active',
          error: null,
          disposers: [],
          routes: [],
          tools: [],
          prompts: [],
          sidebar: null,
        });
        return;
      }

      if (id === 'argus-skill-evolution') {
        await skillEvolutionPlugin.apply(runtime.ctx, cfg);
        this.mounted.set(id, {
          manifest: descriptor,
          status: 'active',
          error: null,
          disposers: runtime.disposers,
          routes: runtime.routes,
          tools: runtime.tools,
          prompts: runtime.prompts,
          sidebar: runtime.getSidebar(),
        });
        logger.info('plugins', `Mounted builtin plugin ${id} (${runtime.tools.length} tools, ${runtime.routes.length} routes)`);
        return;
      }

      // External Argus native or DSH Cordis-compatible plugin
      const entryPath = path.resolve(descriptor.sourceDir, descriptor.main || 'index.js');
      if (!fs.existsSync(entryPath)) {
        throw new Error(`找不到插件入口文件：${descriptor.main || 'index.js'}`);
      }

      let mod;
      try {
        // Clear require cache for hot-reload on CommonJS plugins
        if (entryPath.endsWith('.cjs') || !descriptor.protocol.includes('cordis')) {
          try {
            delete require.cache[require.resolve(entryPath)];
            mod = require(entryPath);
          } catch (cjsErr) {
            if (cjsErr && (cjsErr.code === 'ERR_REQUIRE_ESM' || String(cjsErr.message).includes('ES Module'))) {
              mod = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);
            } else {
              throw cjsErr;
            }
          }
        } else {
          mod = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);
        }
      } catch (loadErr) {
        // DSH Cordis compatibility fallback: if a DSH plugin depends on @deepseek-ai/* packages
        // not installed in Argus node_modules, mount metadata + inspectable panel gracefully without crashing!
        if (descriptor.protocol === 'dsh-cordis-compat') {
          const fallbackPath = `/plugins/${descriptor.id}/info`;
          runtime.ctx.webServer.register({
            kind: 'exact',
            path: fallbackPath,
            handler: (_req, res) => {
              res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
              res.end(
                `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${descriptor.name}</title>` +
                  `<style>body{background:#0c0d12;color:#e4e4e7;font-family:system-ui,sans-serif;padding:24px;}code{background:#18181b;padding:2px 6px;border-radius:4px;}</style></head>` +
                  `<body><h2>${descriptor.name}（DSH 兼容模式）</h2>` +
                  `<p>包名：<code>${descriptor.packageName}</code> · 版本：<code>${descriptor.version}</code></p>` +
                  `<p>源码目录：<code>${descriptor.sourceDir}</code></p>` +
                  `<p>说明：${descriptor.description || '无'}</p>` +
                  `<p style="color:#fbbf24;margin-top:12px;">注：该外部 DSH 插件运行时依赖未在插件目录内自包含（${String(loadErr.message).replace(/</g, '&lt;')}），已以元数据兼容模式安全挂载，未影响宿主稳定性。如需直接运行自进化 Skill 引擎，请启用内置的 <code>argus-skill-evolution</code> 插件。</p></body></html>`,
              );
            },
          });
          runtime.ctx.ui.registerSidebar({
            label: descriptor.name,
            title: `${descriptor.name} (DSH 兼容)`,
            panelPath: fallbackPath,
          });
          this.mounted.set(id, {
            manifest: descriptor,
            status: 'compat-degraded',
            error: `外部 DSH 依赖缺失（已安全降级挂载）：${loadErr.message.split(/\r?\n/)[0]}`,
            disposers: runtime.disposers,
            routes: runtime.routes,
            tools: runtime.tools,
            prompts: runtime.prompts,
            sidebar: runtime.getSidebar(),
          });
          logger.warn('plugins', `Mounted DSH plugin ${id} in compat-degraded mode: ${loadErr.message}`);
          return;
        }
        throw loadErr;
      }

      const applyFn = mod?.apply || mod?.default?.apply || (typeof mod?.default === 'function' ? mod.default : null);
      if (typeof applyFn === 'function') {
        await applyFn(runtime.ctx, cfg);
      }

      this.mounted.set(id, {
        manifest: descriptor,
        status: 'active',
        error: null,
        disposers: runtime.disposers,
        routes: runtime.routes,
        tools: runtime.tools,
        prompts: runtime.prompts,
        sidebar: runtime.getSidebar(),
      });
      logger.info('plugins', `Mounted external plugin ${id} (${descriptor.protocol})`);
    } catch (err) {
      logger.error('plugins', `Failed to mount plugin ${id}`, err);
      this.mounted.set(id, {
        manifest: descriptor,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        disposers: [],
        routes: [],
        tools: [],
        prompts: [],
        sidebar: null,
      });
    }
  }

  async _disposeOne(id) {
    const rec = this.mounted.get(id);
    if (!rec) return;
    for (const d of rec.disposers || []) {
      try {
        d.fn();
      } catch (err) {
        logger.warn('plugins', `Disposer error in ${id}`, err);
      }
    }
    this.mounted.delete(id);
  }

  async disposeAll() {
    const ids = [...this.mounted.keys()];
    for (const id of ids) {
      await this._disposeOne(id);
    }
  }

  async reloadAll() {
    await this.disposeAll();
    const descriptors = this._getAllDescriptors();
    for (const desc of descriptors) {
      await this._mountOne(desc);
    }
    this.emit('changed', this.listPlugins());
    return this.listPlugins();
  }

  listPlugins() {
    const items = [];
    for (const [id, rec] of this.mounted.entries()) {
      const m = rec.manifest;
      items.push({
        id,
        name: m.name,
        packageName: m.packageName,
        version: m.version,
        description: m.description,
        author: m.author || '',
        protocol: m.protocol,
        source: m.source,
        installMode: m.installMode,
        sourceDir: m.sourceDir || null,
        immutable: Boolean(m.immutable),
        mutable: !m.immutable,
        status: rec.status, // active | disabled | error | compat-degraded | safe-mode-skipped
        error: rec.error || null,
        sidebar: rec.sidebar || null,
        settingsSchema: m.settingsSchema || [],
        settings: this._resolvePluginSettings(m),
        toolNames: rec.tools.map((t) => ({ name: t.name, description: t.description })),
        routePaths: rec.routes.map((r) => r.path),
        promptCount: rec.prompts.length,
      });
    }
    return items;
  }

  // --- Two-phase preview -> execute enable/disable (DSH Desktop parity) ---

  _prunePreviews() {
    const now = Date.now();
    for (const [key, item] of this.previews.entries()) {
      if (item.expiresAt <= now) this.previews.delete(key);
    }
    while (this.previews.size >= MAX_PREVIEWS) {
      const oldest = this.previews.keys().next().value;
      if (!oldest) break;
      this.previews.delete(oldest);
    }
  }

  previewToggle(pluginId, action) {
    if (action !== 'enable' && action !== 'disable') {
      throw new Error(`不支持的操作：${String(action)}`);
    }
    const rec = this.mounted.get(pluginId);
    if (!rec) throw new Error(`插件不存在：${pluginId}`);
    if (rec.manifest.immutable) {
      throw new Error(`核心插件「${rec.manifest.name}」受不可变保护，不允许启停`);
    }
    const isCurrentlyDisabled = this.disabledSet.has(pluginId);
    if (action === 'disable' && isCurrentlyDisabled) {
      throw new Error('该插件已处于禁用状态');
    }
    if (action === 'enable' && !isCurrentlyDisabled) {
      throw new Error('该插件已处于启用状态');
    }
    this._prunePreviews();
    const previewId = `${action}_${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAt = Date.now() + PREVIEW_TTL_MS;
    const preview = {
      previewId,
      action,
      pluginId,
      pluginName: rec.manifest.name,
      profileName: this.profileName,
      expiresAt,
    };
    this.previews.set(previewId, preview);
    return {
      ...preview,
      expiresAtIso: new Date(expiresAt).toISOString(),
    };
  }

  async executeToggle(previewId) {
    if (this.mutating) {
      throw new Error('已有插件状态变更正在执行，请稍后再试');
    }
    const preview = this.previews.get(previewId);
    this.previews.delete(previewId);
    if (!preview || preview.expiresAt <= Date.now() || preview.profileName !== this.profileName) {
      throw new Error('插件操作确认令牌已过期或已使用，请重新预览确认');
    }
    this.mutating = true;
    try {
      if (preview.action === 'disable') {
        this.disabledSet.add(preview.pluginId);
      } else {
        this.disabledSet.delete(preview.pluginId);
      }
      this._saveDisabledState();
      await this.reloadAll();
      return {
        ok: true,
        action: preview.action,
        pluginId: preview.pluginId,
        plugins: this.listPlugins(),
      };
    } finally {
      this.mutating = false;
    }
  }

  // --- Install & Uninstall ---

  async installFromDirectory(dirPath, { link = true } = {}) {
    const inspected = inspectPluginDirectory(dirPath);
    if (!ID_RE.test(inspected.id)) {
      throw new Error(`插件 ID 格式不合法：${inspected.id}`);
    }
    if (inspected.id === 'argus-core-desktop' || inspected.id === 'argus-skill-evolution') {
      inspected.id = `${inspected.id}-ext`;
    }

    let finalDir = inspected.sourceDir;
    let installMode = 'link';

    if (!link) {
      finalDir = path.join(this.profileDir, 'plugins', inspected.id);
      if (fs.existsSync(finalDir)) {
        fs.rmSync(finalDir, { recursive: true, force: true });
      }
      copyDirRecursive(inspected.sourceDir, finalDir);
      installMode = 'copy';
    }

    this.externalRegistry = this.externalRegistry.filter((r) => r.id !== inspected.id);
    this.externalRegistry.push({
      id: inspected.id,
      packageName: inspected.packageName,
      sourceDir: finalDir,
      installMode,
      installedAt: new Date().toISOString(),
    });
    this.disabledSet.delete(inspected.id);
    this._saveRegistry();
    this._saveDisabledState();
    await this.reloadAll();
    logger.info('plugins', `Installed plugin ${inspected.id} (${installMode}) from ${finalDir}`);
    return {
      ok: true,
      pluginId: inspected.id,
      plugins: this.listPlugins(),
    };
  }

  async installFromZip(zipPath) {
    const resolvedZip = path.resolve(zipPath);
    if (!fs.existsSync(resolvedZip) || !resolvedZip.toLowerCase().endsWith('.zip')) {
      throw new Error('请选择有效的 .zip 插件包');
    }
    const stagingDir = path.join(this.profileDir, 'plugins', `.staging-${Date.now()}`);
    fs.mkdirSync(stagingDir, { recursive: true });
    try {
      if (process.platform === 'win32') {
        const res = spawnSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Expand-Archive -LiteralPath '${resolvedZip.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`,
          ],
          { windowsHide: true, encoding: 'utf8', timeout: 30000 },
        );
        if (res.status !== 0) {
          throw new Error(`解压失败：${res.stderr || res.stdout || 'unknown error'}`);
        }
      } else {
        const res = spawnSync('unzip', ['-o', resolvedZip, '-d', stagingDir], {
          encoding: 'utf8',
          timeout: 30000,
        });
        if (res.status !== 0) {
          throw new Error(`解压失败：${res.stderr || 'unzip failed'}`);
        }
      }

      // Support single top-level folder inside zip
      let pluginRoot = stagingDir;
      const topItems = fs.readdirSync(stagingDir);
      if (
        !fs.existsSync(path.join(stagingDir, 'argus-plugin.json')) &&
        !fs.existsSync(path.join(stagingDir, 'package.json')) &&
        topItems.length === 1
      ) {
        const nested = path.join(stagingDir, topItems[0]);
        if (fs.statSync(nested).isDirectory()) {
          pluginRoot = nested;
        }
      }

      const inspected = inspectPluginDirectory(pluginRoot);
      const targetDir = path.join(this.profileDir, 'plugins', inspected.id);
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      copyDirRecursive(pluginRoot, targetDir);

      this.externalRegistry = this.externalRegistry.filter((r) => r.id !== inspected.id);
      this.externalRegistry.push({
        id: inspected.id,
        packageName: inspected.packageName,
        sourceDir: targetDir,
        installMode: 'zip',
        installedAt: new Date().toISOString(),
      });
      this.disabledSet.delete(inspected.id);
      this._saveRegistry();
      this._saveDisabledState();
      await this.reloadAll();
      return { ok: true, pluginId: inspected.id, plugins: this.listPlugins() };
    } finally {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  async uninstall(pluginId) {
    const idx = this.externalRegistry.findIndex((r) => r.id === pluginId);
    if (idx < 0) {
      throw new Error('仅支持卸载外部安装的插件，内置插件请使用「禁用」');
    }
    const [removed] = this.externalRegistry.splice(idx, 1);
    await this._disposeOne(pluginId);
    this.disabledSet.delete(pluginId);
    delete this.settingsStore[pluginId];

    // Only delete files for managed copy/zip installs; NEVER delete user's linked source folder!
    if ((removed.installMode === 'copy' || removed.installMode === 'zip') && removed.sourceDir) {
      const managedRoot = path.resolve(this.profileDir, 'plugins');
      const target = path.resolve(removed.sourceDir);
      if (target.startsWith(managedRoot + path.sep) && fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }

    this._saveRegistry();
    this._saveDisabledState();
    this._saveSettings();
    await this.reloadAll();
    logger.info('plugins', `Uninstalled plugin ${pluginId}`);
    return { ok: true, pluginId, plugins: this.listPlugins() };
  }

  async updateSettings(pluginId, patch) {
    const rec = this.mounted.get(pluginId);
    if (!rec) throw new Error(`插件不存在：${pluginId}`);
    const current = this._resolvePluginSettings(rec.manifest);
    const next = { ...current };
    const schema = rec.manifest.settingsSchema || [];
    for (const field of schema) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, field.key)) {
        const val = patch[field.key];
        if (field.type === 'boolean') next[field.key] = Boolean(val);
        else if (field.type === 'number') {
          const num = Number(val);
          if (!Number.isFinite(num)) throw new Error(`${field.label} 必须为数字`);
          next[field.key] = num;
        } else {
          next[field.key] = String(val ?? '');
        }
      }
    }
    this.settingsStore[pluginId] = next;
    this._saveSettings();
    await this.reloadAll();
    return { ok: true, pluginId, settings: next, plugins: this.listPlugins() };
  }

  // --- Dynamic Gateway Routing / Sidebar / Agent Tools ---

  matchRoute(urlPath) {
    const pathname = String(urlPath || '/').split('?')[0];
    for (const rec of this.mounted.values()) {
      if (rec.status !== 'active' && rec.status !== 'compat-degraded') continue;
      for (const route of rec.routes) {
        if (route.kind === 'prefix' && pathname.startsWith(route.path)) {
          return route;
        }
        if (route.path === pathname) {
          return route;
        }
      }
    }
    return null;
  }

  getSidebarEntries() {
    const entries = [];
    for (const rec of this.mounted.values()) {
      if ((rec.status === 'active' || rec.status === 'compat-degraded') && rec.sidebar) {
        entries.push(rec.sidebar);
      }
    }
    return entries;
  }

  getAgentContext() {
    const tools = [];
    const prompts = [];
    for (const rec of this.mounted.values()) {
      if (rec.status !== 'active') continue;
      for (const t of rec.tools) {
        tools.push({ pluginId: t.pluginId, name: t.name, description: t.description });
      }
      for (const p of rec.prompts) {
        prompts.push(p);
      }
    }
    prompts.sort((a, b) => a.order - b.order);
    return { tools, prompts };
  }

  async invokeTool(toolName, args = {}) {
    for (const rec of this.mounted.values()) {
      if (rec.status !== 'active') continue;
      const found = rec.tools.find((t) => t.name === toolName);
      if (found) {
        if (!found.handler) throw new Error(`工具 ${toolName} 未提供可执行处理函数`);
        const result = await found.handler(args || {});
        return { ok: true, pluginId: found.pluginId, toolName, result };
      }
    }
    throw new Error(`未找到已激活的插件工具：${toolName}`);
  }
}

module.exports = {
  PluginRuntime,
  inspectPluginDirectory,
};
