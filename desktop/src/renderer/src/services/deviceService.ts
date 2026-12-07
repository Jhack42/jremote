import type { Device, RemoteAdapter } from '../types'

export class DeviceService {
  constructor(private readonly adapter: RemoteAdapter) {}

  list(): Promise<Device[]> {
    return this.adapter.listDevices()
  }

  findById(id: string): Promise<Device | null> {
    return this.adapter.findDevice(id)
  }
}
