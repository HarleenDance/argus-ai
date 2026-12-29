'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { spawn } = require('child_process');
const logger = require('./logger');
const { maskSecrets } = require('./maskSecrets');
const { trackChild, killProcessTree } = require('./processTree');

const REQUEST_TIMEOUT_MS = 15_000;

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

class StdioMcpConnection {
  constructor(name, spec) {
    this.name = name;
    this.spec = spec;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderrTail = [];
    this.closed = false;
  }

  async connect() {
    const command = String(this.spec.command || '').trim();
    if (!command) throw new Error('stdio MCP 缺少 command');
    const args = Array.isArray(this.spec.args) ? this.spec.args.map(String) : [];
    const env = {
      ...process.env,
      ...(this.spec.env && typeof this.spec.env === 'object' ? this.spec.env : {}),
    };

    const needsWinShell =
      process.platform === 'win32' &&
      !path.isAbsolute(command) &&
      !/\.exe$/i.test(command);
    const child = spawn(command, args, {
      cwd: this.spec.cwd && fs.existsSync(this.spec.cwd) ? this.spec.cwd : undefined,
      env,
      shell: needsWinShell,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    trackChild(child, `mcp:${this.name}`);

    child.stdout.on('data', (chunk) => this._onStdout(String(chunk)));
    child.stderr.on('data', (chunk) => {
      const line = maskSecrets(String(chunk).trim());
      if (line) {
        this.stderrTail.push(line);
        if (this.stderrTail.length > 20) this.stderrTail.shift();
      }
    });
    child.on('error', (err) => {
      this._rejectAll(new Error(`MCP 进程启动失败：${err.message}`));
    });
    child.on('close', (code) => {
      this.closed = true;
      const tail = this.stderrTail.slice(-2).join(' | ');
      this._rejectAll(new Error(`MCP 进程已退出 (code=${code})${tail ? `: ${tail}` : ''}`));
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'argus-ai-desktop', version: '0.43.0' },
    });
    this._notify('notifications/initialized', {});
  }

  _onStdout(text) {
    this.buffer += text;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line || !line.startsWith('{')) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  _notify(method, params) {
    if (!this.child || this.closed || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.child || this.closed || !this.child.stdin.writable) {
        reject(new Error('MCP 连接未就绪'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时 (${method}, ${REQUEST_TIMEOUT_MS / 1000}s)`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  _rejectAll(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  async close() {
    this.closed = true;
    this._rejectAll(new Error('MCP 连接已主动关闭'));
    if (this.child && this.child.pid) {
      await killProcessTree(this.child.pid, `mcp:${this.name}`);
      this.child = null;
    }
  }
}

function httpJsonRpc(urlStr, bodyObj, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error('无效的 MCP HTTP URL'));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error('仅支持 http:// 或 https:// MCP 地址'));
      return;
    }
    const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': payload.length,
          ...extraHeaders,
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        let raw = '';
        res.on('data', (d) => (raw += String(d)));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 200)}`));
            return;
          }
          const trimmed = raw.trim();
          // Handle both direct JSON and SSE `data: {...}` responses
          let jsonText = trimmed;
          if (!trimmed.startsWith('{')) {
            const dataLines = trimmed
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim())
              .filter((l) => l.startsWith('{'));
            if (dataLines.length > 0) jsonText = dataLines[dataLines.length - 1];
          }
          try {
            const parsedRes = JSON.parse(jsonText);
            if (parsedRes.error) {
              reject(new Error(parsedRes.error.message || JSON.stringify(parsedRes.error)));
            } else {
              resolve(parsedRes.result);
            }
          } catch (err) {
            reject(new Error(`无法解析 MCP 响应：${err.message}`));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('MCP HTTP 请求超时'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

class HttpMcpConnection {
  constructor(name, spec) {
    this.name = name;
    this.spec = spec;
    this.nextId = 1;
  }

  async connect() {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'argus-ai-desktop', version: '0.43.0' },
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const headers = this.spec.headers && typeof this.spec.headers === 'object' ? this.spec.headers : {};
    return httpJsonRpc(this.spec.url, { jsonrpc: '2.0', id, method, params }, headers);
  }

  async close() {
    // stateless HTTP transport
  }
}

class McpManager {
  constructor() {
    this.configPath = null;
    this.servers = {}; // name -> spec
    this.runtime = new Map(); // name -> { conn, status, error, tools }
  }

  init(userDataDir) {
    this.configPath = path.join(userDataDir, 'mcp.json');
    this._load();
  }

  _load() {
    if (!this.configPath || !fs.existsSync(this.configPath)) {
      this.servers = {};
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object') {
        this.servers = parsed.mcpServers;
      }
    } catch (err) {
      logger.warn('mcp', 'Failed to load mcp.json', err);
      this.servers = {};
    }
  }

  _save() {
    if (!this.configPath) return;
    atomicWriteJson(this.configPath, { mcpServers: this.servers });
  }

  getConfigPath() {
    return this.configPath || '';
  }

  getRawJson() {
    return JSON.stringify({ mcpServers: this.servers }, null, 2);
  }

  importRawJson(jsonText) {
    const parsed = JSON.parse(String(jsonText || '{}'));
    const map = parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object'
      ? parsed.mcpServers
      : parsed;
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      throw new Error('mcp.json 必须是包含 mcpServers 对象的合法 JSON');
    }
    this.servers = map;
    this._save();
    return this.listServers();
  }

  saveServer(name, spec) {
    const cleanName = String(name || '').trim();
    if (!cleanName || !/^[A-Za-z0-9._-]{1,64}$/.test(cleanName)) {
      throw new Error('MCP 服务名仅允许字母、数字、点、横线或下划线');
    }
    const transport = spec?.url ? 'http' : 'stdio';
    if (transport === 'stdio' && !String(spec?.command || '').trim()) {
      throw new Error('stdio 类型 MCP 必须填写启动命令 (command)');
    }
    if (transport === 'http' && !String(spec?.url || '').trim()) {
      throw new Error('HTTP 类型 MCP 必须填写 URL');
    }
    const normalized =
      transport === 'http'
        ? {
            transport: 'http',
            url: String(spec.url).trim(),
            headers: spec.headers && typeof spec.headers === 'object' ? spec.headers : {},
            enabled: spec.enabled !== false,
          }
        : {
            transport: 'stdio',
            command: String(spec.command).trim(),
            args: Array.isArray(spec.args) ? spec.args.map(String) : [],
            env: spec.env && typeof spec.env === 'object' ? spec.env : {},
            enabled: spec.enabled !== false,
          };
    this.servers[cleanName] = normalized;
    this._save();
    return this.listServers();
  }

  async removeServer(name) {
    await this.disconnect(name);
    delete this.servers[name];
    this._save();
    return this.listServers();
  }

  listServers() {
    return Object.entries(this.servers).map(([name, spec]) => {
      const rt = this.runtime.get(name);
      return {
        name,
        transport: spec.url ? 'http' : 'stdio',
        command: spec.command || '',
        args: Array.isArray(spec.args) ? spec.args : [],
        url: spec.url || '',
        enabled: spec.enabled !== false,
        status: rt?.status || 'disconnected',
        error: rt?.error || null,
        tools: rt?.tools || [],
      };
    });
  }

  async connect(name) {
    const spec = this.servers[name];
    if (!spec) throw new Error(`未找到 MCP 服务：${name}`);
    await this.disconnect(name);

    const conn = spec.url ? new HttpMcpConnection(name, spec) : new StdioMcpConnection(name, spec);
    this.runtime.set(name, { conn, status: 'connecting', error: null, tools: [] });
    try {
      await conn.connect();
      const toolsRes = await conn.request('tools/list', {});
      const rawTools = Array.isArray(toolsRes?.tools) ? toolsRes.tools : [];
      const tools = rawTools.map((t) => ({
        name: String(t.name || ''),
        qualifiedName: `mcp__${name}__${String(t.name || '')}`,
        description: String(t.description || ''),
        inputSchema: t.inputSchema || {},
      }));
      this.runtime.set(name, { conn, status: 'connected', error: null, tools });
      logger.info('mcp', `Connected MCP server "${name}" (${tools.length} tools)`);
      return this.listServers();
    } catch (err) {
      await conn.close().catch(() => {});
      const msg = maskSecrets(err instanceof Error ? err.message : String(err));
      this.runtime.set(name, { conn: null, status: 'error', error: msg, tools: [] });
      logger.warn('mcp', `Failed to connect MCP server "${name}": ${msg}`);
      return this.listServers();
    }
  }

  async disconnect(name) {
    const rt = this.runtime.get(name);
    if (rt?.conn) {
      await rt.conn.close().catch(() => {});
    }
    this.runtime.delete(name);
    return this.listServers();
  }

  async callTool(serverName, toolName, args = {}) {
    const rt = this.runtime.get(serverName);
    if (!rt || rt.status !== 'connected' || !rt.conn) {
      throw new Error(`MCP 服务「${serverName}」尚未连接`);
    }
    const result = await rt.conn.request('tools/call', {
      name: toolName,
      arguments: args && typeof args === 'object' ? args : {},
    });
    return { ok: true, serverName, toolName, result };
  }

  getAgentTools() {
    const out = [];
    for (const [serverName, rt] of this.runtime.entries()) {
      if (rt.status !== 'connected') continue;
      for (const tool of rt.tools) {
        out.push({
          pluginId: `mcp:${serverName}`,
          name: tool.qualifiedName,
          description: `[MCP ${serverName}] ${tool.description || tool.name}`,
        });
      }
    }
    return out;
  }

  async disposeAll() {
    const names = Array.from(this.runtime.keys());
    await Promise.all(names.map((n) => this.disconnect(n)));
  }
}

module.exports = { McpManager };
