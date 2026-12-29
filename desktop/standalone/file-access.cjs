'use strict';

const path = require('node:path');

// Chromium supplies this after the user selects a folder in the native picker.
// Only the foreground workspace can request access. Never grant a whole class
// of permissions, subframes, or a request whose owner navigated meanwhile.
function workspaceAccess(getWindow, getOrigin, dialog, onGranted) {
  return async (contents, permission, done, details) => {
    let granted = false;
    try {
      const win = getWindow();
      const origin = getOrigin();
      const isWorkspace = () => {
        if (!origin || !win || win.isDestroyed() || win.webContents !== contents || contents.isDestroyed()) {
          return false;
        }
        const current = new URL(contents.getURL());
        return current.origin === origin && current.pathname === '/workspace' &&
          new URL(details.requestingUrl).origin === origin;
      };
      if (permission === 'fileSystem' && details?.isMainFrame && details.isDirectory &&
          ['readable', 'writable'].includes(details.fileAccessType) &&
          typeof details.filePath === 'string' && path.isAbsolute(details.filePath) && isWorkspace()) {
        const write = details.fileAccessType === 'writable';
        const result = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Argus AI · 本地项目',
          message: write ? '允许 AI 工作区读取并保存这个文件夹中的文件吗？' : '允许 AI 工作区读取这个文件夹吗？',
          detail: details.filePath + '\n\n只选择你信任的项目目录。' +
            (write ? '点击保存会修改原文件。' : '') + '使用模型前请核对要发送的内容。',
          buttons: ['取消', write ? '允许读取和保存' : '允许读取'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        granted = result.response === 1 && isWorkspace();
        if (granted && typeof onGranted === 'function') {
          onGranted(details.filePath);
        }
      }
    } catch {
      // Malformed requests and windows closed while waiting are denied.
    }
    done(granted);
  };
}

module.exports = { workspaceAccess };
