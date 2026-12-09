import type {
  AgentEvent,
  AgentProcessState,
  LocalDeviceInfo,
  UpdateInstallResult,
  UpdateState,
  User
} from '../renderer/src/types'

interface JRemoteApi {
  loadBackendUrl: () => Promise<{ url: string; error: string | null }>
  saveBackendUrl: (url: string) => Promise<string>
  loadAuthSession: () => Promise<{
    accessToken: string | null
    apiOrigin: string
    user: User
  } | null>
  saveAuthSession: (session: {
    accessToken: string | null
    apiOrigin: string
    user: User
  }) => Promise<void>
  clearAuthSession: () => Promise<void>
  getLocalDeviceInfo: () => Promise<LocalDeviceInfo>
  getLocalWallpaper: () => Promise<string | null>
  loadWallpaper: (deviceId: string) => Promise<string | null>
  saveWallpaper: (deviceId: string, jpegBase64: string) => Promise<void>
  getAgentState: () => Promise<AgentProcessState | null>
  startAgent: () => Promise<AgentProcessState | null>
  stopAgent: () => Promise<AgentProcessState | null>
  enrollAgent: (token: string) => Promise<void>
  setAgentRemoteAccess: (allowed: boolean) => Promise<AgentProcessState>
  onAgentEvent: (listener: (event: AgentEvent) => void) => () => void
  revokePortalAccess: () => Promise<void>
  getUpdateState: () => Promise<UpdateState>
  checkForUpdates: () => Promise<UpdateState>
  onUpdateState: (listener: (state: UpdateState) => void) => () => void
  downloadUpdate: () => Promise<void>
  installUpdate: (allowActiveSessions: boolean) => Promise<UpdateInstallResult>
}

declare global {
  interface Window {
    jremote?: JRemoteApi
  }
}
