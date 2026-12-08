import { useState } from 'react'
import type { Device, LocalDeviceInfo, PageId } from '../types'
import { DeviceCard } from '../components/DeviceCard'
import { Icon } from '../components/Icon'

interface HomePageProps {
  devices: Device[]
  localDevice: LocalDeviceInfo | null
  recentDevices: Device[]
  onConnectId: (id: string) => void
  onConnectDevice: (device: Device) => void
  onToggleFavorite: (id: string) => void
  onNavigate: (page: PageId) => void
  loading: boolean
  onCopyId: () => void
  copied: boolean
  backendAvailable: boolean
}

export function HomePage({
  devices,
  localDevice,
  recentDevices,
  onConnectId,
  onConnectDevice,
  onToggleFavorite,
  onNavigate,
  loading,
  onCopyId,
  copied,
  backendAvailable
}: HomePageProps): React.JSX.Element {
  const [deviceId, setDeviceId] = useState('')
  const [validationError, setValidationError] = useState('')

  const connect = (): void => {
    const normalized = deviceId.trim()
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(normalized)) {
      setValidationError('Introduce el ID UUID válido del dispositivo.')
      return
    }
    setValidationError('')
    onConnectId(normalized)
  }

  const displayedDevices = devices.filter((device) => device.status === 'online').slice(0, 3)

  return (
    <div className="page-content home-page">
      <div className="welcome-row">
        <div>
          <div className="eyebrow">JREMOTE · ESPACIO DE TRABAJO</div>
          <h1>
            Todo listo para conectar<span className="title-period">.</span>
          </h1>
          <p className="page-subtitle">
            Accede a tus dispositivos y continúa desde donde lo dejaste.
          </p>
        </div>
        <div className="welcome-date">
          <span className="welcome-spark">✳</span> Tu espacio, en cualquier lugar
        </div>
      </div>

      <section className="quick-connect panel">
        <div className="connect-copy">
          <div className="section-icon">
            <Icon name="monitor" size={19} />
          </div>
          <div>
            <div className="section-kicker">CONEXIÓN RÁPIDA</div>
            <h2>Conectar a un dispositivo</h2>
            <p>Introduce el ID del equipo remoto para comenzar.</p>
          </div>
        </div>
        <div className="connect-form">
          <label className="sr-only" htmlFor="device-id">
            ID del dispositivo
          </label>
          <div className={`id-input-wrap ${validationError ? 'input-error' : ''}`}>
            <Icon name="monitor" size={17} />
            <input
              id="device-id"
              type="text"
              inputMode="text"
              maxLength={36}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              value={deviceId}
              onChange={(event) => {
                setDeviceId(event.target.value.slice(0, 36))
                if (validationError) setValidationError('')
              }}
              onKeyDown={(event) => event.key === 'Enter' && connect()}
            />
            <span className="input-hint">ID remoto</span>
          </div>
          <button
            className="button button-primary connect-submit"
            onClick={connect}
            disabled={loading}
          >
            {loading ? (
              <>
                <span className="spinner" /> Buscando
              </>
            ) : (
              <>
                Conectar <Icon name="arrow" size={16} />
              </>
            )}
          </button>
        </div>
        <div className="connect-footer">
          {validationError ? (
            <span className="inline-error">{validationError}</span>
          ) : (
            <span>
              <span className={`status-dot ${backendAvailable ? 'success' : 'muted'}`} />
              {backendAvailable ? 'Backend conectado' : 'Backend no disponible'}
            </span>
          )}
          <button className="text-button" onClick={() => onNavigate('recent')}>
            Ver conexiones recientes <Icon name="chevron" size={14} />
          </button>
        </div>
      </section>

      <section className="local-device panel">
        <div className="local-device-symbol">
          <Icon name="laptop" size={21} />
        </div>
        <div className="local-device-info">
          <div className="local-title-line">
            <h2>Este dispositivo</h2>
            <span className="local-label">ESTE EQUIPO</span>
          </div>
          <div className="local-meta">
            <span>{localDevice?.name ?? 'Cargando dispositivo…'}</span>
            <span className="separator-dot">·</span>
            <span>{localDevice?.operatingSystem ?? '—'}</span>
            <span className="separator-dot">·</span>
            <span className="status-inline">
              <span
                className={`status-dot ${localDevice?.agentStatus === 'connected' ? 'success' : 'muted'}`}
              />
              {localDevice?.agentStatus === 'connected'
                ? 'Agente Rust funcionando'
                : localDevice?.agentStatus === 'starting'
                  ? 'Iniciando agente Rust…'
                  : localDevice?.agentStatus === 'error'
                    ? 'Error en el agente Rust'
                    : localDevice?.agentStatus === 'incompatible'
                      ? 'Versión incompatible del agente'
                      : 'Agente Rust no conectado'}
            </span>
          </div>
          <p className="local-id-line">
            ID JRemote <code>{localDevice?.id ?? 'Pendiente de agente'}</code>
          </p>
        </div>
        <div className="local-device-actions">
          <button className="button button-secondary" onClick={onCopyId}>
            <Icon name={copied ? 'check' : 'copy'} size={15} /> {copied ? 'Copiado' : 'Copiar ID'}
          </button>
          <span className="microcopy">Identidad local estable para la red LAN</span>
        </div>
      </section>

      <section className="content-section">
        <div className="section-heading">
          <div>
            <h2>Mis dispositivos</h2>
            <p>Equipos asociados a tu espacio</p>
          </div>
          <button className="text-button" onClick={() => onNavigate('devices')}>
            Ver todos <Icon name="chevron" size={14} />
          </button>
        </div>
        {loading && devices.length === 0 ? (
          <div className="device-list">
            <div className="skeleton device-skeleton" />
            <div className="skeleton device-skeleton" />
          </div>
        ) : displayedDevices.length > 0 ? (
          <div className="device-list">
            {displayedDevices.map((device) => (
              <DeviceCard
                key={device.id}
                device={device}
                onConnect={onConnectDevice}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
        ) : (
          <div className="empty-panel compact-empty">
            <div className="empty-icon">
              <Icon name="monitor" size={20} />
            </div>
            <strong>Aún no hay dispositivos en línea</strong>
            <span>Cuando conectes tus equipos aparecerán aquí.</span>
          </div>
        )}
      </section>

      <section className="content-section recent-section">
        <div className="section-heading">
          <div>
            <h2>Actividad reciente</h2>
            <p>Un vistazo a tus últimas sesiones</p>
          </div>
          <button className="text-button" onClick={() => onNavigate('recent')}>
            Ver actividad <Icon name="chevron" size={14} />
          </button>
        </div>
        {recentDevices.length > 0 ? (
          <div className="activity-list">
            {recentDevices.slice(0, 3).map((device, index) => (
              <div className="activity-row" key={`${device.id}-${index}`}>
                <div className="activity-device-icon">
                  <Icon name="monitor" size={16} />
                </div>
                <div className="activity-copy">
                  <strong>{device.name}</strong>
                  <span>{device.id.replace(/(\d{3})(?=\d)/g, '$1 ')}</span>
                </div>
                <span className="activity-type">
                  <span className="status-dot success" /> WebRTC
                </span>
                <span className="activity-time">
                  {index === 0 ? 'Hace un momento' : `${index * 2} días`}
                </span>
                <span className="activity-duration">—</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-panel activity-empty">
            <span>Tus conexiones aparecerán aquí cuando inicies una sesión.</span>
          </div>
        )}
      </section>
    </div>
  )
}
