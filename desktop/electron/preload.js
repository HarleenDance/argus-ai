const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('argusBoot', {
  onStatus: (callback) => ipcRenderer.on('boot:status', (_event, text) => callback(text)),
  onError: (callback) => ipcRenderer.on('boot:error', (_event, text) => callback(text)),
  retry: () => ipcRenderer.invoke('boot:retry'),
});
