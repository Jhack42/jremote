import type {
  JRemoteDeviceAccessDto,
  ShareJRemoteDeviceRequest,
  UpdateJRemoteDeviceAccessRequest
} from '@/types/domain'
import { apiRequest } from './api-client'
import { parseJRemoteDeviceAccess, parseJRemoteDeviceAccessList } from './jremote-mappers'

function accessPath(publicId: string): string {
  return `/api/jremote/devices/${encodeURIComponent(publicId)}/access`
}

export const deviceAccessService = {
  async list(publicId: string): Promise<JRemoteDeviceAccessDto[]> {
    return parseJRemoteDeviceAccessList(await apiRequest(accessPath(publicId)))
  },

  async getUserAccess(publicId: string, userId: number): Promise<JRemoteDeviceAccessDto> {
    const response = await apiRequest(`${accessPath(publicId)}/users/${encodeURIComponent(userId)}`)
    return parseJRemoteDeviceAccess(response)
  },

  async share(publicId: string, request: ShareJRemoteDeviceRequest): Promise<JRemoteDeviceAccessDto> {
    const response = await apiRequest(accessPath(publicId), {
      method: 'POST',
      body: JSON.stringify(request)
    })
    return parseJRemoteDeviceAccess(response)
  },

  async update(
    publicId: string,
    accessId: number,
    request: UpdateJRemoteDeviceAccessRequest
  ): Promise<JRemoteDeviceAccessDto> {
    const response = await apiRequest(`${accessPath(publicId)}/${encodeURIComponent(accessId)}`, {
      method: 'PATCH',
      body: JSON.stringify(request)
    })
    return parseJRemoteDeviceAccess(response)
  },

  async revoke(publicId: string, accessId: number): Promise<void> {
    const response = await apiRequest(`${accessPath(publicId)}/${encodeURIComponent(accessId)}`, {
      method: 'DELETE'
    })
    if (response !== null) {
      throw new Error('El backend devolvió una respuesta inesperada al revocar el permiso.')
    }
  }
}
