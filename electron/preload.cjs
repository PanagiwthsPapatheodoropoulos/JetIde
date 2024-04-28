const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  newWindow: () => ipcRenderer.send('window:new'),
  openDirectory: (defaultPath) => ipcRenderer.invoke('dialog:openDirectory', defaultPath),
  openFile: (defaultPath) => ipcRenderer.invoke('dialog:openFile', defaultPath),
  onCloseRequest: (cb) => {
    const h = () => {
      ipcRenderer.send('window:close-ack');
      cb();
    };
    ipcRenderer.on('window:request-close', h);
    return () => ipcRenderer.removeListener('window:request-close', h);
  },
  confirmClose: () => ipcRenderer.send('window:confirm-close'),
});
