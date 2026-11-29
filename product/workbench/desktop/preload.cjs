const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('kbot', {
  call: (op, args) => ipcRenderer.invoke('workbench', op, args),
  droppedPaths: (files) =>
    Array.from(files, (file) => webUtils.getPathForFile(file)).filter(Boolean),
  on: (fn) => ipcRenderer.on('event', (_, event) => fn(event)),
});
