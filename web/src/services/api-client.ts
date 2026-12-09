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

const requestTimeoutMs = 15_000

function isLoopbackHostname(hostname: string): boolean {
  const normalizedHostname = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return normalizedHostname === 'localhost'
    || normalizedHostname === '::1'
    || normalizedHostname.startsWith('127.')
}

export function getApiBaseUrl(): string | null {
  const configuredUrl = process.env.NEXT_PUBLIC_API_URL?.trim()
  if (!configuredUrl) return null

  let url: URL
  try {
    url = new URL(configuredUrl)
  } catch {
    throw new ApiError('NEXT_PUBLIC_API_URL no contiene una URL válida.', 'INVALID_API_URL')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError('El servidor debe usar HTTP o HTTPS.', 'INVALID_API_URL')
  }

  if (
    typeof window !== 'undefined' &&
    (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
    isLoopbackHostname(url.hostname) &&
    !isLoopbackHostname(window.location.hostname)
  ) {
    url.hostname = window.location.hostname
  }

  return url.toString().replace(/\/+$/, '')
}

export async function apiRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const baseUrl = getApiBaseUrl()
  if (!baseUrl) {
    throw new ApiError(
      'Configura NEXT_PUBLIC_API_URL (Web) o la URL del backend en Ajustes > Conexión (Desktop) para conectar con JRemote.',
      'API_NOT_CONFIGURED'
    )
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMs)
  try {
    const response = await fetch(`${baseUrl}${normalizedPath}`, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers
      }
    })
    if (!response.ok) {
      if (
        response.status === 401 &&
        !normalizedPath.startsWith('/api/auth/') &&
        typeof window !== 'undefined'
      ) {
        window.dispatchEvent(new Event('jremote:session-expired'))
      }
      let body: unknown = null
      try {
        body = await response.json() as unknown
      } catch {
        if (controller.signal.aborted) {
          throw new ApiError('La solicitud al backend agotó el tiempo de espera.', 'REQUEST_TIMEOUT')
        }
      }
      const message = isRecord(body) && typeof body.message === 'string'
        ? body.message
        : `El servidor respondió con el estado ${response.status}.`
      throw new ApiError(message, 'API_ERROR', response.status)
    }

    if (response.status === 204) return null

    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('application/json')) {
      throw new ApiError('El servidor devolvió una respuesta que no es JSON.', 'INVALID_RESPONSE')
    }
    try {
      return await response.json() as unknown
    } catch {
      if (controller.signal.aborted) {
        throw new ApiError('La solicitud al backend agotó el tiempo de espera.', 'REQUEST_TIMEOUT')
      }
      throw new ApiError('El servidor devolvió JSON no válido.', 'INVALID_RESPONSE')
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (controller.signal.aborted) {
      throw new ApiError('La solicitud al backend agotó el tiempo de espera.', 'REQUEST_TIMEOUT')
    }
    throw new ApiError(
      error instanceof Error
        ? `No se pudo contactar con el servidor: ${error.message}`
        : 'No se pudo contactar con el servidor JRemote.',
      'NETWORK_ERROR'
    )
  } finally {
    clearTimeout(timeout)
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Ha ocurrido un error inesperado.'
}
