const clean = [
  '**/*',
  '!**/__pycache__/**',
  '!**/*.py[co]',
  '!**/.env*',
  '!**/*.sqlite*',
  '!**/*.db',
  '!**/.git/**',
];
const path = require('node:path');
const { execFileSync } = require('node:child_process');
module.exports = {
  afterPack({ appOutDir }) {
    const resources = path.resolve(appOutDir, 'resources');
    execFileSync(path.join(resources, 'python', 'python.exe'), [
      '-B', '-c', 'import _socket, sqlite3, fastapi, tree_sitter, bcrypt, app.main',
    ], { cwd: resources, windowsHide: true, timeout: 45000, stdio: 'inherit',
         env: { SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP,
                DATABASE_URL:'sqlite+aiosqlite:///:memory:' } });
  },
  appId: 'ai.argus.standalone',
  productName: 'Argus AI',
  extraMetadata: {
    author: 'HarleenDance',
    main: 'standalone/main.cjs',
    name: 'argus-ai-standalone',
    description: 'Argus AI · 本地质量工作台',
  },
  directories: { output: 'dist/installed' },
  files: ['standalone/main.cjs', 'standalone/preload.cjs', 'standalone/speech.cjs', 'standalone/file-access.cjs', 'standalone/start.html', 'standalone/argus.ico', 'package.json'],
  extraResources: [
    { from: '../frontend/dist', to: 'ui', filter: ['**/*', '!**/*.map', '!**/.env*'] },
    { from: '../backend/app', to: 'backend/app', filter: clean },
    { from: 'standalone/serve.py', to: 'serve.py' },
    {
      from: 'standalone/runtime',
      to: 'python',
      filter: [...clean, '!Lib/site-packages/bin/**', '!Lib/site-packages/Scripts/**'],
    },
  ],
  win: { icon: 'standalone/argus.ico', target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Argus AI',
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
    artifactName: 'Argus-AI-Setup-${version}-x64.exe',
  },
};
