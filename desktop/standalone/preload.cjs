'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('argusStandalone', {
  isStandalone: true,
  platform: process.platform,
  auth: {
    getCachedSession: () => ipcRenderer.invoke('standalone:auth:get'),
    saveCachedSession: (payload) => ipcRenderer.invoke('standalone:auth:save', payload),
    clearCachedSession: () => ipcRenderer.invoke('standalone:auth:clear'),
  },
  getApprovedPath: (projectName) => ipcRenderer.invoke('standalone:getApprovedPath', projectName),
  pickDirectory: () => ipcRenderer.invoke('standalone:pickDirectory'),
  terminal: {
    exec: (command, cwd) => ipcRenderer.invoke('standalone:terminal:exec', command, cwd),
    startStream: (sessionId, command, cwd) =>
      ipcRenderer.invoke('standalone:terminal:startStream', sessionId, command, cwd),
    writeStream: (sessionId, data) => ipcRenderer.invoke('standalone:terminal:writeStream', sessionId, data),
    killStream: (sessionId) => ipcRenderer.invoke('standalone:terminal:killStream', sessionId),
    onStreamEvent: (callback) => {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('standalone:terminal:event', handler);
      return () => ipcRenderer.removeListener('standalone:terminal:event', handler);
    },
  },
  git: {
    run: (action, cwd, extra) => ipcRenderer.invoke('standalone:git:run', action, cwd, extra),
  },
  speech: {
    start: (lang) => ipcRenderer.invoke('standalone:speech:start', lang),
    stop: () => ipcRenderer.invoke('standalone:speech:stop'),
    onEvent: (callback) => {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('standalone:speech:event', handler);
      return () => ipcRenderer.removeListener('standalone:speech:event', handler);
    },
  },
});
