import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Connection,
  Device,
  LanDevice,
  LocalDeviceInfo,
  PageId,
  RemoteSession,
  UpdateInstallResult,
  UpdateState,
  User
} from './types'
import { AppShell } from './components/AppShell'
import { ConnectDialog } from './components/ConnectDialog'
import { DeviceRegistrationDialog } from './components/DeviceRegistrationDialog'
import { Icon } from './components/Icon'
import { connectionService } from './services'
import { SignInPage } from './pages/SignInPage'
import { SystemService } from './services/systemService'
import { UpdateService } from './services/updateService'
import { HomePage } from './pages/HomePage'
import { DevicesPage } from './pages/DevicesPage'
import { LibraryPage } from './pages/LibraryPage'
import { SessionPage } from './pages/SessionPage'
import { SettingsPage } from './pages/SettingsPage'
import { TransfersPage } from './pages/TransfersPage'
import {
  authService,
  ApiError,
  devicesService,
  type DeviceRegistration,
  type DeviceRegistrationRequest
} from './services/backendApi'
import { BackendOfflineBanner } from './components/BackendOfflineBanner'
import { UpdateNotification } from './components/UpdateNotification'

type Theme = 'dark' | 'light' | 'system'
interface Toast {
  message: string
  type: 'success' | 'error' | 'info'
}

function readTheme(): Theme {
  const saved = window.localStorage.getItem('jremote-theme')
  return saved === 'light' || saved === 'system' ? saved : 'dark'
}

function App(): React.JSX.Element {
  const [activePage, setActivePage] = useState<PageId>('home')
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [devices, setDevices] = useState<Device[]>([])
  const [lanDevices, setLanDevices] = useState<LanDevice[]>([])
  const [localDevice, setLocalDevice] = useState<LocalDeviceInfo | null>(null)
  const [loadingDevices, setLoadingDevices] = useState(true)
  const [lookingUp, setLookingUp] = useState(false)
  const [authDevice, setAuthDevice] = useState<Device | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [deviceRegistrationOpen, setDeviceRegistrationOpen] = useState(false)
  const [deviceRegistration, setDeviceRegistration] = useState<DeviceRegistration | null>(null)
  const [deviceRegistrationBusy, setDeviceRegistrationBusy] = useState(false)
  const [deviceRegistrationError, setDeviceRegistrationError] = useState<string | null>(null)
  const [session, setSession] = useState<RemoteSession | null>(null)
  const [account, setAccount] = useState<User | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [signInOpen, setSignInOpen] = useState(false)
  const [backendAvailable, setBackendAvailable] = useState(false)
  const [backendError, setBackendError] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(true)
  const [recent, setRecent] = useState<Connection[]>([])
  const [toast, setToast] = useState<Toast | null>(null)
  const [updateState, setUpdateState] = useState<UpdateState | null>(null)
  const [updateNotificationOpen, setUpdateNotificationOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const accountRef = useRef<User | null>(null)
  const authRevisionRef = useRef(0)
  const authInitializationRef = useRef<Promise<void> | null>(null)
  const deviceRegistrationRequestRef = useRef(false)
  const dismissedUpdateVersionRef = useRef<string | null>(null)

  const notify = useCallback((message: string, type: Toast['type'] = 'info'): void => {
    setToast({ message, type })
  }, [])
  const updateAccount = useCallback((user: User | null): void => {
    accountRef.current = user
    setAccount(user)
  }, [])
  const reportRemoteError = useCallback(
    (message: string): void => notify(message, 'error'),
    [notify]
  )

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('jremote-theme', theme)
  }, [theme])

  useEffect(() => {
    let active = true
    const updates = new UpdateService()
    const applyState = (next: UpdateState): void => {
      if (!active) return
      setUpdateState((current) => (current && current.sequence > next.sequence ? current : next))
    }

    let unsubscribe = (): void => {}
    try {
      unsubscribe = updates.onState(applyState)
      void updates
        .getState()
        .then(applyState)
        .catch((error: unknown) => {
          if (active) {
            notify(
              error instanceof Error ? error.message : 'No se pudo consultar el actualizador.',
              'error'
            )
          }
        })
    } catch (error) {
      window.setTimeout(() => {
        if (active) {
          notify(
            error instanceof Error ? error.message : 'El actualizador no está disponible.',
            'error'
          )
        }
      }, 0)
    }
    return () => {
      active = false
      unsubscribe()
    }
  }, [notify])

  useEffect(() => {
    const version = updateState?.availableVersion
    if (
      updateState?.status === 'update-available' &&
      version &&
      dismissedUpdateVersionRef.current !== version
    ) {
      setUpdateNotificationOpen(true)
    }
  }, [updateState?.availableVersion, updateState?.status])

  useEffect(() => {
    let active = true
    const refreshLocalDevice = async (): Promise<void> => {
      try {
        const info = await new SystemService().getLocalDeviceInfo()
        if (active) setLocalDevice(info)
      } catch (error) {
        if (active) {
          notify(
            error instanceof Error ? error.message : 'No se pudo consultar el agente local.',
            'error'
          )
        }
      }
    }

    const unsubscribe = window.jremote?.onAgentEvent((event) => {
      void refreshLocalDevice()
      if (event.type === 'error' && event.message) notify(event.message, 'error')
      const lanDevice = event.data
      if (event.type === 'lan-device' && lanDevice?.status === 'removed') {
        const id = lanDevice.id
        if (typeof id === 'string') {
          setLanDevices((current) => current.filter((device) => device.id !== id))
        }
      } else if (event.type === 'lan-device' && isLanDevice(lanDevice)) {
        setLanDevices((current) => {
          const updated = current.filter((device) => device.id !== lanDevice.id)
          return [...updated, lanDevice].sort((left, right) => left.name.localeCompare(right.name))
        })
      }
    })
    void refreshLocalDevice()
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [notify])

  useEffect(() => {
    let active = true
    if (!authInitializationRef.current) {
      const url = new URL(window.location.href)
      const oauthCode = url.searchParams.get('oauth_code')
      const oauthError = url.searchParams.get('oauth_error')
      if (oauthCode || oauthError) {
        url.searchParams.delete('oauth_code')
        url.searchParams.delete('oauth_error')
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
      }
      authInitializationRef.current = (async (): Promise<void> => {
        try {
          const cachedUser = await authService.restoreStoredSession()
          if (cachedUser) updateAccount(cachedUser)
        } catch (error) {
          setAuthError(
            error instanceof Error
              ? error.message
              : 'No se pudo recuperar la sesión guardada de JRemote.'
          )
        }

        if (oauthError) {
          setAuthError(oauthError)
          setSignInOpen(true)
        }
        if (oauthCode) {
          try {
            const user = await authService.exchangeGoogleCode(oauthCode)
            updateAccount(user)
            setSignInOpen(false)
            setBackendAvailable(true)
            setBackendError(null)
            try {
              await authService.persistSession(user)
            } catch (error) {
              notify(
                error instanceof Error
                  ? `Sesión iniciada, pero no se pudo guardar localmente: ${error.message}`
                  : 'Sesión iniciada, pero no se pudo guardar de forma segura.',
                'error'
              )
            }
          } catch (error) {
            setBackendAvailable(false)
            setBackendError(
              error instanceof Error ? error.message : 'No se pudo contactar con JRemote.'
            )
            setAuthError(
              error instanceof Error ? error.message : 'No se pudo completar el acceso con Google.'
            )
          }
        }
      })()
    }
    void authInitializationRef.current.then(
      () => {
        if (active) setAuthReady(true)
      },
      (error: unknown) => {
        if (active) {
          setAuthError(
            error instanceof Error ? error.message : 'No se pudo inicializar la sesión de JRemote.'
          )
          setAuthReady(true)
        }
      }
    )
    return () => {
      active = false
    }
  }, [notify, updateAccount])

  useEffect(() => {
    const handleSessionExpired = (): void => {
      authRevisionRef.current += 1
      updateAccount(null)
      setDeviceRegistrationOpen(false)
      setDeviceRegistration(null)
      setDeviceRegistrationError(null)
      setSession(null)
      setDevices([])
      setAuthError('Tu sesión expiró. Inicia sesión de nuevo.')
      void authService.clearStoredSession().catch((error: unknown) => {
        notify(
          error instanceof Error ? error.message : 'No se pudo borrar la sesión guardada.',
          'error'
        )
      })
    }
    window.addEventListener('jremote:session-expired', handleSessionExpired)
    return () => window.removeEventListener('jremote:session-expired', handleSessionExpired)
  }, [notify, updateAccount])

  useEffect(() => {
    if (!authReady) return
    let active = true
    let timer: number | undefined
    const checkSession = async (): Promise<void> => {
      const authRevision = authRevisionRef.current
      try {
        const user = await authService.getCurrentUser()
        if (!active || authRevision !== authRevisionRef.current) return
        setBackendAvailable(true)
        setBackendError(null)
        if (user) {
          const previousUser = accountRef.current
          const changed =
            !previousUser ||
            previousUser.email !== user.email ||
            previousUser.name !== user.name ||
            previousUser.avatar !== user.avatar
          updateAccount(changed ? user : previousUser)
          if (changed) {
            setAuthError(null)
            try {
              await authService.persistSession(user)
            } catch (error) {
              if (active) {
                notify(
                  error instanceof Error
                    ? `Sesión activa, pero no se pudo guardar localmente: ${error.message}`
                    : 'No se pudo guardar de forma segura la sesión.',
                  'error'
                )
              }
            }
          }
        } else {
          const hadAccount = accountRef.current !== null
          updateAccount(null)
          setDeviceRegistrationOpen(false)
          setDeviceRegistration(null)
          setDeviceRegistrationError(null)
          setSession(null)
          setDevices([])
          if (hadAccount) setAuthError('Tu sesión ya no es válida. Inicia sesión de nuevo.')
          try {
            await authService.clearStoredSession()
          } catch (error) {
            if (active) {
              notify(
                error instanceof Error ? error.message : 'No se pudo borrar la sesión guardada.',
                'error'
              )
            }
          }
        }
      } catch (error) {
        if (active) {
          setBackendAvailable(false)
          setBackendError(
            error instanceof Error ? error.message : 'No se pudo validar la sesión con JRemote.'
          )
        }
      } finally {
        if (active) timer = window.setTimeout(() => void checkSession(), 10_000)
      }
    }

    void checkSession()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [authReady, notify, updateAccount])

  useEffect(() => {
    if (!account || !backendAvailable) return
    let active = true
    const load = async (): Promise<void> => {
      setLoadingDevices(true)
      try {
        const [deviceList, systemInfo] = await Promise.all([
          connectionService.listDevices(),
          new SystemService().getLocalDeviceInfo()
        ])
        if (active) {
          setDevices(deviceList)
          setLocalDevice(systemInfo)
          setBackendAvailable(true)
        }
      } catch (error) {
        if (active) {
          if (
            error instanceof ApiError &&
            ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)
          ) {
            setBackendAvailable(false)
            setBackendError(
              error instanceof Error ? error.message : 'No se pudieron cargar los dispositivos.'
            )
          }
          notify(
            error instanceof Error ? error.message : 'No se pudieron cargar los dispositivos.',
            'error'
          )
        }
      } finally {
        if (active) setLoadingDevices(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [account, backendAvailable, notify])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const startLookup = async (id: string): Promise<void> => {
    setLookingUp(true)
    try {
      const device = await connectionService.prepare(id)
      setConnectionError(null)
      setAuthDevice(device)
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'No se pudo consultar el dispositivo.',
        'error'
      )
    } finally {
      setLookingUp(false)
    }
  }

  const startFromCard = (device: Device): void => {
    if (device.status !== 'online') {
      notify(
        device.status === 'offline'
          ? 'Este dispositivo está desconectado.'
          : 'Este dispositivo está ocupado.',
        'error'
      )
      return
    }
    setConnectionError(null)
    setAuthDevice(device)
  }

  const authenticate = async (): Promise<void> => {
    if (!authDevice) return
    setConnectionBusy(true)
    setConnectionError(null)
    try {
      const createdSession = await connectionService.connectDevice(authDevice)
      setRecent((items) => [
        {
          id: createdSession.id,
          deviceId: authDevice.id,
          deviceName: authDevice.name,
          startedAt: createdSession.startedAt,
          duration: '—',
          status: 'connected',
          type: 'WebRTC'
        },
        ...items
      ])
      setSession(createdSession)
      setAuthDevice(null)
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'No se pudo iniciar la sesión.')
    } finally {
      setConnectionBusy(false)
    }
  }

  const disconnect = async (): Promise<void> => {
    if (session) {
      try {
        await connectionService.endSession(session.id)
      } catch (error) {
        notify(
          error instanceof Error ? error.message : 'No se pudo cerrar la sesión en el backend.',
          'error'
        )
      }
    }
    setSession(null)
    setActivePage('home')
  }

  const checkForUpdates = async (): Promise<UpdateState> => new UpdateService().check()

  const downloadUpdate = async (): Promise<void> => new UpdateService().download()

  const installUpdate = async (allowActiveSessions: boolean): Promise<UpdateInstallResult> => {
    if (session && !allowActiveSessions) {
      return {
        status: 'confirmation-required',
        activeSessionCount: 1,
        source: 'renderer'
      }
    }
    if (session) {
      await connectionService.endSession(session.id)
      setSession(null)
      setActivePage('home')
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
      })
      return new UpdateService().install(false)
    }
    return new UpdateService().install(allowActiveSessions)
  }

  const dismissUpdateNotification = (): void => {
    if (updateState?.availableVersion) {
      dismissedUpdateVersionRef.current = updateState.availableVersion
    }
    setUpdateNotificationOpen(false)
  }

  const signIn = async (email: string, password: string): Promise<void> => {
    authRevisionRef.current += 1
    setAuthBusy(true)
    setAuthError(null)
    try {
      const user = await authService.signIn(email, password)
      updateAccount(user)
      setSignInOpen(false)
      setBackendAvailable(true)
      setBackendError(null)
      setAuthError(null)
      try {
        await authService.persistSession(user)
      } catch (error) {
        notify(
          error instanceof Error
            ? `Sesión iniciada, pero no se pudo guardar localmente: ${error.message}`
            : 'Sesión iniciada, pero no se pudo guardar de forma segura.',
          'error'
        )
      }
    } catch (error) {
      if (error instanceof ApiError && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)) {
        setBackendAvailable(false)
        setBackendError(error.message)
      }
      setAuthError(error instanceof Error ? error.message : 'No se pudo iniciar sesión.')
    } finally {
      setAuthBusy(false)
    }
  }

  const signInWithGoogle = async (): Promise<void> => {
    setAuthBusy(true)
    setAuthError(null)
    try {
      const redirectUrl = await authService.getGoogleAuthorizationUrl()
      window.open(redirectUrl, '_blank', 'noopener,noreferrer')
    } catch (error) {
      if (error instanceof ApiError && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)) {
        setBackendAvailable(false)
        setBackendError(error.message)
      }
      setAuthError(error instanceof Error ? error.message : 'No se pudo iniciar sesión con Google.')
    } finally {
      setAuthBusy(false)
    }
  }

  const signOut = async (): Promise<void> => {
    authRevisionRef.current += 1
    try {
      await authService.signOut()
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'No se pudo cerrar la sesión de la cuenta.',
        'error'
      )
    } finally {
      updateAccount(null)
      setDeviceRegistrationOpen(false)
      setDeviceRegistration(null)
      setDeviceRegistrationError(null)
      setSession(null)
      setDevices([])
    }
  }

  const toggleFavorite = (id: string): void => {
    setDevices((items) =>
      items.map((device) => (device.id === id ? { ...device, favorite: !device.favorite } : device))
    )
  }

  const copyLocalId = async (): Promise<void> => {
    if (!localDevice?.id) {
      notify('La identidad LAN de este equipo todavía no está disponible.', 'info')
      return
    }
    try {
      await navigator.clipboard.writeText(localDevice.id)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      notify('No se pudo copiar el identificador.', 'error')
    }
  }

  const pendingFeature = (feature: string): void => {
    notify(`${feature}: pendiente de integración. Esta acción no se ha ejecutado.`, 'info')
  }

  const openDeviceRegistration = (): void => {
    if (!backendAvailable) {
      notify('Conéctate al backend para registrar un dispositivo.', 'error')
      return
    }
    if (!account) {
      setSignInOpen(true)
      return
    }
    setDeviceRegistration(null)
    setDeviceRegistrationError(null)
    setDeviceRegistrationOpen(true)
  }

  const registerDevice = async (request: DeviceRegistrationRequest): Promise<void> => {
    if (deviceRegistrationRequestRef.current) return
    deviceRegistrationRequestRef.current = true
    setDeviceRegistrationBusy(true)
    setDeviceRegistrationError(null)
    try {
      const result = await devicesService.register(request)
      if (!accountRef.current) return
      setDeviceRegistration(result)
      try {
        setDevices(await connectionService.listDevices())
      } catch (error) {
        notify(
          error instanceof Error
            ? `El dispositivo se registró, pero no se pudo actualizar el listado: ${error.message}`
            : 'El dispositivo se registró, pero no se pudo actualizar el listado.',
          'error'
        )
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'No se pudo registrar el dispositivo.'
      setDeviceRegistrationError(message)
      if (error instanceof ApiError && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)) {
        setBackendAvailable(false)
        setBackendError(message)
      }
    } finally {
      deviceRegistrationRequestRef.current = false
      setDeviceRegistrationBusy(false)
    }
  }

  const closeDeviceRegistration = (): void => {
    if (deviceRegistrationBusy) return
    setDeviceRegistrationOpen(false)
    setDeviceRegistration(null)
    setDeviceRegistrationError(null)
  }

  const copyDeviceCredential = async (token: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(token)
      notify('Credencial copiada. Guárdala para vincular el agente.')
    } catch {
      notify('No se pudo copiar la credencial. Selecciónala y cópiala manualmente.', 'error')
    }
  }

  const page = (): React.JSX.Element => {
    switch (activePage) {
      case 'home':
        return (
          <HomePage
            devices={devices}
            localDevice={localDevice}
            recentDevices={recent
              .map((item) => devices.find((device) => device.id === item.deviceId))
              .filter((item): item is Device => Boolean(item))}
            onConnectId={(id) => void startLookup(id)}
            onConnectDevice={startFromCard}
            onToggleFavorite={toggleFavorite}
            onNavigate={setActivePage}
            loading={backendAvailable && (loadingDevices || lookingUp)}
            onCopyId={() => void copyLocalId()}
            copied={copied}
            backendAvailable={backendAvailable}
          />
        )
      case 'devices':
        return (
          <DevicesPage
            devices={devices}
            lanDevices={lanDevices}
            loading={backendAvailable && loadingDevices}
            onConnect={startFromCard}
            onToggleFavorite={toggleFavorite}
            onAddDevice={openDeviceRegistration}
          />
        )
      case 'recent':
        return (
          <LibraryPage
            title="Conexiones recientes"
            subtitle="Historial de las sesiones iniciadas desde este equipo."
            devices={devices}
            recent={recent}
            onConnect={startFromCard}
            onToggleFavorite={toggleFavorite}
          />
        )
      case 'favorites':
        return (
          <LibraryPage
            title="Favoritos"
            subtitle="Tus dispositivos de acceso frecuente, siempre a mano."
            devices={devices}
            recent={recent}
            favoritesOnly
            onConnect={startFromCard}
            onToggleFavorite={toggleFavorite}
          />
        )
      case 'transfers':
        return <TransfersPage onPending={pendingFeature} />
      case 'settings':
        return (
          <SettingsPage
            theme={theme}
            onThemeChange={setTheme}
            localDevice={localDevice}
            confirmDisconnect={confirmDisconnect}
            onConfirmDisconnectChange={setConfirmDisconnect}
            onNotify={notify}
            backendAvailable={backendAvailable}
            updateState={updateState}
            onCheckUpdates={checkForUpdates}
            onDownloadUpdate={downloadUpdate}
            onShowUpdateNotification={() => setUpdateNotificationOpen(true)}
          />
        )
    }
  }

  if (session)
    return (
      <>
        {!backendAvailable && <BackendOfflineBanner hasSavedSession detail={backendError} />}
        <SessionPage
          session={session}
          confirmDisconnect={confirmDisconnect}
          onDisconnect={disconnect}
          onError={reportRemoteError}
          onPending={pendingFeature}
        />
        <UpdateNotification
          open={updateNotificationOpen}
          state={updateState}
          onDismiss={dismissUpdateNotification}
          onDownload={downloadUpdate}
          onInstall={installUpdate}
        />
        {toast && <ToastView toast={toast} onClose={() => setToast(null)} />}
      </>
    )

  return (
    <AppShell
      activePage={activePage}
      onNavigate={setActivePage}
      theme={theme}
      onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      user={account}
      backendAvailable={backendAvailable}
      backendError={backendError}
      onSignIn={() => setSignInOpen(true)}
      onSignOut={() => void signOut()}
    >
      {page()}
      <UpdateNotification
        open={updateNotificationOpen}
        state={updateState}
        onDismiss={dismissUpdateNotification}
        onDownload={downloadUpdate}
        onInstall={installUpdate}
      />
      {authDevice && (
        <ConnectDialog
          device={authDevice}
          busy={connectionBusy}
          error={connectionError}
          onClose={() => {
            if (!connectionBusy) setAuthDevice(null)
          }}
          onConnect={() => void authenticate()}
        />
      )}
      {deviceRegistrationOpen && (
        <DeviceRegistrationDialog
          localDevice={localDevice}
          registration={deviceRegistration}
          busy={deviceRegistrationBusy}
          error={deviceRegistrationError}
          onClose={closeDeviceRegistration}
          onRegister={registerDevice}
          onCopyCredential={(token) => void copyDeviceCredential(token)}
        />
      )}
      {signInOpen && (
        <SignInPage
          busy={authBusy}
          error={authError}
          backendAvailable={backendAvailable}
          backendError={backendError}
          onSignIn={signIn}
          onGoogleSignIn={signInWithGoogle}
          modal
          onClose={() => {
            if (!authBusy) setSignInOpen(false)
          }}
        />
      )}
      {toast && <ToastView toast={toast} onClose={() => setToast(null)} />}
    </AppShell>
  )
}

function isLanDevice(
  value: Record<string, unknown> | undefined
): value is Record<string, unknown> & LanDevice {
  if (!value) return false
  const operatingSystem = value.operatingSystem
  return (
    typeof value.id === 'string' &&
    /^[\da-f]{64}$/i.test(value.id) &&
    typeof value.name === 'string' &&
    (operatingSystem === 'Windows' ||
      operatingSystem === 'macOS' ||
      operatingSystem === 'Linux' ||
      operatingSystem === 'Unknown') &&
    typeof value.ipAddress === 'string' &&
    (value.status === 'online' || value.status === 'offline') &&
    typeof value.lastSeenMs === 'number' &&
    Number.isFinite(value.lastSeenMs) &&
    typeof value.protocolVersion === 'number' &&
    Number.isInteger(value.protocolVersion) &&
    typeof value.fingerprint === 'string' &&
    value.fingerprint === value.id
  )
}

function ToastView({ toast, onClose }: { toast: Toast; onClose: () => void }): React.JSX.Element {
  return (
    <div className={`toast toast-${toast.type}`} role="status">
      <span className="toast-icon">
        <Icon
          name={toast.type === 'success' ? 'check' : toast.type === 'error' ? 'close' : 'monitor'}
          size={16}
        />
      </span>
      <span>{toast.message}</span>
      <button className="icon-button" onClick={onClose} aria-label="Cerrar notificación">
        <Icon name="close" size={15} />
      </button>
    </div>
  )
}

export default App
