import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Connection,
  Device,
  DesktopBackendStatus,
  AgentProcessState,
  LanDevice,
  LanAccessRequest,
  LanHost,
  LocalDeviceInfo,
  PageId,
  RemoteSession,
  UpdateInstallResult,
  UpdateState,
  User
} from './types'
import { AppShell } from './components/AppShell'
import { ConnectDialog } from './components/ConnectDialog'
import { LanAccessRequestDialog } from './components/LanAccessRequestDialog'
import { DeviceRegistrationDialog } from './components/DeviceRegistrationDialog'
import { RemoteAccessDialog } from './components/RemoteAccessDialog'
import { connectionService } from './services'
import { SignInPage } from './pages/SignInPage'
import { SystemService } from './services/systemService'
import { UpdateService } from './services/updateService'
import { findCurrentDevice } from './services/deviceIdentity'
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
  getConfiguredBackendOrigin,
  initializeBackendApi,
  type DeviceRegistration,
  type DeviceRegistrationRequest
} from './services/backendApi'
import { BackendOfflineBanner } from './components/BackendOfflineBanner'
import { UpdateNotification } from './components/UpdateNotification'
import { useInsecureHttpWarning } from './components/InsecureHttpWarning'
import { sileo, Toaster } from 'sileo'

type Theme = 'dark' | 'light' | 'system'

function desktopBackendStatusFromError(error: unknown): DesktopBackendStatus {
  if (!(error instanceof ApiError)) return 'SERVER_ERROR'
  if (
    error.code === 'NETWORK_ERROR' ||
    error.code === 'REQUEST_TIMEOUT' ||
    error.code === 'API_NOT_CONFIGURED' ||
    error.code === 'INVALID_API_URL'
  ) {
    return 'OFFLINE'
  }
  if (error.status === 401) return 'AUTHENTICATION_REQUIRED'
  if (error.status !== undefined && error.status >= 500) return 'SERVER_ERROR'
  return 'ONLINE'
}

function readTheme(): Theme {
  const saved = window.localStorage.getItem('jremote-theme')
  return saved === 'light' || saved === 'system' ? saved : 'dark'
}

function deviceAuthorizationPromptKey(installationId: string): string {
  return `jremote-device-authorization-deferred:${installationId}`
}

function agentDiagnosticExplanation(agentState: AgentProcessState | null): string {
  switch (agentState?.backendState.authentication) {
    case 'ENROLLMENT_REQUIRED':
      return 'El agente Rust no tiene una credencial guardada para este backend. El estado ONLINE del backend solo confirma que Desktop puede acceder a la API; el agente aún debe vincularse. Autoriza o vuelve a vincular este equipo desde JRemote Desktop.'
    case 'AUTHENTICATION_REQUIRED':
      return 'El backend rechazó la credencial del agente. Vuelve a autorizar o vincular este equipo desde JRemote Desktop.'
    case 'REGISTERED':
      if (agentState.backendState.connection === 'OFFLINE') {
        return 'El agente tiene una credencial, pero no logra comunicarse con el backend. Comprueba que la dirección configurada sea accesible desde este PC y que el firewall o la red no bloqueen la conexión.'
      }
      if (agentState.backendState.connection === 'SERVER_ERROR') {
        return 'El agente tiene credencial, pero el backend respondió con un error temporal o de servidor. Revisa el servicio backend y sus registros.'
      }
      return 'El agente tiene credencial registrada. Revisa los diagnósticos recientes por si hay un error intermitente.'
    default:
      return 'El agente todavía está comprobando la conexión y la autorización con el backend.'
  }
}

function App(): React.JSX.Element {
  const [activePage, setActivePage] = useState<PageId>('home')
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [devices, setDevices] = useState<Device[]>([])
  const [lanDevices, setLanDevices] = useState<LanDevice[]>([])
  const [lanHosts, setLanHosts] = useState<LanHost[]>([])
  const [pendingLanSessionRequests, setPendingLanSessionRequests] = useState<LanAccessRequest[]>([])
  const [pendingLanControlRequests, setPendingLanControlRequests] = useState<LanAccessRequest[]>([])
  const [lanRequestBusyId, setLanRequestBusyId] = useState<string | null>(null)
  const [localDevice, setLocalDevice] = useState<LocalDeviceInfo | null>(null)
  const [agentState, setAgentState] = useState<AgentProcessState | null>(null)
  const [loadingDevices, setLoadingDevices] = useState(true)
  const [lookingUp, setLookingUp] = useState(false)
  const [authDevice, setAuthDevice] = useState<Device | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [deviceRegistrationOpen, setDeviceRegistrationOpen] = useState(false)
  const [deviceRegistration, setDeviceRegistration] = useState<DeviceRegistration | null>(null)
  const [deviceEnrollmentComplete, setDeviceEnrollmentComplete] = useState(false)
  const [deviceRegistrationBusy, setDeviceRegistrationBusy] = useState(false)
  const [deviceRegistrationError, setDeviceRegistrationError] = useState<string | null>(null)
  const [remoteAccessDialogOpen, setRemoteAccessDialogOpen] = useState(false)
  const [remoteAccessBusy, setRemoteAccessBusy] = useState(false)
  const [remoteAccessError, setRemoteAccessError] = useState<string | null>(null)
  const [session, setSession] = useState<RemoteSession | null>(null)
  const [account, setAccount] = useState<User | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [signInOpen, setSignInOpen] = useState(false)
  const [backendStatus, setBackendStatus] = useState<DesktopBackendStatus>('CONNECTING')
  const backendAvailable = backendStatus === 'ONLINE' || backendStatus === 'AUTHENTICATION_REQUIRED'
  const [backendError, setBackendError] = useState<string | null>(null)
  const [backendUrl, setBackendUrl] = useState('')
  const [backendConfigError, setBackendConfigError] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(true)
  const [recent, setRecent] = useState<Connection[]>([])
  const [updateState, setUpdateState] = useState<UpdateState | null>(null)
  const [updateNotificationOpen, setUpdateNotificationOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const accountRef = useRef<User | null>(null)
  const authRevisionRef = useRef(0)
  const authInitializationRef = useRef<Promise<void> | null>(null)
  const deviceRegistrationRequestRef = useRef(false)
  const authorizationPromptHandledForRef = useRef<string | null>(null)
  const remoteAccessPromptHandledForRef = useRef<string | null>(null)
  const pendingRemoteAccessConsentForRef = useRef<string | null>(null)
  const pendingRemoteAccessSetupForRef = useRef<string | null>(null)
  const dismissedUpdateVersionRef = useRef<string | null>(null)

  const notify = useCallback(
    (message: string, type: 'success' | 'error' | 'info' = 'info'): void => {
      if (type === 'error') {
        sileo.error({
          title: 'Error de JRemote',
          description: message,
          duration: 10000,
          button: {
            title: 'Copiar error',
            onClick: () => {
              void (async () => {
                try {
                  if (!navigator.clipboard?.writeText) {
                    throw new Error('El portapapeles no está disponible en esta ventana.')
                  }
                  await navigator.clipboard.writeText(message)
                  sileo.success({ title: 'Error copiado al portapapeles.', duration: 3000 })
                } catch (error) {
                  console.error('[JRemote] No se pudo copiar el error de la notificación.', error)
                  sileo.info({
                    title: 'No se pudo copiar el error',
                    description:
                      error instanceof Error
                        ? error.message
                        : 'El portapapeles no está disponible.',
                    duration: 5000
                  })
                }
              })()
            }
          }
        })
        return
      }

      const options = { title: message, duration: 4200 }
      if (type === 'success') sileo.success(options)
      else sileo.info(options)
    },
    []
  )
  const toaster = <Toaster position="top-center" theme={theme} />
  useInsecureHttpWarning(backendUrl)

  const updateAccount = useCallback((user: User | null): void => {
    accountRef.current = user
    setAccount(user)
  }, [])
  const setAgentRemoteAccess = useCallback(async (allowed: boolean): Promise<void> => {
    if (!window.jremote) throw new Error('El agente de escritorio no está disponible.')
    setAgentState(await window.jremote.setAgentRemoteAccess(allowed))
  }, [])
  const saveBackendUrl = useCallback(
    async (url: string): Promise<void> => {
      if (!window.jremote) throw new Error('La aplicación de escritorio no está disponible.')
      const savedUrl = await window.jremote.saveBackendUrl(url)
      if (savedUrl === backendUrl) {
        setBackendConfigError(null)
        return
      }
      try {
        await authService.clearStoredSession()
      } catch (error) {
        notify(
          error instanceof Error
            ? `Backend actualizado, pero no se pudo borrar la sesión anterior: ${error.message}`
            : 'Backend actualizado, pero no se pudo borrar la sesión anterior.',
          'error'
        )
      }
      window.setTimeout(() => window.location.reload(), 750)
    },
    [backendUrl, notify]
  )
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
    let refreshingDevices = false
    let lastDeviceRefreshError: string | null = null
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
    const refreshBackendDevices = async (): Promise<void> => {
      if (!accountRef.current || refreshingDevices) return
      refreshingDevices = true
      try {
        const deviceList = await connectionService.listDevices()
        if (active && accountRef.current) {
          setDevices(deviceList)
          lastDeviceRefreshError = null
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'No se pudo actualizar el estado del dispositivo.'
        if (active && accountRef.current && message !== lastDeviceRefreshError) {
          lastDeviceRefreshError = message
          notify(`No se pudo actualizar el estado de los dispositivos: ${message}`, 'error')
        }
      } finally {
        refreshingDevices = false
      }
    }
    const refreshAgentState = async (): Promise<void> => {
      try {
        const state = await window.jremote?.getAgentState()
        if (active && state) setAgentState(state)
      } catch (error) {
        if (active) {
          notify(
            error instanceof Error ? error.message : 'No se pudo consultar el estado del agente.',
            'error'
          )
        }
      }
    }

    const unsubscribe = window.jremote?.onAgentEvent((event) => {
      void refreshLocalDevice()
      void refreshAgentState()
      if (event.type === 'backend-state' && event.backendState?.connection === 'ONLINE') {
        void refreshBackendDevices()
      }
      if (event.type === 'error' && event.message) notify(event.message, 'error')
      const lanDevice = event.data
      if (
        (event.type === 'lan-session-expired' || event.type === 'lan-session-ended') &&
        typeof lanDevice?.sessionId === 'string'
      ) {
        const sessionId = lanDevice.sessionId
        setPendingLanSessionRequests((current) =>
          current.filter((request) => request.sessionId !== sessionId)
        )
        setPendingLanControlRequests((current) =>
          current.filter((request) => request.sessionId !== sessionId)
        )
      } else if (event.type === 'lan-session-request' && isLanAccessRequest(lanDevice)) {
        setPendingLanSessionRequests((current) =>
          current.some((request) => request.sessionId === lanDevice.sessionId)
            ? current
            : [...current, lanDevice]
        )
      } else if (event.type === 'lan-control-request' && isLanAccessRequest(lanDevice)) {
        setPendingLanControlRequests((current) =>
          current.some((request) => request.sessionId === lanDevice.sessionId)
            ? current
            : [...current, lanDevice]
        )
      } else if (event.type === 'lan-device' && lanDevice?.status === 'removed') {
        const id = lanDevice.id
        if (typeof id === 'string') {
          setLanDevices((current) => current.filter((device) => device.id !== id))
        }
      } else if (event.type === 'lan-device' && isLanDevice(lanDevice)) {
        setLanDevices((current) => {
          const updated = current.filter((device) => device.id !== lanDevice.id)
          return [...updated, lanDevice].sort((left, right) => left.name.localeCompare(right.name))
        })
      } else if (event.type === 'lan-host' && lanDevice?.status === 'removed') {
        const id = lanDevice.id
        if (typeof id === 'string') {
          setLanHosts((current) => current.filter((host) => host.id !== id))
        }
      } else if (event.type === 'lan-host' && isLanHost(lanDevice)) {
        setLanHosts((current) => {
          const updated = current.filter((host) => host.id !== lanDevice.id)
          return [...updated, lanDevice].sort((left, right) =>
            left.ipAddress.localeCompare(right.ipAddress)
          )
        })
      }
    })
    void refreshLocalDevice()
    void refreshAgentState()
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
        let backendConfig: Awaited<ReturnType<typeof initializeBackendApi>>
        try {
          backendConfig = await initializeBackendApi()
        } catch (error) {
          setBackendConfigError(
            error instanceof Error ? error.message : 'No se pudo cargar el backend guardado.'
          )
          throw error
        }
        setBackendUrl(backendConfig.url)
        setBackendConfigError(backendConfig.error)
        if (backendConfig.error) setAuthError(backendConfig.error)

        try {
          if (backendConfig.url) {
            const cachedUser = await authService.restoreStoredSession()
            if (cachedUser) updateAccount(cachedUser)
          }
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
            setBackendStatus('ONLINE')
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
            setBackendStatus(desktopBackendStatusFromError(error))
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
          setBackendConfigError(
            error instanceof Error ? error.message : 'No se pudo cargar el backend guardado.'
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
      pendingRemoteAccessConsentForRef.current = null
      pendingRemoteAccessSetupForRef.current = null
      void setAgentRemoteAccess(false).catch((error: unknown) => {
        notify(
          error instanceof Error
            ? `No se pudo revocar el acceso remoto: ${error.message}`
            : 'No se pudo revocar el acceso remoto.',
          'error'
        )
      })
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
  }, [notify, setAgentRemoteAccess, updateAccount])

  useEffect(() => {
    if (!authReady) return
    let active = true
    let timer: number | undefined
    const checkSession = async (): Promise<void> => {
      const authRevision = authRevisionRef.current
      try {
        const user = await authService.getCurrentUser()
        if (!active || authRevision !== authRevisionRef.current) return
        setBackendStatus('ONLINE')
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
          setBackendStatus(desktopBackendStatusFromError(error))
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
  }, [authReady, backendUrl, notify, updateAccount])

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
          setBackendStatus('ONLINE')
        }
      } catch (error) {
        if (active) {
          if (error instanceof ApiError) {
            setBackendStatus(desktopBackendStatusFromError(error))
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
    const installationId = localDevice?.id
    const accountId = account?.email.toLowerCase()
    const authentication = agentState?.backendState.authentication
    if (installationId && authentication === 'REGISTERED') {
      authorizationPromptHandledForRef.current = null
      try {
        window.localStorage.removeItem(deviceAuthorizationPromptKey(installationId))
      } catch (error) {
        notify(
          error instanceof Error
            ? `No se pudo actualizar el estado de autorización local: ${error.message}`
            : 'No se pudo actualizar el estado de autorización local.',
          'error'
        )
      }
      return
    }

    if (
      !authReady ||
      !account ||
      !backendAvailable ||
      !installationId ||
      (authentication !== 'ENROLLMENT_REQUIRED' && authentication !== 'AUTHENTICATION_REQUIRED') ||
      deviceRegistrationOpen ||
      deviceRegistrationRequestRef.current ||
      remoteAccessDialogOpen ||
      (accountId !== undefined &&
        backendStatus === 'ONLINE' &&
        remoteAccessPromptHandledForRef.current !== accountId)
    ) {
      return
    }

    if (authorizationPromptHandledForRef.current === installationId) return
    try {
      if (window.localStorage.getItem(deviceAuthorizationPromptKey(installationId)) === 'true') {
        authorizationPromptHandledForRef.current = installationId
        return
      }
    } catch (error) {
      notify(
        error instanceof Error
          ? `No se pudo consultar si la autorización se pospuso: ${error.message}`
          : 'No se pudo consultar si la autorización se pospuso.',
        'error'
      )
    }

    setDeviceRegistration(null)
    setDeviceEnrollmentComplete(false)
    setDeviceRegistrationError(null)
    setDeviceRegistrationOpen(true)
  }, [
    account,
    agentState?.backendState.authentication,
    authReady,
    backendStatus,
    backendAvailable,
    deviceRegistrationOpen,
    notify,
    localDevice?.id,
    remoteAccessDialogOpen
  ])

  useEffect(() => {
    if (
      account &&
      backendStatus === 'ONLINE' &&
      agentState?.backendState.authentication === 'REGISTERED'
    ) {
      return
    }
    if (!account) {
      remoteAccessPromptHandledForRef.current = null
      setRemoteAccessDialogOpen(false)
    }
    if (!agentState?.remoteAccessAllowed) return
    void setAgentRemoteAccess(false).catch((error: unknown) => {
      notify(
        error instanceof Error
          ? `No se pudo revocar el acceso remoto: ${error.message}`
          : 'No se pudo revocar el acceso remoto.',
        'error'
      )
    })
  }, [
    account,
    agentState?.backendState.authentication,
    agentState?.remoteAccessAllowed,
    backendStatus,
    notify,
    setAgentRemoteAccess
  ])

  useEffect(() => {
    const accountId = account?.email.toLowerCase()
    if (
      !authReady ||
      !accountId ||
      backendStatus !== 'ONLINE' ||
      agentState?.status !== 'running' ||
      agentState.remoteAccessAllowed ||
      deviceRegistrationOpen ||
      remoteAccessDialogOpen
    ) {
      return
    }
    if (remoteAccessPromptHandledForRef.current === accountId) return
    remoteAccessPromptHandledForRef.current = accountId
    setRemoteAccessError(null)
    setRemoteAccessDialogOpen(true)
  }, [
    account?.email,
    agentState?.remoteAccessAllowed,
    agentState?.status,
    authReady,
    backendStatus,
    deviceRegistrationOpen,
    remoteAccessDialogOpen
  ])

  useEffect(() => {
    const accountId = account?.email.toLowerCase()
    const authentication = agentState?.backendState.authentication
    if (!accountId || pendingRemoteAccessConsentForRef.current !== accountId || !authReady) {
      return
    }

    if (authentication === 'ENROLLMENT_REQUIRED' || authentication === 'AUTHENTICATION_REQUIRED') {
      if (
        pendingRemoteAccessSetupForRef.current !== accountId &&
        !deviceRegistrationOpen &&
        backendAvailable
      ) {
        pendingRemoteAccessSetupForRef.current = accountId
        setDeviceRegistration(null)
        setDeviceEnrollmentComplete(false)
        setDeviceRegistrationError(null)
        setDeviceRegistrationOpen(true)
      }
      return
    }

    if (authentication !== 'REGISTERED' || backendStatus !== 'ONLINE' || remoteAccessBusy) {
      return
    }
    if (agentState?.remoteAccessAllowed) {
      pendingRemoteAccessConsentForRef.current = null
      pendingRemoteAccessSetupForRef.current = null
      return
    }

    pendingRemoteAccessConsentForRef.current = null
    pendingRemoteAccessSetupForRef.current = null
    setRemoteAccessBusy(true)
    setRemoteAccessError(null)
    void setAgentRemoteAccess(true)
      .then(() => {
        if (accountRef.current?.email.toLowerCase() !== accountId) return
        setRemoteAccessDialogOpen(false)
        notify('Acceso remoto autorizado hasta que cierres sesión en JRemote.', 'success')
      })
      .catch((error: unknown) => {
        if (accountRef.current?.email.toLowerCase() !== accountId) return
        setRemoteAccessError(
          error instanceof Error ? error.message : 'No se pudo autorizar el acceso remoto.'
        )
        setRemoteAccessDialogOpen(true)
      })
      .finally(() => setRemoteAccessBusy(false))
  }, [
    account?.email,
    agentState?.backendState.authentication,
    agentState?.remoteAccessAllowed,
    authReady,
    backendAvailable,
    backendStatus,
    deviceRegistrationOpen,
    notify,
    remoteAccessBusy,
    setAgentRemoteAccess
  ])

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

  const startLanConnection = async (device: LanDevice): Promise<void> => {
    if (device.status !== 'online') {
      notify('Este dispositivo no está disponible en la red local.', 'error')
      return
    }
    try {
      if (!window.jremote) throw new Error('El agente local no está disponible.')
      if (agentState?.status !== 'running') {
        const state = await window.jremote.startAgent()
        if (state?.status !== 'running') {
          throw new Error('No se pudo iniciar el agente local para la conexión offline.')
        }
      }
      const createdSession = connectionService.connectLanDevice(
        device,
        localDevice?.name || 'Equipo JRemote'
      )
      setSession(createdSession)
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'No se pudo iniciar la sesión en la red local.',
        'error'
      )
    }
  }

  const respondToLanRequest = async (
    request: LanAccessRequest,
    kind: 'session' | 'control',
    allowed: boolean
  ): Promise<void> => {
    if (lanRequestBusyId) return
    setLanRequestBusyId(request.sessionId)
    try {
      if (!window.jremote) throw new Error('El agente local no está disponible.')
      if (kind === 'session') {
        await window.jremote.respondToLanSession(request.sessionId, allowed)
        setPendingLanSessionRequests((current) =>
          current.filter((item) => item.sessionId !== request.sessionId)
        )
      } else {
        await window.jremote.respondToLanControl(request.sessionId, allowed)
        setPendingLanControlRequests((current) =>
          current.filter((item) => item.sessionId !== request.sessionId)
        )
      }
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'No se pudo responder la solicitud LAN.',
        'error'
      )
    } finally {
      setLanRequestBusyId(null)
    }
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
      setSession({
        ...createdSession,
        sourceDeviceId: findCurrentDevice(devices, localDevice)?.id ?? null
      })
      setAuthDevice(null)
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'No se pudo iniciar la sesión.')
    } finally {
      setConnectionBusy(false)
    }
  }

  const disconnect = async (): Promise<void> => {
    const endingSession = session
    setSession(null)
    setActivePage('home')
    if (!endingSession) return

    if (endingSession.lanConnection) return
    try {
      await connectionService.endSession(endingSession.id)
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'No se pudo cerrar la sesión en el backend.',
        'error'
      )
    }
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
      if (!session.lanConnection) await connectionService.endSession(session.id)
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
      setBackendStatus('ONLINE')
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
      if (error instanceof ApiError) {
        setBackendStatus(desktopBackendStatusFromError(error))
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
      if (error instanceof ApiError) {
        setBackendStatus(desktopBackendStatusFromError(error))
        setBackendError(error.message)
      }
      setAuthError(error instanceof Error ? error.message : 'No se pudo iniciar sesión con Google.')
    } finally {
      setAuthBusy(false)
    }
  }

  const signOut = async (): Promise<void> => {
    authRevisionRef.current += 1
    pendingRemoteAccessConsentForRef.current = null
    pendingRemoteAccessSetupForRef.current = null
    try {
      await setAgentRemoteAccess(false)
    } catch (error) {
      notify(
        error instanceof Error
          ? `La sesión se cerrará, pero ocurrió un problema al revocar el acceso: ${error.message}`
          : 'La sesión se cerrará, pero ocurrió un problema al revocar el acceso.',
        'error'
      )
    }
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
      setRemoteAccessDialogOpen(false)
    }
  }

  const requestRemoteAccess = (): void => {
    if (!account) {
      setSignInOpen(true)
      return
    }
    if (!agentState?.remoteAccessAllowed && backendStatus !== 'ONLINE') {
      notify('Conéctate al backend para solicitar acceso remoto.', 'error')
      return
    }
    remoteAccessPromptHandledForRef.current = account.email.toLowerCase()
    setRemoteAccessError(null)
    setRemoteAccessDialogOpen(true)
  }

  const grantRemoteAccess = async (): Promise<void> => {
    if (remoteAccessBusy) return
    setRemoteAccessBusy(true)
    setRemoteAccessError(null)
    try {
      if (!account || backendStatus !== 'ONLINE') {
        throw new Error('Inicia sesión y conéctate al backend para autorizar este equipo.')
      }
      remoteAccessPromptHandledForRef.current = account.email.toLowerCase()
      const authentication = agentState?.backendState.authentication
      if (authentication !== 'REGISTERED') {
        if (
          authentication !== 'ENROLLMENT_REQUIRED' &&
          authentication !== 'AUTHENTICATION_REQUIRED'
        ) {
          throw new Error('El agente todavía está comprobando su autenticación con JRemote.')
        }
        const accountId = account.email.toLowerCase()
        pendingRemoteAccessConsentForRef.current = accountId
        pendingRemoteAccessSetupForRef.current = accountId
        setDeviceRegistration(null)
        setDeviceEnrollmentComplete(false)
        setDeviceRegistrationError(null)
        setDeviceRegistrationOpen(true)
        setRemoteAccessDialogOpen(false)
        return
      }
      await setAgentRemoteAccess(true)
      setRemoteAccessDialogOpen(false)
      notify('Acceso remoto autorizado hasta que cierres sesión en JRemote.', 'success')
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'No se pudo autorizar el acceso remoto.'
      setRemoteAccessError(message)
    } finally {
      setRemoteAccessBusy(false)
    }
  }

  const revokeRemoteAccess = async (): Promise<void> => {
    if (remoteAccessBusy) return
    setRemoteAccessBusy(true)
    setRemoteAccessError(null)
    try {
      await setAgentRemoteAccess(false)
      setRemoteAccessDialogOpen(false)
      notify('Acceso remoto revocado.', 'success')
    } catch (error) {
      setRemoteAccessError(
        error instanceof Error ? error.message : 'No se pudo revocar el acceso remoto.'
      )
    } finally {
      setRemoteAccessBusy(false)
    }
  }

  const toggleFavorite = (id: string): void => {
    setDevices((items) =>
      items.map((device) => (device.id === id ? { ...device, favorite: !device.favorite } : device))
    )
  }

  const copyLocalId = async (): Promise<void> => {
    const registeredDevice = findCurrentDevice(devices, localDevice)
    if (!registeredDevice) {
      notify(
        localDevice?.id
          ? 'Este equipo aún no está registrado; su identidad LAN no sirve para conexiones remotas.'
          : 'El ID remoto de este equipo todavía no está disponible.',
        'info'
      )
      return
    }
    try {
      await navigator.clipboard.writeText(registeredDevice.id)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      notify('No se pudo copiar el identificador.', 'error')
    }
  }

  const copyDeviceDiagnostic = async (device: Device): Promise<void> => {
    const backendOrigin = (() => {
      try {
        return getConfiguredBackendOrigin()
      } catch (error) {
        return error instanceof Error
          ? `Configuración no válida: ${error.message}`
          : 'Configuración no válida por un error desconocido'
      }
    })()

    const report = [
      'JRemote Desktop - Diagnóstico del dispositivo',
      `Generado: ${new Date().toISOString()}`,
      `Dispositivo: ${device.name}`,
      `ID: ${device.id}`,
      `Hostname: ${device.hostname ?? localDevice?.name ?? 'No informado'}`,
      `Sistema operativo: ${device.operatingSystem}`,
      `Estado reportado por backend: ${device.status}`,
      `Última actividad reportada: ${device.lastSeen}`,
      `Backend configurado: ${backendOrigin}`,
      '',
      'Desktop',
      `Versión: ${updateState?.currentVersion ?? localDevice?.appVersion ?? 'No informada'}`,
      `Estado del backend: ${backendStatus}`,
      `Error reciente: ${backendError ?? 'Ninguno informado'}`,
      '',
      'Rust Agent',
      `Proceso: ${agentState?.status ?? localDevice?.agentStatus ?? 'No informado'}`,
      `Versión: ${agentState?.version ?? localDevice?.agentVersion ?? 'No informada'}`,
      `Backend: ${agentState?.backendState.connection ?? 'No informado'}`,
      `Autenticación: ${agentState?.backendState.authentication ?? 'No informada'}`,
      `Registro del dispositivo: ${agentState?.backendState.deviceRegistration ?? 'No informado'}`,
      `Permiso remoto de esta sesión: ${agentState ? (agentState.remoteAccessAllowed ? 'AUTORIZADO' : 'NO AUTORIZADO') : 'No informado'}`,
      `Descubrimiento LAN: ${agentState?.lanDiscoveryStatus ?? 'No informado'}`,
      `Error del agente: ${agentState?.error ?? 'Ninguno informado'}`,
      `Diagnóstico del agente más reciente: ${agentState?.diagnostic ?? localDevice?.agentDiagnostic ?? 'Ninguno informado'}`,
      `Interpretación y siguiente paso: ${agentDiagnosticExplanation(agentState)}`,
      '',
      'Diagnósticos recientes del agente:',
      ...(agentState?.diagnostics.length
        ? agentState.diagnostics.map((diagnostic, index) => `${index + 1}. ${diagnostic}`)
        : ['No hay diagnósticos recientes registrados.'])
    ].join('\n')

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('El portapapeles no está disponible en esta ventana.')
      }
      await navigator.clipboard.writeText(report)
      notify('Diagnóstico copiado al portapapeles.', 'success')
    } catch (error) {
      notify(
        error instanceof Error
          ? `No se pudo copiar el diagnóstico: ${error.message}`
          : 'No se pudo copiar el diagnóstico al portapapeles.',
        'error'
      )
    }
  }

  const copyLanDetectionDiagnostic = async (): Promise<void> => {
    const registeredLocalDevice = findCurrentDevice(devices, localDevice)
    const lanTrafficDiagnostics =
      agentState?.diagnostics.filter(
        (diagnostic) =>
          diagnostic.includes('LAN') &&
          (diagnostic.includes('Consulta') ||
            diagnostic.includes('Respuesta') ||
            diagnostic.includes('Solicitud') ||
            diagnostic.includes('descartado'))
      ) ?? []
    const report = [
      'JRemote Desktop - Diagnóstico de detección en red local',
      `Generado: ${new Date().toISOString()}`,
      '',
      'Equipo actual',
      `Nombre: ${localDevice?.name ?? 'No informado'}`,
      `Sistema operativo: ${localDevice?.operatingSystem ?? 'No informado'} ${localDevice?.osVersion ?? ''}`.trim(),
      `Direcciones IPv4 locales: ${localDevice?.localAddress ?? 'No detectadas'}`,
      `ID registrado: ${registeredLocalDevice?.id ?? 'Este equipo no está registrado'}`,
      `Huella LAN del agente: ${agentState?.deviceInfo?.deviceId ?? 'No informada'}`,
      '',
      'Estado del descubrimiento',
      `Agente: ${agentState?.status ?? localDevice?.agentStatus ?? 'No informado'}`,
      `Descubrimiento LAN: ${agentState?.lanDiscoveryStatus ?? 'No informado'}`,
      `Error del agente: ${agentState?.error ?? 'Ninguno informado'}`,
      `Diagnóstico reciente: ${agentState?.diagnostic ?? localDevice?.agentDiagnostic ?? 'Ninguno informado'}`,
      '',
      'Solicitudes y respuestas de descubrimiento',
      'Multicast: UDP 239.255.42.99:48763, enviado por las interfaces LAN activas.',
      'Unicast: UDP 48763, enviado solo a IP vecinas conocidas por ARP y dentro de una subred local.',
      ...(lanTrafficDiagnostics.length
        ? lanTrafficDiagnostics.map((diagnostic) => `- ${diagnostic}`)
        : ['- Aún no hay eventos de envío o respuesta registrados.']),
      '',
      `Pares JRemote recibidos: ${lanDevices.length}`,
      ...(lanDevices.length
        ? lanDevices.map(
            (device) =>
              `- ${device.name} | ${device.ipAddress} | ${device.status} | protocolo ${device.protocolVersion} | ID registrado ${device.registeredDeviceId ?? 'no anunciado'}`
          )
        : ['- Ningún otro agente JRemote anunció su presencia.']),
      `Equipos en caché ARP: ${lanHosts.length}`,
      ...(lanHosts.length
        ? lanHosts.map((host) => `- ${host.ipAddress} | MAC ${host.macAddress}`)
        : ['- No se recibieron equipos desde la caché ARP del sistema.']),
      '',
      'Nota: este equipo no se anuncia a sí mismo como un par LAN para evitar duplicar su tarjeta. El icono LAN de este equipo se basa en que tenga una IPv4 local y el descubrimiento esté activo.',
      'El agente consulta por multicast y también envía consultas unicast a las IP ya presentes en ARP. No sondea todas las IP de la subred.',
      '',
      'Diagnósticos recientes del agente:',
      ...(agentState?.diagnostics.length
        ? agentState.diagnostics.map((diagnostic, index) => `${index + 1}. ${diagnostic}`)
        : ['No hay diagnósticos recientes registrados.'])
    ].join('\n')

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('El portapapeles no está disponible en esta ventana.')
      }
      await navigator.clipboard.writeText(report)
      notify('Diagnóstico de red local copiado al portapapeles.', 'success')
    } catch (error) {
      notify(
        error instanceof Error
          ? `No se pudo copiar el diagnóstico: ${error.message}`
          : 'No se pudo copiar el diagnóstico de red local.',
        'error'
      )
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
    setDeviceEnrollmentComplete(false)
    setDeviceRegistrationError(null)
    setDeviceRegistrationOpen(true)
  }

  const enrollRegisteredDevice = async (registration: DeviceRegistration): Promise<void> => {
    if (!registration.credential?.token) {
      throw new Error('No hay una credencial inicial disponible para vincular el agente.')
    }
    if (!window.jremote) {
      throw new Error('El agente de escritorio no está disponible para completar la vinculación.')
    }
    await window.jremote.enrollAgent(registration.credential.token)
    setDeviceEnrollmentComplete(true)
    setDeviceRegistration({
      ...registration,
      credential: { ...registration.credential, token: '' }
    })
    try {
      setDevices(await connectionService.listDevices())
    } catch (error) {
      notify(
        error instanceof Error
          ? `El agente se vinculó, pero no se pudo actualizar el listado: ${error.message}`
          : 'El agente se vinculó, pero no se pudo actualizar el listado.',
        'error'
      )
    }
  }

  const registerDevice = async (request: DeviceRegistrationRequest): Promise<void> => {
    if (deviceRegistrationRequestRef.current) return
    deviceRegistrationRequestRef.current = true
    setDeviceRegistrationBusy(true)
    setDeviceRegistrationError(null)
    let registration: DeviceRegistration | null = null
    try {
      const installationId = localDevice?.id
      if (!installationId) {
        throw new Error('No se pudo obtener la identidad persistente del agente local.')
      }
      registration = await devicesService.register({ ...request, installationId })
      if (!accountRef.current) return
      setDeviceRegistration(registration)
      setDeviceEnrollmentComplete(false)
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
      if (registration.credential) await enrollRegisteredDevice(registration)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'No se pudo registrar y vincular el dispositivo.'
      if (registration) setDeviceRegistration(registration)
      setDeviceRegistrationError(message)
      if (error instanceof ApiError) {
        setBackendStatus(desktopBackendStatusFromError(error))
        setBackendError(message)
      }
    } finally {
      deviceRegistrationRequestRef.current = false
      setDeviceRegistrationBusy(false)
    }
  }

  const closeDeviceRegistration = (): void => {
    if (deviceRegistrationBusy) return
    if (!deviceEnrollmentComplete) {
      pendingRemoteAccessConsentForRef.current = null
      pendingRemoteAccessSetupForRef.current = null
    }
    if (localDevice?.id) {
      authorizationPromptHandledForRef.current = localDevice.id
      if (!deviceEnrollmentComplete) {
        try {
          window.localStorage.setItem(deviceAuthorizationPromptKey(localDevice.id), 'true')
        } catch (error) {
          notify(
            error instanceof Error
              ? `No se pudo guardar que pospusiste la autorización: ${error.message}`
              : 'No se pudo guardar que pospusiste la autorización.',
            'error'
          )
        }
      }
    }
    setDeviceRegistrationOpen(false)
    setDeviceRegistration(null)
    setDeviceEnrollmentComplete(false)
    setDeviceRegistrationError(null)
  }

  const retryDeviceEnrollment = async (): Promise<void> => {
    if (deviceRegistrationBusy || !deviceRegistration) return
    setDeviceRegistrationBusy(true)
    setDeviceRegistrationError(null)
    try {
      const registration = deviceRegistration.credential
        ? deviceRegistration
        : {
            ...deviceRegistration,
            credential: await devicesService.issueCredential(deviceRegistration.device.publicId)
          }
      setDeviceRegistration(registration)
      await enrollRegisteredDevice(registration)
    } catch (error) {
      setDeviceRegistrationError(
        error instanceof Error ? error.message : 'No se pudo vincular el agente Rust.'
      )
    } finally {
      setDeviceRegistrationBusy(false)
    }
  }

  const page = (): React.JSX.Element => {
    const localNetworkAvailable =
      agentState?.lanDiscoveryStatus === 'ONLINE' && Boolean(localDevice?.localAddress)

    switch (activePage) {
      case 'home':
        return (
          <HomePage
            devices={devices}
            lanDevices={lanDevices}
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
            onCopyLanDiagnostic={() => void copyLanDetectionDiagnostic()}
            copied={copied}
            backendAvailable={backendAvailable}
            localNetworkAvailable={localNetworkAvailable}
          />
        )
      case 'devices':
        return (
          <DevicesPage
            devices={devices}
            lanDevices={lanDevices}
            lanHosts={lanHosts}
            localDevice={localDevice}
            localNetworkAvailable={localNetworkAvailable}
            loading={backendAvailable && loadingDevices}
            onConnect={startFromCard}
            onConnectLanDevice={(device) => void startLanConnection(device)}
            onToggleFavorite={toggleFavorite}
            onCopyDiagnostic={(device) => void copyDeviceDiagnostic(device)}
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
            key={backendUrl}
            theme={theme}
            onThemeChange={setTheme}
            localDevice={localDevice}
            confirmDisconnect={confirmDisconnect}
            onConfirmDisconnectChange={setConfirmDisconnect}
            onNotify={notify}
            backendAvailable={backendAvailable}
            backendUrl={backendUrl}
            backendConfigError={backendConfigError}
            onSaveBackendUrl={saveBackendUrl}
            updateState={updateState}
            onCheckUpdates={checkForUpdates}
            onDownloadUpdate={downloadUpdate}
            onShowUpdateNotification={() => setUpdateNotificationOpen(true)}
          />
        )
    }
  }

  const activeLanSessionRequest = pendingLanSessionRequests[0]
  const activeLanControlRequest = pendingLanControlRequests[0]
  const lanAccessDialog = activeLanSessionRequest ? (
    <LanAccessRequestDialog
      request={activeLanSessionRequest}
      kind="session"
      busy={lanRequestBusyId === activeLanSessionRequest.sessionId}
      onRespond={(allowed) => void respondToLanRequest(activeLanSessionRequest, 'session', allowed)}
    />
  ) : activeLanControlRequest ? (
    <LanAccessRequestDialog
      request={activeLanControlRequest}
      kind="control"
      busy={lanRequestBusyId === activeLanControlRequest.sessionId}
      onRespond={(allowed) => void respondToLanRequest(activeLanControlRequest, 'control', allowed)}
    />
  ) : null

  if (session)
    return (
      <>
        {toaster}
        {!backendAvailable && !session.lanConnection && (
          <BackendOfflineBanner hasSavedSession detail={backendError} />
        )}
        <SessionPage
          session={session}
          confirmDisconnect={confirmDisconnect}
          onDisconnect={disconnect}
          onError={reportRemoteError}
          onPending={pendingFeature}
        />
        {lanAccessDialog}
        <UpdateNotification
          open={updateNotificationOpen}
          state={updateState}
          onDismiss={dismissUpdateNotification}
          onDownload={downloadUpdate}
          onInstall={installUpdate}
        />
      </>
    )

  return (
    <>
      {toaster}
      <AppShell
        appVersion={updateState?.currentVersion ?? localDevice?.appVersion ?? null}
        activePage={activePage}
        onNavigate={setActivePage}
        theme={theme}
        onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        user={account}
        agentState={agentState}
        remoteAccessAllowed={agentState?.remoteAccessAllowed ?? false}
        backendAvailable={backendAvailable}
        backendStatus={backendStatus}
        backendError={backendError}
        onSignIn={() => setSignInOpen(true)}
        onSignOut={() => void signOut()}
        onRequestRemoteAccess={requestRemoteAccess}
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
            agentAuthentication={agentState?.backendState.authentication ?? null}
            registration={deviceRegistration}
            enrollmentComplete={deviceEnrollmentComplete}
            busy={deviceRegistrationBusy}
            error={deviceRegistrationError}
            onClose={closeDeviceRegistration}
            onRegister={registerDevice}
            onRetryEnrollment={retryDeviceEnrollment}
          />
        )}
        {remoteAccessDialogOpen && (
          <RemoteAccessDialog
            allowed={agentState?.remoteAccessAllowed ?? false}
            agentAuthentication={agentState?.backendState.authentication ?? null}
            busy={remoteAccessBusy}
            error={remoteAccessError}
            onClose={() => {
              if (!remoteAccessBusy) setRemoteAccessDialogOpen(false)
            }}
            onGrant={() => void grantRemoteAccess()}
            onRevoke={() => void revokeRemoteAccess()}
          />
        )}
        {lanAccessDialog}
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
      </AppShell>
    </>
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
    (value.osVersion === undefined ||
      value.osVersion === null ||
      typeof value.osVersion === 'string') &&
    typeof value.ipAddress === 'string' &&
    (value.status === 'online' || value.status === 'offline') &&
    typeof value.lastSeenMs === 'number' &&
    Number.isFinite(value.lastSeenMs) &&
    typeof value.protocolVersion === 'number' &&
    Number.isInteger(value.protocolVersion) &&
    typeof value.fingerprint === 'string' &&
    value.fingerprint === value.id &&
    typeof value.publicKey === 'string' &&
    (value.registeredDeviceId === undefined ||
      value.registeredDeviceId === null ||
      typeof value.registeredDeviceId === 'string')
  )
}

function isLanAccessRequest(
  value: Record<string, unknown> | undefined
): value is Record<string, unknown> & LanAccessRequest {
  return (
    typeof value?.sessionId === 'string' &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.sessionId) &&
    typeof value.peerName === 'string' &&
    value.peerName.length > 0 &&
    typeof value.peerIp === 'string' &&
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.peerIp) &&
    typeof value.peerFingerprint === 'string' &&
    /^[\da-f]{64}$/i.test(value.peerFingerprint)
  )
}

function isLanHost(
  value: Record<string, unknown> | undefined
): value is Record<string, unknown> & LanHost {
  return (
    typeof value?.id === 'string' &&
    /^[\da-f]{2}(?::[\da-f]{2}){5}$/i.test(value.id) &&
    value.id === value.macAddress &&
    typeof value.ipAddress === 'string' &&
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.ipAddress) &&
    typeof value.macAddress === 'string'
  )
}

export default App
