import type {
  CreateJRemoteDeviceRequest,
  JRemoteAgentCredentialDto,
  Device,
  UpdateJRemoteDeviceRequest
} from '@/types/domain'
import { apiRequest } from './api-client'
import { unavailableBackendFeature } from './backend-capabilities'
import { favoritesService } from './favorites.service'
import { parseJRemoteDevice, parseJRemoteDeviceList, parseJRemoteRegistration, toDevice } from './jremote-mappers'

function devicePath(publicId: string): string {
  return `/api/jremote/devices/${encodeURIComponent(publicId)}`
}

export const devicesService = {
  async list(): Promise<Device[]> {
    const [deviceResponse, favorites] = await Promise.all([
      apiRequest('/api/jremote/devices'),
      favoritesService.list()
    ])
    const favoriteIds = new Set(favorites.map((device) => device.id))
    return parseJRemoteDeviceList(deviceResponse)
      .map((device) => toDevice(device, favoriteIds.has(device.publicId)))
  },

  async findById(publicId: string): Promise<Device> {
    const [deviceResponse, favorites] = await Promise.all([
      apiRequest(devicePath(publicId)),
      favoritesService.list()
    ])
    const favoriteIds = new Set(favorites.map((device) => device.id))
    const device = parseJRemoteDevice(deviceResponse)
    return toDevice(device, favoriteIds.has(device.publicId))
  },

  async register(request: CreateJRemoteDeviceRequest): Promise<{
    device: Device
    credential: JRemoteAgentCredentialDto
  }> {
    const response = await apiRequest('/api/jremote/devices', {
      method: 'POST',
      body: JSON.stringify(request)
    })
    return parseJRemoteRegistration(response)
  },

  async update(publicId: string, request: UpdateJRemoteDeviceRequest): Promise<Device> {
    const response = await apiRequest(devicePath(publicId), {
      method: 'PATCH',
      body: JSON.stringify(request)
    })
    return toDevice(parseJRemoteDevice(response))
  },

  async setEnabled(publicId: string, enabled: boolean): Promise<Device> {
    const action = enabled ? 'enable' : 'disable'
    const response = await apiRequest(`${devicePath(publicId)}/${action}`, {
      method: 'POST'
    })
    return toDevice(parseJRemoteDevice(response))
  },

  async updateName(publicId: string, name: string): Promise<Device> {
    return this.update(publicId, { deviceName: name })
  },

  async remove(publicId: string): Promise<void> {
    void publicId
    throw unavailableBackendFeature('devices')
  }
}
