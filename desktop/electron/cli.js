#!/usr/bin/env node
'use strict';

/**
 * Argus Desktop CLI (DSH Desktop CLI parity)
 * Usage:
 *   node electron/cli.js profiles list
 *   node electron/cli.js profiles create <name> [--clone <from>]
 *   node electron/cli.js profiles select <name>
 *   node electron/cli.js plugins list
 *   node electron/cli.js plugins install <dir-or-zip> [--copy]
 *   node electron/cli.js plugins enable <id>
 *   node electron/cli.js plugins disable <id>
 *   node electron/cli.js plugins uninstall <id>
 *   node electron/cli.js diagnostics export
 *   node electron/cli.js sandbox get|set <read-only|workspace-write|full-access>
 */

const os = require('os');
const path = require('path');
const logger = require('./logger');
const { DesktopConfig } = require('./config');
const { ProfileManager } = require('./profileManager');
const { PluginRuntime } = require('./pluginRuntime');
const { SandboxPolicy } = require('./sandboxPolicy');
const { exportDiagnosticsBundle } = require('./diagnostics');

function resolveDefaultUserData() {
  if (process.env.ARGUS_USER_DATA_DIR) return path.resolve(process.env.ARGUS_USER_DATA_DIR);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'argus-ai-desktop');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'argus-ai-desktop');
  }
  return path.join(os.homedir(), '.config', 'argus-ai-desktop');
}

async function main() {
  const args = process.argv.slice(2);
  const [group, cmd, ...rest] = args;

  const userDataDir = resolveDefaultUserData();
  logger.init(userDataDir);

  const config = new DesktopConfig();
  config.init(userDataDir, path.resolve(__dirname, '../..'));

  const profiles = new ProfileManager();
  profiles.init(userDataDir);

  const plugins = new PluginRuntime();
  await plugins.init({
    profileName: profiles.getActiveName(),
    profileDir: profiles.getProfileDir(),
    profileDataDir: profiles.getProfileDataDir(),
    safeMode: args.includes('--safe-mode'),
  });

  const sandbox = new SandboxPolicy({ config });

  try {
    if (group === 'profiles') {
      if (cmd === 'list') {
        console.log(JSON.stringify(profiles.getSummary(), null, 2));
        return;
      }
      if (cmd === 'create' && rest[0]) {
        const cloneIdx = rest.indexOf('--clone');
        const cloneFrom = cloneIdx >= 0 ? rest[cloneIdx + 1] : '';
        console.log(JSON.stringify(profiles.create(rest[0], { cloneFrom }), null, 2));
        return;
      }
      if (cmd === 'select' && rest[0]) {
        console.log(JSON.stringify(profiles.select(rest[0]), null, 2));
        return;
      }
      if (cmd === 'delete' && rest[0]) {
        console.log(JSON.stringify(profiles.delete(rest[0]), null, 2));
        return;
      }
    }

    if (group === 'plugins') {
      if (cmd === 'list') {
        console.log(JSON.stringify(plugins.listPlugins(), null, 2));
        return;
      }
      if (cmd === 'install' && rest[0]) {
        const target = path.resolve(rest[0]);
        const res = target.toLowerCase().endsWith('.zip')
          ? await plugins.installFromZip(target)
          : await plugins.installFromDirectory(target, { link: !rest.includes('--copy') });
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if ((cmd === 'enable' || cmd === 'disable') && rest[0]) {
        const preview = plugins.previewToggle(rest[0], cmd);
        const res = await plugins.executeToggle(preview.previewId);
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (cmd === 'uninstall' && rest[0]) {
        console.log(JSON.stringify(await plugins.uninstall(rest[0]), null, 2));
        return;
      }
    }

    if (group === 'diagnostics' && cmd === 'export') {
      const res = exportDiagnosticsBundle({
        userDataDir,
        logDir: logger.getLogDir(),
        appVersion: 'cli',
        configSummary: config.getPublicConfig(),
        profileSummary: profiles.getSummary(),
        pluginInventory: plugins.listPlugins(),
        sandboxPolicy: sandbox.getState(),
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (group === 'sandbox') {
      if (cmd === 'get') {
        console.log(JSON.stringify(sandbox.getState(), null, 2));
        return;
      }
      if (cmd === 'set' && rest[0]) {
        console.log(JSON.stringify(sandbox.setPolicy({ presetId: rest[0] }), null, 2));
        return;
      }
    }

    console.log(
      [
        'Argus Desktop CLI',
        '  profiles list | create <name> [--clone <from>] | select <name> | delete <name>',
        '  plugins  list | install <dir-or-zip> [--copy] | enable <id> | disable <id> | uninstall <id>',
        '  diagnostics export',
        '  sandbox  get | set <read-only|workspace-write|full-access>',
      ].join('\n'),
    );
  } finally {
    await plugins.disposeAll();
  }
}

main().catch((err) => {
  console.error('[argus-desktop-cli] Error:', err.message || err);
  process.exit(1);
});
