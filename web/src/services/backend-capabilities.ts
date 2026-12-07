import { ApiError } from './api-client'

export const backendCapabilities = {
  devices: true,
  remoteSessions: true,
  transferHistory: false,
  accountSettings: false
} as const

export type UnsupportedBackendFeature = keyof typeof backendCapabilities

export function unavailableBackendFeature(feature: UnsupportedBackendFeature): ApiError {
  const descriptions: Record<UnsupportedBackendFeature, string> = {
    devices: 'gestión de dispositivos',
    remoteSessions: 'sesiones remotas',
    transferHistory: 'historial de transferencias',
    accountSettings: 'ajustes de cuenta'
  }
  return new ApiError(
    `El backend Quarkus actual aún no implementa ${descriptions[feature]}.`,
    'FEATURE_UNAVAILABLE'
  )
}
