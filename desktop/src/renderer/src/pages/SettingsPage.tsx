import { useState } from 'react'
import type { LocalDeviceInfo } from '../types'
import { UpdateService } from '../services/updateService'
import { Icon } from '../components/Icon'

type Theme = 'dark' | 'light' | 'system'
type SettingsTab = 'general' | 'appearance' | 'connection' | 'security' | 'device' | 'updates'

const sections: {
  id: SettingsTab
  label: string
  icon: 'settings' | 'sun' | 'globe' | 'shield' | 'laptop' | 'refresh'
}[] = [
  { id: 'general', label: 'General', icon: 'settings' },
  { id: 'appearance', label: 'Apariencia', icon: 'sun' },
  { id: 'connection', label: 'Conexión', icon: 'globe' },
  { id: 'security', label: 'Seguridad', icon: 'shield' },
  { id: 'device', label: 'Dispositivo', icon: 'laptop' },
  { id: 'updates', label: 'Actualizaciones', icon: 'refresh' }
]

interface SettingsPageProps {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  localDevice: LocalDeviceInfo | null
  confirmDisconnect: boolean
  onConfirmDisconnectChange: (enabled: boolean) => void
  onNotify: (message: string, type?: 'success' | 'error' | 'info') => void
  backendAvailable: boolean
}

export function SettingsPage({
  theme,
  onThemeChange,
  localDevice,
  confirmDisconnect,
  onConfirmDisconnectChange,
  onNotify,
  backendAvailable
}: SettingsPageProps): React.JSX.Element {
  const [tab, setTab] = useState<SettingsTab>('general')
  const [autoStart, setAutoStart] = useState(false)
  const [minimizeToTray, setMinimizeToTray] = useState(true)
  const [confirmIncoming, setConfirmIncoming] = useState(true)
  const [checkState, setCheckState] = useState<
    'idle' | 'checking' | 'available' | 'current' | 'downloading' | 'downloaded'
  >('idle')
  const [availableVersion, setAvailableVersion] = useState<string | null>(null)

  const checkUpdates = async (): Promise<void> => {
    setCheckState('checking')
    try {
      const result = await new UpdateService().check()
      setCheckState(result.updateAvailable ? 'available' : 'current')
      setAvailableVersion(result.updateAvailable ? (result.version ?? null) : null)
      onNotify(
        result.updateAvailable
          ? `Versión ${result.version ?? 'nueva'} disponible para descargar.`
          : 'No hay actualizaciones disponibles.',
        'success'
      )
    } catch (error) {
      setCheckState('idle')
      onNotify(
        error instanceof Error ? error.message : 'No se pudieron buscar actualizaciones.',
        'error'
      )
    }
  }

  const downloadUpdate = async (): Promise<void> => {
    setCheckState('downloading')
    try {
      await new UpdateService().download()
      setCheckState('downloaded')
      onNotify('Actualización descargada. Puedes instalarla cuando quieras.', 'success')
    } catch (error) {
      setCheckState('available')
      onNotify(
        error instanceof Error ? error.message : 'No se pudo descargar la actualización.',
        'error'
      )
    }
  }

  const installUpdate = async (): Promise<void> => {
    try {
      await new UpdateService().install()
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : 'No se pudo instalar la actualización.',
        'error'
      )
    }
  }

  const revokePortalAccess = async (): Promise<void> => {
    if (!window.confirm('¿Revocar los permisos persistentes de pantalla y control de JRemote?')) {
      return
    }
    try {
      if (!window.jremote) throw new Error('La aplicación de escritorio no está disponible.')
      await window.jremote.revokePortalAccess()
      onNotify(
        'Permiso revocado. Las sesiones del portal activas se cerrarán y la próxima conexión requerirá autorización local.',
        'success'
      )
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : 'No se pudo revocar el permiso del portal.',
        'error'
      )
    }
  }

  const renderContent = (): React.JSX.Element => {
    switch (tab) {
      case 'general':
        return (
          <SettingsGroup
            title="Preferencias generales"
            description="Ajusta el comportamiento de JRemote en este equipo."
          >
            <SettingRow title="Idioma" detail="Idioma de la interfaz">
              <select className="settings-select" defaultValue="es">
                <option value="es">Español</option>
                <option value="en" disabled>
                  English — próximamente
                </option>
              </select>
            </SettingRow>
            <SettingRow
              title="Iniciar con el sistema"
              detail="Abrir JRemote al iniciar sesión en tu equipo"
            >
              <Toggle
                checked={autoStart}
                onChange={() => {
                  setAutoStart(!autoStart)
                  onNotify(
                    'Esta preferencia quedará disponible con el servicio de escritorio.',
                    'info'
                  )
                }}
              />
            </SettingRow>
            <SettingRow
              title="Minimizar al área de notificaciones"
              detail="Mantener JRemote en segundo plano al cerrar la ventana"
            >
              <Toggle
                checked={minimizeToTray}
                onChange={() => {
                  setMinimizeToTray(!minimizeToTray)
                  onNotify('El área de notificaciones todavía no está configurada.', 'info')
                }}
              />
            </SettingRow>
            <SettingRow
              title="Confirmar antes de desconectar"
              detail="Pedir confirmación al cerrar una sesión remota"
            >
              <Toggle
                checked={confirmDisconnect}
                onChange={() => onConfirmDisconnectChange(!confirmDisconnect)}
              />
            </SettingRow>
          </SettingsGroup>
        )
      case 'appearance':
        return (
          <SettingsGroup
            title="Apariencia"
            description="Elige cómo se ve JRemote en este dispositivo."
          >
            <div className="theme-options">
              {(['light', 'dark', 'system'] as const).map((option) => (
                <button
                  key={option}
                  className={`theme-option ${theme === option ? 'selected' : ''}`}
                  onClick={() => onThemeChange(option)}
                >
                  <span className={`theme-preview ${option}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>
                    {option === 'light' ? 'Claro' : option === 'dark' ? 'Oscuro' : 'Automático'}
                  </span>
                  <span className="theme-radio">{theme === option && <i />}</span>
                </button>
              ))}
            </div>
            <div className="settings-footnote">
              <Icon name="sun" size={15} /> Automático sigue la preferencia de apariencia del
              sistema operativo.
            </div>
          </SettingsGroup>
        )
      case 'connection':
        return (
          <SettingsGroup
            title="Conexión"
            description="Estado de la cuenta, señalización y servicio de sesiones."
          >
            <div className="settings-info-card">
              <span className={`status-dot ${backendAvailable ? 'success' : 'muted'}`} />
              <div>
                <strong>{backendAvailable ? 'Backend conectado' : 'Backend no disponible'}</strong>
                <p>
                  {backendAvailable
                    ? 'Desktop usa la autenticación, las sesiones y la señalización de JRemote Web.'
                    : 'Configura VITE_API_URL en el archivo .env y verifica la disponibilidad del backend.'}
                </p>
              </div>
              <span className={`status-pill ${backendAvailable ? 'success' : 'pending'}`}>
                {backendAvailable ? 'Conectado' : 'Sin conexión'}
              </span>
            </div>
            <SettingRow
              title="Servidor backend"
              detail="URL del servicio de señalización y autenticación"
            >
              <span className="settings-value">
                {backendAvailable ? 'Configurado en .env' : 'No disponible'}
              </span>
            </SettingRow>
            <SettingRow title="STUN / TURN" detail="Servidores para atravesar NAT">
              <button
                className="button button-small button-secondary"
                onClick={() =>
                  onNotify(
                    'La configuración STUN/TURN estará disponible con la integración WebRTC.',
                    'info'
                  )
                }
              >
                Configurar <Icon name="chevron" size={14} />
              </button>
            </SettingRow>
          </SettingsGroup>
        )
      case 'security':
        return (
          <SettingsGroup
            title="Seguridad"
            description="La autenticación de la cuenta y el acceso a dispositivos se validan en el backend."
          >
            <SettingRow
              title="Confirmar conexiones entrantes"
              detail="Requiere el agente Rust, que aún no está instalado"
            >
              <Toggle
                checked={confirmIncoming}
                disabled
                onChange={() => setConfirmIncoming(!confirmIncoming)}
              />
            </SettingRow>
            <SettingRow
              title="Contraseña de acceso"
              detail="Configura una contraseña segura para las conexiones entrantes"
            >
              <span className="settings-value">Agente no instalado</span>
            </SettingRow>
            <SettingRow
              title="Dispositivos autorizados"
              detail="Gestiona los equipos con acceso de confianza"
            >
              <button
                className="button button-small button-secondary"
                onClick={() =>
                  onNotify('La lista de dispositivos autorizados requiere el backend.', 'info')
                }
              >
                Administrar <Icon name="chevron" size={14} />
              </button>
            </SettingRow>
            <SettingRow title="Permisos remotos" detail="Teclado, ratón, portapapeles y pantalla">
              <span className="settings-value">Pendiente de agente</span>
            </SettingRow>
          </SettingsGroup>
        )
      case 'device':
        return (
          <SettingsGroup
            title="Este dispositivo"
            description="Información local proporcionada por la aplicación de escritorio."
          >
            <SettingRow
              title="Nombre del equipo"
              detail="Nombre reportado por el sistema operativo"
            >
              <span className="settings-value">{localDevice?.name ?? 'Cargando…'}</span>
            </SettingRow>
            <SettingRow
              title="Identificador JRemote"
              detail="Se asignará mediante el agente Rust; no depende de la IP local"
            >
              <code className="settings-value">{localDevice?.id ?? 'Pendiente de agente'}</code>
            </SettingRow>
            <SettingRow title="Sistema operativo" detail="Plataforma local">
              {localDevice?.operatingSystem ?? '—'}
            </SettingRow>
            <SettingRow
              title="Permisos de pantalla y control"
              detail="Revoca el token persistente del portal XDG en este equipo"
            >
              <button
                className="button button-danger button-small"
                onClick={() => void revokePortalAccess()}
                disabled={localDevice?.operatingSystem !== 'Linux'}
              >
                Revocar
              </button>
            </SettingRow>
            <SettingRow
              title="Estado del agente Rust"
              detail="Componente nativo de captura y control"
            >
              <span
                className={`status-pill ${localDevice?.agentStatus === 'connected' ? 'success' : 'pending'}`}
              >
                <span
                  className={`status-dot ${localDevice?.agentStatus === 'connected' ? 'success' : 'muted'}`}
                />
                {localDevice?.agentStatus === 'connected'
                  ? 'En ejecución'
                  : localDevice?.agentStatus === 'starting'
                    ? 'Iniciando'
                    : localDevice?.agentStatus === 'incompatible'
                      ? 'Incompatible'
                      : localDevice?.agentStatus === 'error'
                        ? 'Error'
                        : localDevice?.agentStatus === 'not-installed'
                          ? 'No instalado'
                          : 'Detenido'}
              </span>
            </SettingRow>
            <SettingRow title="Versión del agente" detail="Agente nativo">
              <span className="settings-value">{localDevice?.agentVersion ?? '—'}</span>
            </SettingRow>
            <SettingRow title="Diagnóstico" detail="Último mensaje registrado por el agente">
              <span className="settings-value">
                {localDevice?.agentDiagnostic ?? 'Sin diagnósticos recientes'}
              </span>
            </SettingRow>
          </SettingsGroup>
        )
      case 'updates':
        return (
          <SettingsGroup
            title="Actualizaciones"
            description="JRemote utiliza Electron Updater. El origen actual se define en la configuración existente del proyecto."
          >
            <div className="version-card">
              <div className="version-app-icon">
                <Icon name="monitor" size={21} />
              </div>
              <div>
                <strong>JRemote</strong>
                <p>Versión instalada {localDevice?.appVersion ?? '—'}</p>
              </div>
              <span className="stable-tag">ESTABLE</span>
            </div>
            <div className="settings-info-card update-info">
              <Icon name="refresh" size={17} />
              <div>
                <strong>
                  {checkState === 'checking'
                    ? 'Buscando actualizaciones…'
                    : checkState === 'available'
                      ? `Versión ${availableVersion ?? 'nueva'} disponible`
                      : checkState === 'downloading'
                        ? 'Descargando actualización…'
                        : checkState === 'downloaded'
                          ? 'Actualización lista para instalar'
                          : checkState === 'current'
                            ? 'Tienes la versión más reciente'
                            : 'Actualizaciones automáticas'}
                </strong>
                <p>
                  La búsqueda contacta con el proveedor de actualizaciones configurado en la
                  aplicación.
                </p>
              </div>
            </div>
            {checkState === 'available' || checkState === 'downloading' ? (
              <button
                className="button button-secondary"
                onClick={() => void downloadUpdate()}
                disabled={checkState === 'downloading'}
              >
                {checkState === 'downloading' ? (
                  <>
                    <span className="spinner" /> Descargando…
                  </>
                ) : (
                  <>
                    <Icon name="download" size={15} /> Descargar actualización
                  </>
                )}
              </button>
            ) : checkState === 'downloaded' ? (
              <button className="button button-primary" onClick={() => void installUpdate()}>
                <Icon name="refresh" size={15} /> Instalar y reiniciar
              </button>
            ) : (
              <button
                className="button button-secondary"
                onClick={() => void checkUpdates()}
                disabled={checkState === 'checking'}
              >
                {checkState === 'checking' ? (
                  <>
                    <span className="spinner" /> Buscando…
                  </>
                ) : (
                  <>
                    <Icon name="refresh" size={15} /> Buscar actualizaciones
                  </>
                )}
              </button>
            )}
            <p className="settings-footnote">
              <Icon name="shield" size={15} /> No se ha modificado la configuración existente de
              Electron Updater.
            </p>
          </SettingsGroup>
        )
    }
  }

  return (
    <div className="page-content subpage settings-page">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">PERSONALIZA TU ESPACIO</div>
          <h1>Configuración</h1>
          <p className="page-subtitle">Preferencias de tu aplicación y dispositivo.</p>
        </div>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Categorías de configuración">
          {sections.map((section) => (
            <button
              key={section.id}
              className={tab === section.id ? 'selected' : ''}
              onClick={() => setTab(section.id)}
            >
              <Icon name={section.icon} size={16} />
              {section.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">{renderContent()}</div>
      </div>
    </div>
  )
}

function SettingsGroup({
  title,
  description,
  children
}: {
  title: string
  description: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="settings-group">
      <div className="settings-group-heading">
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <div className="settings-group-body">{children}</div>
    </section>
  )
}

function SettingRow({
  title,
  detail,
  children
}: {
  title: string
  detail: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="setting-row">
      <div>
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

function Toggle({
  checked,
  onChange,
  disabled = false
}: {
  checked: boolean
  onChange: () => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <button
      role="switch"
      aria-checked={checked}
      className={`toggle ${checked ? 'on' : ''}`}
      onClick={onChange}
      disabled={disabled}
    >
      <span />
    </button>
  )
}
