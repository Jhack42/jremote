import { Icon } from './Icon'

export function FeedbackPanel({
  message,
  onRetry
}: {
  message: string
  onRetry?: () => void
}): React.JSX.Element {
  return (
    <div className="feedback-panel" role="alert">
      <span className="feedback-icon"><Icon name="globe" size={18} /></span>
      <div><strong>No se pudieron cargar los datos</strong><p>{message}</p></div>
      {onRetry && <button className="button button-secondary button-small" onClick={onRetry}><Icon name="refresh" size={14} /> Reintentar</button>}
    </div>
  )
}
