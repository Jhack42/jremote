import type { DevicePermission, User } from '../types'
import { normalizeBackendUrl } from '../../../shared/backendUrl'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface BackendDevice {
  publicId: string
  deviceName: string
  hostname: string | null
  operatingSystem: 'WINDOWS' | 'LINUX' | 'MACOS' | 'OTHER'
  osVersion?: string | null
  status: 'ONLINE' | 'OFFLINE' | 'BUSY'
  lastSeenAt: string | null
  permission: DevicePermission
  favorite: boolean
}

export interface DeviceRegistrationRequest {
  deviceName: string
  hostname: string | null
  operatingSystem: BackendDevice['operatingSystem']
  osVersion: string | null
  architecture: string | null
  agentVersion: string | null
  installationId?: string | null
}

export interface DeviceRegistration {
  device: BackendDevice
  credential: {
    id: number
    token: string
    expiresAt: string
  } | null
  alreadyRegistered: boolean
}

export interface BackendSession {
  id: string
  deviceId: string
  deviceName: string
  operatingSystem: 'WINDOWS' | 'LINUX' | 'MACOS' | 'OTHER'
  status: 'connecting' | 'connected' | 'disconnected' | 'failed'
  startedAt: string
  permission: DevicePermission
}

const requestTimeoutMs = 15_000
let accessToken: string | null = null
let configuredBackendUrl = ''

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function configureBackendApiUrl(value: string): void {
  if (value.trim().length === 0) {
    configuredBackendUrl = ''
    return
  }
  try {
    configuredBackendUrl = normalizeBackendUrl(value)
  } catch (error) {
    throw new ApiError(
      error instanceof Error ? error.message : 'La URL del backend no es válida.',
      'INVALID_API_URL'
    )
  }
}

export async function initializeBackendApi(): Promise<{ url: string; error: string | null }> {
  if (!window.jremote) {
    throw new ApiError('La configuración de Electron no está disponible.', 'STORAGE_ERROR')
  }
  const config = await window.jremote.loadBackendUrl()
  configureBackendApiUrl(config.url)
  return config
}

function getApiBaseUrl(): string {
  if (!configuredBackendUrl) {
    throw new ApiError(
      'Configura la URL del backend en Ajustes > Conexión para conectar con JRemote.',
      'API_NOT_CONFIGURED'
    )
  }
  return configuredBackendUrl
}

export function isUsingInsecureRemoteHttp(): boolean {
  if (!configuredBackendUrl) return false
  const url = new URL(getApiBaseUrl())
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const isLoopback =
    hostname === 'localhost' || hostname === '::1' || /^127(?:\.\d{1,3}){3}$/.test(hostname)
  return url.protocol === 'http:' && !isLoopback
}

export function getConfiguredBackendOrigin(): string {
  return new URL(getApiBaseUrl()).origin
}

async function apiRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const baseUrl = getApiBaseUrl()
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs)

  try {
    const response = await fetch(`${baseUrl}${normalizedPath}`, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers
      }
    })

    if (!response.ok) {
      if (
        response.status === 401 &&
        !normalizedPath.startsWith('/api/auth/') &&
        !normalizedPath.startsWith('/api/desktop/auth/') &&
        typeof window !== 'undefined'
      ) {
        window.dispatchEvent(new Event('jremote:session-expired'))
      }
      let body: unknown = null
      try {
        body = (await response.json()) as unknown
      } catch {
        if (controller.signal.aborted) {
          throw new ApiError(
            'La solicitud al backend agotó el tiempo de espera.',
            'REQUEST_TIMEOUT'
          )
        }
      }
      const message =
        isRecord(body) && typeof body.message === 'string'
          ? body.message
          : `El backend respondió con el estado ${response.status}.`
      throw new ApiError(message, 'API_ERROR', response.status)
    }

    if (response.status === 204) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('application/json')) {
      throw new ApiError('El backend devolvió una respuesta que no es JSON.', 'INVALID_RESPONSE')
    }
    try {
      return (await response.json()) as unknown
    } catch {
      if (controller.signal.aborted) {
        throw new ApiError('La solicitud al backend agotó el tiempo de espera.', 'REQUEST_TIMEOUT')
      }
      throw new ApiError('El backend devolvió JSON no válido.', 'INVALID_RESPONSE')
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (controller.signal.aborted) {
      throw new ApiError('La solicitud al backend agotó el tiempo de espera.', 'REQUEST_TIMEOUT')
    }
    const detail = error instanceof Error ? error.message : 'error de red desconocido'
    throw new ApiError(
      `No se pudo contactar con ${new URL(baseUrl).host} desde ${window.location.origin}: ${detail}. Revisa la URL del backend, CORS y la conexión.`,
      'NETWORK_ERROR'
    )
  } finally {
    window.clearTimeout(timeout)
  }
}

function requiredString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isPermission(value: unknown): value is DevicePermission {
  return value === 'OWNER' || value === 'VIEW' || value === 'CONTROL' || value === 'ADMIN'
}

function invalidResponse(): ApiError {
  return new ApiError('El backend devolvió datos con formato no válido.', 'INVALID_RESPONSE')
}

function parseUser(value: unknown): User {
  if (
    !isRecord(value) ||
    (!(typeof value.id === 'number' && Number.isSafeInteger(value.id)) &&
      !requiredString(value.id)) ||
    typeof value.correo !== 'string' ||
    typeof value.nombreUsuario !== 'string'
  ) {
    throw invalidResponse()
  }
  const name =
    [value.nombre, value.apellido]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.trim())
      .join(' ') || value.nombreUsuario

  return {
    name,
    email: value.correo,
    avatar: name.slice(0, 2).toUpperCase()
  }
}

function isCachedUser(value: unknown): value is User {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.email === 'string' &&
    typeof value.avatar === 'string'
  )
}

function parseBackendDevice(value: unknown, favorite: boolean): BackendDevice {
  if (
    !isRecord(value) ||
    !requiredString(value.publicId) ||
    !requiredString(value.deviceName) ||
    (value.operatingSystem !== 'WINDOWS' &&
      value.operatingSystem !== 'LINUX' &&
      value.operatingSystem !== 'MACOS' &&
      value.operatingSystem !== 'OTHER') ||
    (value.osVersion !== undefined &&
      value.osVersion !== null &&
      typeof value.osVersion !== 'string') ||
    (value.status !== 'ONLINE' && value.status !== 'OFFLINE' && value.status !== 'BUSY') ||
    !(value.lastSeenAt === null || isTimestamp(value.lastSeenAt)) ||
    !isPermission(value.permission)
  ) {
    throw invalidResponse()
  }
  return {
    publicId: value.publicId,
    deviceName: value.deviceName,
    hostname: typeof value.hostname === 'string' ? value.hostname : null,
    operatingSystem: value.operatingSystem,
    osVersion: typeof value.osVersion === 'string' ? value.osVersion : null,
    status: value.status,
    lastSeenAt: value.lastSeenAt,
    permission: value.permission,
    favorite
  }
}

function parseDeviceList(value: unknown, favoriteIds: Set<string>): BackendDevice[] {
  if (!Array.isArray(value)) throw invalidResponse()
  return value.map((item) => {
    const device = parseBackendDevice(item, false)
    return { ...device, favorite: favoriteIds.has(device.publicId) }
  })
}

function parseDeviceRegistration(value: unknown): DeviceRegistration {
  if (!isRecord(value) || value.success !== true || typeof value.alreadyRegistered !== 'boolean') {
    throw invalidResponse()
  }
  const device = parseBackendDevice(value.device, false)
  if (value.alreadyRegistered) {
    if (value.credential !== null) throw invalidResponse()
    return { device, credential: null, alreadyRegistered: true }
  }
  if (!isRecord(value.credential)) throw invalidResponse()
  const { id, token, expiresAt } = value.credential
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    !requiredString(token) ||
    token.length > 4096 ||
    !isTimestamp(expiresAt)
  ) {
    throw invalidResponse()
  }
  return {
    device,
    credential: { id, token, expiresAt },
    alreadyRegistered: false
  }
}

function parseCredential(value: unknown): NonNullable<DeviceRegistration['credential']> {
  if (!isRecord(value)) throw invalidResponse()
  const { id, token, expiresAt } = value
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    !requiredString(token) ||
    token.length > 4096 ||
    !isTimestamp(expiresAt)
  ) {
    throw invalidResponse()
  }
  return { id, token, expiresAt }
}

function parseSession(value: unknown): BackendSession {
  if (
    !isRecord(value) ||
    !requiredString(value.id) ||
    !requiredString(value.deviceId) ||
    !requiredString(value.deviceName) ||
    (value.operatingSystem !== 'WINDOWS' &&
      value.operatingSystem !== 'LINUX' &&
      value.operatingSystem !== 'MACOS' &&
      value.operatingSystem !== 'OTHER') ||
    (value.status !== 'connecting' &&
      value.status !== 'connected' &&
      value.status !== 'disconnected' &&
      value.status !== 'failed') ||
    !isTimestamp(value.startedAt) ||
    !isPermission(value.permission)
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

function parseFavorites(value: unknown): Set<string> {
  if (!Array.isArray(value)) throw invalidResponse()
  return new Set(
    value.map((item) => {
      if (!isRecord(item) || !isRecord(item.device) || !requiredString(item.device.publicId)) {
        throw invalidResponse()
      }
      return item.device.publicId
    })
  )
}

export const authService = {
  async restoreStoredSession(): Promise<User | null> {
    if (!window.jremote) {
      throw new ApiError(
        'El almacenamiento seguro de Electron no está disponible.',
        'STORAGE_ERROR'
      )
    }
    const stored = await window.jremote.loadAuthSession()
    if (stored === null) return null
    if (
      !isRecord(stored) ||
      !(stored.accessToken === null || typeof stored.accessToken === 'string') ||
      typeof stored.apiOrigin !== 'string' ||
      !isCachedUser(stored.user)
    ) {
      throw new ApiError(
        'La sesión guardada de JRemote tiene un formato no válido.',
        'STORAGE_ERROR'
      )
    }
    if (stored.apiOrigin !== new URL(getApiBaseUrl()).origin) {
      await window.jremote.clearAuthSession()
      return null
    }
    accessToken = stored.accessToken
    return stored.user
  },

  async persistSession(user: User): Promise<void> {
    if (!window.jremote) {
      throw new ApiError(
        'El almacenamiento seguro de Electron no está disponible.',
        'STORAGE_ERROR'
      )
    }
    await window.jremote.saveAuthSession({
      accessToken,
      apiOrigin: new URL(getApiBaseUrl()).origin,
      user
    })
  },

  async clearStoredSession(): Promise<void> {
    accessToken = null
    if (!window.jremote) {
      throw new ApiError(
        'El almacenamiento seguro de Electron no está disponible.',
        'STORAGE_ERROR'
      )
    }
    await window.jremote.clearAuthSession()
  },

  async getCurrentUser(): Promise<User | null> {
    const result = await apiRequest('/api/desktop/auth/check')
    if (!isRecord(result) || typeof result.authenticated !== 'boolean') throw invalidResponse()
    return result.authenticated ? parseUser(result.user) : null
  },

  async signIn(email: string, password: string): Promise<User> {
    const result = await apiRequest('/api/desktop/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    })
    if (
      !isRecord(result) ||
      result.success !== true ||
      typeof result.accessToken !== 'string' ||
      !result.accessToken
    ) {
      throw new Error(
        isRecord(result) && typeof result.message === 'string'
          ? result.message
          : 'El backend no devolvió una sesión válida para Desktop.'
      )
    }
    const user = parseUser(result.user)
    accessToken = result.accessToken
    return user
  },

  async getGoogleAuthorizationUrl(): Promise<string> {
    const query = new URLSearchParams({ frontend_url: 'jremote://app' })
    const result = await apiRequest(`/api/desktop/auth/google/redirect?${query}`)
    if (!isRecord(result) || typeof result.redirect_url !== 'string') {
      throw invalidResponse()
    }
    const redirectUrl = new URL(result.redirect_url)
    if (redirectUrl.origin !== 'https://accounts.google.com') {
      throw new ApiError(
        'El backend devolvió un proveedor de autenticación inesperado.',
        'INVALID_RESPONSE'
      )
    }
    return redirectUrl.toString()
  },

  async exchangeGoogleCode(code: string): Promise<User> {
    const result = await apiRequest('/api/desktop/auth/google/exchange', {
      method: 'POST',
      body: JSON.stringify({ code })
    })
    if (
      !isRecord(result) ||
      result.success !== true ||
      typeof result.accessToken !== 'string' ||
      !result.accessToken
    ) {
      throw new Error(
        isRecord(result) && typeof result.message === 'string'
          ? result.message
          : 'El backend no devolvió una sesión válida para Desktop.'
      )
    }
    const user = parseUser(result.user)
    accessToken = result.accessToken
    return user
  },

  async signOut(): Promise<void> {
    let requestError: unknown
    try {
      const result = await apiRequest('/api/desktop/auth/logout', { method: 'POST' })
      if (!isRecord(result) || result.success !== true) {
        throw new Error(
          isRecord(result) && typeof result.message === 'string'
            ? result.message
            : 'El backend no confirmó el cierre de sesión.'
        )
      }
    } catch (error) {
      requestError = error
    }
    await this.clearStoredSession()
    if (requestError) throw requestError
  }
}

export const devicesService = {
  async list(): Promise<BackendDevice[]> {
    const [devicePayload, favoritePayload] = await Promise.all([
      apiRequest('/api/jremote/devices'),
      apiRequest('/api/jremote/favorites')
    ])
    return parseDeviceList(devicePayload, parseFavorites(favoritePayload))
  },

  async register(request: DeviceRegistrationRequest): Promise<DeviceRegistration> {
    if (
      typeof request.deviceName !== 'string' ||
      request.deviceName.trim().length === 0 ||
      request.deviceName.trim().length > 150 ||
      !(
        request.hostname === null ||
        (typeof request.hostname === 'string' && request.hostname.length <= 255)
      ) ||
      (request.operatingSystem !== 'WINDOWS' &&
        request.operatingSystem !== 'LINUX' &&
        request.operatingSystem !== 'MACOS' &&
        request.operatingSystem !== 'OTHER') ||
      !(
        request.installationId === undefined ||
        request.installationId === null ||
        /^[0-9a-f]{64}$/.test(request.installationId)
      ) ||
      ![request.osVersion, request.architecture, request.agentVersion].every(
        (value) => value === null || (typeof value === 'string' && value.length <= 255)
      )
    ) {
      throw new ApiError(
        'Revisa los datos del dispositivo e inténtalo de nuevo.',
        'INVALID_REQUEST'
      )
    }
    return parseDeviceRegistration(
      await apiRequest('/api/jremote/devices', {
        method: 'POST',
        body: JSON.stringify({
          ...request,
          deviceName: request.deviceName.trim(),
          hostname: request.hostname?.trim() || null
        })
      })
    )
  },

  async issueCredential(deviceId: string): Promise<NonNullable<DeviceRegistration['credential']>> {
    return parseCredential(
      await apiRequest(`/api/jremote/devices/${encodeURIComponent(deviceId)}/credentials`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Desktop reauthorization' })
      })
    )
  },

  async findById(id: string): Promise<BackendDevice> {
    const [devicePayload, favoritePayload] = await Promise.all([
      apiRequest(`/api/jremote/devices/${encodeURIComponent(id)}`),
      apiRequest('/api/jremote/favorites')
    ])
    const favoriteIds = parseFavorites(favoritePayload)
    const device = parseBackendDevice(devicePayload, false)
    return { ...device, favorite: favoriteIds.has(device.publicId) }
  }
}

export const connectionsService = {
  async start(deviceId: string): Promise<BackendSession> {
    return parseSession(
      await apiRequest('/api/jremote/sessions', {
        method: 'POST',
        body: JSON.stringify({ deviceId })
      })
    )
  },

  async get(id: string): Promise<BackendSession> {
    return parseSession(await apiRequest(`/api/jremote/sessions/${encodeURIComponent(id)}`))
  },

  async end(id: string): Promise<void> {
    await apiRequest(`/api/jremote/sessions/${encodeURIComponent(id)}/end`, {
      method: 'POST'
    })
  },

  signalingUrl(sessionId: string): string {
    const url = new URL(getApiBaseUrl())
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/jremote/signaling/${encodeURIComponent(sessionId)}/viewer`
    url.search = ''
    url.hash = ''
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return url.toString()
  }
}
