export type OperatingSystem = 'Windows' | 'macOS' | 'Linux' | 'Unknown'
export type DeviceStatus = 'online' | 'offline' | 'busy'
export type AgentStatus =
  'connected' | 'disconnected' | 'not-installed' | 'unknown' | 'starting' | 'error' | 'incompatible'
export type AgentProcessStatus =
  'starting' | 'running' | 'stopping' | 'stopped' | 'error' | 'unavailable' | 'incompatible'
export type AgentEventType =
  | 'status'
  | 'version'
  | 'device'
  | 'lan-device'
  | 'lan-host'
  | 'connection'
  | 'capture'
  | 'diagnostic'
  | 'error'
  | 'backend-state'
  | 'lan-status'
  | 'lan-session-request'
  | 'lan-session-expired'
  | 'lan-session-ended'
  | 'lan-control-request'

export type BackendConnectionStatus = 'ONLINE' | 'CONNECTING' | 'OFFLINE' | 'SERVER_ERROR'
export type DesktopBackendStatus = BackendConnectionStatus | 'AUTHENTICATION_REQUIRED'
export type AgentAuthenticationStatus =
  'CHECKING' | 'REGISTERED' | 'ENROLLMENT_REQUIRED' | 'AUTHENTICATION_REQUIRED'
export type DeviceRegistrationStatus = 'UNKNOWN' | 'REGISTERED' | 'NOT_REGISTERED'
export type LanDiscoveryStatus = 'CONNECTING' | 'ONLINE' | 'OFFLINE'

export interface AgentBackendState {
  connection: BackendConnectionStatus
  authentication: AgentAuthenticationStatus
  deviceRegistration: DeviceRegistrationStatus
}

export interface AgentSystemInfo {
  hostname: string | null
  operatingSystem: string
  osVersion: string | null
  deviceId: string | null
}

export interface AgentEvent {
  type: AgentEventType
  status?: AgentProcessStatus
  message?: string
  timestamp?: string
  data?: Record<string, unknown>
  backendState?: AgentBackendState
  lanDiscoveryStatus?: LanDiscoveryStatus
}

export interface LanDevice {
  id: string
  name: string
  operatingSystem: OperatingSystem
  osVersion?: string | null
  ipAddress: string
  status: 'online' | 'offline' | 'removed'
  lastSeenMs: number
  protocolVersion: number
  fingerprint: string
  publicKey: string
  registeredDeviceId?: string | null
}

export interface LanAccessRequest {
  sessionId: string
  peerName: string
  peerIp: string
  peerFingerprint: string
}

export interface LanSigningIdentity {
  fingerprint: string
  publicKey: string
}

export interface LanSignedMessage extends LanSigningIdentity {
  signature: string
}

export interface LanHost {
  id: string
  ipAddress: string
  macAddress: string
}

export interface AgentProcessState {
  status: AgentProcessStatus
  version: string | null
  protocolVersion: number | null
  deviceInfo: AgentSystemInfo | null
  diagnostic: string | null
  diagnostics: string[]
  remoteAccessAllowed: boolean
  error: string | null
  backendState: AgentBackendState
  lanDiscoveryStatus: LanDiscoveryStatus
}
export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'failed'
export type TransferStatus = 'waiting' | 'transferring' | 'completed' | 'cancelled' | 'failed'
export type DevicePermission = 'OWNER' | 'VIEW' | 'CONTROL' | 'ADMIN'

export interface Device {
  id: string
  name: string
  hostname?: string | null
  operatingSystem: OperatingSystem
  osVersion?: string | null
  status: DeviceStatus
  lastSeen: string
  favorite: boolean
  demo?: boolean
}

export interface Connection {
  id: string
  deviceId: string
  deviceName: string
  startedAt: string
  duration: string
  status: ConnectionStatus
  type: 'Directa' | 'Relay' | 'WebRTC' | 'Demo'
}

export interface RemoteSession {
  id: string
  device: Device
  sourceDeviceId?: string | null
  status: ConnectionStatus
  startedAt: string
  demo: boolean
  permission: DevicePermission
  lanConnection?: {
    ipAddress: string
    fingerprint: string
    publicKey: string
    requesterName: string
  }
}

export interface Transfer {
  id: string
  name: string
  direction: 'sent' | 'received'
  size: string
  progress: number
  speed: string
  status: TransferStatus
}

export interface User {
  name: string
  email: string
  avatar: string
}

export interface LocalDeviceInfo {
  name: string
  id: string | null
  operatingSystem: OperatingSystem
  osVersion?: string | null
  agentStatus: AgentStatus
  localAddress: string | null
  agentVersion: string | null
  agentDiagnostic: string | null
  appVersion: string
}

export type UpdateStatus =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'update-available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface UpdateState {
  sequence: number
  status: UpdateStatus
  currentVersion: string
  platform: string
  architecture: string
  availableVersion: string | null
  releaseNotes: string | null
  downloadSize: number | null
  lastCheckedAt: string | null
  percent: number | null
  bytesPerSecond: number | null
  transferred: number | null
  total: number | null
  message: string | null
}

export interface UpdateInstallResult {
  status: 'confirmation-required' | 'installing'
  activeSessionCount: number
  source: 'renderer' | 'agent'
}

export type PageId = 'home' | 'devices' | 'recent' | 'favorites' | 'transfers' | 'settings'

export interface RemoteAdapter {
  listDevices(): Promise<Device[]>
  findDevice(id: string): Promise<Device | null>
  createSession(device: Device): Promise<RemoteSession>
  endSession(id: string): Promise<void>
}
