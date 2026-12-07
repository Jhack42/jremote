'use client'

import { useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { useAppContext } from '@/components/providers/AppProviders'
import type { ThemePreference } from '@/components/providers/AppProviders'
import { Icon } from '@/components/ui/Icon'
import { PageHeading } from '@/components/ui/PageHeading'
import { authService } from '@/services'

type SettingsTab = 'general' | 'appearance' | 'connection' | 'security' | 'account'
const tabs: { id: SettingsTab; label: string; icon: 'settings' | 'sun' | 'globe' | 'shield' | 'user' }[] = [
  { id: 'general', label: 'General', icon: 'settings' },
  { id: 'appearance', label: 'Apariencia', icon: 'sun' },
  { id: 'connection', label: 'Conexión', icon: 'globe' },
  { id: 'security', label: 'Seguridad', icon: 'shield' },
  { id: 'account', label: 'Cuenta', icon: 'user' }
]

export function SettingsCenter(): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general')
  const [passwordDialog, setPasswordDialog] = useState(false)
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const { theme, setTheme, user, setUser, toast } = useAppContext()
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim()

  const signOut = async (): Promise<void> => {
    try {
      await authService.signOut()
      setUser(null)
      toast('Sesión cerrada.', 'success')
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'No se pudo cerrar la sesión.', 'error')
    }
  }

  const setAccountPassword = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setPasswordError(null)
    const formData = new FormData(event.currentTarget)
    const password = String(formData.get('password') ?? '')
    const confirmation = String(formData.get('confirmPassword') ?? '')
    const meetsRequirements = password.length >= 8 && password.length <= 100 &&
      /[A-Z]/.test(password) && /[a-z]/.test(password) &&
      /\d/.test(password) && /[^A-Za-z0-9]/.test(password)
    if (password !== confirmation) {
      setPasswordError('Las contraseñas no coinciden.')
      return
    }
    if (!meetsRequirements) {
      setPasswordError('Usa 8–100 caracteres con mayúscula, minúscula, número y carácter especial.')
      return
    }

    setPasswordBusy(true)
    try {
      toast(await authService.setPassword(password, confirmation), 'success')
      setPasswordDialog(false)
    } catch (cause) {
      setPasswordError(cause instanceof Error ? cause.message : 'No se pudo establecer la contraseña.')
    } finally {
      setPasswordBusy(false)
    }
  }

  return (
    <div className="page-content subpage settings-page">
      <PageHeading eyebrow="PREFERENCIAS" title="Configuración" description="Ajustes de tu espacio y cuenta JRemote." />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Categorías de configuración">
          {tabs.map((tab) => <button key={tab.id} className={activeTab === tab.id ? 'selected' : ''} onClick={() => setActiveTab(tab.id)}><Icon name={tab.icon} size={16} />{tab.label}</button>)}
        </nav>
        <div className="settings-content">
          {activeTab === 'general' && (
            <SettingsGroup title="Preferencias generales" description="Preferencias de la aplicación web.">
              <SettingRow title="Idioma" detail="Idioma de la interfaz"><span className="settings-value">Español · predeterminado</span></SettingRow>
              <SettingRow title="Sesión de inicio" detail="El inicio de sesión usa cookies HttpOnly gestionadas por el servidor"><span className="settings-value">{user ? 'Sesión iniciada' : 'Sin sesión'}</span></SettingRow>
            </SettingsGroup>
          )}
          {activeTab === 'appearance' && (
            <SettingsGroup title="Apariencia" description="Elige el tema de JRemote en este navegador.">
              <div className="theme-options">
                {(['light', 'dark', 'system'] as const).map((value: ThemePreference) => (
                  <button key={value} className={`theme-option ${theme === value ? 'selected' : ''}`} onClick={() => setTheme(value)}>
                    <span className={`theme-preview ${value}`}><i /><i /><i /></span>
                    <span>{value === 'light' ? 'Claro' : value === 'dark' ? 'Oscuro' : 'Automático'}</span>
                    <span className="theme-radio">{theme === value && <i />}</span>
                  </button>
                ))}
              </div>
              <p className="settings-footnote"><Icon name="sun" size={15} /> El tema se guarda localmente y “Automático” sigue el sistema operativo.</p>
            </SettingsGroup>
          )}
          {activeTab === 'connection' && (
            <SettingsGroup title="Conexión" description="El cliente web no consulta el vídeo remoto mediante REST.">
              <div className="settings-info-card"><span className={`status-dot ${apiUrl ? 'warning' : 'muted'}`} /><div><strong>{apiUrl ? 'Dirección configurada; disponibilidad sin verificar' : 'Backend no configurado'}</strong><p>Configura NEXT_PUBLIC_API_URL en el entorno de Next.js y reinicia el servidor.</p></div></div>
              <SettingRow title="URL del backend" detail="Variable de entorno pública del cliente"><code className="settings-value">{apiUrl || 'No configurada'}</code></SettingRow>
              <SettingRow title="Señalización WebSocket" detail="La negociación requiere el servicio de señalización"><span className="status-pill pending"><span className="status-dot muted" />Pendiente</span></SettingRow>
              <SettingRow title="STUN / TURN" detail="Los servidores ICE se añadirán al configurar WebRTC"><span className="settings-value">No configurado</span></SettingRow>
            </SettingsGroup>
          )}
          {activeTab === 'security' && (
            <SettingsGroup title="Seguridad" description="La autorización efectiva debe verificarse en el backend y en el agente remoto.">
              <SettingRow title="Establecer contraseña" detail="El backend requiere sesión y valida la política de contraseña"><button className="button button-secondary button-small" onClick={() => setPasswordDialog(true)}>Establecer</button></SettingRow>
              <SettingRow title="Sesiones activas" detail="La revocación de sesiones requiere soporte del servidor"><button className="button button-secondary button-small" onClick={() => toast('La gestión de sesiones estará disponible al integrar el backend.', 'info')}>Ver sesiones</button></SettingRow>
              <SettingRow title="Dispositivos autorizados" detail="Las autorizaciones deben confirmarse en el servidor"><span className="settings-value">Gestionado por el backend</span></SettingRow>
              <SettingRow title="Conexiones entrantes" detail="La confirmación requiere un agente nativo activo"><span className="settings-value">Agente Rust no integrado</span></SettingRow>
            </SettingsGroup>
          )}
          {activeTab === 'account' && (
            <SettingsGroup title="Cuenta" description="Identidad autenticada por el backend JRemote.">
              {user ? (
                <>
                  <SettingRow title="Nombre" detail="Perfil de usuario">{user.name}</SettingRow>
                  <SettingRow title="Correo electrónico" detail="Cuenta JRemote">{user.email}</SettingRow>
                  <SettingRow title="Verificación de correo" detail="Estado reportado por el backend"><span className="settings-value">{user.emailVerified ? 'Verificado' : 'Pendiente'}</span></SettingRow>
                  <button className="button button-danger" onClick={() => void signOut()}><Icon name="close" size={15} /> Cerrar sesión</button>
                </>
              ) : (
                <div className="settings-info-card"><Icon name="user" size={17} /><div><strong>Sesión no iniciada</strong><p>Inicia sesión con el servidor configurado. No se guarda la contraseña en el navegador.</p></div><Link className="button button-primary button-small" href="/login">Iniciar sesión <Icon name="arrow" size={13} /></Link></div>
              )}
            </SettingsGroup>
          )}
        </div>
      </div>
      {passwordDialog && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !passwordBusy && setPasswordDialog(false)}>
          <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="password-dialog-title">
            <button className="icon-button dialog-close" onClick={() => !passwordBusy && setPasswordDialog(false)} aria-label="Cerrar diálogo">
              <Icon name="close" />
            </button>
            <div className="dialog-icon"><Icon name="lock" size={19} /></div>
            <span className="eyebrow">SEGURIDAD DE LA CUENTA</span>
            <h2 id="password-dialog-title">Establecer contraseña</h2>
            <p className="dialog-description">Debe tener 8–100 caracteres, incluyendo mayúscula, minúscula, número y carácter especial.</p>
            <form onSubmit={(event) => void setAccountPassword(event)}>
              <label className="field-label" htmlFor="account-password">Nueva contraseña</label>
              <input id="account-password" name="password" className="text-input" type="password" autoComplete="new-password" minLength={8} maxLength={100} required disabled={passwordBusy} />
              <label className="field-label" htmlFor="account-password-confirm">Confirmar contraseña</label>
              <input id="account-password-confirm" name="confirmPassword" className="text-input" type="password" autoComplete="new-password" minLength={8} maxLength={100} required disabled={passwordBusy} />
              {passwordError && <p className="auth-error" role="alert">{passwordError}</p>}
              <div className="dialog-actions">
                <button type="button" className="button button-secondary" onClick={() => setPasswordDialog(false)} disabled={passwordBusy}>Cancelar</button>
                <button className="button button-primary" disabled={passwordBusy}>{passwordBusy ? 'Guardando…' : 'Guardar contraseña'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

function SettingsGroup({ title, description, children }: { title: string; description: string; children: React.ReactNode }): React.JSX.Element {
  return <section className="settings-group"><div className="settings-group-heading"><h2>{title}</h2><p>{description}</p></div><div className="settings-group-body">{children}</div></section>
}

function SettingRow({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }): React.JSX.Element {
  return <div className="setting-row"><div><strong>{title}</strong><span>{detail}</span></div><div className="setting-control">{children}</div></div>
}
