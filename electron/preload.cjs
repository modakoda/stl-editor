// Minimal, typed bridge between the sandboxed renderer and the Electron main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, file) => cb(file)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, id) => cb(id)),
  saveFile: (name, data, companions) => ipcRenderer.invoke('save-file', { name, data, companions }),
});
