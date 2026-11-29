const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kbot', {
  call: (op, args) => ipcRenderer.invoke('workbench', op, args),
  on: (fn) => ipcRenderer.on('event', (_, event) => fn(event)),
});
