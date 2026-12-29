'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const tls = require('tls');
const logger = require('./logger');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

function isApiRoute(urlPath) {
  return (
    urlPath === '/health' ||
    urlPath.startsWith('/health?') ||
    urlPath === '/api' ||
    urlPath.startsWith('/api/') ||
    urlPath.startsWith('/api?')
  );
}

class DesktopGateway {
  constructor({ staticDir, getBackendUrl, matchPluginRoute, preferredPort = 0 }) {
    this.staticDir = staticDir;
    this.getBackendUrl = getBackendUrl;
    this.matchPluginRoute = typeof matchPluginRoute === 'function' ? matchPluginRoute : null;
    this.preferredPort = Number(preferredPort) || 0;
    this.server = null;
    this.port = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      const bindPort = (portToTry, allowFallback) => {
        this.server = http.createServer((req, res) => {
          this._handleHttp(req, res);
        });

        this.server.on('upgrade', (req, socket, head) => {
          this._handleUpgrade(req, socket, head);
        });

        const onListenError = (err) => {
          if (allowFallback && portToTry > 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
            logger.warn('gateway', `Preferred port ${portToTry} busy (${err.code}), falling back to ephemeral port`);
            bindPort(0, false);
            return;
          }
          reject(err);
        };
        this.server.once('error', onListenError);

        this.server.listen(portToTry, '127.0.0.1', () => {
          this.server.removeListener('error', onListenError);
          this.server.on('error', (err) => {
            logger.error('gateway', 'Gateway server error', err);
          });
          const addr = this.server.address();
          this.port = typeof addr === 'object' && addr ? addr.port : 0;
          logger.info('gateway', `Local desktop gateway listening on http://127.0.0.1:${this.port}`);
          resolve(`http://127.0.0.1:${this.port}`);
        });
      };

      bindPort(this.preferredPort, this.preferredPort > 0);
    });
  }

  getOrigin() {
    return this.port ? `http://127.0.0.1:${this.port}` : '';
  }

  _handleHttp(req, res) {
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];

    // 1. Dynamic Desktop Plugin routes (e.g. /skill-evolution, /api/skill-evolution/*, /plugins/*)
    if (this.matchPluginRoute) {
      const matched = this.matchPluginRoute(pathname);
      if (matched) {
        Promise.resolve(matched.handler(req, res)).catch((err) => {
          logger.error('gateway', `Plugin route error (${matched.pluginId} ${pathname})`, err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: `插件路由执行失败：${err instanceof Error ? err.message : String(err)}` }));
          } else if (!res.writableEnded) {
            res.end();
          }
        });
        return;
      }
    }

    if (isApiRoute(rawUrl)) {
      this._proxyHttp(req, res);
      return;
    }

    if (!this.staticDir || !fs.existsSync(this.staticDir)) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ detail: '前端构建产物 frontend/dist 不存在，请先构建前端。' }));
      return;
    }

    // Serve static files from frontend/dist with SPA history fallback
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const safeRelative = decoded.replace(/^\/+/, '');
    const resolvedRoot = path.resolve(this.staticDir);
    let filePath = path.resolve(resolvedRoot, safeRelative || 'index.html');

    // Prevent directory traversal
    if (!filePath.startsWith(resolvedRoot)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const serveFile = (target) => {
      const ext = path.extname(target).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const isHtml = ext === '.html';
      const headers = {
        'Content-Type': mime,
        'Cache-Control': isHtml ? 'no-cache, no-store, must-revalidate' : 'public, max-age=31536000, immutable',
      };
      const stream = fs.createReadStream(target);
      stream.on('open', () => {
        res.writeHead(200, headers);
      });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500);
          res.end('Internal Error');
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    };

    fs.stat(filePath, (err, stat) => {
      if (!err && stat.isFile()) {
        serveFile(filePath);
        return;
      }
      // Missing favicon -> 204 (avoid noisy 404 in browser console); other missing static asset -> 404; SPA route -> index.html
      if (safeRelative.toLowerCase() === 'favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (path.extname(safeRelative)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const indexHtml = path.join(resolvedRoot, 'index.html');
      if (fs.existsSync(indexHtml)) {
        serveFile(indexHtml);
      } else {
        res.writeHead(404);
        res.end('index.html not found');
      }
    });
  }

  _proxyHttp(req, res) {
    const backendUrl = this.getBackendUrl();
    if (!backendUrl) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ detail: '后端服务尚未就绪，请稍候或检查桌面连接状态。' }));
      return;
    }

    let target;
    try {
      const base = backendUrl.endsWith('/') ? backendUrl.slice(0, -1) : backendUrl;
      target = new URL(`${base}${req.url || '/'}`);
    } catch {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ detail: '后端目标地址配置无效' }));
      return;
    }

    const client = target.protocol === 'https:' ? https : http;
    const headers = { ...req.headers, host: target.host };
    delete headers.connection;

    const proxyReq = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (proxyRes) => {
        const resHeaders = { ...proxyRes.headers };
        // Ensure SSE streams flush immediately without buffering
        const contentType = String(resHeaders['content-type'] || '');
        if (contentType.includes('text/event-stream')) {
          resHeaders['cache-control'] = 'no-cache';
          resHeaders['x-accel-buffering'] = 'no';
        }
        if (!res.headersSent) {
          res.writeHead(proxyRes.statusCode || 502, resHeaders);
        }
        proxyRes.on('error', (err) => {
          logger.warn('gateway', `Upstream response stream error: ${err.message}`);
          if (!res.writableEnded) res.end();
        });
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (err) => {
      logger.warn('gateway', `Proxy error for ${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ detail: `无法连接到后端服务：${err.message}` }));
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    req.on('aborted', () => {
      proxyReq.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  _handleUpgrade(req, clientSocket, head) {
    const backendUrl = this.getBackendUrl();
    if (!backendUrl) {
      clientSocket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      clientSocket.destroy();
      return;
    }

    let target;
    try {
      const base = backendUrl.endsWith('/') ? backendUrl.slice(0, -1) : backendUrl;
      target = new URL(`${base}${req.url || '/'}`);
    } catch {
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      clientSocket.destroy();
      return;
    }

    const isTls = target.protocol === 'https:';
    const port = Number(target.port) || (isTls ? 443 : 80);
    const upstream = isTls
      ? tls.connect({ host: target.hostname, port, servername: target.hostname })
      : net.connect({ host: target.hostname, port });

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };

    // Disable Nagle algorithm + enable TCP keepalive for zero-lag interactive SSH WebSockets
    try {
      clientSocket.setNoDelay(true);
      clientSocket.setKeepAlive(true, 15000);
      upstream.setNoDelay(true);
      upstream.setKeepAlive(true, 15000);
    } catch {
      // ignore if socket does not support these options
    }

    upstream.on('error', (err) => {
      logger.warn('gateway', `WebSocket upstream error: ${err.message}`);
      cleanup();
    });
    clientSocket.on('error', cleanup);

    upstream.on('connect', () => {
      const reqLines = [`${req.method} ${target.pathname}${target.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const val = req.rawHeaders[i + 1];
        if (key.toLowerCase() === 'host') {
          reqLines.push(`Host: ${target.host}`);
        } else {
          reqLines.push(`${key}: ${val}`);
        }
      }
      reqLines.push('', '');
      upstream.write(reqLines.join('\r\n'));
      if (head && head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
  }

  close() {
    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close(() => {
        this.server = null;
        this.port = 0;
        resolve();
      });
    });
  }
}

module.exports = { DesktopGateway };
