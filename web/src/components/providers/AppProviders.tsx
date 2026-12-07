'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Icon } from '@/components/ui/Icon'
import type { User } from '@/types/domain'
import { authService } from '@/services'
import { getApiBaseUrl, isApiError } from '@/services/api-client'

export type ThemePreference = 'light' | 'dark' | 'system'
type ToastKind = 'success' | 'error' | 'info'

interface ToastMessage {
  id: number
  message: string
  kind: ToastKind
}

interface AppContextValue {
  theme: ThemePreference
  setTheme: (theme: ThemePreference) => void
  user: User | null
  setUser: (user: User | null) => void
  authReady: boolean
  toast: (message: string, kind?: ToastKind) => void
}

const AppContext = createContext<AppContextValue | null>(null)
const themeStorageKey = 'jremote-theme'
const themeChangeEvent = 'jremote-theme-change'

function getThemeSnapshot(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(themeStorageKey)
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system'
  } catch {
    return 'system'
  }
}

function subscribeToTheme(listener: () => void): () => void {
  window.addEventListener('storage', listener)
  window.addEventListener(themeChangeEvent, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(themeChangeEvent, listener)
  }
}

function getServerThemeSnapshot(): ThemePreference {
  return 'system'
}

export function AppProviders({ children }: { children: ReactNode }): React.JSX.Element {
  const theme = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, getServerThemeSnapshot)
  const [user, setUserState] = useState<User | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [messages, setMessages] = useState<ToastMessage[]>([])
  const userChangeVersion = useRef(0)
  const sessionExpiryHandled = useRef(false)
  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    setMessages((items) => [...items.slice(-2), { id: Date.now(), message, kind }])
  }, [])
  const setUser = useCallback((value: User | null) => {
    userChangeVersion.current += 1
    setUserState(value)
    setAuthReady(true)
  }, [])
  const setTheme = useCallback((value: ThemePreference) => {
    document.documentElement.dataset.theme = value
    try {
      window.localStorage.setItem(themeStorageKey, value)
    } catch {
      toast('No se pudo guardar la preferencia de tema en este navegador.', 'error')
    }
    window.dispatchEvent(new Event(themeChangeEvent))
  }, [toast])
  const value = useMemo(
    () => ({ theme, setTheme, user, setUser, authReady, toast }),
    [theme, setTheme, user, setUser, authReady, toast]
  )

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    sessionExpiryHandled.current = false
    const handleSessionExpired = (): void => {
      if (!user || sessionExpiryHandled.current) return
      sessionExpiryHandled.current = true
      setUser(null)
      toast('Tu sesión expiró. Inicia sesión de nuevo para continuar.', 'error')
    }
    window.addEventListener('jremote:session-expired', handleSessionExpired)
    return () => window.removeEventListener('jremote:session-expired', handleSessionExpired)
  }, [setUser, toast, user])

  useEffect(() => {
    if (!messages.length) return
    const timer = window.setTimeout(
      () => setMessages((items) => items.slice(1)),
      4200
    )
    return () => window.clearTimeout(timer)
  }, [messages])

  useEffect(() => {
    let active = true
    const requestVersion = userChangeVersion.current
    const restoreSession = async (): Promise<void> => {
      try {
        if (!getApiBaseUrl()) return
        const currentUser = await authService.getCurrentUser()
        if (active && requestVersion === userChangeVersion.current) setUserState(currentUser)
      } catch (error) {
        if (active && requestVersion === userChangeVersion.current && !(isApiError(error) && error.status === 401)) {
          toast(error instanceof Error ? error.message : 'No se pudo verificar la sesión.', 'error')
        }
      } finally {
        if (active) setAuthReady(true)
      }
    }
    void restoreSession()
    return () => { active = false }
  }, [toast])

  return (
    <AppContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">
        {messages.map((item) => (
          <div className={`toast toast-${item.kind}`} key={item.id} role="status">
            <span className="toast-icon">
              <Icon name={item.kind === 'success' ? 'check' : item.kind === 'error' ? 'close' : 'server'} size={16} />
            </span>
            <span>{item.message}</span>
            <button
              className="icon-button toast-close"
              onClick={() => setMessages((current) => current.filter((entry) => entry.id !== item.id))}
              aria-label="Cerrar notificación"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  )
}

export function useAppContext(): AppContextValue {
  const context = useContext(AppContext)
  if (!context) throw new Error('useAppContext debe usarse dentro de AppProviders.')
  return context
}
