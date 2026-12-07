import type { Transfer } from '@/types/domain'
import { unavailableBackendFeature } from './backend-capabilities'

export const transfersService = {
  async list(): Promise<Transfer[]> {
    throw unavailableBackendFeature('transferHistory')
  }
}
