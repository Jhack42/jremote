import { contextBridge, ipcRenderer } from 'electron'
import type { AgentEvent, User } from '../renderer/src/types'

const jremote = {
  loadAuthSession: () => ipcRenderer.invoke('jremote:auth-session-load'),
  saveAuthSession: (session: { accessToken: string | null; apiOrigin: string; user: User }) =>
    ipcRenderer.invoke('jremote:auth-session-save', session),
  clearAuthSession: () => ipcRenderer.invoke('jremote:auth-session-clear'),
  getLocalDeviceInfo: () => ipcRenderer.invoke('jremote:device-info'),
  getAgentState: () => ipcRenderer.invoke('jremote:agent-state'),
  startAgent: () => ipcRenderer.invoke('jremote:agent-start'),
  stopAgent: () => ipcRenderer.invoke('jremote:agent-stop'),
  onAgentEvent: (listener: (event: AgentEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      if (!isAgentEvent(value)) return
      listener(value)
    }
    ipcRenderer.on('jremote:agent-event', handler)
    return () => ipcRenderer.removeListener('jremote:agent-event', handler)
  },
  revokePortalAccess: () => ipcRenderer.invoke('jremote:portal-revoke'),
  checkForUpdates: () => ipcRenderer.invoke('jremote:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('jremote:update-download'),
  installUpdate: () => ipcRenderer.invoke('jremote:update-install')
}

contextBridge.exposeInMainWorld('jremote', jremote)

function isAgentEvent(value: unknown): value is AgentEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const event = value as Record<string, unknown>
  return (
    typeof event.type === 'string' &&
    [
      'status',
      'version',
      'device',
      'lan-device',
      'connection',
      'capture',
      'diagnostic',
      'error'
    ].includes(event.type) &&
    (event.status === undefined || typeof event.status === 'string') &&
    (event.message === undefined || typeof event.message === 'string') &&
    (event.timestamp === undefined || typeof event.timestamp === 'string') &&
    (event.data === undefined ||
      (typeof event.data === 'object' && event.data !== null && !Array.isArray(event.data)))
  )
}
