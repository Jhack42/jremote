import type { Device } from '../types'
import { Icon } from './Icon'

interface ConnectDialogProps {
  device: Device
  busy: boolean
  error: string | null
  onClose: () => void
  onConnect: () => void
}

export function ConnectDialog({
  device,
  busy,
  error,
  onClose,
  onConnect
}: ConnectDialogProps): React.JSX.Element {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="connect-title">
        <button className="icon-button dialog-close" onClick={onClose} aria-label="Cerrar">
          <Icon name="close" />
        </button>
        <div className="dialog-icon">
          <Icon name="lock" size={20} />
        </div>
        <span className="eyebrow">SESIÓN REMOTA</span>
        <h2 id="connect-title">Conectar con {device.name}</h2>
        <p className="dialog-description">
          Se usará tu sesión JRemote para solicitar acceso a este dispositivo.
        </p>
        <div className="dialog-device-id">
          <Icon name="monitor" size={16} /> ID <code>{device.id}</code>
        </div>
        <div>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="button button-primary dialog-submit"
            disabled={busy}
            onClick={onConnect}
          >
            {busy ? (
              <>
                <span className="spinner" /> Solicitando conexión…
              </>
            ) : (
              <>
                Conectar <Icon name="arrow" size={16} />
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  )
}
