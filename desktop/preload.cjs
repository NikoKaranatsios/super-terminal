const { contextBridge, ipcRenderer } = require('electron');

// Narrow desktop actions only. No filesystem or arbitrary IPC access.
contextBridge.exposeInMainWorld('superTerminalDesktop', {
  platform: process.platform,
  ownerToken() { return ipcRenderer.invoke('desktop-owner-token'); },
  openWindow(context) { ipcRenderer.send('desktop-open-window', context); },
  testNotification() { return ipcRenderer.invoke('desktop-test-notification'); },
  saveRuntimePatch(id, patch) { return ipcRenderer.invoke('desktop-save-runtime-patch', { id, patch }); },
  openLink(url) { return ipcRenderer.invoke('desktop-open-link', url); },
  onAction(callback) {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('desktop-action', listener);
    return () => ipcRenderer.removeListener('desktop-action', listener);
  }
});
