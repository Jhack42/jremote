import { useCallback, useEffect, useState } from 'react'
import type { Device, LocalDeviceInfo, PageId, RemoteSession } from './types'
import { AppShell } from './components/AppShell'
import { ConnectDialog } from './components/ConnectDialog'
import { Icon } from './components/Icon'
import { connectionService } from './services'
import { SystemService } from './services/systemService'
import { HomePage } from './pages/HomePage'
import { DevicesPage } from './pages/DevicesPage'
import { LibraryPage } from './pages/LibraryPage'
import { SessionPage } from './pages/SessionPage'
import { SettingsPage } from './pages/SettingsPage'
import { TransfersPage } from './pages/TransfersPage'
import type { Connection } from './types'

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
  const [localDevice, setLocalDevice] = useState<LocalDeviceInfo | null>(null)
  const [loadingDevices, setLoadingDevices] = useState(true)
  const [lookingUp, setLookingUp] = useState(false)
  const [authDevice, setAuthDevice] = useState<Device | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)
  const [session, setSession] = useState<RemoteSession | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(true)
  const [recent, setRecent] = useState<Connection[]>([])
  const [toast, setToast] = useState<Toast | null>(null)
  const [copied, setCopied] = useState(false)

  const notify = useCallback((message: string, type: Toast['type'] = 'info'): void => {
    setToast({ message, type })
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('jremote-theme', theme)
  }, [theme])

  useEffect(() => {
    let active = true
    const load = async (): Promise<void> => {
      try {
        const [deviceList, systemInfo] = await Promise.all([
          connectionService.listDevices(),
          new SystemService().getLocalDeviceInfo()
        ])
        if (active) {
          setDevices(deviceList)
          setLocalDevice(systemInfo)
        }
      } catch (error) {
        if (active)
          notify(
            error instanceof Error ? error.message : 'No se pudieron cargar los dispositivos.',
            'error'
          )
      } finally {
        if (active) setLoadingDevices(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [notify])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const startLookup = async (id: string): Promise<void> => {
    setLookingUp(true)
    try {
      const device = await connectionService.prepare(id)
      setAuthError(null)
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
    setAuthError(null)
    setAuthDevice(device)
  }

  const authenticate = async (password: string): Promise<void> => {
    if (!authDevice) return
    setAuthBusy(true)
    setAuthError(null)
    try {
      const createdSession = await connectionService.connectDevice(authDevice, password)
      setRecent((items) => [
        {
          id: createdSession.id,
          deviceId: authDevice.id,
          deviceName: authDevice.name,
          startedAt: createdSession.startedAt,
          duration: '—',
          status: 'connected',
          type: 'Demo'
        },
        ...items
      ])
      setSession(createdSession)
      setAuthDevice(null)
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'No se pudo iniciar la sesión.')
    } finally {
      setAuthBusy(false)
    }
  }

  const disconnect = (): void => {
    setSession(null)
    setActivePage('home')
    notify('Sesión de interfaz DEMO cerrada. No había una transmisión remota activa.', 'info')
  }

  const toggleFavorite = (id: string): void => {
    setDevices((items) =>
      items.map((device) => (device.id === id ? { ...device, favorite: !device.favorite } : device))
    )
  }

  const copyLocalId = async (): Promise<void> => {
    if (!localDevice?.id) {
      notify('El ID permanente estará disponible cuando se integre el agente Rust.', 'info')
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
            loading={loadingDevices || lookingUp}
            onCopyId={() => void copyLocalId()}
            copied={copied}
          />
        )
      case 'devices':
        return (
          <DevicesPage
            devices={devices}
            loading={loadingDevices}
            onConnect={startFromCard}
            onToggleFavorite={toggleFavorite}
            onAddDevice={() => pendingFeature('Registro de dispositivos')}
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
          />
        )
    }
  }

  if (session)
    return (
      <>
        <SessionPage
          session={session}
          confirmDisconnect={confirmDisconnect}
          onDisconnect={disconnect}
          onError={(message) => notify(message, 'error')}
          onPending={pendingFeature}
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
    >
      {page()}
      {authDevice && (
        <ConnectDialog
          device={authDevice}
          busy={authBusy}
          error={authError}
          onClose={() => {
            if (!authBusy) setAuthDevice(null)
          }}
          onConnect={(password) => void authenticate(password)}
        />
      )}
      {toast && <ToastView toast={toast} onClose={() => setToast(null)} />}
    </AppShell>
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
