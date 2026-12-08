import type { LocalDeviceInfo, UpdateCheckResult, User } from '../renderer/src/types'

interface JRemoteApi {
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
  revokePortalAccess: () => Promise<void>
  checkForUpdates: () => Promise<UpdateCheckResult>
  downloadUpdate: () => Promise<void>
  installUpdate: () => Promise<void>
}

declare global {
  interface Window {
    jremote?: JRemoteApi
  }
}
