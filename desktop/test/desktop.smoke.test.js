'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const logger = require('../electron/logger');
const { maskSecrets } = require('../electron/maskSecrets');
const { DesktopConfig } = require('../electron/config');
const { ProfileManager } = require('../electron/profileManager');
const { PluginRuntime } = require('../electron/pluginRuntime');
const { SandboxPolicy } = require('../electron/sandboxPolicy');
const { exportDiagnosticsBundle } = require('../electron/diagnostics');
const { compareSemVer } = require('../electron/updater');
const { LocalBridge } = require('../electron/localBridge');
const { McpManager } = require('../electron/mcpManager');
const { DesktopGateway } = require('../electron/gateway');
const { BackendManager, checkHealthUrl } = require('../electron/backendManager');

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.on('data', (d) => (body += String(d)));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      })
      .on('error', reject);
  });
}

async function runTests() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-desktop-full-'));
  const userDataDir = path.join(tmpBase, 'userdata');
  const workspaceDir = path.join(tmpBase, 'workspace');
  const outsideFile = path.join(tmpBase, 'secret.txt');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(outsideFile, 'TOP_SECRET', 'utf8');
  fs.writeFileSync(path.join(workspaceDir, 'hello.py'), 'print("hello")\n', 'utf8');

  let gateway = null;
  let backendManager = null;
  let pluginRuntime = null;
  let mcpManager = null;

  try {
    // 1. Secret masking + Logger + Config
    const redacted = maskSecrets(
      'Authorization: Bearer my_secret_token_999 api_key=sk-1234567890abcdef123456 https://alice:pass123@example.com/a?token=xyz',
    );
    assert.ok(!redacted.includes('my_secret_token_999'), 'Bearer token must be masked');
    assert.ok(!redacted.includes('sk-1234567890abcdef123456'), 'sk- key must be masked');
    assert.ok(!redacted.includes('pass123'), 'URL password must be masked');
    assert.ok(!redacted.includes('token=xyz'), 'URL token param must be masked');

    logger.init(userDataDir);
    const cfg = new DesktopConfig();
    const projectRoot = path.resolve(__dirname, '../..');
    cfg.init(userDataDir, projectRoot);
    assert.strictEqual(cfg.get().mode, 'local');

    // 1b. Recent workspaces (MRU + pin + remove) & durable per-workspace cache on disk
    const wsA = path.join(tmpBase, 'projA');
    const wsB = path.join(tmpBase, 'projB');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    cfg.recordRecentWorkspace(wsA, 'ProjA');
    cfg.recordRecentWorkspace(wsB, 'ProjB');
    let recent = cfg.listRecentWorkspaces();
    assert.strictEqual(recent[0].rootPath, wsB, 'Most recently opened workspace must appear first');
    assert.strictEqual(recent[0].exists, true);
    cfg.togglePinWorkspace(wsA);
    recent = cfg.listRecentWorkspaces();
    assert.strictEqual(recent[0].rootPath, wsA, 'Pinned workspace must sort to top');
    assert.strictEqual(recent[0].pinned, true);
    cfg.saveWorkspaceState(`local:${wsA}`, {
      version: 1,
      openTabs: ['src/app.py'],
      activeTabKey: 'src/app.py',
      dirtyBuffers: { 'src/app.py': 'print(42)\n' },
      expandedDirs: ['src'],
    });
    const loadedCache = cfg.loadWorkspaceState(`local:${wsA}`);
    assert.ok(loadedCache && loadedCache.activeTabKey === 'src/app.py', 'Workspace cache must persist on disk');
    assert.strictEqual(loadedCache.dirtyBuffers['src/app.py'], 'print(42)\n');
    cfg.clearWorkspaceState(`local:${wsA}`);
    assert.strictEqual(cfg.loadWorkspaceState(`local:${wsA}`), null);
    const savedCp = cfg.saveCheckpoints(`local:${wsA}`, [
      { id: 'cp-1', label: 'Agent write hello.py', source: 'agent', createdAt: new Date().toISOString(), files: [{ relPath: 'hello.py', previousContent: 'print(1)\n', existed: true }] },
    ]);
    assert.strictEqual(savedCp.ok, true);
    assert.strictEqual(savedCp.count, 1);
    const loadedCp = cfg.loadCheckpoints(`local:${wsA}`);
    assert.strictEqual(loadedCp.length, 1);
    assert.strictEqual(loadedCp[0].id, 'cp-1');
    cfg.removeRecentWorkspace(wsA);
    assert.ok(!cfg.listRecentWorkspaces().some((w) => w.rootPath === wsA));
    console.log('[PASS] 1. secret masking, logger, config, recent workspaces, durable cache & disk checkpoints');

    // 2. Multi-Profile creation, switch & lastKnownGood rollback
    const profiles = new ProfileManager();
    profiles.init(userDataDir);
    assert.strictEqual(profiles.getActiveName(), 'desktop');
    profiles.create('work', { description: 'Work env', cloneFrom: 'desktop' });
    const sel = profiles.select('work');
    assert.strictEqual(sel.changed, true);
    assert.strictEqual(profiles.getActiveName(), 'work');
    const rb = profiles.rollbackToLastKnownGood('simulated boot failure');
    assert.strictEqual(rb.rolledBack, true);
    assert.strictEqual(profiles.getActiveName(), 'desktop');
    profiles.delete('work');
    console.log('[PASS] 2. multi-profile lifecycle & lastKnownGood auto-rollback');

    // 3. Sandbox presets + dangerous command guard + LocalBridge boundaries
    const sandbox = new SandboxPolicy({ config: cfg });
    const bridge = new LocalBridge({ sandboxPolicy: sandbox });
    await assert.rejects(() => bridge.readFile(workspaceDir, '', 'hello.py'), /尚未在桌面端授权/);
    const realWs = bridge.authorizeRoot(workspaceDir);

    // Read-only mode must block file writes and mutating shell commands
    sandbox.setPolicy({ presetId: 'read-only' });
    await assert.rejects(() => bridge.writeFile(realWs, '', 'blocked.txt', 'x'), /只读模式/);
    const blockedCmd = await bridge.execCommand('npm install foo', realWs);
    assert.strictEqual(blockedCmd.ok, false);
    assert.ok(blockedCmd.stderr.includes('只读沙箱'));

    // Workspace-write mode allows writes & safe commands, blocks unapproved critical commands
    sandbox.setPolicy({ presetId: 'workspace-write', requireCommandApproval: true });
    await bridge.writeFile(realWs, 'sub', 'notes.md', '# Argus\nhello search_target_token\n');
    assert.strictEqual(await bridge.readFile(realWs, 'sub', 'notes.md'), '# Argus\nhello search_target_token\n');
    await assert.rejects(() => bridge.readFile(realWs, '..', 'secret.txt'), /路径穿越|边界/);

    // IDE FS operations: createFolder, listDir, renameEntry, searchContent (skips binary), deleteEntry
    await bridge.createFolder(realWs, 'sub/nested');
    const subEntries = await bridge.listDir(realWs, 'sub');
    assert.ok(subEntries.items.some((e) => e.name === 'nested' && e.kind === 'directory'), 'listDir must include created folder');
    assert.ok(subEntries.items.some((e) => e.name === 'notes.md' && e.kind === 'file'), 'listDir must include written file');
    await bridge.renameEntry(realWs, 'sub/nested', 'sub/nested_renamed');
    assert.ok(fs.existsSync(path.join(realWs, 'sub', 'nested_renamed')), 'renameEntry must move directory');
    // Text-extension binary file with NUL bytes must be skipped by searchContent
    fs.writeFileSync(path.join(realWs, 'bin.txt'), Buffer.from([0x00, 0x01, 0x02, ...Buffer.from('search_target_token')]));
    const searchRes = await bridge.searchContent(realWs, 'search_target_token', { caseSensitive: true });
    assert.strictEqual(searchRes.matches.length, 1, 'searchContent must find match in text file and skip NUL binary file');
    assert.strictEqual(searchRes.matches[0].line, 2, 'searchContent must report exact 1-based line number');
    assert.strictEqual(searchRes.matches[0].path, 'sub');
    assert.strictEqual(searchRes.matches[0].filename, 'notes.md');

    // Cross-file symbol Go-to-Definition & Find-References
    await bridge.writeFile(realWs, 'src', 'defs.py', 'def compute_score(x):\n    return x * 2\n');
    await bridge.writeFile(realWs, 'src', 'caller.py', 'from defs import compute_score\nprint(compute_score(21))\n');
    const symDef = await bridge.findSymbol(realWs, 'compute_score', 'definition');
    assert.strictEqual(symDef.matches.length, 1, 'findSymbol(definition) must find exact single definition');
    assert.strictEqual(symDef.matches[0].filename, 'defs.py');
    assert.strictEqual(symDef.matches[0].line, 1);
    assert.strictEqual(symDef.matches[0].isDefinition, true);
    const symRefs = await bridge.findSymbol(realWs, 'compute_score', 'references');
    assert.ok(symRefs.matches.length >= 3, 'findSymbol(references) must find definition + cross-file call sites');
    await bridge.deleteEntry(realWs, 'sub/nested_renamed');
    assert.ok(!fs.existsSync(path.join(realWs, 'sub', 'nested_renamed')), 'deleteEntry must remove directory');
    await assert.rejects(() => bridge.deleteEntry(realWs, ''), /根目录/, 'deleteEntry must reject deleting workspace root');

    const critRes = await bridge.execCommand('rm -rf /tmp/something', realWs);
    assert.strictEqual(critRes.ok, false);
    assert.ok(critRes.stderr.includes('高危命令'));

    const okExec = await bridge.execCommand('echo argus_ok', realWs);
    assert.strictEqual(okExec.ok, true);
    assert.ok(okExec.stdout.includes('argus_ok'));

    // 3b. Global replaceInWorkspace (across hello.py + sub/notes.md) + interactive stdin writeStreamInput + readonly Git write guard
    const repRes = await bridge.replaceInWorkspace(realWs, 'hello', 'argus_replaced', { caseSensitive: true });
    assert.strictEqual(repRes.filesChanged, 2);
    assert.strictEqual(repRes.replacements, 2);
    assert.ok(fs.readFileSync(path.join(realWs, 'hello.py'), 'utf8').includes('argus_replaced'));
    assert.ok(fs.readFileSync(path.join(realWs, 'sub', 'notes.md'), 'utf8').includes('argus_replaced'));

    const streamOut = await new Promise((resolve, reject) => {
      let buf = '';
      const sid = 'test-stdin-stream';
      const timer = setTimeout(() => reject(new Error('stdin stream test timed out')), 10000);
      bridge
        .startStreamCommand(
          sid,
          `"${process.execPath}" -e "process.stdin.setEncoding('utf8'); process.stdin.on('data', d => { process.stdout.write('GOT:' + d.trim()); process.exit(0); });"`,
          realWs,
          (ev) => {
            if (ev.stream === 'stdout') buf += ev.data || '';
            if (ev.stream === 'exit') {
              clearTimeout(timer);
              resolve({ buf, code: ev.code });
            }
          },
        )
        .then(() => {
          setTimeout(() => {
            const wr = bridge.writeStreamInput(sid, 'ping_stdin\n');
            assert.strictEqual(wr.ok, true);
          }, 150);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
    assert.strictEqual(streamOut.code, 0);
    assert.ok(streamOut.buf.includes('GOT:ping_stdin'), `Expected stdin echo, got: ${streamOut.buf}`);

    sandbox.setPolicy({ presetId: 'read-only' });
    assert.throws(() => sandbox.assertCanGitWrite('stage_file'), /只读/);
    assert.throws(() => sandbox.assertCanGitWrite('discard_file'), /只读/);
    assert.throws(() => sandbox.assertCanGitWrite('pull'), /只读/);
    sandbox.setPolicy({ presetId: 'workspace-write', requireCommandApproval: true });
    console.log('[PASS] 3. sandbox presets, dangerous command blocking, localBridge replace/stdin & git guards');

    // 3c. Standard MCP Client (stdio JSON-RPC 2.0 initialize -> tools/list -> tools/call -> disconnect)
    const mockMcpScript = path.join(tmpBase, 'mock-mcp-server.js');
    fs.writeFileSync(
      mockMcpScript,
      `
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-calc', version: '1.0.0' } } }) + '\\n');
        } else if (msg.method === 'tools/list') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_sum', description: 'Add two numbers', inputSchema: { type: 'object' } }] } }) + '\\n');
        } else if (msg.method === 'tools/call') {
          const a = Number(msg.params?.arguments?.a || 0);
          const b = Number(msg.params?.arguments?.b || 0);
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(a + b) }] } }) + '\\n');
        }
      });
      `,
      'utf8',
    );
    mcpManager = new McpManager();
    mcpManager.init(userDataDir);
    mcpManager.saveServer('mock_calc', {
      transport: 'stdio',
      command: process.execPath,
      args: [mockMcpScript],
      enabled: true,
    });
    assert.ok(fs.existsSync(mcpManager.getConfigPath()), 'mcp.json must be created');
    const mcpConnectedList = await mcpManager.connect('mock_calc');
    const calcSrv = mcpConnectedList.find((s) => s.name === 'mock_calc');
    assert.ok(calcSrv && calcSrv.status === 'connected', `MCP connect failed: ${calcSrv?.error}`);
    assert.strictEqual(calcSrv.tools.length, 1);
    assert.strictEqual(calcSrv.tools[0].qualifiedName, 'mcp__mock_calc__echo_sum');
    assert.ok(mcpManager.getAgentTools().some((t) => t.name === 'mcp__mock_calc__echo_sum'));
    const mcpCallRes = await mcpManager.callTool('mock_calc', 'echo_sum', { a: 7, b: 35 });
    assert.strictEqual(mcpCallRes.ok, true);
    assert.strictEqual(mcpCallRes.result.content[0].text, '42');
    await mcpManager.disconnect('mock_calc');
    assert.strictEqual(mcpManager.listServers().find((s) => s.name === 'mock_calc').status, 'disconnected');
    console.log('[PASS] 3c. standard MCP stdio JSON-RPC 2.0 client (connect -> tools/list -> tools/call -> disconnect)');

    // 4. PluginRuntime: builtin Skill Evolution (Bayesian + refine/publish/rollback) + two-phase toggle + external Argus & DSH plugins
    pluginRuntime = new PluginRuntime();
    await pluginRuntime.init({
      profileName: profiles.getActiveName(),
      profileDir: profiles.getProfileDir(),
      profileDataDir: profiles.getProfileDataDir(),
    });
    const list0 = pluginRuntime.listPlugins();
    assert.ok(list0.some((p) => p.id === 'argus-core-desktop' && p.immutable === true));
    assert.ok(list0.some((p) => p.id === 'argus-skill-evolution' && p.status === 'active'));

    // Immutable core plugin cannot be disabled
    assert.throws(() => pluginRuntime.previewToggle('argus-core-desktop', 'disable'), /不可变/);

    // Exercise Skill Evolution tools end-to-end (upsert -> feedback -> refine -> publish -> publish v2 -> rollback)
    const testSkillDir = path.join(tmpBase, 'published-skills');
    await pluginRuntime.updateSettings('argus-skill-evolution', { skillDirectory: testSkillDir });
    const up = await pluginRuntime.invokeTool('skill_center_upsert', {
      name: 'PR Gate Review',
      purpose: 'Verify diff risk',
      triggers: ['review', 'diff'],
    });
    assert.strictEqual(up.ok, true);
    const fb = await pluginRuntime.invokeTool('skill_center_feedback', {
      skillId: up.result.id,
      kind: 'success',
      lesson: 'Caught SQL concat',
    });
    assert.ok(fb.result.skill.score > 60);

    const ref1 = await pluginRuntime.invokeTool('skill_center_refine', { skillId: up.result.id, notes: 'v1' });
    const pub1 = await pluginRuntime.invokeTool('skill_center_publish', { refinementId: ref1.result.id });
    assert.ok(fs.existsSync(pub1.result.targetFile), 'SKILL.md should be published');

    const ref2 = await pluginRuntime.invokeTool('skill_center_refine', { skillId: up.result.id, notes: 'v2' });
    const pub2 = await pluginRuntime.invokeTool('skill_center_publish', { refinementId: ref2.result.id });
    assert.ok(pub2.result.backupFile && fs.existsSync(pub2.result.backupFile), 'rollback backup should exist');

    const rolled = await pluginRuntime.invokeTool('skill_center_rollback', { skillId: up.result.id });
    assert.strictEqual(rolled.result.ok, true);
    assert.ok(fs.readFileSync(pub1.result.targetFile, 'utf8').includes('v1'));

    // Two-phase preview -> execute disable & re-enable
    const prevDis = pluginRuntime.previewToggle('argus-skill-evolution', 'disable');
    await pluginRuntime.executeToggle(prevDis.previewId);
    assert.strictEqual(
      pluginRuntime.listPlugins().find((p) => p.id === 'argus-skill-evolution').status,
      'disabled',
    );
    const prevEn = pluginRuntime.previewToggle('argus-skill-evolution', 'enable');
    await pluginRuntime.executeToggle(prevEn.previewId);
    assert.strictEqual(
      pluginRuntime.listPlugins().find((p) => p.id === 'argus-skill-evolution').status,
      'active',
    );

    // Install external Argus native plugin via link + hot route & uninstall
    const extDir = path.join(tmpBase, 'demo-ext-plugin');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(
      path.join(extDir, 'argus-plugin.json'),
      JSON.stringify({
        id: 'demo-hello',
        name: 'Demo Hello Plugin',
        version: '1.0.0',
        main: 'index.js',
        sidebar: { label: 'Hello Demo', title: 'Hello Demo', panelPath: '/plugins/demo-hello' },
      }),
    );
    fs.writeFileSync(
      path.join(extDir, 'index.js'),
      `module.exports = {
        apply(ctx) {
          ctx.tools.register({ name: 'demo_ping', description: 'ping', handler: () => ({ pong: true }) });
          ctx.webServer.register({ kind: 'exact', path: '/plugins/demo-hello', handler: (_req, res) => { res.writeHead(200); res.end('DEMO_PLUGIN_OK'); } });
        }
      };`,
    );
    await pluginRuntime.installFromDirectory(extDir, { link: true });
    const pong = await pluginRuntime.invokeTool('demo_ping');
    assert.strictEqual(pong.result.pong, true);

    // Compatibility check: link real DSH plugin if present on disk
    const realDshPlugin = 'D:\\software\\ds harnesss\\DSH Desktop\\dsh-skill-evolution';
    if (fs.existsSync(realDshPlugin)) {
      const dshInstall = await pluginRuntime.installFromDirectory(realDshPlugin, { link: true });
      const mountedDsh = dshInstall.plugins.find((p) => p.id === dshInstall.pluginId);
      assert.ok(mountedDsh && mountedDsh.protocol === 'dsh-cordis-compat', 'DSH plugin must mount via compat shim');
      assert.strictEqual(
        mountedDsh.status,
        'active',
        `Real DSH plugin should mount active without errors, got: ${mountedDsh.status} (${mountedDsh.error})`,
      );
      assert.ok(mountedDsh.toolNames.length >= 5, 'Real DSH plugin should register its tools');
      await pluginRuntime.uninstall(dshInstall.pluginId);
    }

    // 5. Diagnostics ZIP export & Updater SemVer
    const diag = exportDiagnosticsBundle({
      userDataDir,
      logDir: logger.getLogDir(),
      appVersion: '0.43.0',
      configSummary: cfg.getPublicConfig(),
      profileSummary: profiles.getSummary(),
      pluginInventory: pluginRuntime.listPlugins(),
      sandboxPolicy: sandbox.getState(),
    });
    assert.strictEqual(diag.ok, true);
    assert.ok(fs.existsSync(diag.archivePath) && diag.sizeBytes > 100);
    assert.strictEqual(compareSemVer('0.44.0', '0.43.0'), 1);
    assert.strictEqual(compareSemVer('0.43.0', '0.43.0'), 0);
    console.log('[PASS] 4. pluginRuntime (builtin + Bayesian/rollback + 2-phase toggle + external/DSH compat) & diagnostics zip');

    // 6. BackendManager + Gateway (dynamic plugin routes + FastAPI proxy + SPA fallback + clean shutdown)
    backendManager = new BackendManager({
      config: cfg,
      resourcesPath: '',
      getDataDir: () => profiles.getProfileDataDir(),
    });
    const ancestors = backendManager._collectAncestorDirs(path.join(projectRoot, 'desktop', 'dist'), 4);
    assert.ok(ancestors.includes(projectRoot));
    const started = await backendManager.start(() => {});
    assert.strictEqual(started.ok, true, `Sidecar failed to start: ${started.error}`);
    const sidecarPid = backendManager.child?.pid;
    assert.ok(sidecarPid > 0);
    assert.strictEqual((await checkHealthUrl(started.backendUrl)).ok, true);

    const frontendDist = path.join(projectRoot, 'frontend', 'dist');
    gateway = new DesktopGateway({
      staticDir: frontendDist,
      getBackendUrl: () => backendManager.backendUrl,
      matchPluginRoute: (urlPath) => pluginRuntime.matchRoute(urlPath),
    });
    const origin = await gateway.start();

    const skillPanelRes = await httpGet(`${origin}/skill-evolution`);
    assert.strictEqual(skillPanelRes.status, 200);
    assert.ok(skillPanelRes.body.includes('自进化 Skill 中心'));

    const demoRouteRes = await httpGet(`${origin}/plugins/demo-hello`);
    assert.strictEqual(demoRouteRes.status, 200);
    assert.strictEqual(demoRouteRes.body, 'DEMO_PLUGIN_OK');

    const gwApiHealth = await httpGet(`${origin}/api/health`);
    assert.strictEqual(gwApiHealth.status, 200);
    assert.ok(gwApiHealth.body.includes('connected'));

    await pluginRuntime.uninstall('demo-hello');
    assert.ok(fs.existsSync(extDir), 'link uninstall must NEVER delete user source directory');
    console.log('[PASS] 5. gateway dynamic plugin routes + FastAPI proxy + safe link uninstall');

    // 7. Clean shutdown
    await pluginRuntime.disposeAll();
    pluginRuntime = null;
    await gateway.close();
    gateway = null;
    await backendManager.stop();
    backendManager = null;

    await new Promise((r) => setTimeout(r, 500));
    let stillAlive = false;
    try {
      process.kill(sidecarPid, 0);
      stillAlive = true;
    } catch {
      stillAlive = false;
    }
    assert.strictEqual(stillAlive, false, `Sidecar pid ${sidecarPid} must be terminated`);
    console.log(`[PASS] 6. clean shutdown verified (pid=${sidecarPid} terminated)`);
  } finally {
    if (mcpManager) await mcpManager.disposeAll().catch(() => {});
    if (pluginRuntime) await pluginRuntime.disposeAll().catch(() => {});
    if (gateway) await gateway.close().catch(() => {});
    if (backendManager) await backendManager.stop().catch(() => {});
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests()
  .then(() => {
    console.log('\nALL DESKTOP + DSH PARITY TESTS PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\nDESKTOP TEST FAILED:', err);
    process.exit(1);
  });
