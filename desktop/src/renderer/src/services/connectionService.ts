import type { Device, LanDevice, RemoteAdapter, RemoteSession } from '../types'
import { DeviceService } from './deviceService'
import { SessionService } from './sessionService'

export class ConnectionService {
  private readonly devices: DeviceService
  private readonly sessions: SessionService

  constructor(adapter: RemoteAdapter) {
    this.devices = new DeviceService(adapter)
    this.sessions = new SessionService(adapter)
  }

  async connect(id: string): Promise<RemoteSession> {
    const device = await this.prepare(id)
    return this.connectDevice(device)
  }

  async prepare(id: string): Promise<Device> {
    const device = await this.devices.findById(id)
    if (!device) throw new Error('No encontramos un dispositivo con ese identificador.')
    if (device.status === 'offline') throw new Error('Este dispositivo está desconectado.')
    if (device.status === 'busy') throw new Error('Este dispositivo está ocupado en otra sesión.')
    return device
  }

  connectDevice(device: Device): Promise<RemoteSession> {
    return this.sessions.connect(device)
  }

  connectLanDevice(device: LanDevice, requesterName: string): RemoteSession {
    if (device.status !== 'online') {
      throw new Error('Este dispositivo no está disponible en la red local.')
    }
    return {
      id: crypto.randomUUID(),
      device: {
        id: device.fingerprint,
        name: device.name,
        hostname: device.name,
        operatingSystem: device.operatingSystem,
        osVersion: device.osVersion,
        status: 'online',
        lastSeen: 'Activo en la red local',
        favorite: false
      },
      status: 'connecting',
      startedAt: new Date().toISOString(),
      demo: false,
      permission: 'CONTROL',
      lanConnection: {
        ipAddress: device.ipAddress,
        fingerprint: device.fingerprint,
        publicKey: device.publicKey,
        requesterName
      }
    }
  }

  endSession(id: string): Promise<void> {
    return this.sessions.end(id)
  }

  listDevices(): Promise<Device[]> {
    return this.devices.list()
  }
}
