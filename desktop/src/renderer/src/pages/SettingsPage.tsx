import { useState } from 'react'
import type { LocalDeviceInfo, UpdateState } from '../types'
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
  backendUrl: string
  backendConfigError: string | null
  onSaveBackendUrl: (url: string) => Promise<void>
  updateState: UpdateState | null
  onCheckUpdates: () => Promise<UpdateState>
  onDownloadUpdate: () => Promise<void>
  onShowUpdateNotification: () => void
}

export function SettingsPage({
  theme,
  onThemeChange,
  localDevice,
  confirmDisconnect,
  onConfirmDisconnectChange,
  onNotify,
  backendAvailable,
  backendUrl,
  backendConfigError,
  onSaveBackendUrl,
  updateState,
  onCheckUpdates,
  onDownloadUpdate,
  onShowUpdateNotification
}: SettingsPageProps): React.JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(backendUrl ? 'general' : 'connection')
  const [autoStart, setAutoStart] = useState(false)
  const [minimizeToTray, setMinimizeToTray] = useState(true)
  const [confirmIncoming, setConfirmIncoming] = useState(true)
  const [deferredInstallVersion, setDeferredInstallVersion] = useState<string | null>(null)
  const [backendUrlInput, setBackendUrlInput] = useState(backendUrl)
  const [backendUrlBusy, setBackendUrlBusy] = useState(false)

  const saveBackendUrl = async (): Promise<void> => {
    setBackendUrlBusy(true)
    try {
      await onSaveBackendUrl(backendUrlInput)
      onNotify('URL del backend guardada.', 'success')
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : 'No se pudo guardar la URL del backend.',
        'error'
      )
    } finally {
      setBackendUrlBusy(false)
    }
  }

  const checkUpdates = async (): Promise<void> => {
    setDeferredInstallVersion(null)
    try {
      const state = await onCheckUpdates()
      if (state.status === 'update-available') {
        onNotify(
          `Versión ${state.availableVersion ?? 'nueva'} disponible para descargar.`,
          'success'
        )
      } else if (state.status === 'up-to-date') {
        onNotify('No hay actualizaciones disponibles.', 'success')
      } else if (state.status === 'error') {
        onNotify(state.message ?? 'No se pudieron buscar actualizaciones.', 'error')
      } else if (state.status === 'unsupported') {
        onNotify(state.message ?? 'Las actualizaciones no están disponibles.', 'info')
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : 'No se pudieron buscar actualizaciones.',
        'error'
      )
    }
  }

  const downloadUpdate = async (): Promise<void> => {
    try {
      await onDownloadUpdate()
    } catch (error) {
      onShowUpdateNotification()
      onNotify(
        error instanceof Error ? error.message : 'No se pudo descargar la actualización.',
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
                    : backendUrl
                      ? 'Verifica que el backend esté disponible y que la URL sea correcta.'
                      : 'Configura la URL del backend para conectar Desktop con JRemote Web.'}
                </p>
              </div>
              <span className={`status-pill ${backendAvailable ? 'success' : 'pending'}`}>
                {backendAvailable ? 'Conectado' : 'Sin conexión'}
              </span>
            </div>
            <div className="backend-url-setting">
              <label htmlFor="backend-url">Servidor backend</label>
              <span>URL base del servicio de autenticación y señalización.</span>
              <form
                className="backend-url-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void saveBackendUrl()
                }}
              >
                <input
                  id="backend-url"
                  className="settings-select"
                  type="url"
                  value={backendUrlInput}
                  onChange={(event) => setBackendUrlInput(event.target.value)}
                  placeholder="https://jremote.example.com"
                  autoComplete="url"
                  required
                />
                <button className="button button-small button-primary" disabled={backendUrlBusy}>
                  {backendUrlBusy ? 'Guardando…' : 'Guardar'}
                </button>
              </form>
              {backendConfigError && <p className="backend-url-error">{backendConfigError}</p>}
              <p className="backend-url-security">
                HTTP está permitido, pero no cifra el tráfico. Usa HTTPS en redes no confiables.
              </p>
            </div>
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
            description="Busca versiones publicadas en GitHub Releases. Las actualizaciones integradas están disponibles para Windows y AppImage."
          >
            <div className="version-card">
              <div className="version-app-icon">
                <Icon name="monitor" size={21} />
              </div>
              <div>
                <strong>JRemote</strong>
                <p>
                  Versión instalada {updateState?.currentVersion ?? localDevice?.appVersion ?? '—'}
                </p>
              </div>
              <span className="stable-tag">
                {updateState
                  ? `${platformLabel(updateState.platform)} · ${updateState.architecture}`
                  : 'DETECTANDO'}
              </span>
            </div>
            <div className="settings-info-card update-info">
              <Icon name="refresh" size={17} />
              <div>
                <strong>{updateStatusLabel(updateState)}</strong>
                <p>
                  {updateState?.message ??
                    (updateState?.status === 'update-available'
                      ? `Versión ${updateState.availableVersion ?? 'nueva'} lista para descargar.`
                      : updateState?.status === 'downloaded'
                        ? `La versión ${updateState.availableVersion ?? 'nueva'} ya está descargada.`
                        : 'Las actualizaciones se buscan en GitHub Releases cuando la aplicación está empaquetada.')}
                </p>
              </div>
            </div>
            {updateState?.status === 'downloading' && (
              <div className="update-download-progress">
                <div
                  className="update-progress-track"
                  role="progressbar"
                  aria-label="Progreso de descarga de actualización"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(updateState.percent ?? 0)}
                >
                  <div
                    className="update-progress-fill"
                    style={{ width: `${Math.min(100, Math.max(0, updateState.percent ?? 0))}%` }}
                  />
                </div>
                <span>
                  {Math.round(updateState.percent ?? 0)}% · {formatBytes(updateState.transferred)} /{' '}
                  {formatBytes(updateState.total)}
                  {updateState.bytesPerSecond !== null &&
                    ` · ${formatBytes(updateState.bytesPerSecond)}/s`}
                </span>
              </div>
            )}
            {updateState?.status === 'update-available' ? (
              <button className="button button-secondary" onClick={() => void downloadUpdate()}>
                <Icon name="download" size={15} /> Descargar actualización
              </button>
            ) : updateState?.status === 'downloaded' ? (
              <div className="update-install-actions">
                <button className="button button-primary" onClick={onShowUpdateNotification}>
                  <Icon name="refresh" size={15} /> Reiniciar ahora
                </button>
                {deferredInstallVersion !== updateState.availableVersion && (
                  <button
                    className="button button-secondary"
                    onClick={() => {
                      setDeferredInstallVersion(updateState.availableVersion)
                      onNotify('Instalación pospuesta. No se reiniciará automáticamente.', 'info')
                    }}
                  >
                    Más tarde
                  </button>
                )}
                {deferredInstallVersion === updateState.availableVersion && (
                  <p className="settings-footnote">
                    Instalación pospuesta. Puedes reiniciar para instalarla cuando quieras.
                  </p>
                )}
              </div>
            ) : updateState?.status === 'checking' || updateState?.status === 'installing' ? (
              <button className="button button-secondary" disabled>
                <span className="spinner" />{' '}
                {updateState.status === 'checking' ? 'Buscando…' : 'Preparando reinicio…'}
              </button>
            ) : updateState?.status === 'unsupported' ? null : (
              <button
                className="button button-secondary"
                onClick={() => void checkUpdates()}
                disabled={!updateState}
              >
                <Icon name="refresh" size={15} /> Buscar actualizaciones
              </button>
            )}
            <p className="settings-footnote">
              <Icon name="shield" size={15} /> Windows y AppImage admiten actualización integrada.
              Los .deb requieren descargar e instalar manualmente una versión nueva.
            </p>
            <p className="settings-footnote">
              Última comprobación:{' '}
              {updateState?.lastCheckedAt
                ? new Date(updateState.lastCheckedAt).toLocaleString()
                : 'Todavía no se ha comprobado'}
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

function platformLabel(platform: string): string {
  if (platform === 'win32') return 'Windows'
  if (platform === 'linux') return 'Linux'
  if (platform === 'darwin') return 'macOS'
  return platform
}

function updateStatusLabel(state: UpdateState | null): string {
  if (!state) return 'Consultando el actualizador…'
  switch (state.status) {
    case 'unsupported':
      return 'Actualización integrada no disponible'
    case 'idle':
      return 'Actualizaciones automáticas'
    case 'checking':
      return 'Buscando actualizaciones…'
    case 'update-available':
      return `Versión ${state.availableVersion ?? 'nueva'} disponible`
    case 'up-to-date':
      return 'JRemote está actualizado'
    case 'downloading':
      return 'Descargando actualización…'
    case 'downloaded':
      return 'Actualización lista para instalar'
    case 'installing':
      return 'Preparando el reinicio…'
    case 'error':
      return 'No se pudo completar la actualización'
  }
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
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
