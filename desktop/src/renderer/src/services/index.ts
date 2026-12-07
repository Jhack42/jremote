import { ConnectionService } from './connectionService'
import { DemoAdapter } from './DemoAdapter'

const adapter = new DemoAdapter()

export const connectionService = new ConnectionService(adapter)
