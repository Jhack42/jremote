import type { ReactNode } from 'react'
import type { PageId } from '../types'
import { Icon, type IconName } from './Icon'
import { BackendOfflineBanner } from './BackendOfflineBanner'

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
  activePage: PageId
  onNavigate: (page: PageId) => void
  onToggleTheme: () => void
  theme: 'dark' | 'light' | 'system'
  user: { name: string; email: string } | null
  backendAvailable: boolean
  backendError: string | null
  onSignIn: () => void
  onSignOut: () => void
  children: ReactNode
}

export function AppShell({
  activePage,
  onNavigate,
  onToggleTheme,
  theme,
  user,
  backendAvailable,
  backendError,
  onSignIn,
  onSignOut,
  children
}: AppShellProps): React.JSX.Element {
  return (
    <div className="app-shell">
      {!backendAvailable && (
        <BackendOfflineBanner hasSavedSession={Boolean(user)} detail={backendError} />
      )}
      <aside className="sidebar">
        <button className="brand" onClick={() => onNavigate('home')} aria-label="JRemote inicio">
          <span className="brand-mark">
            <Icon name="monitor" size={19} />
          </span>
          <span>
            JRemote<span className="brand-dot">.</span>
          </span>
        </button>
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
        <div className="service-status">
          <span className={`status-dot ${backendAvailable ? 'success' : 'muted'}`} />
          <span>{backendAvailable ? 'Backend conectado' : 'Backend no disponible'}</span>
        </div>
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
          JRemote <span>v1.0.0</span>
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
            <span className="demo-mode">
              <span className={`status-dot ${backendAvailable ? 'success' : 'muted'}`} />
              {backendAvailable ? 'Backend conectado' : 'Modo sin backend'}
            </span>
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
