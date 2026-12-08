import type { Device, RemoteAdapter, RemoteSession } from '../types'

const demoDevices: Device[] = [
  {
    id: '123456789',
    name: 'Studio MacBook Pro',
    operatingSystem: 'macOS',
    status: 'online',
    lastSeen: 'En línea ahora',
    favorite: true,
    demo: true
  },
  {
    id: '987654321',
    name: 'Oficina — Windows 11',
    operatingSystem: 'Windows',
    status: 'online',
    lastSeen: 'En línea ahora',
    favorite: false,
    demo: true
  },
  {
    id: '456123789',
    name: 'Servidor de desarrollo',
    operatingSystem: 'Linux',
    status: 'offline',
    lastSeen: 'Hace 2 horas',
    favorite: true,
    demo: true
  },
  {
    id: '789456123',
    name: 'Equipo de diseño',
    operatingSystem: 'Windows',
    status: 'busy',
    lastSeen: 'En otra sesión',
    favorite: false,
    demo: true
  }
]

const delay = (duration: number): Promise<void> =>
  new Promise((resolve) => window.setTimeout(resolve, duration))

export class DemoAdapter implements RemoteAdapter {
  async listDevices(): Promise<Device[]> {
    await delay(240)
    return demoDevices.map((device) => ({ ...device }))
  }

  async findDevice(id: string): Promise<Device | null> {
    await delay(650)
    const device = demoDevices.find((item) => item.id === id)
    return device ? { ...device } : null
  }

  async createSession(device: Device): Promise<RemoteSession> {
    await delay(750)
    return {
      id: `demo-${Date.now()}`,
      device,
      status: 'connected',
      startedAt: new Date().toISOString(),
      demo: true,
      permission: 'OWNER'
    }
  }

  endSession(): Promise<void> {
    return Promise.resolve()
  }
}

export const isDemoAdapter = true
