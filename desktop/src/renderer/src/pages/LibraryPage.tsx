import type { Connection, Device } from '../types'
import { Icon } from '../components/Icon'

interface LibraryPageProps {
  title: string
  subtitle: string
  devices: Device[]
  recent: Connection[]
  favoritesOnly?: boolean
  onConnect: (device: Device) => void
  onToggleFavorite: (id: string) => void
}

export function LibraryPage({
  title,
  subtitle,
  devices,
  recent,
  favoritesOnly,
  onConnect,
  onToggleFavorite
}: LibraryPageProps): React.JSX.Element {
  const rows = favoritesOnly ? devices.filter((device) => device.favorite) : devices

  return (
    <div className="page-content subpage">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">TU ESPACIO</div>
          <h1>{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        {favoritesOnly && (
          <span className="count-badge">
            <Icon name="star" size={14} /> {rows.length}
          </span>
        )}
      </div>

      {favoritesOnly ? (
        rows.length ? (
          <div className="device-list">
            {rows.map((device) => (
              <article className="device-card" key={device.id}>
                <div className="device-glyph">
                  <Icon name="monitor" size={20} />
                </div>
                <div className="device-copy">
                  <div className="device-name-row">
                    <h3>{device.name}</h3>
                    <span className="mini-demo">DEMO</span>
                  </div>
                  <p>
                    {device.operatingSystem} <span className="separator-dot">·</span>{' '}
                    {device.id.replace(/(\d{3})(?=\d)/g, '$1 ')}
                  </p>
                  <div className="device-status-line">
                    <span
                      className={`status-dot ${device.status === 'online' ? 'success' : 'muted'}`}
                    />
                    {device.lastSeen}
                  </div>
                </div>
                <button
                  className={`icon-button favorite-button ${device.favorite ? 'is-favorite' : ''}`}
                  onClick={() => onToggleFavorite(device.id)}
                  title="Quitar de favoritos"
                >
                  <Icon name="star" />
                </button>
                <button
                  className="button button-secondary device-connect"
                  disabled={device.status !== 'online'}
                  onClick={() => onConnect(device)}
                >
                  Conectar <Icon name="arrow" size={15} />
                </button>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-panel">
            <div className="empty-icon">
              <Icon name="star" size={20} />
            </div>
            <strong>Sin favoritos por ahora</strong>
            <span>Marca con una estrella los dispositivos a los que accedes más.</span>
          </div>
        )
      ) : recent.length ? (
        <div className="activity-list panel activity-panel">
          {recent.map((connection) => (
            <div className="activity-row" key={connection.id}>
              <div className="activity-device-icon">
                <Icon name="monitor" size={16} />
              </div>
              <div className="activity-copy">
                <strong>{connection.deviceName}</strong>
                <span>{connection.deviceId.replace(/(\d{3})(?=\d)/g, '$1 ')}</span>
              </div>
              <span className="activity-type">
                <span className="status-dot success" /> {connection.type}
              </span>
              <span className="activity-time">
                {new Date(connection.startedAt).toLocaleString()}
              </span>
              <span className="activity-duration">{connection.duration}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-panel">
          <div className="empty-icon">
            <Icon name="clock" size={20} />
          </div>
          <strong>Aún no hay conexiones</strong>
          <span>Las sesiones que inicies aparecerán aquí con su duración y estado.</span>
        </div>
      )}

      <div className="notice-banner">
        <Icon name="globe" size={17} />
        <span>
          Las sesiones DEMO muestran el flujo de interfaz, no establecen una conexión remota real.
        </span>
      </div>
    </div>
  )
}
