import type { Device, RemoteAdapter, RemoteSession } from '../types'

export class SessionService {
  constructor(private readonly adapter: RemoteAdapter) {}

  connect(device: Device): Promise<RemoteSession> {
    return this.adapter.createSession(device)
  }

  end(id: string): Promise<void> {
    return this.adapter.endSession(id)
  }
}
