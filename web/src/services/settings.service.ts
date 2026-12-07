import { unavailableBackendFeature } from './backend-capabilities'

export interface AccountSettings {
  language: string
  confirmIncomingConnections: boolean
}

export const settingsService = {
  async get(): Promise<AccountSettings> {
    throw unavailableBackendFeature('accountSettings')
  }
}
