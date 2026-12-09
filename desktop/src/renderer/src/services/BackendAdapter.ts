import {
  ApiError,
  connectionsService,
  devicesService,
  type BackendDevice,
  type BackendSession
} from './backendApi'
import type { Device, OperatingSystem, RemoteAdapter, RemoteSession } from '../types'

function mapOperatingSystem(value: BackendDevice['operatingSystem']): OperatingSystem {
  switch (value) {
    case 'WINDOWS':
      return 'Windows'
    case 'MACOS':
      return 'macOS'
    case 'LINUX':
      return 'Linux'
    default:
      return 'Unknown'
  }
}

function mapDevice(device: BackendDevice): Device {
  return {
    id: device.publicId,
    name: device.deviceName,
    hostname: device.hostname,
    operatingSystem: mapOperatingSystem(device.operatingSystem),
    osVersion: device.osVersion,
    status: device.status === 'ONLINE' ? 'online' : device.status === 'BUSY' ? 'busy' : 'offline',
    lastSeen: device.lastSeenAt
      ? new Date(device.lastSeenAt).toLocaleString()
      : device.status === 'ONLINE'
        ? 'En línea'
        : 'Sin conexión',
    favorite: device.favorite
  }
}

export class BackendAdapter implements RemoteAdapter {
  async listDevices(): Promise<Device[]> {
    return (await devicesService.list()).map(mapDevice)
  }

  async findDevice(id: string): Promise<Device | null> {
    try {
      return mapDevice(await devicesService.findById(id))
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return null
      }
      throw error
    }
  }

  async createSession(device: Device): Promise<RemoteSession> {
    const createdSession: BackendSession = await connectionsService.start(device.id)
    try {
      if (createdSession.deviceId.toLowerCase() !== device.id.toLowerCase()) {
        throw new Error('El backend creó una sesión para un dispositivo distinto.')
      }

      const session = await connectionsService.get(createdSession.id)
      if (session.deviceId.toLowerCase() !== device.id.toLowerCase()) {
        throw new Error('La sesión confirmada pertenece a un dispositivo distinto.')
      }
      if (session.status === 'failed' || session.status === 'disconnected') {
        throw new Error(`El backend confirmó la sesión con estado ${session.status}.`)
      }

      return {
        id: session.id,
        device,
        status: session.status,
        startedAt: session.startedAt,
        demo: false,
        permission: session.permission
      }
    } catch (error) {
      try {
        await connectionsService.end(createdSession.id)
      } catch (cleanupError) {
        const cleanupMessage =
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
        const validationMessage = error instanceof Error ? error.message : String(error)
        throw new AggregateError(
          [error, cleanupError],
          `No se pudo validar la sesión remota (${validationMessage}) ni cerrarla en el backend (${cleanupMessage}).`,
          { cause: cleanupError }
        )
      }
      throw error
    }
  }

  endSession(id: string): Promise<void> {
    return connectionsService.end(id)
  }
}
