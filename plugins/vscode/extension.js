'use strict';
const vscode = require('vscode');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

function origin(input) {
  const url = new URL(input.trim());
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请使用 HTTPS 站点根地址或本机 http://localhost:8080');
  }
  return url.origin;
}

async function diff(dir) {
  const { stdout } = await promisify(execFile)('git',
    ['-c', 'core.quotePath=false', 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'],
    { cwd: dir, timeout: 15000, maxBuffer: 512000, windowsHide: true });
  if (!stdout.trim()) throw new Error('暂无暂存变更，请先在 Git 中暂存文件。');
  if (stdout.length > 60000) throw new Error('变更超过 60000 字符，请拆分后再试。');
  return stdout;
}

async function invoke(id) {
  const config = vscode.workspace.getConfiguration('argus');
  if (id === 'configure') {
    const value = await vscode.window.showInputBox({ prompt: 'Argus AI 站点根地址', value: config.get('baseUrl') });
    if (value) await config.update('baseUrl', origin(value), vscode.ConfigurationTarget.Global);
    return;
  }
  const base = origin(config.get('baseUrl'));
  let path = id === 'team' ? '/projects' : '/handoffs';
  if (id === 'review') {
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) throw new Error('请打开本地 Git 工作区。');
    const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
    if (!folder) return;
    if (folder.uri.scheme !== 'file') throw new Error('请选择本地 Git 工作区。');
    const text = await diff(folder.uri.fsPath);
    const ok = await vscode.window.showWarningMessage(
      '将覆盖系统剪贴板，复制 ' + text.length + ' 字符到本机。请在审查表单粘贴并核对后提交。', {modal: true}, '复制并打开');
    if (!ok) return;
    await vscode.env.clipboard.writeText(text);
    path = '/reports?new=1';
  }
  await vscode.env.openExternal(vscode.Uri.parse(base + path));
}

function activate(context) {
  for (const id of ['configure', 'team', 'handoff', 'review']) {
    context.subscriptions.push(vscode.commands.registerCommand('argus.' + id,
      () => invoke(id).catch(e => vscode.window.showErrorMessage('Argus AI · ' + e.message))));
  }
}
module.exports = { activate, origin, diff };
