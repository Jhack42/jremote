import type { DeviceStatus } from '@/types/domain'

const labels: Record<DeviceStatus, string> = {
  online: 'En línea',
  offline: 'Desconectado',
  busy: 'Ocupado',
  unknown: 'Sin verificar'
}

export function StatusBadge({ status }: { status: DeviceStatus }): React.JSX.Element {
  return (
    <span className={`status-badge status-${status}`}>
      <span className="status-dot" />
      {labels[status]}
    </span>
  )
}
