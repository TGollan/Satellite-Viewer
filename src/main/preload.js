const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('orbitData', {
  cached: () => ipcRenderer.invoke('catalog:cached'),
  load: () => ipcRenderer.invoke('catalog:load'),
  details: (id) => ipcRenderer.invoke('catalog:details', id),
});
