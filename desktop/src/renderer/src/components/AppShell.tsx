import type { ReactNode } from 'react'
import type { AgentProcessState, DesktopBackendStatus, PageId } from '../types'
import { Icon, type IconName } from './Icon'

const navigation: { id: PageId; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Inicio', icon: 'home' },
  { id: 'devices', label: 'Dispositivos', icon: 'monitor' },
  { id: 'recent', label: 'Recientes', icon: 'clock' },
  { id: 'favorites', label: 'Favoritos', icon: 'star' },
  { id: 'transfers', label: 'Transferencias', icon: 'transfer' }
]

const titles: Record<PageId, string> = {
  home: 'Inicio',
  devices: 'Dispositivos',
  recent: 'Conexiones recientes',
  favorites: 'Favoritos',
  transfers: 'Transferencia de archivos',
  settings: 'Configuración'
}

interface AppShellProps {
  appVersion: string | null
  activePage: PageId
  onNavigate: (page: PageId) => void
  onToggleTheme: () => void
  theme: 'dark' | 'light' | 'system'
  user: { name: string; email: string } | null
  backendStatus: DesktopBackendStatus
  agentState: AgentProcessState | null
  remoteAccessAllowed: boolean
  onSignIn: () => void
  onSignOut: () => void
  onRequestRemoteAccess: () => void
  children: ReactNode
}

export function AppShell({
  appVersion,
  activePage,
  onNavigate,
  onToggleTheme,
  theme,
  user,
  backendStatus,
  agentState,
  remoteAccessAllowed,
  onSignIn,
  onSignOut,
  onRequestRemoteAccess,
  children
}: AppShellProps): React.JSX.Element {
  const serverConnected = backendStatus === 'ONLINE' || backendStatus === 'AUTHENTICATION_REQUIRED'

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand-row">
          <button className="brand" onClick={() => onNavigate('home')} aria-label="JRemote inicio">
            <span className="brand-mark">
              <Icon name="monitor" size={19} />
            </span>
            <span>
              JRemote<span className="brand-dot">.</span>
            </span>
          </button>
          <button
            type="button"
            className={`server-status-indicator ${serverConnected ? 'connected' : 'disconnected'}`}
            onClick={() => onNavigate('settings')}
            title={`Servidor: ${desktopBackendLabel(backendStatus)}. Abrir configuración`}
            aria-label={`Servidor ${desktopBackendLabel(backendStatus)}; abrir configuración`}
          >
            <Icon name="server" size={18} />
            <span className={`status-dot ${serverConnected ? 'success' : 'warning'}`} />
          </button>
        </div>
        <div className="workspace-label">ESPACIO PERSONAL</div>
        <nav className="side-nav" aria-label="Navegación principal">
          {navigation.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${activePage === item.id ? 'active' : ''}`}
              onClick={() => onNavigate(item.id)}
            >
              <Icon name={item.icon} size={17} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <section className="connection-status-panel" aria-label="Estado de conexiones">
          <strong>ESTADO DEL SISTEMA</strong>
          <StatusRow label="Desktop" value="Funcionando" tone="success" />
          <StatusRow
            label="Rust Agent"
            value={agentProcessLabel(agentState?.status)}
            tone={agentState?.status === 'running' ? 'success' : 'muted'}
          />
          <StatusRow
            label="Backend Desktop"
            value={desktopBackendLabel(backendStatus)}
            tone={desktopBackendTone(backendStatus)}
          />
          <StatusRow
            label="Backend Agent"
            value={agentConnectionLabel(agentState?.backendState.connection)}
            tone={agentState?.backendState.connection === 'ONLINE' ? 'success' : 'muted'}
          />
          <StatusRow
            label="Autenticación Agent"
            value={agentAuthenticationLabel(agentState?.backendState.authentication)}
            tone={agentState?.backendState.authentication === 'REGISTERED' ? 'success' : 'warning'}
          />
          <StatusRow
            label="Dispositivo"
            value={deviceRegistrationLabel(agentState?.backendState.deviceRegistration)}
            tone={
              agentState?.backendState.deviceRegistration === 'REGISTERED' ? 'success' : 'muted'
            }
          />
          <StatusRow
            label="Descubrimiento LAN"
            value={lanDiscoveryLabel(agentState?.lanDiscoveryStatus)}
            tone={agentState?.lanDiscoveryStatus === 'ONLINE' ? 'success' : 'muted'}
          />
        </section>
        <button
          className={`nav-item ${activePage === 'settings' ? 'active' : ''}`}
          onClick={() => onNavigate('settings')}
        >
          <Icon name="settings" size={17} />
          <span>Configuración</span>
        </button>
        <div className="profile">
          {user ? (
            <>
              <div className="avatar">{user.name.slice(0, 2).toUpperCase()}</div>
              <div className="profile-copy">
                <strong>{user.name}</strong>
                <span>{user.email}</span>
              </div>
              <button
                className="icon-button profile-menu"
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
                onClick={onSignOut}
              >
                <Icon name="close" size={17} />
              </button>
            </>
          ) : (
            <>
              <div className="avatar">JR</div>
              <div className="profile-copy">
                <strong>Modo local</strong>
                <span>Sin iniciar sesión</span>
              </div>
            </>
          )}
        </div>
        <div className="sidebar-version">
          JRemote <span>{appVersion ? `v${appVersion}` : 'Cargando…'}</span>
        </div>
      </aside>
      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">
            <span>JRemote</span>
            <Icon name="chevron" size={14} />
            <strong>{titles[activePage]}</strong>
          </div>
          <div className="topbar-actions">
            <button
              className={`icon-button remote-access-key ${remoteAccessAllowed ? 'allowed' : 'locked'}`}
              onClick={onRequestRemoteAccess}
              title={
                remoteAccessAllowed
                  ? 'Acceso remoto autorizado durante esta sesión'
                  : 'Acceso remoto no autorizado; solicitar permiso'
              }
              aria-label={
                remoteAccessAllowed
                  ? 'Acceso remoto autorizado; administrar permiso'
                  : 'Acceso remoto no autorizado; solicitar permiso'
              }
            >
              <Icon name="key" size={17} />
            </button>
            {!user && (
              <button className="button button-secondary topbar-login" onClick={onSignIn}>
                Iniciar sesión
              </button>
            )}
            <button
              className="icon-button theme-toggle"
              onClick={onToggleTheme}
              title="Cambiar tema"
            >
              <Icon name={theme === 'light' ? 'moon' : 'sun'} size={17} />
            </button>
          </div>
        </header>
        <div className="page-scroll">{children}</div>
      </main>
    </div>
  )
}

function StatusRow({
  label,
  value,
  tone
}: {
  label: string
  value: string
  tone: 'success' | 'warning' | 'muted'
}): React.JSX.Element {
  return (
    <div className="connection-status-row">
      <span>{label}</span>
      <span>
        <span className={`status-dot ${tone}`} />
        {value}
      </span>
    </div>
  )
}

function agentProcessLabel(status: AgentProcessState['status'] | undefined): string {
  switch (status) {
    case 'running':
      return 'Ejecutándose'
    case 'starting':
      return 'Iniciando'
    case 'stopping':
      return 'Deteniéndose'
    case 'stopped':
      return 'Detenido'
    case 'unavailable':
      return 'No disponible'
    case 'incompatible':
      return 'Incompatible'
    case 'error':
      return 'Error'
    default:
      return 'Comprobando'
  }
}

function desktopBackendLabel(status: DesktopBackendStatus): string {
  switch (status) {
    case 'ONLINE':
      return 'Conectado'
    case 'CONNECTING':
      return 'Conectando'
    case 'OFFLINE':
      return 'Sin conexión'
    case 'AUTHENTICATION_REQUIRED':
      return 'Autenticación requerida'
    case 'SERVER_ERROR':
      return 'Error del servidor'
  }
}

function desktopBackendTone(status: DesktopBackendStatus): 'success' | 'warning' | 'muted' {
  if (status === 'ONLINE') return 'success'
  if (status === 'AUTHENTICATION_REQUIRED' || status === 'SERVER_ERROR') return 'warning'
  return 'muted'
}

function agentConnectionLabel(
  status: AgentProcessState['backendState']['connection'] | undefined
): string {
  switch (status) {
    case 'ONLINE':
      return 'Conectado'
    case 'CONNECTING':
      return 'Conectando'
    case 'OFFLINE':
      return 'Sin conexión'
    case 'SERVER_ERROR':
      return 'Error del servidor'
    default:
      return 'Desconocido'
  }
}

function agentAuthenticationLabel(
  status: AgentProcessState['backendState']['authentication'] | undefined
): string {
  switch (status) {
    case 'REGISTERED':
      return 'Registrado'
    case 'ENROLLMENT_REQUIRED':
      return 'Enrolamiento requerido'
    case 'AUTHENTICATION_REQUIRED':
      return 'Autenticación requerida'
    case 'CHECKING':
    default:
      return 'Comprobando'
  }
}

function deviceRegistrationLabel(
  status: AgentProcessState['backendState']['deviceRegistration'] | undefined
): string {
  switch (status) {
    case 'REGISTERED':
      return 'Registrado'
    case 'NOT_REGISTERED':
      return 'No registrado'
    case 'UNKNOWN':
    default:
      return 'Sin confirmar'
  }
}

function lanDiscoveryLabel(status: AgentProcessState['lanDiscoveryStatus'] | undefined): string {
  switch (status) {
    case 'ONLINE':
      return 'Activo'
    case 'CONNECTING':
      return 'Iniciando'
    case 'OFFLINE':
      return 'No disponible'
    default:
      return 'Comprobando'
  }
}
