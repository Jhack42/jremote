export type OperatingSystem = 'windows' | 'macos' | 'linux' | 'unknown'
export type DeviceStatus = 'online' | 'offline' | 'busy' | 'unknown'
export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'failed'
export type TransferStatus = 'pending' | 'transferring' | 'completed' | 'cancelled' | 'failed'
export type AgentStatus = 'connected' | 'disconnected' | 'not-installed' | 'unknown'
export type DevicePermission = 'OWNER' | 'VIEW' | 'CONTROL' | 'ADMIN'
export type SharedDevicePermission = Exclude<DevicePermission, 'OWNER'>
export type BackendOperatingSystem = 'WINDOWS' | 'LINUX' | 'MACOS' | 'OTHER'
export type BackendDeviceStatus = 'ONLINE' | 'OFFLINE' | 'BUSY'

export interface Device {
  id: string
  name: string
  hostname: string | null
  operatingSystem: OperatingSystem
  status: DeviceStatus
  lastSeenAt: string | null
  enabled: boolean
  permission: DevicePermission
  osVersion: string | null
  architecture: string | null
  agentVersion: string | null
  createdAt: string
  updatedAt: string
  favorite: boolean
}

export interface JRemoteDeviceDto {
  publicId: string
  deviceName: string
  hostname: string | null
  operatingSystem: BackendOperatingSystem
  osVersion: string | null
  architecture: string | null
  agentVersion: string | null
  status: BackendDeviceStatus
  lastSeenAt: string | null
  enabled: boolean
  createdAt: string
  updatedAt: string
  permission: DevicePermission
}

export interface JRemoteAgentCredentialDto {
  id: number
  token: string
  expiresAt: string
}

export interface JRemoteDeviceRegistrationDto {
  success: boolean
  device: JRemoteDeviceDto
  credential: JRemoteAgentCredentialDto
}

export interface CreateJRemoteDeviceRequest {
  deviceName: string
  hostname: string | null
  operatingSystem: BackendOperatingSystem
  osVersion: string | null
  architecture: string | null
  agentVersion: string | null
}

export interface UpdateJRemoteDeviceRequest {
  deviceName?: string
  hostname?: string
}

export interface JRemoteFavoriteDto {
  device: JRemoteDeviceDto
  favoritedAt: string
}

export interface JRemoteFavoriteMutationDto {
  success: boolean
  alreadyFavorited: boolean
}

export interface JRemoteDeviceAccessDto {
  accessId: number | null
  userId: number
  permission: DevicePermission
  grantedAt: string
  expiresAt: string | null
  owner: boolean
}

export interface ShareJRemoteDeviceRequest {
  userId: number
  permission: SharedDevicePermission
  expiresAt: string | null
}

export interface UpdateJRemoteDeviceAccessRequest {
  permission: SharedDevicePermission
  expiresAt: string | null
}

export interface Connection {
  id: string
  sourceDeviceName: string
  destinationDeviceId: string
  destinationDeviceName: string
  startedAt: string
  durationSeconds: number | null
  status: ConnectionStatus
}

export interface Transfer {
  id: string
  fileName: string
  direction: 'upload' | 'download'
  sizeBytes: number
  transferredBytes: number
  speedBytesPerSecond: number | null
  status: TransferStatus
}

export interface User {
  id: string
  name: string
  email: string
  emailVerified: boolean
  roles: string[]
}

export interface RemoteSession {
  id: string
  deviceId: string
  deviceName: string
  operatingSystem: BackendOperatingSystem
  status: ConnectionStatus
  startedAt: string
  permission: DevicePermission
}

export interface ApiErrorPayload {
  code: string
  message: string
}
