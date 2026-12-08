import type { LocalDeviceInfo } from '../types'

export class SystemService {
  async getLocalDeviceInfo(): Promise<LocalDeviceInfo> {
    if (window.jremote) return window.jremote.getLocalDeviceInfo()
    return {
      name: 'Dispositivo local',
      id: null,
      operatingSystem: 'Unknown',
      agentStatus: 'unknown',
      localAddress: null,
      agentVersion: null,
      agentDiagnostic: null,
      appVersion: 'Web'
    }
  }
}
