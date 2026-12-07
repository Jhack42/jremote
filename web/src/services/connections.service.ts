import type { Connection, RemoteSession } from '@/types/domain'
import { apiRequest, ApiError, getApiBaseUrl } from './api-client'
import { parseConnectionList, parseRemoteSession } from './jremote-mappers'

export const connectionsService = {
  async listRecent(): Promise<Connection[]> {
    return parseConnectionList(await apiRequest('/api/jremote/sessions/recent'))
  },

  async start(deviceId: string): Promise<RemoteSession> {
    return parseRemoteSession(await apiRequest('/api/jremote/sessions', {
      method: 'POST',
      body: JSON.stringify({ deviceId })
    }))
  },

  async getSession(id: string): Promise<RemoteSession> {
    return parseRemoteSession(await apiRequest(`/api/jremote/sessions/${encodeURIComponent(id)}`))
  },

  async end(id: string): Promise<void> {
    await apiRequest(`/api/jremote/sessions/${encodeURIComponent(id)}/end`, {
      method: 'POST'
    })
  },

  async endAll(): Promise<void> {
    await apiRequest('/api/jremote/sessions/end-all', {
      method: 'POST'
    })
  },

  signalingUrl(sessionId: string): string {
    const baseUrl = getApiBaseUrl()
    if (!baseUrl) {
      throw new ApiError(
        'Configura NEXT_PUBLIC_API_URL para conectar con el backend JRemote.',
        'API_NOT_CONFIGURED'
      )
    }
    const url = new URL(baseUrl)
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/jremote/signaling/${encodeURIComponent(sessionId)}/viewer`
    url.search = ''
    url.hash = ''
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return url.toString()
  }
}
