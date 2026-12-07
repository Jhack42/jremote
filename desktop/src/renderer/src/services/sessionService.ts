import type { Device, RemoteAdapter, RemoteSession } from '../types'

export class SessionService {
  constructor(private readonly adapter: RemoteAdapter) {}

  connect(device: Device, password: string): Promise<RemoteSession> {
    return this.adapter.createSession(device, password)
  }
}
