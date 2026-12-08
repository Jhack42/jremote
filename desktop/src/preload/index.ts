import { contextBridge, ipcRenderer } from 'electron'
import type { User } from '../renderer/src/types'

const jremote = {
  loadAuthSession: () => ipcRenderer.invoke('jremote:auth-session-load'),
  saveAuthSession: (session: { accessToken: string | null; apiOrigin: string; user: User }) =>
    ipcRenderer.invoke('jremote:auth-session-save', session),
  clearAuthSession: () => ipcRenderer.invoke('jremote:auth-session-clear'),
  getLocalDeviceInfo: () => ipcRenderer.invoke('jremote:device-info'),
  revokePortalAccess: () => ipcRenderer.invoke('jremote:portal-revoke'),
  checkForUpdates: () => ipcRenderer.invoke('jremote:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('jremote:update-download'),
  installUpdate: () => ipcRenderer.invoke('jremote:update-install')
}

contextBridge.exposeInMainWorld('jremote', jremote)
