'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { useAppContext } from '@/components/providers/AppProviders'
import { Icon } from '@/components/ui/Icon'
import { authService } from '@/services'

const navItems = [
  { href: '/', label: 'Inicio', icon: 'home' as const },
  { href: '/devices', label: 'Dispositivos', icon: 'monitor' as const },
  { href: '/recent', label: 'Conexiones recientes', icon: 'clock' as const },
  { href: '/favorites', label: 'Favoritos', icon: 'star' as const },
  { href: '/transfers', label: 'Transferencia de archivos', icon: 'transfer' as const },
  { href: '/settings', label: 'Configuración', icon: 'settings' as const }
]

const pageTitles: Record<string, string> = {
  '/': 'Inicio',
  '/devices': 'Dispositivos',
  '/recent': 'Conexiones recientes',
  '/favorites': 'Favoritos',
  '/transfers': 'Transferencias',
  '/settings': 'Configuración'
}

export function DashboardShell({ children }: { children: ReactNode }): React.JSX.Element {
  const pathname = usePathname()
  const { theme, setTheme, user, setUser, authReady, toast } = useAppContext()
  const apiConfigured = Boolean(process.env.NEXT_PUBLIC_API_URL)
  const privatePage = ['/devices', '/recent', '/favorites', '/transfers', '/settings'].includes(pathname)
  const authPage = ['/login', '/register', '/forgot-password', '/email-redirect'].includes(pathname)

  if (authPage) return <>{children}</>
  if ((privatePage || pathname.startsWith('/connect/')) && (!authReady || !user)) {
    return (
      <main className="auth-page">
        <div className="auth-topbar">
          <Link className="brand" href="/">
            <span className="brand-mark"><Icon name="monitor" size={19} /></span>
            <span>JRemote<span className="brand-dot">.</span></span>
          </Link>
          <Link className="text-button" href="/">Volver al inicio <Icon name="chevron" size={14} /></Link>
        </div>
        <section className="auth-card">
          <div className="auth-symbol"><Icon name={authReady ? 'lock' : 'server'} size={22} /></div>
          <div className="eyebrow">ACCESO PROTEGIDO</div>
          <h1>{authReady ? 'Inicia sesión para continuar' : 'Verificando sesión…'}</h1>
          <p>{authReady ? 'Esta sección requiere una sesión autenticada con el backend JRemote.' : 'Comprobando si ya tienes una sesión activa.'}</p>
          {!authReady ? <span className="spinner" /> : <Link className="button button-primary auth-submit" href="/login">Iniciar sesión <Icon name="arrow" size={16} /></Link>}
        </section>
      </main>
    )
  }
  if (pathname.startsWith('/connect/')) return <>{children}</>

  const title = pageTitles[pathname] ?? 'JRemote'

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href="/" aria-label="JRemote inicio">
          <span className="brand-mark"><Icon name="monitor" size={19} /></span>
          <span>JRemote<span className="brand-dot">.</span></span>
        </Link>
        <div className="workspace-label">ESPACIO PERSONAL</div>
        <nav className="side-nav" aria-label="Navegación principal">
          {navItems.map((item) => {
            const active = pathname === item.href
            return (
              <Link
                className={`nav-item ${active ? 'active' : ''}`}
                href={item.href}
                key={item.href}
                aria-current={active ? 'page' : undefined}
              >
                <Icon name={item.icon} size={17} />
                <span>{item.label}</span>
              </Link>
            )
          })}
        </nav>
        <div className="sidebar-spacer" />
        <div className="service-status">
          <span className={`status-dot ${apiConfigured ? 'warning' : 'muted'}`} />
          <span>{apiConfigured ? 'Servidor sin verificar' : 'Backend sin configurar'}</span>
          <span className="service-indicator">WEB</span>
        </div>
        {user ? (
          <div className="profile">
            <span className="avatar"><Icon name="user" size={15} /></span>
            <Link className="profile-copy" href="/settings"><strong>{user.name}</strong><span>{user.email}</span></Link>
            <button
              className="icon-button profile-signout"
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              onClick={() => {
                void authService.signOut().then(() => {
                  setUser(null)
                  toast('Sesión cerrada.', 'success')
                }).catch((error: unknown) => toast(error instanceof Error ? error.message : 'No se pudo cerrar la sesión.', 'error'))
              }}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        ) : (
          <Link className="profile" href="/login">
            <span className="avatar"><Icon name="user" size={15} /></span>
            <span className="profile-copy"><strong>{authReady ? 'Invitado' : 'Verificando…'}</strong><span>{authReady ? 'Iniciar sesión' : 'Comprobando cuenta'}</span></span>
            <Icon name="chevron" size={15} />
          </Link>
        )}
        <div className="sidebar-version">JRemote Web <span>v0.1.0</span></div>
      </aside>
      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb"><span>JRemote</span><Icon name="chevron" size={14} /><strong>{title}</strong></div>
          <div className="topbar-actions">
            <span className="server-state"><span className={`status-dot ${apiConfigured ? 'warning' : 'muted'}`} />{apiConfigured ? 'Conexión no verificada' : 'Backend sin configurar'}</span>
            <button
              className="icon-button theme-toggle"
              title={`Tema actual: ${theme}. Cambiar tema`}
              aria-label={`Cambiar tema (actual: ${theme})`}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <Icon name={theme === 'light' ? 'moon' : 'sun'} size={17} />
            </button>
          </div>
        </header>
        <div className="page-scroll" key={pathname}>{children}</div>
      </main>
    </div>
  )
}
