'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { workspaceAccess } = require('./file-access.cjs');
const origin = 'http://127.0.0.1:12345';

function fixture() {
  let url = origin + '/workspace';
  const tab = { getURL: () => url, isDestroyed: () => false };
  const window = { webContents: tab, isDestroyed: () => false };
  const prompts = [];
  const grantedPaths = [];
  const request = workspaceAccess(
    () => window,
    () => origin,
    {
      showMessageBox: async (_, opts) => {
        prompts.push(opts);
        if (window.navigate) url = origin + '/login';
        return { response: window.choice };
      },
    },
    (p) => grantedPaths.push(p),
  );
  const ask = (overrides = {}, kind = 'fileSystem', contents = tab) =>
    new Promise(resolve => request(contents, kind, resolve, {
      isMainFrame: true, isDirectory: true, requestingUrl: url, filePath: __dirname,
      fileAccessType: 'writable', ...overrides,
    }));
  return { prompts, grantedPaths, ask, window };
}

test('only a confirmed main-window folder request succeeds', async () => {
  const { window, prompts, grantedPaths, ask } = fixture();
  window.choice = 0;
  assert.equal(await ask(), false);
  assert.equal(prompts[0].defaultId, 0);
  assert.ok(prompts[0].detail.includes(__dirname));
  assert.deepEqual(grantedPaths, []);
  window.choice = 1;
  assert.equal(await ask(), true);
  assert.equal(await ask({ fileAccessType: 'readable' }), true);
  assert.deepEqual(grantedPaths, [__dirname, __dirname]);
  window.navigate = true;
  assert.equal(await ask(), false);
  assert.equal(await ask(), false);
  assert.equal(prompts.length, 4);
  assert.equal(grantedPaths.length, 2);
});

test('no prompts for unrelated permissions, origins, files or subframes', async () => {
  const { window, prompts, ask } = fixture();
  window.choice = 1;
  for (const item of [{ requestingUrl: 'https://example.org/' }, { isMainFrame: false },
    { isDirectory: false }, { fileAccessType: 'other' }, { filePath: '..' }]) {
    assert.equal(await ask(item), false);
  }
  assert.equal(await ask({}, 'media'), false);
  assert.equal(await ask({}, 'fileSystem', {}), false);
  assert.equal(prompts.length, 0);
});
