import { Icon } from './Icon'
import type { LanAccessRequest } from '../types'

interface LanAccessRequestDialogProps {
  request: LanAccessRequest
  kind: 'session' | 'control'
  busy: boolean
  onRespond: (allowed: boolean) => void
}

export function LanAccessRequestDialog({
  request,
  kind,
  busy,
  onRespond
}: LanAccessRequestDialogProps): React.JSX.Element {
  const isControl = kind === 'control'

  return (
    <div className="modal-backdrop">
      <section
        className="dialog remote-access-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lan-access-title"
      >
        <div className="dialog-icon">
          <Icon name={isControl ? 'key' : 'wifi'} size={19} />
        </div>
        <span className="eyebrow">APROBACIÓN LOCAL · RED LAN</span>
        <h2 id="lan-access-title">
          {isControl ? '¿Permitir control de teclado y ratón?' : '¿Permitir conexión a esta PC?'}
        </h2>
        <p className="dialog-description">
          {isControl
            ? 'La sesión ya puede ver la pantalla. Esta aprobación aparte habilita el control remoto solo durante esta conexión.'
            : 'Si aceptas, el otro equipo podrá ver la pantalla de esta PC. El control remoto se solicita y aprueba por separado.'}
        </p>
        <dl className="lan-access-details">
          <div>
            <dt>Equipo</dt>
            <dd>{request.peerName}</dd>
          </div>
          <div>
            <dt>Dirección LAN</dt>
            <dd>{request.peerIp}</dd>
          </div>
          <div>
            <dt>Huella verificada</dt>
            <dd>{request.peerFingerprint}</dd>
          </div>
        </dl>
        <p className="remote-access-security-note">
          Rechaza la solicitud si no reconoces el equipo. El permiso no se conserva al terminar la
          sesión.
        </p>
        <div className="dialog-actions">
          <button
            className="button button-secondary"
            onClick={() => onRespond(false)}
            disabled={busy}
          >
            Rechazar
          </button>
          <button className="button button-primary" onClick={() => onRespond(true)} disabled={busy}>
            {busy ? 'Aplicando…' : isControl ? 'Permitir control' : 'Permitir visualización'}
          </button>
        </div>
      </section>
    </div>
  )
}
