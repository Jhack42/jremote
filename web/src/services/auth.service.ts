import type { User } from '@/types/domain'
import { apiRequest, isRecord } from './api-client'

export interface RegistrationResult {
  message: string
  emailSent: boolean
}

function parseUser(value: unknown): User {
  if (!isRecord(value)) {
    throw new Error('El backend devolvió un perfil con formato no válido.')
  }
  const id = typeof value.id === 'number' && Number.isSafeInteger(value.id)
    ? String(value.id)
    : typeof value.id === 'string' && value.id.trim()
      ? value.id
      : null
  const email = value.correo
  const username = value.nombreUsuario
  if (
    !id ||
    typeof email !== 'string' ||
    typeof username !== 'string' ||
    typeof value.correoVerificado !== 'boolean' ||
    !Array.isArray(value.roles) ||
    !value.roles.every((role) => typeof role === 'string')
  ) {
    throw new Error('El backend devolvió un perfil con formato no válido.')
  }
  const nameParts = [value.nombre, value.apellido]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .map((part) => part.trim())
  return {
    id,
    name: nameParts.join(' ') || username,
    email,
    emailVerified: value.correoVerificado,
    roles: value.roles
  }
}

function successMessage(result: unknown, fallback: string): string {
  if (!isRecord(result) || result.success !== true) {
    throw new Error(isRecord(result) && typeof result.message === 'string' ? result.message : fallback)
  }
  return typeof result.message === 'string' ? result.message : fallback
}

export const authService = {
  async signIn(email: string, password: string): Promise<User> {
    const result = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password })
    })
    successMessage(result, 'El backend no confirmó el inicio de sesión.')
    if (!isRecord(result)) throw new Error('El backend devolvió una respuesta de autenticación no válida.')
    return parseUser(result.user)
  },

  async getCurrentUser(): Promise<User | null> {
    const result = await apiRequest('/api/auth/check')
    if (!isRecord(result) || typeof result.authenticated !== 'boolean') {
      throw new Error('El backend devolvió un estado de sesión no válido.')
    }
    return result.authenticated ? parseUser(result.user) : null
  },

  async signOut(): Promise<void> {
    const result = await apiRequest('/api/auth/logout', { method: 'POST' })
    successMessage(result, 'El backend no confirmó el cierre de sesión.')
  },

  async register(username: string, email: string, password: string): Promise<RegistrationResult> {
    const result = await apiRequest('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, email, password, terms: true })
    })
    const message = successMessage(result, 'El backend no confirmó el registro.')
    if (!isRecord(result) || typeof result.emailSent !== 'boolean') {
      throw new Error('El backend devolvió un estado de registro no válido.')
    }
    return { message, emailSent: result.emailSent }
  },

  async verifyEmail(token: string): Promise<string> {
    const query = new URLSearchParams({ token })
    const result = await apiRequest(`/api/auth/verify-email?${query}`)
    return successMessage(result, 'El backend no confirmó la verificación del correo.')
  },

  async resendVerification(email: string): Promise<string> {
    const result = await apiRequest('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email })
    })
    return successMessage(result, 'El backend no confirmó el reenvío del correo.')
  },

  async requestPasswordReset(email: string): Promise<string> {
    const result = await apiRequest('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    })
    return successMessage(result, 'El backend no confirmó la solicitud de recuperación.')
  },

  async isPasswordResetTokenValid(token: string): Promise<boolean> {
    const query = new URLSearchParams({ token })
    const result = await apiRequest(`/api/auth/validate-reset-token?${query}`)
    if (!isRecord(result) || result.success !== true || typeof result.valid !== 'boolean') {
      throw new Error('El backend devolvió un estado de recuperación no válido.')
    }
    return result.valid
  },

  async resetPassword(token: string, password: string, confirmPassword: string): Promise<string> {
    const result = await apiRequest('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password, confirmPassword })
    })
    return successMessage(result, 'El backend no confirmó el cambio de contraseña.')
  },

  async setPassword(password: string, confirmPassword: string): Promise<string> {
    const result = await apiRequest('/api/auth/set-password', {
      method: 'POST',
      body: JSON.stringify({ password, confirmPassword })
    })
    return successMessage(result, 'El backend no confirmó el establecimiento de la contraseña.')
  },

  async getGoogleAuthorizationUrl(): Promise<string> {
    const query = new URLSearchParams({ frontend_url: window.location.origin })
    const result = await apiRequest(`/api/auth/google/redirect?${query}`)
    if (!isRecord(result) || typeof result.redirect_url !== 'string') {
      throw new Error('El backend devolvió una URL de Google no válida.')
    }
    const redirectUrl = new URL(result.redirect_url)
    if (redirectUrl.origin !== 'https://accounts.google.com') {
      throw new Error('El backend devolvió un proveedor de autenticación inesperado.')
    }
    return redirectUrl.toString()
  }
}
