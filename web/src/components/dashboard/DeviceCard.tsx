import type { Device } from '@/types/domain'
import { Icon } from '@/components/ui/Icon'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { operatingSystemLabel, formatDate } from '@/utils/format'

interface DeviceCardProps {
  device: Device
  favoritePending?: boolean
  onConnect?: (device: Device) => void
  onFavorite?: (device: Device) => void
  onEdit?: (device: Device) => void
  onToggleEnabled?: (device: Device) => void
  onManageAccess?: (device: Device) => void
}

export function DeviceCard({
  device,
  favoritePending = false,
  onConnect,
  onFavorite,
  onEdit,
  onToggleEnabled,
  onManageAccess
}: DeviceCardProps): React.JSX.Element {
  return (
    <article className="device-card">
      <div className={`device-glyph os-${device.operatingSystem}`}>
        <Icon name="monitor" size={19} />
      </div>
      <div className="device-copy">
        <div className="device-name-row"><h3>{device.name}</h3></div>
        <p>{operatingSystemLabel(device.operatingSystem)} <span className="separator-dot">·</span> ID <code>{device.id}</code></p>
        <div className="device-details">
          <StatusBadge status={device.enabled ? device.status : 'offline'} />
          {!device.enabled && <span className="device-last-seen">Deshabilitado</span>}
          <span className="device-last-seen">Última conexión: {formatDate(device.lastSeenAt)}</span>
        </div>
      </div>
      {(onConnect || onFavorite || onEdit || onToggleEnabled || onManageAccess) && <div className="device-actions">
        {onFavorite && <button
          className={`icon-button favorite-button ${device.favorite ? 'is-favorite' : ''}`}
          title={favoritePending ? 'Actualizando favorito…' : device.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
          aria-label={device.favorite ? `Quitar ${device.name} de favoritos` : `Añadir ${device.name} a favoritos`}
          disabled={favoritePending}
          onClick={() => onFavorite(device)}
        >
          <Icon name="star" size={17} />
        </button>}
        {onEdit && <button className="icon-button" title="Editar nombre" aria-label={`Editar ${device.name}`} onClick={() => onEdit(device)}>
          <Icon name="settings" size={16} />
        </button>}
        {onManageAccess && <button className="icon-button" title="Gestionar permisos" aria-label={`Gestionar permisos de ${device.name}`} onClick={() => onManageAccess(device)}>
          <Icon name="user" size={16} />
        </button>}
        {onToggleEnabled && <button className="icon-button" title={device.enabled ? 'Deshabilitar dispositivo' : 'Habilitar dispositivo'} aria-label={`${device.enabled ? 'Deshabilitar' : 'Habilitar'} ${device.name}`} onClick={() => onToggleEnabled(device)}>
          <Icon name="shield" size={16} />
        </button>}
        {onConnect && <button
          className="button button-secondary device-connect"
          disabled={!device.enabled || device.status !== 'online'}
          onClick={() => onConnect(device)}
        >
          Conectar <Icon name="arrow" size={14} />
        </button>}
      </div>}
    </article>
  )
}
