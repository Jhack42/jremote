import { Icon } from './Icon'

interface BackendOfflineBannerProps {
  hasSavedSession: boolean
  detail: string | null
}

export function BackendOfflineBanner({
  hasSavedSession,
  detail
}: BackendOfflineBannerProps): React.JSX.Element {
  return (
    <div className="backend-offline-banner" role="status" aria-live="polite">
      <Icon className="backend-offline-icon" name="wifiOff" size={20} />
      <div className="backend-offline-copy">
        <strong>Backend no disponible</strong>
        <span>
          {hasSavedSession
            ? 'La cuenta guardada sigue visible; se revalidará al reconectar.'
            : 'No se puede iniciar sesión mientras el servidor está desconectado.'}
        </span>
        {detail && <span className="backend-offline-detail">{detail}</span>}
      </div>
      <span className="backend-retry">
        <Icon className="backend-retry-icon" name="refresh" size={14} />
        Reintentando
      </span>
    </div>
  )
}
