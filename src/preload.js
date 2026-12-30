const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aha', {
  adminStatus: () => ipcRenderer.invoke('app:adminStatus'),
  usbList: () => ipcRenderer.invoke('usb:list'),
  usbShare: (busId) => ipcRenderer.invoke('usb:share', busId),
  usbUnshare: (busId) => ipcRenderer.invoke('usb:unshare', busId),
  zerotier: () => ipcRenderer.invoke('usb:zerotier'),
  fastbootDevices: () => ipcRenderer.invoke('fastboot:devices'),
  fastbootInfo: () => ipcRenderer.invoke('fastboot:info'),
  frpUnlock: (key) => ipcRenderer.invoke('fastboot:frpUnlock', key),
  copy: (text) => ipcRenderer.invoke('clipboard:copy', text)
});
