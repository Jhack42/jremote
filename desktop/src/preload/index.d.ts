import type { LocalDeviceInfo, UpdateCheckResult } from '../renderer/src/types'

interface JRemoteApi {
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
