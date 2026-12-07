import { contextBridge, ipcRenderer } from 'electron'

const jremote = {
  getLocalDeviceInfo: () => ipcRenderer.invoke('jremote:device-info'),
  revokePortalAccess: () => ipcRenderer.invoke('jremote:portal-revoke'),
  checkForUpdates: () => ipcRenderer.invoke('jremote:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('jremote:update-download'),
  installUpdate: () => ipcRenderer.invoke('jremote:update-install')
}

contextBridge.exposeInMainWorld('jremote', jremote)
