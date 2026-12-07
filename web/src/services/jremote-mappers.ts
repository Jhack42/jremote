import { ApiError, isRecord } from './api-client'
import type {
  BackendDeviceStatus,
  BackendOperatingSystem,
  Device,
  DevicePermission,
  JRemoteAgentCredentialDto,
  JRemoteDeviceAccessDto,
  JRemoteDeviceDto,
  JRemoteDeviceRegistrationDto,
  JRemoteFavoriteDto,
  JRemoteFavoriteMutationDto,
  Connection,
  ConnectionStatus,
  RemoteSession
} from '@/types/domain'

const operatingSystemMap: Record<BackendOperatingSystem, Device['operatingSystem']> = {
  WINDOWS: 'windows',
  LINUX: 'linux',
  MACOS: 'macos',
  OTHER: 'unknown'
}

const deviceStatusMap: Record<BackendDeviceStatus, Device['status']> = {
  ONLINE: 'online',
  OFFLINE: 'offline',
  BUSY: 'busy'
}

function invalidResponse(): ApiError {
  return new ApiError('El backend devolvió una respuesta JRemote con formato no válido.', 'INVALID_RESPONSE')
}

function requiredString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isUuid(value: unknown): value is string {
  return requiredString(value) &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
}

function isConnectionStatus(value: unknown): value is ConnectionStatus {
  return value === 'connecting' || value === 'connected' ||
    value === 'disconnected' || value === 'failed'
}

function isBackendOperatingSystem(value: unknown): value is BackendOperatingSystem {
  return value === 'WINDOWS' || value === 'LINUX' || value === 'MACOS' || value === 'OTHER'
}

function isBackendDeviceStatus(value: unknown): value is BackendDeviceStatus {
  return value === 'ONLINE' || value === 'OFFLINE' || value === 'BUSY'
}

function isDevicePermission(value: unknown): value is DevicePermission {
  return value === 'OWNER' || value === 'VIEW' || value === 'CONTROL' || value === 'ADMIN'
}

export function parseJRemoteDevice(value: unknown): JRemoteDeviceDto {
  if (
    !isRecord(value) ||
    !requiredString(value.publicId) ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.publicId) ||
    !requiredString(value.deviceName) ||
    !nullableString(value.hostname) ||
    !isBackendOperatingSystem(value.operatingSystem) ||
    !nullableString(value.osVersion) ||
    !nullableString(value.architecture) ||
    !nullableString(value.agentVersion) ||
    !isBackendDeviceStatus(value.status) ||
    !(value.lastSeenAt === null || isTimestamp(value.lastSeenAt)) ||
    typeof value.enabled !== 'boolean' ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.updatedAt) ||
    !isDevicePermission(value.permission)
  ) {
    throw invalidResponse()
  }

  return {
    publicId: value.publicId,
    deviceName: value.deviceName,
    hostname: value.hostname,
    operatingSystem: value.operatingSystem,
    osVersion: value.osVersion,
    architecture: value.architecture,
    agentVersion: value.agentVersion,
    status: value.status,
    lastSeenAt: value.lastSeenAt,
    enabled: value.enabled,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    permission: value.permission
  }
}

export function toDevice(dto: JRemoteDeviceDto, favorite = false): Device {
  return {
    id: dto.publicId,
    name: dto.deviceName,
    hostname: dto.hostname,
    operatingSystem: operatingSystemMap[dto.operatingSystem],
    status: deviceStatusMap[dto.status],
    lastSeenAt: dto.lastSeenAt,
    enabled: dto.enabled,
    permission: dto.permission,
    osVersion: dto.osVersion,
    architecture: dto.architecture,
    agentVersion: dto.agentVersion,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    favorite
  }
}

export function parseJRemoteDeviceList(value: unknown): JRemoteDeviceDto[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map(parseJRemoteDevice)
}

export function parseJRemoteRegistration(value: unknown): {
  device: Device
  credential: JRemoteAgentCredentialDto
} {
  if (!isRecord(value) || value.success !== true || !isRecord(value.credential)) {
    throw invalidResponse()
  }
  const device = parseJRemoteDevice(value.device)
  const credential = value.credential
  if (
    typeof credential.id !== 'number' ||
    !Number.isSafeInteger(credential.id) ||
    !requiredString(credential.token) ||
    !isTimestamp(credential.expiresAt)
  ) {
    throw invalidResponse()
  }
  const response: JRemoteDeviceRegistrationDto = {
    success: true,
    device,
    credential: {
      id: credential.id,
      token: credential.token,
      expiresAt: credential.expiresAt
    }
  }
  return { device: toDevice(response.device), credential: response.credential }
}

export function parseJRemoteFavorite(value: unknown): JRemoteFavoriteDto {
  if (!isRecord(value) || !isTimestamp(value.favoritedAt)) throw invalidResponse()
  return { device: parseJRemoteDevice(value.device), favoritedAt: value.favoritedAt }
}

export function parseJRemoteFavoriteList(value: unknown): JRemoteFavoriteDto[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map(parseJRemoteFavorite)
}

export function parseFavoriteMutation(value: unknown): JRemoteFavoriteMutationDto {
  if (
    !isRecord(value) ||
    value.success !== true ||
    typeof value.alreadyFavorited !== 'boolean'
  ) {
    throw invalidResponse()
  }
  return { success: true, alreadyFavorited: value.alreadyFavorited }
}

export function parseJRemoteDeviceAccess(value: unknown): JRemoteDeviceAccessDto {
  if (
    !isRecord(value) ||
    !(value.accessId === null ||
      (typeof value.accessId === 'number' && Number.isSafeInteger(value.accessId))) ||
    typeof value.userId !== 'number' ||
    !Number.isSafeInteger(value.userId) ||
    !isDevicePermission(value.permission) ||
    !isTimestamp(value.grantedAt) ||
    !(value.expiresAt === null || isTimestamp(value.expiresAt)) ||
    typeof value.owner !== 'boolean'
  ) {
    throw invalidResponse()
  }
  return {
    accessId: value.accessId,
    userId: value.userId,
    permission: value.permission,
    grantedAt: value.grantedAt,
    expiresAt: value.expiresAt,
    owner: value.owner
  }
}

export function parseJRemoteDeviceAccessList(value: unknown): JRemoteDeviceAccessDto[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map(parseJRemoteDeviceAccess)
}

export function parseRemoteSession(value: unknown): RemoteSession {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isUuid(value.deviceId) ||
    !requiredString(value.deviceName) ||
    !isBackendOperatingSystem(value.operatingSystem) ||
    !isConnectionStatus(value.status) ||
    !isTimestamp(value.startedAt) ||
    !isDevicePermission(value.permission)
  ) {
    throw invalidResponse()
  }
  return {
    id: value.id,
    deviceId: value.deviceId,
    deviceName: value.deviceName,
    operatingSystem: value.operatingSystem,
    status: value.status,
    startedAt: value.startedAt,
    permission: value.permission
  }
}

export function parseConnectionList(value: unknown): Connection[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map((item): Connection => {
    if (
      !isRecord(item) ||
      !isUuid(item.id) ||
      !requiredString(item.sourceDeviceName) ||
      !isUuid(item.destinationDeviceId) ||
      !requiredString(item.destinationDeviceName) ||
      !isTimestamp(item.startedAt) ||
      !(item.durationSeconds === null ||
        (typeof item.durationSeconds === 'number' &&
          Number.isSafeInteger(item.durationSeconds) && item.durationSeconds >= 0)) ||
      !isConnectionStatus(item.status)
    ) {
      throw invalidResponse()
    }
    return {
      id: item.id,
      sourceDeviceName: item.sourceDeviceName,
      destinationDeviceId: item.destinationDeviceId,
      destinationDeviceName: item.destinationDeviceName,
      startedAt: item.startedAt,
      durationSeconds: item.durationSeconds,
      status: item.status
    }
  })
}

