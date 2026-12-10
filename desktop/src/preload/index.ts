import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEvent,
  AgentProcessState,
  LanSignedMessage,
  LanSigningIdentity,
  UpdateInstallResult,
  UpdateState,
  User
} from '../renderer/src/types'

const jremote = {
  loadBackendUrl: (): Promise<{ url: string; error: string | null }> =>
    ipcRenderer.invoke('jremote:backend-url-load'),
  saveBackendUrl: (url: string): Promise<string> =>
    ipcRenderer.invoke('jremote:backend-url-save', url),
  loadAuthSession: () => ipcRenderer.invoke('jremote:auth-session-load'),
  saveAuthSession: (session: { accessToken: string | null; apiOrigin: string; user: User }) =>
    ipcRenderer.invoke('jremote:auth-session-save', session),
  clearAuthSession: () => ipcRenderer.invoke('jremote:auth-session-clear'),
  getLocalDeviceInfo: () => ipcRenderer.invoke('jremote:device-info'),
  getLocalWallpaper: (): Promise<string | null> => ipcRenderer.invoke('jremote:wallpaper-local'),
  loadWallpaper: (deviceId: string): Promise<string | null> =>
    ipcRenderer.invoke('jremote:wallpaper-load', deviceId),
  saveWallpaper: (deviceId: string, jpegBase64: string): Promise<void> =>
    ipcRenderer.invoke('jremote:wallpaper-save', deviceId, jpegBase64),
  getAgentState: () => ipcRenderer.invoke('jremote:agent-state'),
  startAgent: () => ipcRenderer.invoke('jremote:agent-start'),
  stopAgent: () => ipcRenderer.invoke('jremote:agent-stop'),
  enrollAgent: (token: string): Promise<void> => ipcRenderer.invoke('jremote:agent-enroll', token),
  setAgentRemoteAccess: (allowed: boolean): Promise<AgentProcessState> =>
    ipcRenderer.invoke('jremote:agent-remote-access-set', allowed),
  getLanIdentity: (): Promise<LanSigningIdentity> => ipcRenderer.invoke('jremote:lan-identity'),
  signLanMessage: (message: string): Promise<LanSignedMessage> =>
    ipcRenderer.invoke('jremote:lan-sign-message', message),
  respondToLanSession: (sessionId: string, allowed: boolean): Promise<void> =>
    ipcRenderer.invoke('jremote:lan-session-response', sessionId, allowed),
  respondToLanControl: (sessionId: string, allowed: boolean): Promise<void> =>
    ipcRenderer.invoke('jremote:lan-control-response', sessionId, allowed),
  onAgentEvent: (listener: (event: AgentEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      if (!isAgentEvent(value)) return
      listener(value)
    }
    ipcRenderer.on('jremote:agent-event', handler)
    return () => ipcRenderer.removeListener('jremote:agent-event', handler)
  },
  revokePortalAccess: () => ipcRenderer.invoke('jremote:portal-revoke'),
  getUpdateState: async (): Promise<UpdateState> =>
    parseUpdateState(await ipcRenderer.invoke('jremote:update-state')),
  checkForUpdates: async (): Promise<UpdateState> =>
    parseUpdateState(await ipcRenderer.invoke('jremote:update-check')),
  onUpdateState: (listener: (state: UpdateState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      if (isUpdateState(value)) listener(value)
    }
    ipcRenderer.on('jremote:update-state', handler)
    return () => ipcRenderer.removeListener('jremote:update-state', handler)
  },
  downloadUpdate: () => ipcRenderer.invoke('jremote:update-download'),
  installUpdate: async (allowActiveSessions: boolean): Promise<UpdateInstallResult> =>
    parseUpdateInstallResult(
      await ipcRenderer.invoke('jremote:update-install', allowActiveSessions)
    )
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
      'lan-host',
      'connection',
      'capture',
      'diagnostic',
      'error',
      'backend-state',
      'lan-status',
      'lan-session-request',
      'lan-session-expired',
      'lan-session-ended',
      'lan-control-request'
    ].includes(event.type) &&
    (event.status === undefined || typeof event.status === 'string') &&
    (event.message === undefined || typeof event.message === 'string') &&
    (event.timestamp === undefined || typeof event.timestamp === 'string') &&
    (event.data === undefined ||
      (typeof event.data === 'object' && event.data !== null && !Array.isArray(event.data)))
  )
}

function isUpdateState(value: unknown): value is UpdateState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const state = value as Record<string, unknown>
  const statuses = [
    'unsupported',
    'idle',
    'checking',
    'update-available',
    'up-to-date',
    'downloading',
    'downloaded',
    'installing',
    'error'
  ]
  const isNullableNumber = (item: unknown): item is number | null =>
    item === null || (typeof item === 'number' && Number.isFinite(item))
  return (
    Number.isSafeInteger(state.sequence) &&
    typeof state.status === 'string' &&
    statuses.includes(state.status) &&
    typeof state.currentVersion === 'string' &&
    typeof state.platform === 'string' &&
    typeof state.architecture === 'string' &&
    (state.availableVersion === null || typeof state.availableVersion === 'string') &&
    (state.releaseNotes === null || typeof state.releaseNotes === 'string') &&
    isNullableNumber(state.downloadSize) &&
    (state.lastCheckedAt === null || typeof state.lastCheckedAt === 'string') &&
    isNullableNumber(state.percent) &&
    isNullableNumber(state.bytesPerSecond) &&
    isNullableNumber(state.transferred) &&
    isNullableNumber(state.total) &&
    (state.message === null || typeof state.message === 'string')
  )
}

function parseUpdateInstallResult(value: unknown): UpdateInstallResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Electron devolvió un resultado de instalación no válido.')
  }
  const result = value as Record<string, unknown>
  if (
    (result.status !== 'confirmation-required' && result.status !== 'installing') ||
    (result.source !== 'renderer' && result.source !== 'agent') ||
    !Number.isSafeInteger(result.activeSessionCount) ||
    typeof result.activeSessionCount !== 'number' ||
    result.activeSessionCount < 0
  ) {
    throw new Error('Electron devolvió un resultado de instalación no válido.')
  }
  return {
    status: result.status,
    source: result.source,
    activeSessionCount: result.activeSessionCount
  }
}

function parseUpdateState(value: unknown): UpdateState {
  if (!isUpdateState(value)) {
    throw new Error('Electron devolvió un estado de actualización no válido.')
  }
  return value
}
