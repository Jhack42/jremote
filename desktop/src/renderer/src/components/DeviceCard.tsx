import type { Device } from '../types'
import { Icon } from './Icon'

const osGlyph: Record<Device['operatingSystem'], string> = {
  Windows: '⊞',
  macOS: '⌘',
  Linux: '⌁',
  Unknown: '◉'
}

interface DeviceCardProps {
  device: Device
  onCopyDiagnostic?: () => void
  onConnect: (device: Device) => void
  onToggleFavorite: (id: string) => void
}

export function DeviceCard({
  device,
  onCopyDiagnostic,
  onConnect,
  onToggleFavorite
}: DeviceCardProps): React.JSX.Element {
  return (
    <article className="device-card">
      <div className={`device-glyph ${device.operatingSystem.toLowerCase()}`}>
        {osGlyph[device.operatingSystem]}
      </div>
      <div className="device-copy">
        <div className="device-name-row">
          <h3>{device.name}</h3>
          {device.demo && <span className="mini-demo">DEMO</span>}
        </div>
        <p>
          {device.operatingSystem} <span className="separator-dot">·</span> {device.id}
        </p>
        <div className="device-status-line">
          <span
            className={`status-dot ${device.status === 'online' ? 'success' : device.status === 'busy' ? 'warning' : 'muted'}`}
          />
          <span>{device.lastSeen}</span>
        </div>
        {onCopyDiagnostic && (
          <button
            className="text-button device-diagnostic-copy"
            type="button"
            onClick={onCopyDiagnostic}
            aria-label={`Copiar diagnóstico de ${device.name}`}
          >
            <Icon name="copy" size={13} /> Copiar diagnóstico
          </button>
        )}
      </div>
      <button
        className={`icon-button favorite-button ${device.favorite ? 'is-favorite' : ''}`}
        title={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
        aria-label={device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
        onClick={() => onToggleFavorite(device.id)}
      >
        <Icon name="star" size={17} />
      </button>
      <button
        className="button button-secondary device-connect"
        disabled={device.status !== 'online'}
        onClick={() => onConnect(device)}
      >
        Conectar <Icon name="arrow" size={15} />
      </button>
    </article>
  )
}
