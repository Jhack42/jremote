import type { Transfer } from '../types'

export class TransferService {
  async list(): Promise<Transfer[]> {
    return []
  }

  async cancel(id: string): Promise<void> {
    throw new Error(
      `La transferencia ${id} no se puede cancelar hasta integrar el canal DataChannel.`
    )
  }
}
