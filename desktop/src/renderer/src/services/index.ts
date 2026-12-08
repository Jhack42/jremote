import { ConnectionService } from './connectionService'
import { BackendAdapter } from './BackendAdapter'

const adapter = new BackendAdapter()

export const connectionService = new ConnectionService(adapter)
